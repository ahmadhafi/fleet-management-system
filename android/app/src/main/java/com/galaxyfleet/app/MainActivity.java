package com.galaxyfleet.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.IOException;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

public class MainActivity extends AppCompatActivity {
    private static final int REQ_RUNTIME_PERMS = 2001;
    private static final int REQ_BG_LOCATION = 2002;

    private WebView webView;
    private LinearLayout offlineOverlay;
    private TextView offlineDescView;
    private boolean pageLoadFailed = false;

    private ValueCallback<Uri[]> pendingFileCallback;
    private Uri pendingCameraPhotoUri;
    private boolean fsiDialogShown = false;

    private final ActivityResultLauncher<Intent> fileChooserLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                if (pendingFileCallback == null) return;
                Uri[] results = null;
                try {
                    if (result.getResultCode() == RESULT_OK) {
                        Intent data = result.getData();
                        if (data != null && (data.getData() != null || data.getClipData() != null)) {
                            if (data.getClipData() != null) {
                                int count = data.getClipData().getItemCount();
                                results = new Uri[count];
                                for (int i = 0; i < count; i++) {
                                    results[i] = data.getClipData().getItemAt(i).getUri();
                                }
                            } else {
                                results = new Uri[]{data.getData()};
                            }
                        } else if (pendingCameraPhotoUri != null) {
                            results = new Uri[]{pendingCameraPhotoUri};
                        }
                    }
                } finally {
                    pendingFileCallback.onReceiveValue(results);
                    pendingFileCallback = null;
                    pendingCameraPhotoUri = null;
                }
            }
    );

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        NotificationHelper.ensureChannels(this);
        AlarmSoundPlayer.stopAlarm(this);

        buildLayout();
        configureWebView();
        registerBackNavigation();
        requestInitialPermissions();

        String savedToken = Prefs.getAuthToken(this);
        if (!savedToken.isEmpty()) {
            startOrSyncService();
        }

        loadMainPage();
        AppUpdater.checkAndPromptAppUpdate(this, false);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        AlarmSoundPlayer.stopAlarm(this);
        if (intent != null && intent.getBooleanExtra("from_alert", false) && webView != null) {
            webView.evaluateJavascript("window.dispatchEvent(new Event('focus'));", null);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        AlarmSoundPlayer.stopAlarm(this);
        CookieManager.getInstance().flush();
    }

    private void buildLayout() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#060D37"));

        webView = new WebView(this);
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        offlineOverlay = new LinearLayout(this);
        offlineOverlay.setOrientation(LinearLayout.VERTICAL);
        offlineOverlay.setGravity(Gravity.CENTER);
        offlineOverlay.setBackgroundColor(Color.parseColor("#060D37"));
        int pad = dp(24);
        offlineOverlay.setPadding(pad, pad, pad, pad);
        offlineOverlay.setVisibility(View.GONE);

        TextView title = new TextView(this);
        title.setText("GalaxyFleet Sedang Menghubungkan...");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setGravity(Gravity.CENTER);
        offlineOverlay.addView(title);

        offlineDescView = new TextView(this);
        offlineDescView.setText("Tidak dapat terhubung ke " + Prefs.getServerUrl(this) + ". Periksa koneksi internet Anda.");
        offlineDescView.setTextColor(Color.parseColor("#CBD5E1"));
        offlineDescView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        offlineDescView.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams descLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        descLp.topMargin = dp(10);
        descLp.bottomMargin = dp(22);
        offlineOverlay.addView(offlineDescView, descLp);

        Button retryBtn = new Button(this);
        retryBtn.setText("COBA LAGI");
        retryBtn.setTextColor(Color.WHITE);
        retryBtn.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable retryBg = new GradientDrawable();
        retryBg.setColor(Color.parseColor("#0072DE"));
        retryBg.setCornerRadius(dp(12));
        retryBtn.setBackground(retryBg);
        retryBtn.setPadding(dp(20), dp(12), dp(20), dp(12));
        retryBtn.setOnClickListener(v -> loadMainPage());
        offlineOverlay.addView(retryBtn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        Button urlBtn = new Button(this);
        urlBtn.setText("Ubah Alamat Server");
        urlBtn.setTextColor(Color.parseColor("#93C5FD"));
        urlBtn.setBackgroundColor(Color.TRANSPARENT);
        urlBtn.setOnClickListener(v -> showServerUrlDialog());
        LinearLayout.LayoutParams urlLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        urlLp.topMargin = dp(12);
        offlineOverlay.addView(urlBtn, urlLp);

        root.addView(offlineOverlay, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        setContentView(root);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setGeolocationEnabled(true);
        ws.setAllowFileAccess(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setCacheMode(WebSettings.LOAD_DEFAULT);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        ws.setUserAgentString(ws.getUserAgentString() + " GalaxyFleetAndroidAPK/1.0");

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new NativeBridge(), "GalaxyFleetNative");

        webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            try {
                DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                req.setMimeType(mimetype);
                String cookies = CookieManager.getInstance().getCookie(url);
                if (cookies != null) req.addRequestHeader("Cookie", cookies);
                req.addRequestHeader("User-Agent", userAgent);
                String fileName = URLUtil.guessFileName(url, contentDisposition, mimetype);
                req.setTitle(fileName);
                req.setDescription("Mengunduh file dari GalaxyFleet");
                req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);
                DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                if (dm != null) {
                    dm.enqueue(req);
                    Toast.makeText(this, "Mengunduh " + fileName + "...", Toast.LENGTH_SHORT).show();
                }
            } catch (Throwable ignored) {}
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                pageLoadFailed = false;
                super.onPageStarted(view, url, favicon);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (!pageLoadFailed) {
                    offlineOverlay.setVisibility(View.GONE);
                }
                injectNativeTokenWatcher(view);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request != null && request.isForMainFrame()) {
                    pageLoadFailed = true;
                    offlineDescView.setText("Koneksi terputus ke " + Prefs.getServerUrl(MainActivity.this) + ". Ketuk Coba Lagi.");
                    offlineOverlay.setVisibility(View.VISIBLE);
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (request == null || request.getUrl() == null) return false;
                Uri uri = request.getUrl();
                String urlStr = uri.toString();
                String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.ROOT) : "";
                String serverHost = Uri.parse(Prefs.getServerUrl(MainActivity.this)).getHost();
                boolean isAppHost = host.equalsIgnoreCase(serverHost) || host.endsWith(".galaxyfleet.web.id") || host.equals("galaxyfleet.web.id");

                if (!isAppHost || urlStr.contains("wa.me/") || urlStr.contains("maps.google.") || urlStr.contains("google.com/maps")
                        || urlStr.contains("waze.com") || urlStr.contains("amap.com") || urlStr.contains("here.com")
                        || urlStr.startsWith("tel:") || urlStr.startsWith("whatsapp:") || urlStr.startsWith("geo:")) {
                    try {
                        Intent external = new Intent(Intent.ACTION_VIEW, uri);
                        external.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(external);
                        return true;
                    } catch (Throwable ignored) {
                        return false;
                    }
                }
                return false;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                callback.invoke(origin, true, false);
            }

            @Override
            public boolean onShowFileChooser(WebView wv, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
                if (pendingFileCallback != null) {
                    pendingFileCallback.onReceiveValue(null);
                    pendingFileCallback = null;
                }
                pendingFileCallback = filePathCallback;

                Intent takePictureIntent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                if (takePictureIntent.resolveActivity(getPackageManager()) != null) {
                    try {
                        File photoFile = createTempImageFile();
                        pendingCameraPhotoUri = FileProvider.getUriForFile(
                                MainActivity.this,
                                getPackageName() + ".fileprovider",
                                photoFile
                        );
                        takePictureIntent.putExtra(MediaStore.EXTRA_OUTPUT, pendingCameraPhotoUri);
                        takePictureIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    } catch (IOException ex) {
                        pendingCameraPhotoUri = null;
                        takePictureIntent = null;
                    }
                } else {
                    takePictureIntent = null;
                }

                Intent contentIntent = new Intent(Intent.ACTION_GET_CONTENT);
                contentIntent.addCategory(Intent.CATEGORY_OPENABLE);
                contentIntent.setType("*/*");
                String[] acceptTypes = fileChooserParams != null ? fileChooserParams.getAcceptTypes() : null;
                if (acceptTypes != null && acceptTypes.length > 0 && !acceptTypes[0].isEmpty()) {
                    contentIntent.setType("image/*");
                    contentIntent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/*", "application/pdf"});
                }

                Intent chooser = Intent.createChooser(contentIntent, "Pilih Kamera atau File");
                if (takePictureIntent != null) {
                    chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{takePictureIntent});
                }

                try {
                    fileChooserLauncher.launch(chooser);
                    return true;
                } catch (Throwable t) {
                    if (pendingFileCallback != null) {
                        pendingFileCallback.onReceiveValue(null);
                        pendingFileCallback = null;
                    }
                    pendingCameraPhotoUri = null;
                    return false;
                }
            }
        });
    }

    private File createTempImageFile() throws IOException {
        String timeStamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
        return File.createTempFile("GF_CAM_" + timeStamp + "_", ".jpg", getCacheDir());
    }

    private void loadMainPage() {
        pageLoadFailed = false;
        offlineOverlay.setVisibility(View.GONE);
        webView.loadUrl(Prefs.getServerUrl(this));
    }

    private void registerBackNavigation() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                } else {
                    moveTaskToBack(true);
                }
            }
        });
    }

    private void injectNativeTokenWatcher(WebView view) {
        String js = "(function(){"
                + "if(window.__gfNativeWatcherInstalled) return;"
                + "window.__gfNativeWatcherInstalled = true;"
                + "function pushTok(){"
                + "  try{"
                + "    var tok = localStorage.getItem('fms_auth_token') || '';"
                + "    if(tok){ window.GalaxyFleetNative.syncTokenAuto(tok); }"
                + "    else{ window.GalaxyFleetNative.clearSession(); }"
                + "  }catch(e){}"
                + "}"
                + "var origSet = localStorage.setItem;"
                + "localStorage.setItem = function(k,v){ origSet.apply(this, arguments); if(k==='fms_auth_token') pushTok(); };"
                + "var origRem = localStorage.removeItem;"
                + "localStorage.removeItem = function(k){ origRem.apply(this, arguments); if(k==='fms_auth_token') pushTok(); };"
                + "pushTok();"
                + "setInterval(pushTok, 3000);"
                + "})();";
        view.evaluateJavascript(js, null);
    }

    private void requestInitialPermissions() {
        List<String> needed = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.POST_NOTIFICATIONS);
            }
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.ACCESS_FINE_LOCATION);
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.CAMERA);
        }
        if (!needed.isEmpty()) {
            ActivityCompat.requestPermissions(this, needed.toArray(new String[0]), REQ_RUNTIME_PERMS);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_RUNTIME_PERMS || requestCode == REQ_BG_LOCATION) {
            if (!Prefs.getAuthToken(this).isEmpty()) {
                startOrSyncService();
                maybePromptDriverBackgroundRequirements();
            }
        }
    }

    private void maybePromptDriverBackgroundRequirements() {
        String role = Prefs.getUserRole(this);
        boolean isDriver = "DRV".equalsIgnoreCase(role);

        // 1. Background location ("Allow all the time") strictly for Drivers
        if (isDriver && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            boolean hasFine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                    || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            boolean hasBg = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;

            if (hasFine && !hasBg && !Prefs.wasPromptedBgLocation(this)) {
                Prefs.setPromptedBgLocation(this, true);
                new AlertDialog.Builder(this)
                        .setTitle("Aktifkan GPS Layar-Mati untuk Driver")
                        .setMessage("Agar GPS tetap menyala dan mengirim lokasi ke Fleet Manager walaupun layar HP mati/terkunci, pilih \"Izinkan sepanjang waktu\" (Allow all the time) pada layar berikutnya.")
                        .setPositiveButton("Lanjutkan", (d, w) -> ActivityCompat.requestPermissions(
                                MainActivity.this,
                                new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION},
                                REQ_BG_LOCATION
                        ))
                        .setNegativeButton("Nanti", null)
                        .show();
                return;
            }
        }

        // 2. Battery Optimization exemption (Drivers & Users so Doze mode never kills SSE / GPS)
        if (!Prefs.wasPromptedBatteryOpt(this)) {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isIgnoringBatteryOptimizations(getPackageName())) {
                Prefs.setPromptedBatteryOpt(this, true);
                openBatteryOptimizationPrompt();
                return;
            }
        }

        // 3. Android 14+ Full-screen intent check for lock-screen pop-up
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && !fsiDialogShown) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && !nm.canUseFullScreenIntent()) {
                fsiDialogShown = true;
                new AlertDialog.Builder(this)
                        .setTitle("Izinkan Pop-Up Layar Kunci")
                        .setMessage("Aktifkan izin layar penuh agar alarm notifikasi order & SOS bisa muncul langsung di layar kunci HP Anda.")
                        .setPositiveButton("Buka Pengaturan", (d, w) -> {
                            try {
                                Intent i = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                                        Uri.parse("package:" + getPackageName()));
                                startActivity(i);
                            } catch (Throwable ignored) {}
                        })
                        .setNegativeButton("Lewati", null)
                        .show();
            }
        }
    }

    @SuppressLint("BatteryLife")
    private void openBatteryOptimizationPrompt() {
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (Throwable t) {
            try {
                startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            } catch (Throwable ignored) {}
        }
    }

    private void showServerUrlDialog() {
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setText(Prefs.getServerUrl(this));
        int p = dp(16);
        LinearLayout wrap = new LinearLayout(this);
        wrap.setPadding(p, dp(8), p, dp(4));
        wrap.addView(input, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        new AlertDialog.Builder(this)
                .setTitle("Alamat Server GalaxyFleet")
                .setView(wrap)
                .setPositiveButton("Simpan & Muat", (d, w) -> {
                    Prefs.setServerUrl(this, input.getText().toString());
                    loadMainPage();
                })
                .setNegativeButton("Batal", null)
                .show();
    }

    private void startOrSyncService() {
        try {
            Intent svc = new Intent(this, FleetForegroundService.class);
            svc.setAction(FleetForegroundService.ACTION_START_OR_SYNC);
            ContextCompat.startForegroundService(this, svc);
        } catch (Throwable ignored) {}
    }

    private void stopService() {
        try {
            Intent svc = new Intent(this, FleetForegroundService.class);
            svc.setAction(FleetForegroundService.ACTION_STOP_SERVICE);
            startService(svc);
        } catch (Throwable ignored) {}
    }

    private int dp(int val) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, val, getResources().getDisplayMetrics()
        ));
    }

    public class NativeBridge {
        @JavascriptInterface
        public void syncDriverState(String token, String role, String nickname, boolean gpsActive, boolean inTrip) {
            if (token == null || token.trim().isEmpty()) {
                clearSession();
                return;
            }
            boolean tokenChanged = !token.trim().equals(Prefs.getAuthToken(MainActivity.this));
            boolean roleChanged = role != null && !role.trim().equalsIgnoreCase(Prefs.getUserRole(MainActivity.this));
            Prefs.setAuthToken(MainActivity.this, token);
            if (role != null && !role.trim().isEmpty()) {
                Prefs.setUserRole(MainActivity.this, role);
            }
            if (nickname != null) {
                Prefs.setUserNickname(MainActivity.this, nickname);
            }
            Prefs.setDriverGpsActive(MainActivity.this, "DRV".equalsIgnoreCase(role) || gpsActive);
            Prefs.setDriverInTrip(MainActivity.this, inTrip);

            runOnUiThread(() -> {
                startOrSyncService();
                if (tokenChanged || roleChanged) {
                    maybePromptDriverBackgroundRequirements();
                }
            });
        }

        @JavascriptInterface
        public void syncTokenAuto(String token) {
            if (token == null || token.trim().isEmpty()) return;
            boolean isNew = !token.trim().equals(Prefs.getAuthToken(MainActivity.this));
            if (!isNew) return;
            Prefs.setAuthToken(MainActivity.this, token);
            runOnUiThread(() -> {
                startOrSyncService();
                maybePromptDriverBackgroundRequirements();
            });
        }

        @JavascriptInterface
        public void clearSession() {
            boolean hadToken = !Prefs.getAuthToken(MainActivity.this).isEmpty();
            Prefs.clearSession(MainActivity.this);
            if (hadToken) {
                runOnUiThread(MainActivity.this::stopService);
            }
        }

        @JavascriptInterface
        public void triggerTestAlert(int delaySeconds) {
            try {
                Intent svc = new Intent(MainActivity.this, FleetForegroundService.class);
                svc.setAction(FleetForegroundService.ACTION_TRIGGER_TEST_ALERT);
                svc.putExtra(FleetForegroundService.EXTRA_DELAY_SECONDS, Math.max(1, delaySeconds));
                ContextCompat.startForegroundService(MainActivity.this, svc);
            } catch (Throwable ignored) {}
        }

        @JavascriptInterface
        public void stopAlarm() {
            AlarmSoundPlayer.stopAlarm(MainActivity.this);
        }

        @JavascriptInterface
        public void openBatterySettings() {
            runOnUiThread(MainActivity.this::openBatteryOptimizationPrompt);
        }

        @JavascriptInterface
        public String getServerUrl() {
            return Prefs.getServerUrl(MainActivity.this);
        }

        @JavascriptInterface
        public void setServerUrl(String url) {
            Prefs.setServerUrl(MainActivity.this, url);
            runOnUiThread(MainActivity.this::loadMainPage);
        }

        @JavascriptInterface
        public void checkForAppUpdate() {
            runOnUiThread(() -> AppUpdater.checkAndPromptAppUpdate(MainActivity.this, true));
        }

        @JavascriptInterface
        public String getAppVersion() {
            return AppUpdater.getInstalledVersionName(MainActivity.this);
        }
    }
}
