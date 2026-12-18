package com.galaxyfleet.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

public class FleetForegroundService extends Service {
    public static final String ACTION_START_OR_SYNC = "com.galaxyfleet.app.ACTION_START_OR_SYNC";
    public static final String ACTION_STOP_SERVICE = "com.galaxyfleet.app.ACTION_STOP_SERVICE";
    public static final String ACTION_TRIGGER_TEST_ALERT = "com.galaxyfleet.app.ACTION_TRIGGER_TEST_ALERT";
    public static final String EXTRA_DELAY_SECONDS = "delay_seconds";

    private static final int SERVICE_NOTIF_ID = 1001;
    private static final String USER_AGENT = "GalaxyFleetAndroidAPK/1.0";

    private volatile boolean destroyed = false;
    private volatile boolean sseRunning = false;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ExecutorService networkExecutor;
    private ExecutorService sseExecutor;
    private ScheduledExecutorService scheduler;
    private ScheduledFuture<?> pollFuture;
    private ScheduledFuture<?> gpsHeartbeatFuture;

    private PowerManager.WakeLock cpuWakeLock;
    private WifiManager.WifiLock wifiLock;
    private LocationManager locationManager;
    private boolean gpsListenerRegistered = false;
    private volatile Location lastKnownFix = null;
    private volatile long lastGpsSentAtMs = 0L;
    private volatile long lastLocationFailureReportedMs = 0L;
    private volatile long lastRoleRefreshMs = 0L;

    private final LocationListener nativeLocationListener = new LocationListener() {
        @Override
        public void onLocationChanged(Location location) {
            if (location == null) return;
            lastKnownFix = location;
            boolean inTrip = Prefs.isDriverInTrip(FleetForegroundService.this);
            long minSpacingMs = inTrip ? 5_000L : 15_000L;
            long now = System.currentTimeMillis();
            if (now - lastGpsSentAtMs >= minSpacingMs) {
                lastGpsSentAtMs = now;
                sendLocationToServer(location);
            }
        }

        @Override
        public void onStatusChanged(String provider, int status, Bundle extras) {}

        @Override
        public void onProviderEnabled(String provider) {}

        @Override
        public void onProviderDisabled(String provider) {}
    };

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationHelper.ensureChannels(this);
        networkExecutor = Executors.newFixedThreadPool(3);
        sseExecutor = Executors.newSingleThreadExecutor();
        scheduler = Executors.newScheduledThreadPool(2);
        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        AppUpdater.syncRemoteSoundsAsync(this);
        startScheduledLoops();
        startSseLoop();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START_OR_SYNC;
        if (ACTION_STOP_SERVICE.equals(action)) {
            teardownAndStop();
            return START_NOT_STICKY;
        }

        String token = Prefs.getAuthToken(this);
        if (token.isEmpty() && !ACTION_TRIGGER_TEST_ALERT.equals(action)) {
            startSafeForeground("EMP", "Menunggu masuk akun...");
            teardownAndStop();
            return START_NOT_STICKY;
        }

        String role = Prefs.getUserRole(this);
        String subtitle = "DRV".equals(role)
                ? (Prefs.isDriverInTrip(this)
                    ? NotificationHelper.tr("Dalam perjalanan • GPS layar-mati aktif", "운행 중 • 화면 꺼짐 GPS 활성", "In trip • Screen-off GPS active")
                    : NotificationHelper.tr("Siaga order & pelacakan GPS aktif", "배차 대기 및 GPS 추적 활성", "On duty • Live GPS tracking active"))
                : NotificationHelper.tr("Terhubung untuk notifikasi operasional real-time", "실시간 운영 알림 연결됨", "Connected for real-time operational alerts");
        startSafeForeground(role, subtitle);

        if (ACTION_TRIGGER_TEST_ALERT.equals(action)) {
            int delaySec = intent != null ? Math.max(1, intent.getIntExtra(EXTRA_DELAY_SECONDS, 3)) : 3;
            scheduler.schedule(() -> {
                NotificationHelper.showIncomingPopupAlert(
                        getApplicationContext(),
                        99901,
                        "Tes Order / Dispatch Masuk!",
                        "Alarm pop-up layar kunci GalaxyFleet berfungsi normal.",
                        "TRIP_APPROVED",
                        true,
                        true
                );
            }, delaySec, TimeUnit.SECONDS);
            return START_STICKY;
        }

        networkExecutor.execute(() -> {
            refreshProfileIfNeeded(false);
            mainHandler.post(this::syncDriverCapabilities);
        });

        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        String token = Prefs.getAuthToken(this);
        if (!token.isEmpty()) {
            try {
                Intent restart = new Intent(getApplicationContext(), FleetForegroundService.class);
                restart.setAction(ACTION_START_OR_SYNC);
                PendingIntent pi = PendingIntent.getService(
                        getApplicationContext(),
                        4004,
                        restart,
                        PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_IMMUTABLE
                );
                AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
                if (am != null) {
                    am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 2000L, pi);
                }
            } catch (Throwable ignored) {}
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        destroyed = true;
        sseRunning = false;
        unregisterDriverGps();
        releaseLocks();
        if (pollFuture != null) pollFuture.cancel(true);
        if (gpsHeartbeatFuture != null) gpsHeartbeatFuture.cancel(true);
        if (scheduler != null) scheduler.shutdownNow();
        if (sseExecutor != null) sseExecutor.shutdownNow();
        if (networkExecutor != null) networkExecutor.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private boolean hasAnyLocationPermission() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void startSafeForeground(String role, String subtitle) {
        Notification notif = NotificationHelper.buildOngoingServiceNotification(this, role, subtitle);
        boolean canUseLocationFgs = "DRV".equals(role) && hasAnyLocationPermission();
        int fgsType = 0;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            fgsType = canUseLocationFgs
                    ? (ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION | ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
                    : ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC;
        }
        try {
            ServiceCompat.startForeground(this, SERVICE_NOTIF_ID, notif, fgsType);
        } catch (Throwable t) {
            // Fallback strictly to DATA_SYNC if OEM blocks LOCATION FGS before unlock/grant
            try {
                int fallbackType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                        ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                        : 0;
                ServiceCompat.startForeground(this, SERVICE_NOTIF_ID, notif, fallbackType);
            } catch (Throwable ignored) {}
        }
    }

    private void syncDriverCapabilities() {
        String role = Prefs.getUserRole(this);
        boolean isDriver = "DRV".equals(role);
        boolean wantsGps = isDriver && Prefs.isDriverGpsActive(this) && hasAnyLocationPermission();

        String subtitle = isDriver
                ? (Prefs.isDriverInTrip(this)
                    ? NotificationHelper.tr("Dalam perjalanan • GPS layar-mati aktif", "운행 중 • 화면 꺼짐 GPS 활성", "In trip • Screen-off GPS active")
                    : (wantsGps
                        ? NotificationHelper.tr("Siaga order • GPS latar belakang aktif", "배차 대기 • 백그라운드 GPS 활성", "On duty • Background GPS active")
                        : NotificationHelper.tr("Siaga order • Aktifkan izin lokasi sepanjang waktu", "배차 대기 • 항상 위치 허용 필요", "On duty • Enable Always-on location permission")))
                : NotificationHelper.tr("Siaga notifikasi operasional real-time", "실시간 운영 알림 대기 중", "Ready for real-time operational alerts");
        startSafeForeground(role, subtitle);

        if (wantsGps) {
            acquireDriverLocks();
            registerDriverGps();
        } else {
            unregisterDriverGps();
            releaseLocks();
        }
    }

    @SuppressLint("WakelockTimeout")
    private void acquireDriverLocks() {
        try {
            if (cpuWakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    cpuWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "GalaxyFleet::DriverGpsLock");
                    cpuWakeLock.setReferenceCounted(false);
                }
            }
            if (cpuWakeLock != null && !cpuWakeLock.isHeld()) {
                cpuWakeLock.acquire();
            }
        } catch (Throwable ignored) {}

        try {
            if (wifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    int lockType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                            ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                            : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    wifiLock = wm.createWifiLock(lockType, "GalaxyFleet::DriverWifiLock");
                    wifiLock.setReferenceCounted(false);
                }
            }
            if (wifiLock != null && !wifiLock.isHeld()) {
                wifiLock.acquire();
            }
        } catch (Throwable ignored) {}
    }

    private void releaseLocks() {
        if (cpuWakeLock != null) {
            try {
                if (cpuWakeLock.isHeld()) cpuWakeLock.release();
            } catch (Throwable ignored) {}
        }
        if (wifiLock != null) {
            try {
                if (wifiLock.isHeld()) wifiLock.release();
            } catch (Throwable ignored) {}
        }
    }

    @SuppressLint("MissingPermission")
    private void registerDriverGps() {
        if (locationManager == null || !hasAnyLocationPermission()) return;
        mainHandler.post(() -> {
            try {
                locationManager.removeUpdates(nativeLocationListener);
                boolean inTrip = Prefs.isDriverInTrip(this);
                long gpsIntervalMs = inTrip ? 6_000L : 15_000L;
                if (locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                    locationManager.requestLocationUpdates(
                            LocationManager.GPS_PROVIDER, gpsIntervalMs, 5f, nativeLocationListener, Looper.getMainLooper()
                    );
                }
                if (locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                    locationManager.requestLocationUpdates(
                            LocationManager.NETWORK_PROVIDER, 20_000L, 15f, nativeLocationListener, Looper.getMainLooper()
                    );
                }
                gpsListenerRegistered = true;

                // Grab immediate best cached fix if none sent recently
                Location cached = getBestLastKnownLocation();
                if (cached != null && System.currentTimeMillis() - lastGpsSentAtMs >= 15_000L) {
                    lastKnownFix = cached;
                    lastGpsSentAtMs = System.currentTimeMillis();
                    sendLocationToServer(cached);
                }
            } catch (Throwable ignored) {}
        });
    }

    private void unregisterDriverGps() {
        if (locationManager != null && gpsListenerRegistered) {
            mainHandler.post(() -> {
                try {
                    locationManager.removeUpdates(nativeLocationListener);
                } catch (Throwable ignored) {}
                gpsListenerRegistered = false;
            });
        }
    }

    @SuppressLint("MissingPermission")
    private Location getBestLastKnownLocation() {
        if (locationManager == null || !hasAnyLocationPermission()) return null;
        Location gpsLoc = null;
        Location netLoc = null;
        try { gpsLoc = locationManager.getLastKnownLocation(LocationManager.GPS_PROVIDER); } catch (Throwable ignored) {}
        try { netLoc = locationManager.getLastKnownLocation(LocationManager.NETWORK_PROVIDER); } catch (Throwable ignored) {}
        if (gpsLoc != null && netLoc != null) {
            return gpsLoc.getTime() >= netLoc.getTime() ? gpsLoc : netLoc;
        }
        return gpsLoc != null ? gpsLoc : netLoc;
    }

    private void startScheduledLoops() {
        // 1. Poll notifications every 20s as reliable backup alongside real-time SSE
        pollFuture = scheduler.scheduleWithFixedDelay(() -> {
            if (destroyed) return;
            String token = Prefs.getAuthToken(this);
            if (token.isEmpty()) return;
            if (Prefs.getUserId(this) <= 0 || System.currentTimeMillis() - lastRoleRefreshMs > 5 * 60_000L) {
                refreshProfileIfNeeded(true);
            }
            pollNotificationsOnce();
        }, 2, 20, TimeUnit.SECONDS);

        // 2. Stationary heartbeat every 30s so Driver live position stays online even when car is parked with screen off
        gpsHeartbeatFuture = scheduler.scheduleWithFixedDelay(() -> {
            if (destroyed) return;
            if (!"DRV".equals(Prefs.getUserRole(this))) return;
            if (!Prefs.isDriverGpsActive(this) || Prefs.getAuthToken(this).isEmpty()) return;
            if (!hasAnyLocationPermission()) return;

            long now = System.currentTimeMillis();
            if (now - lastGpsSentAtMs < 25_000L) return;

            Location fix = lastKnownFix != null ? lastKnownFix : getBestLastKnownLocation();
            if (fix != null) {
                lastGpsSentAtMs = now;
                sendLocationToServer(fix);
            } else if (now - lastLocationFailureReportedMs >= 10 * 60_000L) {
                lastLocationFailureReportedMs = now;
                sendUnavailableLocationReport();
            }
        }, 15, 30, TimeUnit.SECONDS);
    }

    private void startSseLoop() {
        sseRunning = true;
        sseExecutor.execute(() -> {
            while (!destroyed && sseRunning) {
                String token = Prefs.getAuthToken(this);
                if (token.isEmpty()) {
                    sleepQuiet(2500L);
                    continue;
                }
                HttpURLConnection conn = null;
                try {
                    String server = Prefs.getServerUrl(this);
                    String streamUrl = server + "/api/live/stream?token=" + URLEncoder.encode(token, "UTF-8");
                    conn = (HttpURLConnection) new URL(streamUrl).openConnection();
                    conn.setRequestMethod("GET");
                    conn.setConnectTimeout(15_000);
                    conn.setReadTimeout(32_000);
                    conn.setRequestProperty("Accept", "text/event-stream");
                    conn.setRequestProperty("Cache-Control", "no-cache");
                    conn.setRequestProperty("User-Agent", USER_AGENT);
                    conn.setRequestProperty("X-Client-Platform", "android-apk");
                    conn.setRequestProperty("X-Background-Poll", "1");

                    int code = conn.getResponseCode();
                    if (code == 401) {
                        handleUnauthorized();
                        return;
                    }
                    if (code < 200 || code >= 300) {
                        sleepQuiet(4000L);
                        continue;
                    }

                    try (BufferedReader reader = new BufferedReader(
                            new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8)
                    )) {
                        StringBuilder dataBuf = new StringBuilder();
                        String line;
                        while (!destroyed && sseRunning && (line = reader.readLine()) != null) {
                            if (line.isEmpty()) {
                                if (dataBuf.length() > 0) {
                                    handleSsePayload(dataBuf.toString());
                                    dataBuf.setLength(0);
                                }
                            } else if (line.startsWith("data:")) {
                                if (dataBuf.length() > 0) dataBuf.append('\n');
                                dataBuf.append(line.substring(5).trim());
                            }
                        }
                    }
                } catch (Throwable ignored) {
                    sleepQuiet(3000L);
                } finally {
                    if (conn != null) {
                        try { conn.disconnect(); } catch (Throwable ignored) {}
                    }
                }
            }
        });
    }

    private void handleSsePayload(String rawJson) {
        try {
            JSONObject payload = new JSONObject(rawJson);
            String type = payload.optString("type", "");
            if (type.isEmpty()) return;

            if ("NOTIFICATION".equals(type)) {
                JSONObject notif = payload.optJSONObject("data");
                if (notif == null) return;
                long nId = notif.optLong("id", -1L);
                String trigger = notif.optString("trigger_type", "NOTIFICATION");
                String title = notif.optString("title", "GalaxyFleet");
                String body = notif.optString("body", "");
                long relId = notif.optLong("related_entity_id", -1L);

                long uid = Prefs.getUserId(this);
                if (uid > 0 && nId > Prefs.getLastSeenNotifId(this, uid)) {
                    Prefs.setLastSeenNotifId(this, uid, nId);
                }

                String dedupKey = buildDedupKey(trigger, nId, relId);
                if (Prefs.hasAlertedRecently(this, dedupKey)) return;
                Prefs.markAlerted(this, dedupKey);

                boolean urgent = isTier1FullScreenAlarm(trigger);
                int displayId = resolveDisplayNotifId(trigger, nId, relId);
                NotificationHelper.showIncomingPopupAlert(this, displayId, title, body, trigger, urgent, false);
            } else if ("SOS_ALERT".equals(type)) {
                JSONObject data = payload.optJSONObject("data");
                JSONObject inc = data != null ? data.optJSONObject("incident") : null;
                if (inc == null) return;
                long drvUserId = inc.optLong("driver_user_id", -1L);
                long myUid = Prefs.getUserId(this);
                if (myUid > 0 && drvUserId == myUid) return; // Don't ring driver who pressed SOS

                long sosId = inc.optLong("id", System.currentTimeMillis());
                String dedupKey = "sos:" + sosId;
                if (Prefs.hasAlertedRecently(this, dedupKey)) return;
                Prefs.markAlerted(this, dedupKey);

                String title = "[SOS] " + inc.optString("incident_type", "DARURAT").replace('_', ' ');
                String plate = inc.optString("registration_plate", "");
                String drv = inc.optString("driver_name", "Driver");
                String desc = inc.optString("description", "Butuh bantuan segera!");
                String body = drv + (plate.isEmpty() ? "" : " (" + plate + ")") + " — " + desc;
                NotificationHelper.showIncomingPopupAlert(this, (int) (70000L + (sosId % 10000L)), title, body, "SOS_ALERT", true, true);
            } else if ("DEPARTURE_REMINDER".equals(type)) {
                JSONObject rem = payload.optJSONObject("data");
                if (rem == null) return;
                long tripId = rem.optLong("trip_id", rem.optLong("tripId", -1L));
                long nId = rem.optLong("notification_id", rem.optLong("notificationId", -1L));
                long uid = Prefs.getUserId(this);
                if (uid > 0 && nId > Prefs.getLastSeenNotifId(this, uid)) {
                    Prefs.setLastSeenNotifId(this, uid, nId);
                }

                String dedupKey = nId > 0
                        ? ("notif:" + nId)
                        : ("rem:" + tripId + ":" + (System.currentTimeMillis() / 90_000L));
                if (Prefs.hasAlertedRecently(this, dedupKey)) return;
                Prefs.markAlerted(this, dedupKey);

                String title = rem.optString("title", "Departure Reminder");
                String body = rem.optString("body", "");
                int displayId = resolveDisplayNotifId("TRIP_10MIN_DEPARTURE_REMINDER", nId, tripId);
                NotificationHelper.showIncomingPopupAlert(this, displayId, title, body, "TRIP_10MIN_DEPARTURE_REMINDER", true, false);
            }
        } catch (Throwable ignored) {}
    }

    private void pollNotificationsOnce() {
        String token = Prefs.getAuthToken(this);
        if (token.isEmpty()) return;
        HttpURLConnection conn = null;
        try {
            URL url = new URL(Prefs.getServerUrl(this) + "/api/notifications");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(10_000);
            conn.setReadTimeout(12_000);
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("User-Agent", USER_AGENT);
            conn.setRequestProperty("X-Client-Platform", "android-apk");
            conn.setRequestProperty("X-Background-Poll", "1");

            int code = conn.getResponseCode();
            if (code == 401) {
                handleUnauthorized();
                return;
            }
            if (code < 200 || code >= 300) return;

            String jsonText = readStream(conn);
            JSONObject obj = new JSONObject(jsonText);
            JSONArray list = obj.optJSONArray("notifications");
            if (list == null || list.length() == 0) return;

            long uid = Prefs.getUserId(this);
            if (uid <= 0) return;
            long lastSeen = Prefs.getLastSeenNotifId(this, uid);

            long maxId = lastSeen;
            for (int i = 0; i < list.length(); i++) {
                JSONObject item = list.optJSONObject(i);
                if (item != null) {
                    long id = item.optLong("id", 0L);
                    if (id > maxId) maxId = id;
                }
            }

            // First sync for this user -> record watermark silently so historical notifications never ring at login
            if (lastSeen < 0) {
                Prefs.setLastSeenNotifId(this, uid, maxId);
                return;
            }

            for (int i = list.length() - 1; i >= 0; i--) {
                JSONObject item = list.optJSONObject(i);
                if (item == null) continue;
                long id = item.optLong("id", 0L);
                int isRead = item.optInt("is_read", 0);
                if (id <= lastSeen || isRead == 1) continue;

                String trigger = item.optString("trigger_type", "NOTIFICATION");
                long relId = item.optLong("related_entity_id", -1L);
                String dedupKey = buildDedupKey(trigger, id, relId);
                if (Prefs.hasAlertedRecently(this, dedupKey)) continue;
                Prefs.markAlerted(this, dedupKey);

                String title = item.optString("title", "GalaxyFleet");
                String body = item.optString("body", "");
                boolean urgent = isTier1FullScreenAlarm(trigger);
                int displayId = resolveDisplayNotifId(trigger, id, relId);
                NotificationHelper.showIncomingPopupAlert(this, displayId, title, body, trigger, urgent, false);
            }
            if (maxId > lastSeen) {
                Prefs.setLastSeenNotifId(this, uid, maxId);
            }
        } catch (Throwable ignored) {
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Throwable ignored) {}
            }
        }
    }

    private void refreshProfileIfNeeded(boolean onlyIfMissing) {
        if (onlyIfMissing && Prefs.getUserId(this) > 0 && !Prefs.getUserRole(this).isEmpty()) {
            return;
        }
        String token = Prefs.getAuthToken(this);
        if (token.isEmpty()) return;
        HttpURLConnection conn = null;
        try {
            URL url = new URL(Prefs.getServerUrl(this) + "/api/auth/me");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(10_000);
            conn.setReadTimeout(10_000);
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("User-Agent", USER_AGENT);
            conn.setRequestProperty("X-Client-Platform", "android-apk");
            conn.setRequestProperty("X-Background-Poll", "1");

            int code = conn.getResponseCode();
            if (code == 401) {
                handleUnauthorized();
                return;
            }
            if (code < 200 || code >= 300) return;

            lastRoleRefreshMs = System.currentTimeMillis();
            JSONObject obj = new JSONObject(readStream(conn));
            JSONObject user = obj.optJSONObject("user");
            if (user != null) {
                long uid = user.optLong("id", -1L);
                String role = user.optString("role", "");
                String nick = user.optString("nickname", "");
                if (uid > 0) Prefs.setUserId(this, uid);
                if (!role.isEmpty()) Prefs.setUserRole(this, role);
                if (!nick.isEmpty()) Prefs.setUserNickname(this, nick);
            }
        } catch (Throwable ignored) {
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Throwable ignored) {}
            }
        }
    }

    private void sendLocationToServer(Location loc) {
        if (loc == null) return;
        String token = Prefs.getAuthToken(this);
        if (token.isEmpty()) return;

        networkExecutor.execute(() -> {
            try {
                boolean interactive = isScreenInteractive();
                String phoneState = interactive ? "FOREGROUND" : "BACKGROUND";
                long captureMs = loc.getTime() > 0 ? Math.min(loc.getTime(), System.currentTimeMillis()) : System.currentTimeMillis();
                String isoCapture = formatIsoUtc(captureMs);

                JSONObject payload = new JSONObject();
                payload.put("latitude", loc.getLatitude());
                payload.put("longitude", loc.getLongitude());
                payload.put("accuracy_meters", loc.hasAccuracy() ? Math.round(loc.getAccuracy()) : 15);
                payload.put("capture_time", isoCapture);
                payload.put("captured_at", isoCapture);
                payload.put("permission_state", "GRANTED");
                payload.put("phone_state", phoneState);
                long activeShuttleBusId = Prefs.getShuttleBusId(this);
                if (activeShuttleBusId > 0L) {
                    payload.put("shuttle_bus_id", activeShuttleBusId);
                }

                String server = Prefs.getServerUrl(this);
                int status = postJson(server + "/api/gps/report", token, payload.toString());
                if (status == 401) {
                    handleUnauthorized();
                    return;
                }
                // Also update user_locations / live fleet pin cleanly
                postJson(server + "/api/location/ping", token, payload.toString());
            } catch (Throwable ignored) {}
        });
    }

    private void sendUnavailableLocationReport() {
        String token = Prefs.getAuthToken(this);
        if (token.isEmpty()) return;
        networkExecutor.execute(() -> {
            try {
                JSONObject payload = new JSONObject();
                payload.put("permission_state", hasAnyLocationPermission() ? "UNAVAILABLE" : "DENIED");
                payload.put("capture_time", formatIsoUtc(System.currentTimeMillis()));
                payload.put("phone_state", isScreenInteractive() ? "FOREGROUND" : "BACKGROUND");
                postJson(Prefs.getServerUrl(this) + "/api/gps/report", token, payload.toString());
            } catch (Throwable ignored) {}
        });
    }

    private int postJson(String endpoint, String token, String jsonBody) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(endpoint).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10_000);
            conn.setReadTimeout(12_000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("User-Agent", USER_AGENT);
            conn.setRequestProperty("X-Client-Platform", "android-apk");

            byte[] bytes = jsonBody.getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
                os.flush();
            }
            return conn.getResponseCode();
        } catch (Throwable t) {
            return -1;
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Throwable ignored) {}
            }
        }
    }

    private void handleUnauthorized() {
        Prefs.clearSession(this);
        mainHandler.post(this::teardownAndStop);
    }

    private void teardownAndStop() {
        sseRunning = false;
        unregisterDriverGps();
        releaseLocks();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private boolean isScreenInteractive() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            return pm == null || pm.isInteractive();
        } catch (Throwable t) {
            return true;
        }
    }

    private static String buildDedupKey(String trigger, long notifId, long relatedEntityId) {
        String upper = trigger != null ? trigger.toUpperCase(Locale.ROOT) : "";
        if (upper.contains("SOS") && relatedEntityId > 0) {
            return "sos:" + relatedEntityId;
        }
        if (notifId > 0) {
            return "notif:" + notifId;
        }
        return "evt:" + upper + ":" + relatedEntityId + ":" + (System.currentTimeMillis() / 90_000L);
    }

    private static boolean isDepartureReminderTrigger(String trigger) {
        if (trigger == null) return false;
        String u = trigger.toUpperCase(Locale.ROOT);
        return u.contains("DEPARTURE_REMINDER") || u.contains("10MIN_DEPARTURE_REMINDER");
    }

    private static int resolveDisplayNotifId(String trigger, long notifId, long relatedEntityId) {
        if (isDepartureReminderTrigger(trigger) && relatedEntityId > 0) {
            return (int) (80000L + (relatedEntityId % 9000L));
        }
        return (int) Math.max(10L, notifId);
    }

    private static boolean isTier1FullScreenAlarm(String trigger) {
        if (trigger == null) return false;
        String u = trigger.toUpperCase(Locale.ROOT);
        return u.contains("DISPATCH_ORDER")
                || u.equals("DISPATCH_REMINDER")
                || u.equals("SOS_ALERT")
                || u.contains("DEPARTURE_REMINDER")
                || u.contains("AUTO_CANCEL_NO_SHOW");
    }

    private static String formatIsoUtc(long epochMs) {
        SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
        return sdf.format(new Date(epochMs));
    }

    private static String readStream(HttpURLConnection conn) throws Exception {
        try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line);
            }
            return sb.toString();
        }
    }

    private static void sleepQuiet(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) {}
    }
}
