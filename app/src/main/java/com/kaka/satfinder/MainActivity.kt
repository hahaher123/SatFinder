package com.kaka.satfinder

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.KeyEvent
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import kotlin.concurrent.thread

/**
 * 卫星对星助手 —— WebView 外壳。
 * UI 与算法全部在 assets/index.html 内，原生侧只提供硬件能力：
 *   - GPS 定位   startGps/stopGps          -> SatNative.onFix()
 *   - 电子罗盘   startCompass/stopCompass  -> SatNative.onCompass()
 *   - 蜂鸣/震动/屏幕常亮/Toast
 */
class MainActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private lateinit var locationManager: LocationManager
    private lateinit var sensorManager: SensorManager
    private val mainHandler = Handler(Looper.getMainLooper())

    private var gpsRunning = false
    private var netRunning = false
    private var cmpRunning = false
    private var magAccuracy = 3

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS)
        web = WebView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        setContentView(web)
        setupWebView()
        locationManager = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        sensorManager = getSystemService(Context.SENSOR_SERVICE) as SensorManager
        web.loadUrl("file:///android_asset/index.html")
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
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
        web.setBackgroundColor(android.graphics.Color.parseColor("#F2F4F7"))
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean = true
        }
        web.addJavascriptInterface(JsBridge(), "SatBridge")
    }

    override fun onPause() {
        super.onPause()
        stopCompass()
    }

    override fun onDestroy() {
        stopGps()
        stopCompass()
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

    private fun runJs(js: String) {
        mainHandler.post {
            try { web.evaluateJavascript(js, null) } catch (_: Exception) {}
        }
    }

    // ===================== GPS =====================
    private val locListener = object : LocationListener {
        override fun onLocationChanged(location: Location) {
            val hasAlt = location.hasAltitude()
            val alt = if (hasAlt) location.altitude else 0.0
            val acc = if (location.hasAccuracy()) location.accuracy.toDouble() else -1.0
            val provider = location.provider ?: "unknown"
            runJs("window.SatNative.onFix(${location.latitude},${location.longitude},$alt,$acc,'$provider')")
            status("已定位 · ${provider}${if (acc > 0) " ±${acc.toInt()}m" else ""}", "ok")
        }

        @Deprecated("Deprecated in Java")
        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
        override fun onProviderEnabled(provider: String) {}
        override fun onProviderDisabled(provider: String) {
            status("系统定位已关闭，请开启 GPS", "err")
        }
    }

    private fun hasLocPermission(): Boolean =
        ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED

    private fun startGps() {
        if (!hasLocPermission()) {
            ActivityCompat.requestPermissions(
                this,
                arrayOf(
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION
                ),
                REQ_LOC
            )
            return
        }
        if (!locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER) &&
            !locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
        ) {
            status("系统定位未开启，请在设置中打开", "err")
            return
        }
        if (gpsRunning) return
        status("正在搜索卫星…", "searching")
        val minTime = 1500L
        val minDist = 0f
        try {
            if (locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                @SuppressLint("MissingPermission")
                locationManager.requestLocationUpdates(
                    LocationManager.GPS_PROVIDER, minTime, minDist, locListener
                )
                gpsRunning = true
            }
        } catch (_: Exception) {}
        try {
            if (locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                @SuppressLint("MissingPermission")
                locationManager.requestLocationUpdates(
                    LocationManager.NETWORK_PROVIDER, minTime, minDist, locListener
                )
                netRunning = true
            }
        } catch (_: Exception) {}
        // 先用最后已知位置兜底，避免长时间空白
        try {
            val last = locationManager.getLastKnownLocation(LocationManager.GPS_PROVIDER)
                ?: locationManager.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
            if (last != null) {
                val alt = if (last.hasAltitude()) last.altitude else 0.0
                val acc = if (last.hasAccuracy()) last.accuracy.toDouble() else -1.0
                runJs("window.SatNative.onFix(${last.latitude},${last.longitude},$alt,$acc,'last')")
                status("已定位 · 缓存位置", "ok")
            }
        } catch (_: Exception) {}
    }

    private fun stopGps() {
        if (gpsRunning || netRunning) {
            try { locationManager.removeUpdates(locListener) } catch (_: Exception) {}
            gpsRunning = false; netRunning = false
            status("定位已停止", "idle")
        }
    }

    private fun status(text: String, code: String) {
        runJs("window.SatNative.onGpsStatus(${quote(text)},${quote(code)})")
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

    /** orient[0] 为相对磁北的方位角；R[7] 为设备顶边(世界Y轴)的天顶分量 -> 仰角 */
    private fun finishCompass() {
        var az = Math.toDegrees(orient[0].toDouble())
        az = ((az % 360) + 360) % 360
        val sinE = R[7].coerceIn(-1f, 1f)
        val elev = Math.toDegrees(Math.asin(sinE.toDouble()))
        runJs("window.SatNative.onCompass($az,$elev,$magAccuracy)")
    }

    // ===================== JS Bridge =====================
    private inner class JsBridge {
        @JavascriptInterface fun startGps() { mainHandler.post { startGps() } }
        @JavascriptInterface fun stopGps() { mainHandler.post { stopGps() } }
        @JavascriptInterface fun startCompass() { mainHandler.post { startCompass() } }
        @JavascriptInterface fun stopCompass() { mainHandler.post { stopCompass() } }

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

        @JavascriptInterface fun version(): String = "1.0"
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
    }

    companion object { private const val REQ_LOC = 1001 }
}
