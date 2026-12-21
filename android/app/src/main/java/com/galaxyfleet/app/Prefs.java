package com.galaxyfleet.app;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.LinkedHashSet;
import java.util.Set;

public final class Prefs {
    public static final String DEFAULT_SERVER_URL = "https://galaxyfleet.web.id";
    private static final String PREF_NAME = "galaxyfleet_native_prefs";

    private static final String KEY_SERVER_URL = "server_url";
    private static final String KEY_AUTH_TOKEN = "auth_token";
    private static final String KEY_USER_ID = "user_id";
    private static final String KEY_USER_ROLE = "user_role";
    private static final String KEY_USER_NICKNAME = "user_nickname";
    private static final String KEY_DRIVER_GPS_ACTIVE = "driver_gps_active";
    private static final String KEY_DRIVER_IN_TRIP = "driver_in_trip";
    private static final String KEY_SHUTTLE_BUS_ID = "shuttle_bus_id";
    private static final String KEY_LAST_SEEN_NOTIF_PREFIX = "last_seen_notif_uid_";
    private static final String KEY_RECENT_ALERT_KEYS = "recent_alert_keys";
    private static final String KEY_PROMPTED_BATTERY_OPT = "prompted_battery_opt";
    private static final String KEY_PROMPTED_BG_LOC = "prompted_bg_loc";
    private static final String KEY_SOUND_VERSION = "sound_version";
    private static final String KEY_LAST_UPDATE_CHECK_MS = "last_update_check_ms";

    private Prefs() {}

    private static SharedPreferences sp(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
    }

    public static String getServerUrl(Context ctx) {
        String raw = sp(ctx).getString(KEY_SERVER_URL, DEFAULT_SERVER_URL);
        if (raw == null || raw.trim().isEmpty()) {
            return DEFAULT_SERVER_URL;
        }
        String clean = raw.trim();
        while (clean.endsWith("/")) {
            clean = clean.substring(0, clean.length() - 1);
        }
        if (!clean.startsWith("http://") && !clean.startsWith("https://")) {
            clean = "https://" + clean;
        }
        return clean;
    }

    public static boolean isAllowedServerUrl(String url) {
        if (url == null) return false;
        String clean = url.trim();
        if (clean.isEmpty()) return true;
        if (!clean.startsWith("http://") && !clean.startsWith("https://")) {
            clean = "https://" + clean;
        }
        try {
            android.net.Uri uri = android.net.Uri.parse(clean);
            String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(java.util.Locale.ROOT) : "";
            String host = uri.getHost() != null ? uri.getHost().toLowerCase(java.util.Locale.ROOT) : "";
            if (host.isEmpty()) return false;
            if ("https".equals(scheme)) return true;
            if ("http".equals(scheme)) {
                return "localhost".equals(host)
                        || "127.0.0.1".equals(host)
                        || "10.0.2.2".equals(host)
                        || host.startsWith("192.168.")
                        || host.startsWith("10.");
            }
            return false;
        } catch (Throwable t) {
            return false;
        }
    }

    public static void setServerUrl(Context ctx, String url) {
        if (url == null) return;
        String clean = url.trim();
        while (clean.endsWith("/")) {
            clean = clean.substring(0, clean.length() - 1);
        }
        if (clean.isEmpty()) {
            clean = DEFAULT_SERVER_URL;
        } else if (!clean.startsWith("http://") && !clean.startsWith("https://")) {
            clean = "https://" + clean;
        }
        if (!isAllowedServerUrl(clean)) {
            return;
        }
        sp(ctx).edit().putString(KEY_SERVER_URL, clean).apply();
    }

    public static String getAuthToken(Context ctx) {
        String t = sp(ctx).getString(KEY_AUTH_TOKEN, "");
        return t == null ? "" : t.trim();
    }

    public static void setAuthToken(Context ctx, String token) {
        sp(ctx).edit().putString(KEY_AUTH_TOKEN, token == null ? "" : token.trim()).apply();
    }

    public static long getUserId(Context ctx) {
        return sp(ctx).getLong(KEY_USER_ID, -1L);
    }

    public static void setUserId(Context ctx, long userId) {
        sp(ctx).edit().putLong(KEY_USER_ID, userId).apply();
    }

    public static String getUserRole(Context ctx) {
        String r = sp(ctx).getString(KEY_USER_ROLE, "");
        return r == null ? "" : r.trim().toUpperCase();
    }

    public static void setUserRole(Context ctx, String role) {
        sp(ctx).edit().putString(KEY_USER_ROLE, role == null ? "" : role.trim().toUpperCase()).apply();
    }

    public static String getUserNickname(Context ctx) {
        String n = sp(ctx).getString(KEY_USER_NICKNAME, "");
        return n == null ? "" : n.trim();
    }

    public static void setUserNickname(Context ctx, String nickname) {
        sp(ctx).edit().putString(KEY_USER_NICKNAME, nickname == null ? "" : nickname.trim()).apply();
    }

    public static boolean isDriverGpsActive(Context ctx) {
        return sp(ctx).getBoolean(KEY_DRIVER_GPS_ACTIVE, true);
    }

    public static void setDriverGpsActive(Context ctx, boolean active) {
        sp(ctx).edit().putBoolean(KEY_DRIVER_GPS_ACTIVE, active).apply();
    }

    public static boolean isDriverInTrip(Context ctx) {
        return sp(ctx).getBoolean(KEY_DRIVER_IN_TRIP, false);
    }

    public static void setDriverInTrip(Context ctx, boolean inTrip) {
        sp(ctx).edit().putBoolean(KEY_DRIVER_IN_TRIP, inTrip).apply();
    }

    public static long getShuttleBusId(Context ctx) {
        return sp(ctx).getLong(KEY_SHUTTLE_BUS_ID, 0L);
    }

    public static void setShuttleBusId(Context ctx, long busId) {
        sp(ctx).edit().putLong(KEY_SHUTTLE_BUS_ID, Math.max(0L, busId)).apply();
    }

    public static long getLastSeenNotifId(Context ctx, long userId) {
        if (userId <= 0) return -1L;
        return sp(ctx).getLong(KEY_LAST_SEEN_NOTIF_PREFIX + userId, -1L);
    }

    public static void setLastSeenNotifId(Context ctx, long userId, long notifId) {
        if (userId <= 0) return;
        sp(ctx).edit().putLong(KEY_LAST_SEEN_NOTIF_PREFIX + userId, notifId).apply();
    }

    public static boolean hasAlertedRecently(Context ctx, String key) {
        if (key == null || key.isEmpty()) return false;
        String stored = sp(ctx).getString(KEY_RECENT_ALERT_KEYS, "");
        if (stored == null || stored.isEmpty()) return false;
        for (String part : stored.split("\\|")) {
            if (part.equals(key)) return true;
        }
        return false;
    }

    public static void markAlerted(Context ctx, String key) {
        if (key == null || key.isEmpty()) return;
        String clean = key.replace("|", "_");
        String stored = sp(ctx).getString(KEY_RECENT_ALERT_KEYS, "");
        Set<String> items = new LinkedHashSet<>();
        if (stored != null && !stored.isEmpty()) {
            for (String part : stored.split("\\|")) {
                if (!part.isEmpty()) items.add(part);
            }
        }
        items.add(clean);
        while (items.size() > 60) {
            String first = items.iterator().next();
            items.remove(first);
        }
        StringBuilder sb = new StringBuilder();
        for (String item : items) {
            if (sb.length() > 0) sb.append('|');
            sb.append(item);
        }
        sp(ctx).edit().putString(KEY_RECENT_ALERT_KEYS, sb.toString()).apply();
    }

    public static boolean wasPromptedBatteryOpt(Context ctx) {
        return sp(ctx).getBoolean(KEY_PROMPTED_BATTERY_OPT, false);
    }

    public static void setPromptedBatteryOpt(Context ctx, boolean prompted) {
        sp(ctx).edit().putBoolean(KEY_PROMPTED_BATTERY_OPT, prompted).apply();
    }

    public static boolean wasPromptedBgLocation(Context ctx) {
        return sp(ctx).getBoolean(KEY_PROMPTED_BG_LOC, false);
    }

    public static void setPromptedBgLocation(Context ctx, boolean prompted) {
        sp(ctx).edit().putBoolean(KEY_PROMPTED_BG_LOC, prompted).apply();
    }

    public static String getSoundVersion(Context ctx) {
        String v = sp(ctx).getString(KEY_SOUND_VERSION, "");
        return v == null ? "" : v.trim();
    }

    public static void setSoundVersion(Context ctx, String version) {
        sp(ctx).edit().putString(KEY_SOUND_VERSION, version == null ? "" : version.trim()).apply();
    }

    public static long getLastUpdateCheckMs(Context ctx) {
        return sp(ctx).getLong(KEY_LAST_UPDATE_CHECK_MS, 0L);
    }

    public static void setLastUpdateCheckMs(Context ctx, long epochMs) {
        sp(ctx).edit().putLong(KEY_LAST_UPDATE_CHECK_MS, epochMs).apply();
    }

    public static void clearSession(Context ctx) {
        sp(ctx).edit()
                .remove(KEY_AUTH_TOKEN)
                .remove(KEY_USER_ID)
                .remove(KEY_USER_ROLE)
                .remove(KEY_USER_NICKNAME)
                .remove(KEY_DRIVER_IN_TRIP)
                .remove(KEY_SHUTTLE_BUS_ID)
                .apply();
    }
}
