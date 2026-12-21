package com.galaxyfleet.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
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
import android.webkit.PermissionRequest;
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
    private static final int REQ_WEB_CAMERA = 2003;

    private WebView webView;
    private WebView activePrintWebView;
    private LinearLayout offlineOverlay;
    private TextView offlineDescView;
    private boolean pageLoadFailed = false;

    private ValueCallback<Uri[]> pendingFileCallback;
    private Uri pendingCameraPhotoUri;
    private PermissionRequest pendingWebPermissionRequest;
    private boolean fsiDialogShown = false;
    private volatile String lastLoadedWebUrl = "";

    private boolean isTrustedOriginUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        try {
            Uri uri = Uri.parse(rawUrl.trim());
            String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.ROOT) : "";
            if (host.isEmpty()) return false;
            String serverHost = Uri.parse(Prefs.getServerUrl(MainActivity.this)).getHost();
            return (serverHost != null && host.equalsIgnoreCase(serverHost))
                    || host.equals("galaxyfleet.web.id")
                    || host.endsWith(".galaxyfleet.web.id")
                    || "localhost".equals(host)
                    || "127.0.0.1".equals(host)
                    || "10.0.2.2".equals(host);
        } catch (Throwable t) {
            return false;
        }
    }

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

    private boolean alarmSilencedReceiverRegistered = false;
    private final BroadcastReceiver alarmSilencedReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            notifyWebViewAlarmSilenced();
        }
    };

    private void notifyWebViewAlarmSilenced() {
        runOnUiThread(() -> {
            if (webView != null) {
                try {
                    webView.evaluateJavascript("window.dispatchEvent(new Event('gf:alarm-silenced'));", null);
                } catch (Throwable ignored) {}
            }
        });
    }

    private void stopActiveAlarmAndOverlay() {
        AlarmSoundPlayer.stopAlarm(this);
        try {
            Intent closeOverlay = new Intent(IncomingAlertActivity.ACTION_CLOSE_ALERT);
            closeOverlay.setPackage(getPackageName());
            sendBroadcast(closeOverlay);
        } catch (Throwable ignored) {}
        notifyWebViewAlarmSilenced();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        NotificationHelper.ensureChannels(this);
        try {
            ContextCompat.registerReceiver(
                    this,
                    alarmSilencedReceiver,
                    new IntentFilter(StopAlarmReceiver.ACTION_ALARM_SILENCED),
                    ContextCompat.RECEIVER_NOT_EXPORTED
            );
            alarmSilencedReceiverRegistered = true;
        } catch (Throwable ignored) {}
        stopActiveAlarmAndOverlay();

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
        stopActiveAlarmAndOverlay();
        if (intent != null && intent.getBooleanExtra("from_alert", false) && webView != null) {
            webView.evaluateJavascript("window.dispatchEvent(new Event('focus'));", null);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        stopActiveAlarmAndOverlay();
        CookieManager.getInstance().flush();
        AppUpdater.resumePendingInstallIfAllowed(this);
    }

    @Override
    protected void onDestroy() {
        if (alarmSilencedReceiverRegistered) {
            try {
                unregisterReceiver(alarmSilencedReceiver);
            } catch (Throwable ignored) {}
            alarmSilencedReceiverRegistered = false;
        }
        super.onDestroy();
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
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setCacheMode(WebSettings.LOAD_DEFAULT);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        ws.setUserAgentString(ws.getUserAgentString() + " GalaxyFleetAndroidAPK/1.9");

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
                lastLoadedWebUrl = url != null ? url : "";
                super.onPageStarted(view, url, favicon);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                lastLoadedWebUrl = url != null ? url : "";
                if (!pageLoadFailed) {
                    offlineOverlay.setVisibility(View.GONE);
                }
                if (isTrustedOriginUrl(url)) {
                    injectNativeTokenWatcher(view);
                }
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
                boolean trusted = isTrustedOriginUrl(origin);
                callback.invoke(origin, trusted, false);
            }

            @Override
            public Bitmap getDefaultVideoPoster() {
                return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    if (request == null) return;
                    Uri originUri = request.getOrigin();
                    String host = (originUri != null && originUri.getHost() != null)
                            ? originUri.getHost().toLowerCase(Locale.ROOT)
                            : "";
                    String serverHost = Uri.parse(Prefs.getServerUrl(MainActivity.this)).getHost();
                    boolean trustedOrigin = host.equalsIgnoreCase(serverHost)
                            || host.endsWith(".galaxyfleet.web.id")
                            || host.equals("galaxyfleet.web.id")
                            || "localhost".equals(host)
                            || "127.0.0.1".equals(host);
                    if (!trustedOrigin) {
                        request.deny();
                        return;
                    }

                    boolean wantsCamera = false;
                    String[] resources = request.getResources();
                    if (resources != null) {
                        for (String r : resources) {
                            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) {
                                wantsCamera = true;
                                break;
                            }
                        }
                    }
                    if (!wantsCamera) {
                        request.deny();
                        return;
                    }

                    if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                    } else {
                        if (pendingWebPermissionRequest != null) {
                            try {
                                pendingWebPermissionRequest.deny();
                            } catch (Throwable ignored) {}
                        }
                        pendingWebPermissionRequest = request;
                        ActivityCompat.requestPermissions(
                                MainActivity.this,
                                new String[]{Manifest.permission.CAMERA},
                                REQ_WEB_CAMERA
                        );
                    }
                });
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingWebPermissionRequest == request) {
                    pendingWebPermissionRequest = null;
                }
                super.onPermissionRequestCanceled(request);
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

    private void showModernSheetDialog(
            String badgeText,
            String titleText,
            String bodyText,
            String[][] bullets,
            String primaryLabel,
            Runnable onPrimary,
            String secondaryLabel
    ) {
        if (isFinishing() || isDestroyed()) return;
        android.app.Dialog dialog = new android.app.Dialog(this);
        dialog.requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);
        dialog.setCancelable(true);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(Color.parseColor("#141926"));
        cardBg.setCornerRadius(dp(26));
        cardBg.setStroke(dp(1), Color.parseColor("#2A354D"));
        card.setBackground(cardBg);
        card.setPadding(dp(22), dp(20), dp(22), dp(18));

        TextView badge = new TextView(this);
        badge.setText(badgeText);
        badge.setTextColor(Color.parseColor("#60A5FA"));
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        badge.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable badgeBg = new GradientDrawable();
        badgeBg.setColor(Color.parseColor("#1E2D4A"));
        badgeBg.setCornerRadius(dp(99));
        badge.setBackground(badgeBg);
        badge.setPadding(dp(10), dp(4), dp(10), dp(4));
        LinearLayout.LayoutParams badgeLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        badgeLp.bottomMargin = dp(10);
        card.addView(badge, badgeLp);

        TextView title = new TextView(this);
        title.setText(titleText);
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 19);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        card.addView(title);

        TextView desc = new TextView(this);
        desc.setText(bodyText);
        desc.setTextColor(Color.parseColor("#CBD5E1"));
        desc.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
        desc.setLineSpacing(dp(3), 1.0f);
        LinearLayout.LayoutParams descLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        descLp.topMargin = dp(8);
        descLp.bottomMargin = dp(14);
        card.addView(desc, descLp);

        if (bullets != null && bullets.length > 0) {
            for (String[] row : bullets) {
                LinearLayout item = new LinearLayout(this);
                item.setOrientation(LinearLayout.VERTICAL);
                GradientDrawable itemBg = new GradientDrawable();
                itemBg.setColor(Color.parseColor("#1C2333"));
                itemBg.setCornerRadius(dp(14));
                item.setBackground(itemBg);
                item.setPadding(dp(14), dp(10), dp(14), dp(10));

                TextView rTitle = new TextView(this);
                rTitle.setText(row[0]);
                rTitle.setTextColor(Color.WHITE);
                rTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
                rTitle.setTypeface(Typeface.DEFAULT_BOLD);
                item.addView(rTitle);

                if (row.length > 1 && row[1] != null && !row[1].isEmpty()) {
                    TextView rSub = new TextView(this);
                    rSub.setText(row[1]);
                    rSub.setTextColor(Color.parseColor("#94A3B8"));
                    rSub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                    LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    subLp.topMargin = dp(2);
                    item.addView(rSub, subLp);
                }

                LinearLayout.LayoutParams itemLp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                itemLp.bottomMargin = dp(8);
                card.addView(item, itemLp);
            }
        }

        Button primaryBtn = new Button(this);
        primaryBtn.setText(primaryLabel);
        primaryBtn.setAllCaps(false);
        primaryBtn.setTextColor(Color.WHITE);
        primaryBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f);
        primaryBtn.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable pBg = new GradientDrawable();
        pBg.setColor(Color.parseColor("#0072DE"));
        pBg.setCornerRadius(dp(14));
        primaryBtn.setBackground(pBg);
        primaryBtn.setPadding(dp(16), dp(12), dp(16), dp(12));
        primaryBtn.setOnClickListener(v -> {
            dialog.dismiss();
            if (onPrimary != null) onPrimary.run();
        });
        LinearLayout.LayoutParams pLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        pLp.topMargin = dp(6);
        card.addView(primaryBtn, pLp);

        if (secondaryLabel != null && !secondaryLabel.isEmpty()) {
            Button secBtn = new Button(this);
            secBtn.setText(secondaryLabel);
            secBtn.setAllCaps(false);
            secBtn.setTextColor(Color.parseColor("#94A3B8"));
            secBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
            secBtn.setBackgroundColor(Color.TRANSPARENT);
            secBtn.setPadding(dp(12), dp(10), dp(12), dp(6));
            secBtn.setOnClickListener(v -> dialog.dismiss());
            LinearLayout.LayoutParams sLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            sLp.topMargin = dp(2);
            card.addView(secBtn, sLp);
        }

        dialog.setContentView(card);
        if (dialog.getWindow() != null) {
            dialog.getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(Color.TRANSPARENT));
            dialog.getWindow().setGravity(Gravity.BOTTOM);
            android.view.WindowManager.LayoutParams lp = dialog.getWindow().getAttributes();
            lp.width = (int) (getResources().getDisplayMetrics().widthPixels * 0.94f);
            lp.y = dp(18);
            dialog.getWindow().setAttributes(lp);
        }
        dialog.show();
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
            String[] reqArray = needed.toArray(new String[0]);
            showModernSheetDialog(
                    "GALAXYFLEET SETUP",
                    "Izin Akses Diperlukan",
                    "Aktifkan izin berikut agar navigasi armada, notifikasi order, dan foto bukti berjalan lancar:",
                    new String[][]{
                            {"Lokasi & GPS", "Melacak posisi penjemputan, rute jalan, dan titik kehadiran armada."},
                            {"Notifikasi & Alarm", "Menampilkan pop-up persetujuan, order masuk, dan peringatan darurat."},
                            {"Kamera", "Mengambil foto odometer dan struk dana operasional dengan cepat."}
                    },
                    "Izinkan & Lanjutkan",
                    () -> ActivityCompat.requestPermissions(MainActivity.this, reqArray, REQ_RUNTIME_PERMS),
                    "Nanti Saja"
            );
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_WEB_CAMERA) {
            PermissionRequest req = pendingWebPermissionRequest;
            pendingWebPermissionRequest = null;
            if (req != null) {
                boolean granted = grantResults != null
                        && grantResults.length > 0
                        && grantResults[0] == PackageManager.PERMISSION_GRANTED;
                try {
                    if (granted) {
                        req.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                    } else {
                        req.deny();
                    }
                } catch (Throwable ignored) {}
            }
            return;
        }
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
                showModernSheetDialog(
                        "MODE DRIVER AKTIF",
                        "Aktifkan GPS Latar Belakang",
                        "Agar posisi mobil tetap terkirim ke Fleet Manager saat layar HP mati atau aplikasi diminimize:",
                        new String[][]{
                                {"Pilih \"Izinkan sepanjang waktu\"", "Pastikan opsi Allow all the time aktif di layar pengaturan lokasi berikutnya."}
                        },
                        "Atur Izin Lokasi",
                        () -> ActivityCompat.requestPermissions(
                                MainActivity.this,
                                new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION},
                                REQ_BG_LOCATION
                        ),
                        "Nanti"
                );
                return;
            }
        }

        // 2. Battery Optimization exemption (Drivers & Users so Doze mode never kills SSE / GPS)
        if (!Prefs.wasPromptedBatteryOpt(this)) {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isIgnoringBatteryOptimizations(getPackageName())) {
                Prefs.setPromptedBatteryOpt(this, true);
                showModernSheetDialog(
                        "KONEKSI REAL-TIME",
                        "Jangan Batasi Baterai",
                        "Agar notifikasi order dan pelacakan GPS tidak terputus otomatis oleh mode hemat daya Android:",
                        new String[][]{
                                {"Pilih \"Izinkan / Tidak dibatasi\"", "Menjaga alarm order dan GPS tetap siaga walau layar terkunci."}
                        },
                        "Aktifkan Sekarang",
                        this::openBatteryOptimizationPrompt,
                        "Lewati"
                );
                return;
            }
        }

        // 3. Android 14+ Full-screen intent check for lock-screen pop-up
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && !fsiDialogShown) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && !nm.canUseFullScreenIntent()) {
                fsiDialogShown = true;
                showModernSheetDialog(
                        "NOTIFIKASI LAYAR KUNCI",
                        "Izinkan Pop-Up Layar Penuh",
                        "Aktifkan tampilan layar penuh agar alarm order masuk & SOS langsung menyala saat layar HP terkunci.",
                        null,
                        "Buka Pengaturan",
                        () -> {
                            try {
                                Intent i = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                                        Uri.parse("package:" + getPackageName()));
                                startActivity(i);
                            } catch (Throwable ignored) {}
                        },
                        "Lewati"
                );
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
            if (!isTrustedOriginUrl(lastLoadedWebUrl)) return;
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
                if (tokenChanged) {
                    AppUpdater.autoUpdateOnLogin(MainActivity.this);
                }
            });
        }

        @JavascriptInterface
        public void syncTokenAuto(String token) {
            if (!isTrustedOriginUrl(lastLoadedWebUrl)) return;
            if (token == null || token.trim().isEmpty()) return;
            boolean isNew = !token.trim().equals(Prefs.getAuthToken(MainActivity.this));
            if (!isNew) return;
            Prefs.setAuthToken(MainActivity.this, token);
            runOnUiThread(() -> {
                startOrSyncService();
                maybePromptDriverBackgroundRequirements();
                AppUpdater.autoUpdateOnLogin(MainActivity.this);
            });
        }

        @JavascriptInterface
        public void setShuttleBusId(long busId) {
            if (!isTrustedOriginUrl(lastLoadedWebUrl)) return;
            Prefs.setShuttleBusId(MainActivity.this, Math.max(0L, busId));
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
            if (!isTrustedOriginUrl(lastLoadedWebUrl)) return;
            try {
                Intent svc = new Intent(MainActivity.this, FleetForegroundService.class);
                svc.setAction(FleetForegroundService.ACTION_TRIGGER_TEST_ALERT);
                svc.putExtra(FleetForegroundService.EXTRA_DELAY_SECONDS, Math.max(1, delaySeconds));
                ContextCompat.startForegroundService(MainActivity.this, svc);
            } catch (Throwable ignored) {}
        }

        @JavascriptInterface
        public void stopAlarm() {
            stopActiveAlarmAndOverlay();
        }

        @JavascriptInterface
        public boolean isAlarmRinging() {
            return AlarmSoundPlayer.isUrgentRinging();
        }

        @JavascriptInterface
        public void openBatterySettings() {
            runOnUiThread(MainActivity.this::openBatteryOptimizationPrompt);
        }

        @JavascriptInterface
        public void openAppSettings() {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                    intent.setData(Uri.parse("package:" + getPackageName()));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(intent);
                } catch (Throwable ignored) {}
            });
        }

        @JavascriptInterface
        public String getServerUrl() {
            return Prefs.getServerUrl(MainActivity.this);
        }

        @JavascriptInterface
        public void setServerUrl(String url) {
            if (!isTrustedOriginUrl(lastLoadedWebUrl)) return;
            if (!Prefs.isAllowedServerUrl(url)) return;
            Prefs.setServerUrl(MainActivity.this, url);
            runOnUiThread(MainActivity.this::loadMainPage);
        }

        @JavascriptInterface
        public void checkForAppUpdate() {
            runOnUiThread(() -> AppUpdater.checkAndPromptAppUpdate(MainActivity.this, true));
        }

        @JavascriptInterface
        public void autoUpdateOnLogin() {
            runOnUiThread(() -> AppUpdater.autoUpdateOnLogin(MainActivity.this));
        }

        @JavascriptInterface
        public boolean canPrint() {
            return true;
        }

        /**
         * Android WebView ignores window.print(). Render the report HTML in an offscreen
         * WebView and hand it to the system PrintManager (Print / Save as PDF, A4 portrait).
         */
        @JavascriptInterface
        public void printHtml(String html, String jobName) {
            final String safeHtml = html != null ? html : "<html><body></body></html>";
            final String safeJob = (jobName == null || jobName.trim().isEmpty()) ? "GalaxyFleet Report" : jobName.trim();
            runOnUiThread(() -> {
                try {
                    WebView printView = new WebView(MainActivity.this);
                    printView.getSettings().setJavaScriptEnabled(false);
                    printView.setWebViewClient(new WebViewClient() {
                        private boolean printed = false;

                        @Override
                        public void onPageFinished(WebView view, String url) {
                            if (printed) return;
                            printed = true;
                            try {
                                android.print.PrintManager pm =
                                    (android.print.PrintManager) getSystemService(Context.PRINT_SERVICE);
                                if (pm == null) {
                                    Toast.makeText(MainActivity.this, "Layanan cetak tidak tersedia", Toast.LENGTH_SHORT).show();
                                    return;
                                }
                                android.print.PrintAttributes attrs = new android.print.PrintAttributes.Builder()
                                    .setMediaSize(android.print.PrintAttributes.MediaSize.ISO_A4)
                                    .setColorMode(android.print.PrintAttributes.COLOR_MODE_COLOR)
                                    .setMinMargins(android.print.PrintAttributes.Margins.NO_MARGINS)
                                    .build();
                                pm.print(safeJob, view.createPrintDocumentAdapter(safeJob), attrs);
                            } catch (Throwable t) {
                                Toast.makeText(MainActivity.this, "Gagal membuka dialog cetak", Toast.LENGTH_SHORT).show();
                            } finally {
                                activePrintWebView = null;
                            }
                        }
                    });
                    activePrintWebView = printView;
                    String base = Prefs.getServerUrl(MainActivity.this);
                    printView.loadDataWithBaseURL(base, safeHtml, "text/html", "UTF-8", null);
                } catch (Throwable t) {
                    Toast.makeText(MainActivity.this, "Gagal membuka dialog cetak", Toast.LENGTH_SHORT).show();
                }
            });
        }

        /** Save a base64-encoded file (e.g. report PDF) into the public Downloads folder and open it. */
        @JavascriptInterface
        public boolean saveBase64File(String base64, String fileName, String mimeType) {
            if (!isTrustedOriginUrl(lastLoadedWebUrl)) return false;
            try {
                byte[] bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
                String rawName = (fileName == null || fileName.trim().isEmpty()) ? "GalaxyFleet_Report.pdf" : fileName.trim();
                String name = new File(rawName).getName().replaceAll("[^a-zA-Z0-9._-]", "_");
                if (name.isEmpty() || ".".equals(name) || "..".equals(name)) {
                    name = "GalaxyFleet_Report.pdf";
                }
                String mime = (mimeType == null || mimeType.trim().isEmpty()) ? "application/pdf" : mimeType.trim();
                Uri uri;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    android.content.ContentValues values = new android.content.ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return false;
                    try (java.io.OutputStream os = getContentResolver().openOutputStream(uri)) {
                        if (os == null) return false;
                        os.write(bytes);
                    }
                } else {
                    File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (dir == null) return false;
                    if (!dir.exists()) dir.mkdirs();
                    File out = new File(dir, name);
                    try (java.io.FileOutputStream fos = new java.io.FileOutputStream(out)) {
                        fos.write(bytes);
                    }
                    uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", out);
                }
                final Uri openUri = uri;
                final String openMime = mime;
                final String shownName = name;
                runOnUiThread(() -> {
                    Toast.makeText(MainActivity.this, "Tersimpan di Download: " + shownName, Toast.LENGTH_LONG).show();
                    try {
                        Intent view = new Intent(Intent.ACTION_VIEW);
                        view.setDataAndType(openUri, openMime);
                        view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(view);
                    } catch (Throwable ignored) {}
                });
                return true;
            } catch (Throwable t) {
                return false;
            }
        }

        @JavascriptInterface
        public String getAppVersion() {
            return AppUpdater.getInstalledVersionName(MainActivity.this);
        }

        @JavascriptInterface
        public long getAppVersionCode() {
            return AppUpdater.getInstalledVersionCode(MainActivity.this);
        }

        @JavascriptInterface
        public void openNativeNavigation(String appId, double lat, double lon, String label) {
            runOnUiThread(() -> {
                String coords = String.format(Locale.US, "%.6f,%.6f", lat, lon);
                String safeLabel = label != null ? label : "";
                try {
                    if ("google-maps".equals(appId)) {
                        Intent gIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=" + coords + "&mode=d"));
                        gIntent.setPackage("com.google.android.apps.maps");
                        gIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        try {
                            startActivity(gIntent);
                            return;
                        } catch (Throwable ignored) {}
                        Intent webG = new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.google.com/maps/dir/?api=1&destination=" + coords + "&travelmode=driving"));
                        webG.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(webG);
                        return;
                    }
                    if ("waze".equals(appId)) {
                        Intent wIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("waze://?ll=" + coords + "&navigate=yes"));
                        wIntent.setPackage("com.waze");
                        wIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        try {
                            startActivity(wIntent);
                            return;
                        } catch (Throwable ignored) {}
                        Intent webW = new Intent(Intent.ACTION_VIEW, Uri.parse("https://waze.com/ul?ll=" + coords + "&navigate=yes"));
                        webW.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(webW);
                        return;
                    }
                    openSystemMapChooser(lat, lon, safeLabel);
                } catch (Throwable ignored) {
                    openSystemMapChooser(lat, lon, safeLabel);
                }
            });
        }

        @JavascriptInterface
        public void openSystemMapChooser(double lat, double lon, String label) {
            runOnUiThread(() -> {
                try {
                    String coords = String.format(Locale.US, "%.6f,%.6f", lat, lon);
                    String encLbl = Uri.encode(label != null && !label.isEmpty() ? label : coords);
                    Intent geoIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("geo:" + coords + "?q=" + coords + "(" + encLbl + ")"));
                    Intent chooser = Intent.createChooser(geoIntent, "Pilih Aplikasi Navigasi");
                    chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(chooser);
                } catch (Throwable ignored) {}
            });
        }
    }
}
