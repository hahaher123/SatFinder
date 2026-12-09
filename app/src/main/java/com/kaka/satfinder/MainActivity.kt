package com.kaka.satfinder

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Size
import android.view.KeyEvent
import android.view.TextureView
import android.view.View
import androidx.camera.core.CameraSelector
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.concurrent.thread
import kotlin.math.max
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

/**
 * 卫星对星助手 —— WebView 外壳。
 * UI 与算法全部在 assets/index.html 内，原生侧只提供硬件能力：
 *   - GPS 定位   startGps/stopGps          -> SatNative.onFix()
 *   - 电子罗盘   startCompass/stopCompass  -> SatNative.onCompass()
 *   - 蜂鸣/震动/屏幕常亮/Toast
 */
class MainActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private lateinit var camView: TextureView
    private lateinit var previewView: PreviewView
    private var cameraProvider: ProcessCameraProvider? = null
    private lateinit var locationManager: LocationManager
    private lateinit var sensorManager: SensorManager
    private val mainHandler = Handler(Looper.getMainLooper())

    private var gpsRunning = false
    private var netRunning = false
    private var cmpRunning = false
    private var magAccuracy = 3
    /** 是否已经主动申请过定位权限（用于区分「没问过」和「被永久拒绝」） */
    private var askedLoc = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        /*
         * 【不要加 FLAG_LAYOUT_NO_LIMITS】
         * 该标志会让窗口铺满整块屏幕（内容一直顶到状态栏下面），页面顶部的标题栏
         * 会被状态栏盖住。去掉它，系统按主题里的 statusBarColor 自行给状态栏留出区域。
         *
         * AR 对星需要相机画面垫在 WebView 下面：根布局用 FrameLayout，
         * 底层 TextureView（相机预览，平时 GONE），上层 WebView（背景透明）。
         * 页面正常视图的底色由 HTML body 提供（app.css 的 body background），
         * WebView 自身透明不破坏普通页面观感。
         */
        val root = FrameLayout(this).apply {
            setBackgroundColor(android.graphics.Color.parseColor("#F2F4F7"))
        }
        /*
         * 相机预览交给 CameraX 的 PreviewView：
         *  - COMPATIBLE 使用 TextureView，能垫在透明 WebView 下面；
         *  - FILL_CENTER 等比铺满并居中裁切，框架同时处理传感器/竖屏方向，
         *    不再手写旋转矩阵。
         */
        previewView = PreviewView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
            )
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
            scaleType = PreviewView.ScaleType.FILL_CENTER
            visibility = View.GONE
        }
        root.addView(previewView)
        /* 旧 TextureView 不再挂到视图树，仅保留字段供已废弃的 camera2 代码编译 */
        camView = TextureView(this)
        web = WebView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        root.addView(web)
        setContentView(root)
        /*
         * 状态栏避让（兜底）：targetSdk=34 时系统会帮我们避开状态栏，这里拿到的 inset 为 0；
         * 将来若把 targetSdk 提到 35+（Android 15 起强制 edge-to-edge），系统栏会重新压到
         * 内容上，这段监听会自动补出上下留白，不必再改代码。
         */
        ViewCompat.setOnApplyWindowInsetsListener(web) { v, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            if (v.paddingTop != bars.top || v.paddingBottom != bars.bottom ||
                v.paddingLeft != bars.left || v.paddingRight != bars.right
            ) {
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            }
            insets
        }
        setupWebView()
        locationManager = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        sensorManager = getSystemService(Context.SENSOR_SERVICE) as SensorManager
        /*
         * 不把权限申请完全交给页面 JS：原生这里先要一次。
         * 这样即使 JS 桥出问题，用户也能看到系统权限框，不至于「打开 App 毫无反应」。
         */
        if (!hasCoarse()) {
            askedLoc = true
            ActivityCompat.requestPermissions(
                this,
                arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
                REQ_LOC
            )
        }
        web.loadUrl("file:///android_asset/index.html")
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        WebView.setWebContentsDebuggingEnabled(true)
        val s: WebSettings = web.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.databaseEnabled = true
        s.allowFileAccess = true
        s.allowContentAccess = false
        s.mediaPlaybackRequiresUserGesture = true
        s.cacheMode = WebSettings.LOAD_NO_CACHE
        s.textZoom = 100
        s.loadWithOverviewMode = false
        s.useWideViewPort = true
        /* 兜底通道：万一 JS 桥不可用，页面里的 navigator.geolocation 还能用 */
        s.setGeolocationEnabled(true)
        /* WebView 必须透明，AR 模式下才透出底层相机预览；普通页面底色由 body 提供 */
        web.setBackgroundColor(android.graphics.Color.TRANSPARENT)
        web.webChromeClient = object : WebChromeClient() {
            /* 参数必须用非空类型：SDK 里这两个参数带 @NonNull 注解 */
            override fun onGeolocationPermissionsShowPrompt(
                origin: String, callback: GeolocationPermissions.Callback
            ) {
                callback.invoke(origin, hasCoarse(), false)
            }
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean = true
        }
        web.addJavascriptInterface(JsBridge(), "SatBridge")
    }

    override fun onPause() {
        super.onPause()
        stopCompass()
        /* AR 相机不能挂在后台：切走就释放，并通知页面收掉 AR 界面 */
        if (arOn) {
            stopArInternal()
            runJs("window.SatNative.onArClosed && window.SatNative.onArClosed()")
        }
    }

    override fun onDestroy() {
        stopGps(quiet = true)
        stopCompass()
        try { cameraProvider?.unbindAll() } catch (_: Exception) {}
        closeCamera()
        quitCamThread()
        /* 释放 WebView：不 destroy 会泄漏整个 WebView 及其渲染进程 */
        try {
            if (::web.isInitialized) {
                web.removeJavascriptInterface("SatBridge")
                (web.parent as? ViewGroup)?.removeView(web)
                web.destroy()
            }
        } catch (_: Exception) {}
        super.onDestroy()
    }

    /** 物理返回键：先交给页面关闭全屏层 */
    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK && ::web.isInitialized) {
            val js = "(window.SatApp && window.SatApp.onBack && window.SatApp.onBack()) ? 1 : 0"
            web.evaluateJavascript(js) { v ->
                if (v == null || v.trim('"') != "1") finish()
            }
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    /**
     * 手势返回（Android 10+ 全面屏手势）不产生 KEYCODE_BACK，只走 onBackPressed；
     * 这里同样要先交给页面关闭全屏层（罗盘页/设置页），否则会直接把 App 退掉。
     */
    override fun onBackPressed() {
        if (::web.isInitialized) {
            val js = "(window.SatApp && window.SatApp.onBack && window.SatApp.onBack()) ? 1 : 0"
            web.evaluateJavascript(js) { v ->
                if (v == null || v.trim('"') != "1") {
                    @Suppress("DEPRECATION")
                    super.onBackPressed()
                }
            }
        } else {
            @Suppress("DEPRECATION")
            super.onBackPressed()
        }
    }

    private fun runJs(js: String) {
        mainHandler.post {
            try { web.evaluateJavascript(js, null) } catch (_: Exception) {}
        }
    }

    // ===================== GPS =====================
    private val locListener = object : LocationListener {
        override fun onLocationChanged(location: Location) {
            val alt = if (location.hasAltitude()) location.altitude else 0.0
            val acc = if (location.hasAccuracy()) location.accuracy.toDouble() else -1.0
            val provider = location.provider ?: "unknown"
            firstFixAt = System.currentTimeMillis()
            android.util.Log.d(TAG, "onFix: $provider lat=${location.latitude} lon=${location.longitude} acc=$acc")
            /* cached=0：真实定位，拿到后可以停止监听省电 */
            runJs("window.SatNative.onFix(${location.latitude},${location.longitude},$alt,$acc,'$provider',0)")
            status("已定位 · ${provider}${if (acc > 0) " ±${acc.toInt()}m" else ""}", "ok")
            /* 真实定位到手，静默撤销监听省电（不覆盖上面刚设的成功状态） */
            stopGps(quiet = true)
        }

        @Deprecated("Deprecated in Java")
        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
        override fun onProviderEnabled(provider: String) {}
        override fun onProviderDisabled(provider: String) {
            status("系统定位已关闭，请开启位置服务", "err")
        }
    }

    private var firstFixAt = 0L
    private var watchStartedAt = 0L
    private val timeoutTick = object : Runnable {
        override fun run() {
            if (firstFixAt == 0L && watchStartedAt > 0) {
                val sec = (System.currentTimeMillis() - watchStartedAt) / 1000
                if (sec >= 45) {
                    status("未拿到卫星定位（${sec}s）：请在室外开阔处等待几秒；或用「行政区选择」继续", "err")
                    mainHandler.removeCallbacks(this)
                    /* 超时后收工，避免 App 挂后台还一直开着定位耗电（用户可再点「开始定位」重试） */
                    stopGps(quiet = true)
                    return
                }
                status("正在搜索卫星…（已 ${sec}s，首次定位在室内可能较慢）", "searching")
                mainHandler.postDelayed(this, 5000)
            }
        }
    }

    private fun hasFine(): Boolean =
        ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED

    private fun hasCoarse(): Boolean =
        hasFine() || ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) ==
        PackageManager.PERMISSION_GRANTED

    /**
     * true=可用定位；false=连粗略位置都没有，需要先申请权限。
     *
     * 安卓 11+ 上被拒绝两次后系统会「静默拒绝」：requestPermissions 不再弹框、
     * 也不回调，用户点「开始定位」看起来就是完全没反应。所以先判断是否已被永久拒绝，
     * 直接给出可执行的指引（点「权限设置」手动开）。
     */
    private fun requestPermissionIfNeeded(): Boolean {
        if (hasCoarse()) return true
        if (askedLoc && !ActivityCompat.shouldShowRequestPermissionRationale(
                this, Manifest.permission.ACCESS_FINE_LOCATION
            )
        ) {
            status("定位权限已被拒绝，请点下方「权限设置」手动开启（或改用「行政区选择」）", "denied")
            return false
        }
        askedLoc = true
        ActivityCompat.requestPermissions(
            this,
            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
            REQ_LOC
        )
        return false
    }

    @SuppressLint("MissingPermission")
    private fun startGps() {
        android.util.Log.d(TAG, "startGps: fine=${hasFine()} coarse=${hasCoarse()} gpsRun=$gpsRunning netRun=$netRunning")
        if (!requestPermissionIfNeeded()) {
            status("正在请求定位权限…", "idle")
            return
        }
        val gpsOn = locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)
        val netOn = locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
        if (!gpsOn && !netOn) {
            status("位置服务未开启：请打开系统「位置信息」开关", "err")
            return
        }
        /*
         * 已注册时的处理：短时间内的重复点击直接忽略；
         * 若注册很久仍无结果（例如移到室内后 provider 停摆），先撤销旧注册再重新注册，
         * 否则用户再点「开始定位」会永远没反应。
         */
        if (gpsRunning || netRunning) {
            val idleMs = if (firstFixAt > 0) System.currentTimeMillis() - firstFixAt
            else System.currentTimeMillis() - watchStartedAt
            if (idleMs < 20000) {
                /* 重复点「开始定位」也要有反馈，否则同样像按钮失效 */
                status("正在定位中…（已 ${idleMs / 1000}s，室内可能较慢）", "searching")
                return
            }
            android.util.Log.d(TAG, "startGps: 已注册但 ${idleMs / 1000}s 无结果，重新注册")
            try { locationManager.removeUpdates(locListener) } catch (_: Exception) {}
            gpsRunning = false; netRunning = false
        }

        watchStartedAt = System.currentTimeMillis()
        firstFixAt = 0L
        val fine = hasFine()
        status("正在搜索卫星…", "searching")

        /* 只有粗略位置权限时，只允许注册网络定位；无一注册成功要如实报错 */
        var registered = 0
        if (fine && gpsOn) {
            try {
                locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, locListener)
                gpsRunning = true
                registered++
            } catch (e: Exception) {
                status("GPS 注册失败：${e.message}", "err")
            }
        }
        if (netOn) {
            try {
                locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 1500L, 0f, locListener)
                netRunning = true
                registered++
            } catch (e: Exception) {
                status("网络定位注册失败：${e.message}", "err")
            }
        }
        if (registered == 0) {
            status("无法注册定位监听：请检查位置权限是否为「精确位置」", "err")
            return
        }

        /* 最后已知位置仅作为占位，不停止后续的真实定位监听 */
        try {
            val last = locationManager.getLastKnownLocation(LocationManager.GPS_PROVIDER)
                ?: locationManager.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
            if (last != null) {
                val alt = if (last.hasAltitude()) last.altitude else 0.0
                val acc = if (last.hasAccuracy()) last.accuracy.toDouble() else -1.0
                /* cached=1：缓存位置，UI 标注但继续监听真值 */
                runJs("window.SatNative.onFix(${last.latitude},${last.longitude},$alt,$acc,'cached',1)")
                status("已用缓存位置，正在等待刷新…", "idle")
            }
        } catch (_: Exception) {}

        mainHandler.removeCallbacks(timeoutTick)
        mainHandler.postDelayed(timeoutTick, 5000)
        android.util.Log.d(TAG, "startGps: registered=$registered gpsRun=$gpsRunning netRun=$netRunning")
    }

    private fun stopGps(quiet: Boolean = false) {
        val was = gpsRunning || netRunning
        if (was) {
            try { locationManager.removeUpdates(locListener) } catch (_: Exception) {}
            gpsRunning = false; netRunning = false
        }
        /*
         * 无论此前是否在监听都要撤掉超时轮询：否则用户在搜索中点「停止」后，
         * 5 秒后 timeoutTick 又会把界面刷回「正在搜索卫星…」，看起来像没停掉。
         */
        mainHandler.removeCallbacks(timeoutTick)
        if (was) watchStartedAt = 0L
        android.util.Log.d(TAG, "stopGps: was=$was quiet=$quiet")
        if (!quiet) {
            /*
             * 手动点「停止」必须总有反馈：定位成功后原生已自动收工（was=false），
             * 若这里静默返回，用户会以为按钮失效。
             */
            status(
                if (was) "已停止定位" else "当前未在定位（已获取的位置仍参与计算），点「开始定位」可重新获取",
                if (was) "idle" else "ok"
            )
        }
    }

    private fun status(text: String, code: String) {
        val diag = try { locationDiagnostics() } catch (_: Exception) { "" }
        runJs("window.SatNative.onGpsStatus(${quote(text)},${quote(code)},${quote(diag)})")
    }

    private fun quote(s: String) = "'" + s.replace("\\", "\\\\").replace("'", "\\'") + "'"

    // ===================== 罗盘 =====================
    private val gravity = FloatArray(3)
    private val geomag = FloatArray(3)
    private var haveGravity = false
    private var haveGeomag = false
    private val R = FloatArray(9)
    private val I = FloatArray(9)
    private val orient = FloatArray(3)
    private var lastEmit = 0L

    private val accelListener = object : SensorEventListener {
        override fun onSensorChanged(e: SensorEvent) {
            System.arraycopy(e.values, 0, gravity, 0, 3)
            haveGravity = true
            emitCompass()
        }
        override fun onAccuracyChanged(s: Sensor?, a: Int) {}
    }
    private val magListener = object : SensorEventListener {
        override fun onSensorChanged(e: SensorEvent) {
            System.arraycopy(e.values, 0, geomag, 0, 3)
            haveGeomag = true
            emitCompass()
        }
        override fun onAccuracyChanged(s: Sensor?, a: Int) {
            // 3=高 2=中 1=低 0=不可靠；传感器级别越小精度越差
            magAccuracy = when (a) {
                SensorManager.SENSOR_STATUS_ACCURACY_HIGH -> 3
                SensorManager.SENSOR_STATUS_ACCURACY_MEDIUM, SensorManager.SENSOR_STATUS_ACCURACY_LOW -> 2
                else -> 1
            }
        }
    }
    private val rvListener = object : SensorEventListener {
        override fun onSensorChanged(e: SensorEvent) {
            /* 必须节流：SENSOR_DELAY_GAME 下 ROTATION_VECTOR 约 50Hz，
               不节流等于每秒 50 次跨线程 evaluateJavascript，白烧 CPU */
            val now = System.currentTimeMillis()
            if (now - lastEmit < 40) return
            lastEmit = now
            SensorManager.getRotationMatrixFromVector(R, e.values)
            SensorManager.getOrientation(R, orient)
            finishCompass()
        }
        override fun onAccuracyChanged(s: Sensor?, a: Int) {
            magAccuracy = when (a) {
                SensorManager.SENSOR_STATUS_ACCURACY_HIGH -> 3
                SensorManager.SENSOR_STATUS_ACCURACY_MEDIUM, SensorManager.SENSOR_STATUS_ACCURACY_LOW -> 2
                else -> 1
            }
        }
    }

    private fun startCompass() {
        if (cmpRunning) return
        val rv = sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
        android.util.Log.d(TAG, "startCompass: rotationVector=${rv != null}")
        if (rv != null) {
            sensorManager.registerListener(rvListener, rv, SensorManager.SENSOR_DELAY_GAME)
            cmpRunning = true
        } else {
            val acc = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
            val mag = sensorManager.getDefaultSensor(Sensor.TYPE_MAGNETIC_FIELD)
            if (acc == null || mag == null) {
                runJs("window.SatNative.onGpsStatus('本设备无方向传感器，只能查看数値','err')")
                Toast.makeText(this, "本设备没有磁力传感器", Toast.LENGTH_SHORT).show()
                return
            }
            sensorManager.registerListener(accelListener, acc, SensorManager.SENSOR_DELAY_GAME)
            sensorManager.registerListener(magListener, mag, SensorManager.SENSOR_DELAY_GAME)
            cmpRunning = true
        }
        lastEmit = 0
    }

    private fun stopCompass() {
        if (!cmpRunning) return
        try { sensorManager.unregisterListener(accelListener) } catch (_: Exception) {}
        try { sensorManager.unregisterListener(magListener) } catch (_: Exception) {}
        try { sensorManager.unregisterListener(rvListener) } catch (_: Exception) {}
        cmpRunning = false
        haveGravity = false
        haveGeomag = false
    }

    private fun emitCompass() {
        if (!haveGravity || !haveGeomag) return
        val now = System.currentTimeMillis()
        if (now - lastEmit < 40) return
        lastEmit = now
        val ok = SensorManager.getRotationMatrix(R, I, gravity, geomag)
        if (!ok) return
        SensorManager.getOrientation(R, orient)
        finishCompass()
    }

    /**
     * 两套姿态口径一起报，由页面按姿势自选：
     *  - 顶边模型（魔杖）：az=orient[0]、elev=asin(R[7])，平放手机时顶边指目标 —— 罗盘页用；
     *  - 镜头模型（拍照）：设备 -Z 轴，az=atan2(-R[2],-R[5])、elev=asin(-R[8])，AR 页用。
     * ★ 为什么必须分开：拍照姿势下手机竖起，顶边的水平投影(R[1],R[4])趋近 0，
     *   atan2 进退化区，方位会在 ±180° 之间乱翻（v1.4.1 实测「抬起时方位反了」）。
     */
    private fun finishCompass() {
        var az = Math.toDegrees(orient[0].toDouble())
        az = ((az % 360) + 360) % 360
        val sinE = R[7].coerceIn(-1f, 1f)
        val elev = Math.toDegrees(Math.asin(sinE.toDouble()))
        /* 镜头轴 = 设备 -Z：R 的第 3 列(R[2],R[5],R[8])是设备 +Z 在世界坐标(east,north,up)的分量 */
        var camAz = Math.toDegrees(Math.atan2((-R[2]).toDouble(), (-R[5]).toDouble()))
        camAz = ((camAz % 360) + 360) % 360
        val camEl = Math.toDegrees(Math.asin((-R[8]).coerceIn(-1f, 1f).toDouble()))
        runJs("window.SatNative.onCompass($az,$elev,$magAccuracy,$camAz,$camEl)")
    }

    // ===================== AR 相机 =====================
    /*
     * 只做预览，不拍照片不录像。相机逻辑全部走 camera2（不引 CameraX 依赖）：
     *  - camView（TextureView）在 WebView 下面，AR 模式时设为 VISIBLE；
     *  - 竖屏持机，预览流是横向的，用矩阵旋转 90° + 等比放大铺满；
     *  - 把「显示视场角」(fovX/fovY，按竖屏显示口径) 报给页面，JS 用它把
     *    方位/仰角偏差换算成屏幕坐标画卫星标记。
     */
    private var arOn = false
    private var camDevice: CameraDevice? = null
    private var camSession: CameraCaptureSession? = null
    private var camThread: HandlerThread? = null
    private var camHandler: Handler? = null
    private var previewSize: Size? = null
    /** 所选后置相机的传感器安装角，预览旋转量以此为准 */
    private var previewSensorOrientation: Int = 90
    private var pendingFov: Pair<Double, Double>? = null

    private fun ensureCamThread() {
        if (camThread == null) {
            camThread = HandlerThread("SatFinder-Camera").also { it.start() }
            camHandler = Handler(camThread!!.looper)
        }
    }

    private fun quitCamThread() {
        try { camThread?.quitSafely() } catch (_: Exception) {}
        camThread = null
        camHandler = null
    }

    private var cameraXPreview: Preview? = null

    private fun startArInternal() {
        if (ActivityCompat.checkSelfPermission(this, Manifest.permission.CAMERA) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.CAMERA), REQ_CAM)
            runJs("window.SatNative.onArError && window.SatNative.onArError('perm')")
            return
        }
        arOn = true
        previewView.visibility = View.VISIBLE
        /* 等 PreviewView 完成布局拿到真实宽高后再选流并绑定 */
        previewView.post { if (arOn) bindCameraX() }
    }

    private fun bindCameraX() {
        val vw = previewView.width
        val vh = previewView.height
        val picked = chooseCamera(vw, vh)
        if (picked == null) {
            runJs("window.SatNative.onArError && window.SatNative.onArError('nocamera')")
            return
        }
        val target = picked.second
        val fov = picked.third
        val future = ProcessCameraProvider.getInstance(this)
        future.addListener({
            try {
                val provider = future.get()
                cameraProvider = provider
                val preview = Preview.Builder()
                    .setTargetResolution(target)
                    .build()
                preview.setSurfaceProvider(previewView.surfaceProvider)
                provider.unbindAll()
                provider.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, preview)
                cameraXPreview = preview
                android.util.Log.i(TAG,
                    "AR CameraX bound target=${target.width}x${target.height} " +
                    "view=${vw}x$vh fov=${fov.first}/${fov.second}")
                if (arOn) {
                    runJs("window.SatNative.onArReady && window.SatNative.onArReady(${fov.first},${fov.second})")
                }
            } catch (e: Exception) {
                android.util.Log.e(TAG, "AR CameraX bind failed: $e")
                runJs("window.SatNative.onArError && window.SatNative.onArError('session')")
            }
        }, ContextCompat.getMainExecutor(this))
    }

    private fun stopArInternal() {
        arOn = false
        previewView.visibility = View.GONE
        try { cameraProvider?.unbindAll() } catch (_: Exception) {}
        cameraXPreview = null
    }

    private fun closeCamera() {
        try { camSession?.close() } catch (_: Exception) {}
        try { camDevice?.close() } catch (_: Exception) {}
        camSession = null
        camDevice = null
    }

    /**
     * 竖屏全屏预览的变换矩阵。
     *
     * TextureView 默认把 buffer 以 fitXY 方式铺满 view：横向 16:9 的预览流被非等比
     * 拉伸到手机竖屏，这一步就已经产生形变。只在这个结果上旋转/放大，形变会一直保留。
     * 正确顺序（右到左作用于 buffer）：
     *   1) 反向抵消 fitXY：postScale(bw/vw, bh/vh)
     *   2) 按传感器安装角旋转：postRotate(rot)
     *   3) 等比 cover 放大：postScale(s, s)，s = max(vw/bh, vh/bw)
     * 最终整个平面只含一个统一缩放因子，任意正方形在屏幕上仍是正方形。
     */
    private fun configureTransform() {
        if (camView.width == 0 || camView.height == 0) return
        val size = previewSize ?: return
        val vw = camView.width.toFloat()
        val vh = camView.height.toFloat()
        val bw = size.width.toFloat()
        val bh = size.height.toFloat()
        val cx = vw / 2f
        val cy = vh / 2f
        /* 竖屏下后置相机按传感器安装角顺时针旋转即可正立；
           本机 PKR110 sensorOrientation=90，截图实测需要 +90（-90 会倒转 180）。
           负值表示逆时针，Matrix 正角为视觉顺时针。 */
        val rot = previewRot()
        val quarter = (rot == 90f || rot == -90f || rot == 270f || rot == -270f)
        val cover = if (quarter) max(vw / bh, vh / bw) else max(vw / bw, vh / bh)
        val m = Matrix()
        m.postScale(bw / vw, bh / vh, cx, cy)   // ★ 还原 TextureView 的 fitXY 拉伸
        if (rot != 0f) m.postRotate(rot, cx, cy)
        m.postScale(cover, cover, cx, cy)       // ★ 单一等比系数铺满
        camView.setTransform(m)
        android.util.Log.d(TAG,
            "AR transform view=${vw}x$vh buf=${bw}x$bh rot=$rot cover=$cover " +
            "pre=${bw / vw}x${bh / vh}")
    }

    /**
     * 预览旋转角（度）。默认直接取所选相机的 SENSOR_ORIENTATION；
     * getExternalFilesDir/sf_preview_rot.txt 可写入数字覆盖，便于真机免重编译试角度。
     */
    private fun previewRot(): Float {
        val auto = previewSensorOrientation.toFloat()
        return try {
            val f = java.io.File(getExternalFilesDir(null), "sf_preview_rot.txt")
            if (f.exists()) {
                val v = f.readText().trim().toFloatOrNull()
                if (v != null && v >= -180f && v <= 180f) v else auto
            } else auto
        } catch (_: Exception) { auto }
    }

    /** 选一个后置摄像头，返回 camId / 预览尺寸 / 竖屏显示视场角(fovX, fovY) */
    private fun chooseCamera(viewW: Int, viewH: Int): Triple<String, Size, Pair<Double, Double>>? {
        val cm = getSystemService(Context.CAMERA_SERVICE) as CameraManager
        var bestId: String? = null
        var bestSize: Size? = null
        var bestScore = Double.MAX_VALUE
        for (id in cm.cameraIdList) {
            val ch = try { cm.getCameraCharacteristics(id) } catch (_: Exception) { continue }
            if (ch.get(CameraCharacteristics.LENS_FACING) != CameraCharacteristics.LENS_FACING_BACK) continue
            val map = ch.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP) ?: continue
            val sizes = map.getOutputSizes(SurfaceTexture::class.java) ?: continue
            for (sz in sizes) {
                /* 预览流宽>高。竖屏下只接受常见横向像幅 16:9 / 4:3，
                   方形或超宽流会造成严重裁切（曾误选 1086×1134 近方形流）。 */
                val aspect = sz.height.toDouble() / sz.width
                val area = sz.width.toDouble() * sz.height
                if (area > 1920.0 * 1200.0) continue
                val a169 = Math.abs(aspect - 9.0 / 16.0)
                val a43 = Math.abs(aspect - 3.0 / 4.0)
                val aspectPenalty = Math.min(a169, a43)
                if (aspectPenalty > 0.06) continue
                val score = aspectPenalty * 10000 + Math.abs(area - 1920.0 * 1080.0) / 10000.0
                if (score < bestScore) { bestScore = score; bestId = id; bestSize = sz }
            }
            if (bestId != null && bestSize != null) {
                val arr = ch.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE)
                val focals = ch.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS)
                if (arr != null && focals != null && focals.isNotEmpty()) {
                    val f = focals[0]
                    /* 预览流只取传感器的居中裁切区：按流宽高比推裁切尺寸，视场角按裁切算更准 */
                    val sensorAspect = arr.width().toDouble() / arr.height()
                    val streamAspect = bestSize.width.toDouble() / bestSize.height
                    val cropW: Double
                    val cropH: Double
                    if (streamAspect > sensorAspect) {
                        cropH = arr.height().toDouble()
                        cropW = cropH * streamAspect
                    } else {
                        cropW = arr.width().toDouble()
                        cropH = cropW / streamAspect
                    }
                    /* 显示裁切补偿：竖屏 cover 后屏幕只显示内容矩形的一部分，
                       有效视场角按可见比例（tan 域线性）折算，否则 JS 画标记会偏 */
                    val pw = bestSize.width.toDouble()
                    val ph2 = bestSize.height.toDouble()
                    val vw2 = if (viewW > 0) viewW.toDouble() else 1080.0
                    val vh2 = if (viewH > 0) viewH.toDouble() else 2280.0
                    val w2 = maxOf(vw2, vh2 * ph2 / pw)
                    val h2 = maxOf(vh2, vw2 * pw / ph2)
                    val fovX = Math.toDegrees(2 * Math.atan(cropH / 2 / f * vw2 / w2))
                    val fovY = Math.toDegrees(2 * Math.atan(cropW / 2 / f * vh2 / h2))
                    android.util.Log.d(TAG, "AR fov: crop=${cropW}x${
                        cropH} f=$f view=${vw2}x$vh2 cover=${w2}x$h2 -> fovX=$fovX fovY=$fovY")
                    previewSensorOrientation =
                        ch.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
                    return Triple(bestId, bestSize, Pair(fovX, fovY))
                }
            }
        }
        return null
    }

    private val camStateCallback = object : CameraDevice.StateCallback() {
        override fun onOpened(device: CameraDevice) {
            camDevice = device
            createSession()
        }
        override fun onDisconnected(device: CameraDevice) {
            try { device.close() } catch (_: Exception) {}
            if (camDevice === device) camDevice = null
        }
        override fun onError(device: CameraDevice, error: Int) {
            try { device.close() } catch (_: Exception) {}
            if (camDevice === device) camDevice = null
            if (arOn) {
                runJs("window.SatNative.onArError && window.SatNative.onArError('device')")
            }
        }
    }

    private fun createSession() {
        val device = camDevice ?: return
        val st: SurfaceTexture = camView.surfaceTexture ?: return
        val size = previewSize ?: return
        st.setDefaultBufferSize(size.width, size.height)
        try {
            device.createCaptureSession(listOf(android.view.Surface(st)),
                object : CameraCaptureSession.StateCallback() {
                    override fun onConfigured(session: CameraCaptureSession) {
                        if (camDevice !== device) { try { session.close() } catch (_: Exception) {}; return }
                        camSession = session
                        val req = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW)
                        req.addTarget(android.view.Surface(st))
                        req.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO)
                        val fov = pendingFov ?: Pair(62.0, 45.0)
                        try {
                            session.setRepeatingRequest(req.build(), null, camHandler)
                            android.util.Log.d(TAG, "AR: preview running size=$size fov=${fov.first}/${fov.second}")
                            runJs("window.SatNative.onArReady && window.SatNative.onArReady(${fov.first},${fov.second})")
                        } catch (e: Exception) {
                            android.util.Log.w(TAG, "AR: setRepeatingRequest failed: $e")
                            runJs("window.SatNative.onArError && window.SatNative.onArError('session')")
                        }
                    }
                    override fun onConfigureFailed(session: CameraCaptureSession) {
                        runJs("window.SatNative.onArError && window.SatNative.onArError('session')")
                    }
                }, camHandler)
        } catch (_: Exception) {
            runJs("window.SatNative.onArError && window.SatNative.onArError('session')")
        }
    }

    private fun openCameraAndPreview() {
        val vw = camView.width
        val vh = camView.height
        val picked = chooseCamera(vw, vh)
        if (picked == null) {
            runJs("window.SatNative.onArError && window.SatNative.onArError('nocamera')")
            return
        }
        previewSize = picked.second
        pendingFov = picked.third
        android.util.Log.d(TAG, "AR: openCamera id=${picked.first} size=${picked.second} " +
            "view=${vw}x$vh fov=${picked.third.first}/${picked.third.second}")
        ensureCamThread()
        mainHandler.post { configureTransform() }
        try {
            val cm = getSystemService(Context.CAMERA_SERVICE) as CameraManager
            cm.openCamera(picked.first, camStateCallback, camHandler)
        } catch (_: Exception) {
            runJs("window.SatNative.onArError && window.SatNative.onArError('device')")
        }
    }

    private val camTextureListener = object : TextureView.SurfaceTextureListener {
        override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) {
            if (arOn) camHandler?.post { openCameraAndPreview() }
        }
        override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) {
            mainHandler.post { configureTransform() }
        }
        override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean = true
        override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
    }

    // ===================== 检查更新 =====================
    /**
     * 读取本仓库最新 Release（仓库已公开，匿名 API 可访问），
     * 与 BuildConfig.VERSION_NAME 比较后回调页面。
     */
    private fun checkUpdate() {
        thread {
            val out = JSONObject()
            out.put("current", BuildConfig.VERSION_NAME)
            try {
                val conn = URL("https://api.github.com/repos/$UPDATE_REPO/releases/latest")
                    .openConnection() as HttpURLConnection
                conn.connectTimeout = 10000
                conn.readTimeout = 15000
                conn.instanceFollowRedirects = true
                conn.setRequestProperty("Accept", "application/vnd.github+json")
                conn.setRequestProperty("User-Agent", "SatFinder-Android")
                val code = conn.responseCode
                val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
                    ?.bufferedReader()?.use { it.readText() } ?: ""
                conn.disconnect()
                if (code !in 200..299) {
                    out.put("status", "error")
                    out.put("message", "GitHub API HTTP $code")
                } else {
                    val rel = JSONObject(text)
                    val latest = rel.optString("tag_name").removePrefix("v")
                    val page = rel.optString("html_url")
                    var apk = ""
                    val assets = rel.optJSONArray("assets")
                    if (assets != null) {
                        for (i in 0 until assets.length()) {
                            val a = assets.optJSONObject(i) ?: continue
                            if (a.optString("name").endsWith(".apk")) {
                                apk = a.optString("browser_download_url")
                                break
                            }
                        }
                    }
                    out.put("latest", latest)
                    out.put("page", page)
                    out.put("apk", apk)
                    out.put("notes", rel.optString("body"))
                    out.put("status", if (versionGreater(latest, BuildConfig.VERSION_NAME)) "update" else "latest")
                }
            } catch (e: Exception) {
                out.put("status", "error")
                out.put("message", e.message ?: e.javaClass.simpleName)
            }
            runJs("window.SatNative.onUpdateResult && window.SatNative.onUpdateResult(${JSONObject.quote(out.toString())})")
        }
    }

    private fun versionGreater(a: String, b: String): Boolean {
        fun parts(v: String) = v.trim().removePrefix("v").split(".")
            .map { it.takeWhile { c -> c.isDigit() }.toIntOrNull() ?: 0 }
        val pa = parts(a)
        val pb = parts(b)
        for (i in 0 until max(pa.size, pb.size)) {
            val x = pa.getOrElse(i) { 0 }
            val y = pb.getOrElse(i) { 0 }
            if (x != y) return x > y
        }
        return false
    }

    private fun openUpdatePage(url: String) {
        try {
            val u = Uri.parse(url)
            if (u.scheme != "https" || (u.host != "github.com" && u.host != "www.github.com")) return
            startActivity(Intent(Intent.ACTION_VIEW, u))
        } catch (_: Exception) {}
    }

    // ===================== JS Bridge =====================
    private inner class JsBridge {
        /*
         * 【必须写 this@MainActivity. 前缀】
         * JsBridge 是内部类，若裸写 startGps()，Kotlin 会优先解析到 JsBridge 自己的同名方法，
         * 于是 mainHandler.post { startGps() } 变成「无限自我投递」：
         * 外层真正的定位逻辑永远不执行，主线程还被刷满消息（实测 CPU 107%）。
         * 现象就是「点了定位没反应、传感器没数据、结果页只有一根指针」。
         * tools/preflight.py 已加入该模式的静态检查。
         */
        @JavascriptInterface fun startGps() { mainHandler.post { this@MainActivity.startGps() } }
        @JavascriptInterface fun stopGps() { mainHandler.post { this@MainActivity.stopGps() } }
        @JavascriptInterface fun startCompass() { mainHandler.post { this@MainActivity.startCompass() } }
        @JavascriptInterface fun stopCompass() { mainHandler.post { this@MainActivity.stopCompass() } }
        @JavascriptInterface fun startAr() { mainHandler.post { this@MainActivity.startArInternal() } }
        @JavascriptInterface fun stopAr() { mainHandler.post { this@MainActivity.stopArInternal() } }

        @JavascriptInterface fun checkUpdate() { this@MainActivity.checkUpdate() }
        @JavascriptInterface fun openUpdatePage(url: String) { mainHandler.post { this@MainActivity.openUpdatePage(url) } }

        @JavascriptInterface fun keepScreenOn(on: Boolean) {
            mainHandler.post {
                if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }

        @JavascriptInterface fun vibrate(ms: Int) { buzz(ms.toLong()) }

        @JavascriptInterface fun beep(freq: Int, durationMs: Int) {
            thread {
                val tg = ToneGenerator(AudioManager.STREAM_MUSIC, 80)
                tg.startTone(ToneGenerator.TONE_DTMF_0, Math.min(durationMs, 600))
                Thread.sleep(Math.min(durationMs, 600).toLong())
                tg.release()
            }
        }

        @JavascriptInterface fun toast(msg: String) {
            mainHandler.post { Toast.makeText(this@MainActivity, msg, Toast.LENGTH_SHORT).show() }
        }

        /** 需与 app/build.gradle 的 versionName 一致（tools/preflight.py 会校验）；设置页会读取显示 */
        @JavascriptInterface fun version(): String = "1.7"

        /** 页面诊断日志 -> logcat（tag: SatFinder-JS） */
        @JavascriptInterface fun log(msg: String) {
            android.util.Log.d("SatFinder-JS", msg ?: "")
        }

        /** 打开系统「位置信息」设置页 */
        @JavascriptInterface fun openLocationSettings() {
            try {
                startActivity(android.content.Intent(android.provider.Settings.ACTION_LOCATION_SOURCE_SETTINGS))
            } catch (_: Exception) {}
        }

        /** 打开本应用详情页（用于手动授予定位权限） */
        @JavascriptInterface fun openAppSettings() {
            try {
                val i = android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                i.data = android.net.Uri.parse("package:$packageName")
                startActivity(i)
            } catch (_: Exception) {}
        }

        /** 定位自检：权限 + 各 Provider 开关状态，用于现场排查 */
        @JavascriptInterface fun locationDiagnostics(): String = this@MainActivity.locationDiagnostics()
    }

    /** 定位自检文本（同时被 status() 与 JS 桥复用） */
    private fun locationDiagnostics(): String {
        return try {
            val fine = hasFine()
            val coarse = hasCoarse()
            val gpsOn = locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)
            val netOn = locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
            "权限:${if (fine) "精确" else if (coarse) "粗略" else "未授予"}" +
                " 系统定位:${if (gpsOn || netOn) "开" else "关"}" +
                " GPS:${if (gpsOn) "开" else "关"}" +
                " 网络:${if (netOn) "开" else "关"}" +
                " 监听:${if (gpsRunning || netRunning) "已注册" else "未注册"}" +
                " SDK:${Build.VERSION.SDK_INT}"
        } catch (e: Exception) { "诊断失败:${e.message}" }
    }

    private fun buzz(ms: Long) {
        try {
            val v: Vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                v.vibrate(ms)
            }
        } catch (_: Exception) {}
    }

    override fun onRequestPermissionsResult(
        requestCode: Int, permissions: Array<out String>, grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_LOC) {
            if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                startGps()
            } else {
                status("定位权限被拒绝，可用「行政区选择」", "denied")
            }
        }
        if (requestCode == REQ_CAM) {
            if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                if (arOn) startArInternal()
            } else {
                runJs("window.SatNative.onArError && window.SatNative.onArError('denied')")
            }
        }
    }

    companion object {
        private const val REQ_LOC = 1001
        private const val REQ_CAM = 1002
        private const val TAG = "SatFinder-Native"
        private const val UPDATE_REPO = "hahaher123/SatFinder"
    }
}
