# Keep WebView JS bridge methods intact
-keepclassmembers class com.galaxyfleet.app.MainActivity$NativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}
