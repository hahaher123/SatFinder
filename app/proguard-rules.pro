# 保留 WebView 的 JS 桥接接口
-keepclassmembers class com.kaka.satfinder.MainActivity$JsBridge {
    public *;
}
-keepattributes JavascriptInterface
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
