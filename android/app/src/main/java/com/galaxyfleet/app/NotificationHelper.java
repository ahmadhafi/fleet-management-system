package com.galaxyfleet.app;

import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;

public final class NotificationHelper {
    public static final String CHANNEL_URGENT = "galaxyfleet_urgent_v3";
    public static final String CHANNEL_GENERAL = "galaxyfleet_general_v3";
    public static final String CHANNEL_SERVICE = "galaxyfleet_service_v2";

    private NotificationHelper() {}

    public static void ensureChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        // Clean up legacy v2 channels so old cached OS channel sounds never double-play
        try {
            nm.deleteNotificationChannel("galaxyfleet_urgent_v2");
            nm.deleteNotificationChannel("galaxyfleet_general_v2");
        } catch (Throwable ignored) {}

        NotificationChannel urgentCh = new NotificationChannel(
                CHANNEL_URGENT,
                "Order, Dispatch & Darurat (Alarm Pop-Up)",
                NotificationManager.IMPORTANCE_HIGH
        );
        urgentCh.setDescription("Notifikasi pop-up nyaring untuk order driver, persetujuan trip, dan SOS.");
        urgentCh.enableLights(true);
        urgentCh.setLightColor(Color.parseColor("#0072DE"));
        urgentCh.enableVibration(true);
        urgentCh.setVibrationPattern(new long[]{0, 450, 220, 450, 220, 650});
        urgentCh.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        urgentCh.setBypassDnd(true);
        // Audio is played by AlarmSoundPlayer from remotely-synced WAVs (no double-play, OTA updatable)
        urgentCh.setSound(null, null);
        nm.createNotificationChannel(urgentCh);

        NotificationChannel generalCh = new NotificationChannel(
                CHANNEL_GENERAL,
                "Pembaruan Armada (Pop-Up)",
                NotificationManager.IMPORTANCE_HIGH
        );
        generalCh.setDescription("Pemberitahuan operasional armada GalaxyFleet.");
        generalCh.enableLights(true);
        generalCh.setLightColor(Color.parseColor("#0072DE"));
        generalCh.enableVibration(true);
        generalCh.setVibrationPattern(new long[]{0, 280, 140, 320});
        generalCh.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        generalCh.setSound(null, null);
        nm.createNotificationChannel(generalCh);

        NotificationChannel serviceCh = new NotificationChannel(
                CHANNEL_SERVICE,
                "Layanan Latar Belakang GalaxyFleet",
                NotificationManager.IMPORTANCE_LOW
        );
        serviceCh.setDescription("Menjaga koneksi notifikasi & GPS Driver saat layar HP mati.");
        serviceCh.setShowBadge(false);
        serviceCh.setSound(null, null);
        nm.createNotificationChannel(serviceCh);
    }

    public static Notification buildOngoingServiceNotification(Context ctx, String role, String subtitle) {
        ensureChannels(ctx);
        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentPi = PendingIntent.getActivity(
                ctx, 1001, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        boolean isDriver = "DRV".equalsIgnoreCase(role);
        String title = isDriver ? "GalaxyFleet Driver • GPS Aktif" : "GalaxyFleet • Siaga Notifikasi";
        return new NotificationCompat.Builder(ctx, CHANNEL_SERVICE)
                .setSmallIcon(R.drawable.ic_stat_fleet)
                .setColor(Color.parseColor("#0072DE"))
                .setContentTitle(title)
                .setContentText(subtitle)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setContentIntent(contentPi)
                .build();
    }

    public static void showIncomingPopupAlert(
            Context ctx,
            int alertId,
            String title,
            String body,
            String triggerType,
            boolean urgent,
            boolean forceOverlay
    ) {
        ensureChannels(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        int safeId = alertId > 0 ? alertId : (int) (System.currentTimeMillis() & 0x7FFFFFF);

        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        openIntent.putExtra("from_alert", true);
        PendingIntent openPi = PendingIntent.getActivity(
                ctx, safeId, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent stopIntent = new Intent(ctx, StopAlarmReceiver.class);
        stopIntent.setAction(StopAlarmReceiver.ACTION_STOP_ALARM);
        stopIntent.putExtra(StopAlarmReceiver.EXTRA_NOTIF_ID, safeId);
        PendingIntent stopPi = PendingIntent.getBroadcast(
                ctx, safeId + 50000, stopIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent fullScreenIntent = new Intent(ctx, IncomingAlertActivity.class);
        fullScreenIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        fullScreenIntent.putExtra(IncomingAlertActivity.EXTRA_TITLE, title);
        fullScreenIntent.putExtra(IncomingAlertActivity.EXTRA_BODY, body);
        fullScreenIntent.putExtra(IncomingAlertActivity.EXTRA_TRIGGER, triggerType);
        fullScreenIntent.putExtra(IncomingAlertActivity.EXTRA_URGENT, urgent);
        fullScreenIntent.putExtra(IncomingAlertActivity.EXTRA_NOTIF_ID, safeId);
        PendingIntent fullScreenPi = PendingIntent.getActivity(
                ctx, safeId + 100000, fullScreenIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        String lang = java.util.Locale.getDefault().getLanguage();
        boolean isId = "id".equalsIgnoreCase(lang) || "in".equalsIgnoreCase(lang);
        boolean isKo = "ko".equalsIgnoreCase(lang);

        String channelId = urgent ? CHANNEL_URGENT : CHANNEL_GENERAL;
        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, channelId)
                .setSmallIcon(R.drawable.ic_stat_fleet)
                .setColor(Color.parseColor("#0072DE"))
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(urgent ? NotificationCompat.CATEGORY_CALL : NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setContentIntent(openPi)
                .addAction(0, isId ? "Buka" : isKo ? "열기" : "Open", openPi)
                .addAction(0, isId ? "Matikan Suara" : isKo ? "음소거" : "Silence", stopPi);

        if (urgent) {
            builder.setFullScreenIntent(fullScreenPi, true);
        }

        nm.notify(safeId, builder.build());

        boolean screenOffOrLocked = isScreenOffOrLocked(ctx);
        if (urgent) {
            AlarmSoundPlayer.startUrgentAlarm(ctx, screenOffOrLocked || forceOverlay);
            if (screenOffOrLocked || forceOverlay) {
                try {
                    ctx.startActivity(fullScreenIntent);
                } catch (Throwable ignored) {}
            }
        } else {
            AlarmSoundPlayer.playGeneralAlert(ctx);
        }
    }

    public static void cancelNotification(Context ctx, int notifId) {
        if (notifId <= 0) return;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(notifId);
        } catch (Throwable ignored) {}
    }

    private static boolean isScreenOffOrLocked(Context ctx) {
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            boolean interactive = pm == null || pm.isInteractive();
            KeyguardManager km = (KeyguardManager) ctx.getSystemService(Context.KEYGUARD_SERVICE);
            boolean locked = km != null && km.isKeyguardLocked();
            return !interactive || locked;
        } catch (Throwable t) {
            return true;
        }
    }
}
