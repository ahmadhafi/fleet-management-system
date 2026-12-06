package com.galaxyfleet.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;

public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_LOCKED_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            String token = Prefs.getAuthToken(context);
            if (token != null && !token.isEmpty()) {
                try {
                    Intent svc = new Intent(context, FleetForegroundService.class);
                    svc.setAction(FleetForegroundService.ACTION_START_OR_SYNC);
                    ContextCompat.startForegroundService(context, svc);
                } catch (Throwable ignored) {}
            }
        }
    }
}
