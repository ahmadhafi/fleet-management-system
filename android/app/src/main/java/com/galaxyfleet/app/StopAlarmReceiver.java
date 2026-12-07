package com.galaxyfleet.app;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class StopAlarmReceiver extends BroadcastReceiver {
    public static final String ACTION_STOP_ALARM = "com.galaxyfleet.app.ACTION_STOP_ALARM";
    public static final String ACTION_ALARM_SILENCED = "com.galaxyfleet.app.ACTION_ALARM_SILENCED";
    public static final String EXTRA_NOTIF_ID = "notif_id";

    @Override
    public void onReceive(Context context, Intent intent) {
        AlarmSoundPlayer.stopAlarm(context);
        int notifId = intent != null ? intent.getIntExtra(EXTRA_NOTIF_ID, -1) : -1;
        if (notifId > 0) {
            try {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.cancel(notifId);
                }
            } catch (Throwable ignored) {}
        }
        try {
            Intent closeOverlay = new Intent(IncomingAlertActivity.ACTION_CLOSE_ALERT);
            closeOverlay.setPackage(context.getPackageName());
            context.sendBroadcast(closeOverlay);
        } catch (Throwable ignored) {}
        try {
            Intent silenced = new Intent(ACTION_ALARM_SILENCED);
            silenced.setPackage(context.getPackageName());
            context.sendBroadcast(silenced);
        } catch (Throwable ignored) {}
    }
}
