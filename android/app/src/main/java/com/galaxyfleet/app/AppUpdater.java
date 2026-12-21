package com.galaxyfleet.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

public final class AppUpdater {
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final AtomicBoolean DOWNLOADING = new AtomicBoolean(false);
    private static final String USER_AGENT = "GalaxyFleetAndroidAPK/1.9";
    private static volatile File pendingApkFile = null;
    private static volatile long lastAutoLoginTriggerMs = 0L;

    private AppUpdater() {}

    public static long getInstalledVersionCode(Context ctx) {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return pi.getLongVersionCode();
            }
            @SuppressWarnings("deprecation")
            long code = pi.versionCode;
            return code;
        } catch (Throwable t) {
            return 1L;
        }
    }

    public static String getInstalledVersionName(Context ctx) {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            return pi.versionName != null ? pi.versionName : "1.1.0";
        } catch (Throwable t) {
            return "1.1.0";
        }
    }

    /** Resumes APK installation automatically once the user grants 'Install unknown apps' and returns to the app. */
    public static void resumePendingInstallIfAllowed(Activity activity) {
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) return;
        File pending = pendingApkFile;
        if (pending == null || !pending.exists()) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.getPackageManager().canRequestPackageInstalls()) {
            return;
        }
        pendingApkFile = null;
        launchInstaller(activity, pending);
    }

    /** Silently downloads updated alert WAVs from server when soundVersion changes (zero user action). */
    public static void syncRemoteSoundsAsync(Context ctx) {
        final Context appCtx = ctx.getApplicationContext();
        EXECUTOR.execute(() -> {
            try {
                JSONObject meta = fetchVersionManifest(appCtx);
                if (meta != null) {
                    syncSoundsFromManifest(appCtx, meta);
                }
            } catch (Throwable ignored) {}
        });
    }

    /**
     * Triggered automatically whenever a user logs in (or opens an authenticated session).
     * Immediately downloads and launches the latest APK update if remoteCode > localCode without waiting for manual Settings clicks.
     */
    public static void autoUpdateOnLogin(Activity activity) {
        if (activity == null || activity.isFinishing()) return;
        long now = System.currentTimeMillis();
        if (now - lastAutoLoginTriggerMs < 90_000L || DOWNLOADING.get()) {
            return;
        }
        lastAutoLoginTriggerMs = now;
        final Context appCtx = activity.getApplicationContext();

        EXECUTOR.execute(() -> {
            try {
                JSONObject meta = fetchVersionManifest(appCtx);
                if (meta == null) return;
                syncSoundsFromManifest(appCtx, meta);

                long remoteCode = meta.optLong("versionCode", 0L);
                long localCode = getInstalledVersionCode(appCtx);
                boolean apkAvailable = meta.optBoolean("apkAvailable", true);
                String remoteName = meta.optString("versionName", String.valueOf(remoteCode));
                String apkRelUrl = meta.optString("downloadUrl", meta.optString("apkUrl", "/GalaxyFleet.apk"));
                if (apkRelUrl == null || apkRelUrl.trim().isEmpty()) {
                    apkRelUrl = meta.optString("apkUrl", "/GalaxyFleet.apk");
                }

                if (apkAvailable && remoteCode > localCode) {
                    final String fullApkUrl = resolveUrl(Prefs.getServerUrl(appCtx), apkRelUrl);
                    MAIN.post(() -> {
                        if (activity.isFinishing() || activity.isDestroyed()) return;
                        Toast.makeText(
                                appCtx,
                                "Update GalaxyFleet v" + remoteName + " tersedia. Mengunduh otomatis...",
                                Toast.LENGTH_LONG
                        ).show();
                        downloadAndInstallApk(activity, fullApkUrl, remoteCode);
                    });
                }
            } catch (Throwable ignored) {}
        });
    }

    /** Checks for remote sound updates (silent) and native APK updates (1-tap in-app updater). */
    public static void checkAndPromptAppUpdate(Activity activity, boolean userInitiated) {
        if (activity == null || activity.isFinishing()) return;
        final Context appCtx = activity.getApplicationContext();
        long now = System.currentTimeMillis();
        if (!userInitiated && now - Prefs.getLastUpdateCheckMs(appCtx) < 10 * 60_000L) {
            syncRemoteSoundsAsync(appCtx);
            return;
        }
        Prefs.setLastUpdateCheckMs(appCtx, now);

        EXECUTOR.execute(() -> {
            try {
                JSONObject meta = fetchVersionManifest(appCtx);
                if (meta == null) {
                    if (userInitiated) {
                        MAIN.post(() -> Toast.makeText(appCtx, "Tidak dapat memeriksa pembaruan sekarang.", Toast.LENGTH_SHORT).show());
                    }
                    return;
                }

                // 1. Always sync remote notification sounds silently
                syncSoundsFromManifest(appCtx, meta);

                // 2. Check native APK versionCode
                long remoteCode = meta.optLong("versionCode", 0L);
                long localCode = getInstalledVersionCode(appCtx);
                boolean apkAvailable = meta.optBoolean("apkAvailable", true);
                String remoteName = meta.optString("versionName", String.valueOf(remoteCode));
                String apkRelUrl = meta.optString("downloadUrl", meta.optString("apkUrl", "/GalaxyFleet.apk"));
                if (apkRelUrl == null || apkRelUrl.trim().isEmpty()) {
                    apkRelUrl = meta.optString("apkUrl", "/GalaxyFleet.apk");
                }
                String notes = meta.optString("releaseNotes", "Pembaruan aplikasi GalaxyFleet tersedia.");

                if (apkAvailable && remoteCode > localCode) {
                    String fullApkUrl = resolveUrl(Prefs.getServerUrl(appCtx), apkRelUrl);
                    MAIN.post(() -> {
                        if (activity.isFinishing() || activity.isDestroyed()) return;
                        new AlertDialog.Builder(activity)
                                .setTitle("Update GalaxyFleet v" + remoteName)
                                .setMessage(notes + "\n\nAplikasi akan mengunduh pembaruan secara otomatis dan langsung memperbarui tanpa menghapus akun login Anda.")
                                .setPositiveButton("Update Sekarang", (d, w) -> downloadAndInstallApk(activity, fullApkUrl, remoteCode))
                                .setNegativeButton("Nanti", null)
                                .show();
                    });
                } else if (userInitiated) {
                    MAIN.post(() -> Toast.makeText(
                            appCtx,
                            "GalaxyFleet v" + getInstalledVersionName(appCtx) + " sudah versi terbaru (suara & tampilan tersinkron).",
                            Toast.LENGTH_LONG
                    ).show());
                }
            } catch (Throwable ignored) {}
        });
    }

    private static void downloadAndInstallApk(Activity activity, String apkUrl, long versionCode) {
        if (!DOWNLOADING.compareAndSet(false, true)) {
            Toast.makeText(activity, "Sedang mengunduh pembaruan...", Toast.LENGTH_SHORT).show();
            return;
        }
        final Context appCtx = activity.getApplicationContext();
        Toast.makeText(appCtx, "Mengunduh pembaruan GalaxyFleet...", Toast.LENGTH_SHORT).show();

        EXECUTOR.execute(() -> {
            try {
                File updatesDir = new File(appCtx.getCacheDir(), "updates");
                if (!updatesDir.exists()) updatesDir.mkdirs();
                File apkFile = new File(updatesDir, "GalaxyFleet-v" + versionCode + ".apk");
                File tmpFile = new File(updatesDir, "GalaxyFleet-v" + versionCode + ".apk.tmp");

                boolean ok = downloadFile(apkUrl, tmpFile);
                if (!ok || tmpFile.length() < 100_000L) {
                    if (tmpFile.exists()) tmpFile.delete();
                    MAIN.post(() -> Toast.makeText(appCtx, "Gagal mengunduh APK pembaruan. Coba lagi nanti.", Toast.LENGTH_LONG).show());
                    return;
                }
                if (apkFile.exists()) apkFile.delete();
                tmpFile.renameTo(apkFile);

                MAIN.post(() -> launchInstaller(activity, apkFile));
            } catch (Throwable t) {
                MAIN.post(() -> Toast.makeText(appCtx, "Gagal memproses update: " + t.getMessage(), Toast.LENGTH_LONG).show());
            } finally {
                DOWNLOADING.set(false);
            }
        });
    }

    private static void launchInstaller(Activity activity, File apkFile) {
        if (activity.isFinishing() || activity.isDestroyed()) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.getPackageManager().canRequestPackageInstalls()) {
                pendingApkFile = apkFile;
                new AlertDialog.Builder(activity)
                        .setTitle("Izinkan Update Otomatis")
                        .setMessage("Aktifkan 'Izinkan dari sumber ini' satu kali saja agar GalaxyFleet bisa langsung memasang pembaruan secara otomatis saat kembali ke aplikasi.")
                        .setPositiveButton("Buka Pengaturan", (d, w) -> {
                            try {
                                Intent permIntent = new Intent(
                                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                        Uri.parse("package:" + activity.getPackageName())
                                );
                                activity.startActivity(permIntent);
                            } catch (Throwable ignored) {}
                        })
                        .setNegativeButton("Batal", null)
                        .show();
                return;
            }

            pendingApkFile = null;
            Uri apkUri = FileProvider.getUriForFile(
                    activity,
                    activity.getPackageName() + ".fileprovider",
                    apkFile
            );
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(installIntent);
        } catch (Throwable t) {
            Toast.makeText(activity, "Tidak dapat membuka pemasang update: " + t.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private static JSONObject fetchVersionManifest(Context appCtx) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(Prefs.getServerUrl(appCtx) + "/api/app/version");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(8_000);
            conn.setReadTimeout(10_000);
            conn.setRequestProperty("User-Agent", USER_AGENT);
            conn.setRequestProperty("X-Client-Platform", "android-apk");
            if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) return null;
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
                return new JSONObject(sb.toString());
            }
        } catch (Throwable t) {
            return null;
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Throwable ignored) {}
            }
        }
    }

    private static void syncSoundsFromManifest(Context appCtx, JSONObject meta) {
        String remoteSoundVer = meta.optString("soundVersion", "");
        if (remoteSoundVer.isEmpty()) return;
        File soundsDir = new File(appCtx.getFilesDir(), "sounds");
        File notifyFile = new File(soundsDir, "fleet_notify_loud.wav");
        File urgentFile = new File(soundsDir, "fleet_urgent_alarm.wav");

        if (remoteSoundVer.equals(Prefs.getSoundVersion(appCtx)) && notifyFile.exists() && urgentFile.exists()) {
            return;
        }

        if (!soundsDir.exists()) soundsDir.mkdirs();
        String base = Prefs.getServerUrl(appCtx);
        String notifyUrl = resolveUrl(base, meta.optString("notifySoundUrl", "/api/app/sound/notify.wav"));
        String urgentUrl = resolveUrl(base, meta.optString("urgentSoundUrl", "/api/app/sound/urgent.wav"));

        File notifyTmp = new File(soundsDir, "fleet_notify_loud.wav.tmp");
        File urgentTmp = new File(soundsDir, "fleet_urgent_alarm.wav.tmp");
        boolean ok1 = downloadFile(notifyUrl, notifyTmp);
        boolean ok2 = downloadFile(urgentUrl, urgentTmp);
        if (ok1 && ok2 && notifyTmp.length() > 100 && urgentTmp.length() > 100) {
            if (notifyFile.exists()) notifyFile.delete();
            if (urgentFile.exists()) urgentFile.delete();
            notifyTmp.renameTo(notifyFile);
            urgentTmp.renameTo(urgentFile);
            Prefs.setSoundVersion(appCtx, remoteSoundVer);
        } else {
            if (notifyTmp.exists()) notifyTmp.delete();
            if (urgentTmp.exists()) urgentTmp.delete();
        }
    }

    private static String resolveUrl(String base, String rel) {
        if (rel.startsWith("http://") || rel.startsWith("https://")) return rel;
        return base + (rel.startsWith("/") ? rel : "/" + rel);
    }

    private static boolean downloadFile(String urlStr, File dest) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(10_000);
            conn.setReadTimeout(30_000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", USER_AGENT);
            conn.setRequestProperty("X-Client-Platform", "android-apk");
            if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) return false;
            try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(dest)) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                }
                out.flush();
            }
            return true;
        } catch (Throwable t) {
            return false;
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Throwable ignored) {}
            }
        }
    }
}
