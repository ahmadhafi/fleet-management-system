package com.galaxyfleet.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;

import java.io.File;

public final class AlarmSoundPlayer {
    private static final Object LOCK = new Object();
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static MediaPlayer mediaPlayer;
    private static PowerManager.WakeLock alertWakeLock;
    private static Runnable autoStopRunnable;

    private AlarmSoundPlayer() {}

    private static MediaPlayer createAlertPlayer(Context appCtx, String otaFileName, int fallbackRawResId, AudioAttributes attrs) {
        try {
            File otaFile = new File(new File(appCtx.getFilesDir(), "sounds"), otaFileName);
            if (otaFile.exists() && otaFile.length() > 100) {
                MediaPlayer mp = new MediaPlayer();
                mp.setAudioAttributes(attrs);
                mp.setDataSource(otaFile.getAbsolutePath());
                mp.prepare();
                return mp;
            }
        } catch (Throwable ignored) {}
        try {
            MediaPlayer mp = MediaPlayer.create(appCtx, fallbackRawResId);
            if (mp != null) {
                mp.setAudioAttributes(attrs);
            }
            return mp;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static volatile boolean urgentRinging = false;

    public static boolean isUrgentRinging() {
        return urgentRinging;
    }

    public static void startUrgentAlarm(Context ctx, boolean continuousLoop) {
        final Context appCtx = ctx.getApplicationContext();
        synchronized (LOCK) {
            stopInternal();
            urgentRinging = continuousLoop;

            try {
                PowerManager pm = (PowerManager) appCtx.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    alertWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "GalaxyFleet::UrgentAlarmWake");
                    alertWakeLock.setReferenceCounted(false);
                    alertWakeLock.acquire(continuousLoop ? 15 * 60_000L : 30_000L);
                }
            } catch (Throwable ignored) {}

            try {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build();
                MediaPlayer mp = createAlertPlayer(appCtx, "fleet_urgent_alarm.wav", R.raw.fleet_urgent_alarm, attrs);
                if (mp != null) {
                    mp.setLooping(continuousLoop);
                    mp.setVolume(1.0f, 1.0f);
                    mp.setOnCompletionListener(player -> {
                        if (continuousLoop) {
                            synchronized (LOCK) {
                                if (urgentRinging && mediaPlayer == player) {
                                    try {
                                        player.seekTo(0);
                                        player.start();
                                    } catch (Throwable ignored) {}
                                }
                            }
                        } else {
                            stopAlarm(appCtx);
                        }
                    });
                    mp.start();
                    mediaPlayer = mp;
                }
            } catch (Throwable ignored) {}

            vibratePattern(appCtx, new long[]{0, 450, 220, 450, 220, 650, 500}, continuousLoop ? 0 : -1);

            if (!continuousLoop) {
                autoStopRunnable = () -> stopAlarm(appCtx);
                MAIN_HANDLER.postDelayed(autoStopRunnable, 7_000L);
            }
        }
    }

    public static void playGeneralAlert(Context ctx) {
        final Context appCtx = ctx.getApplicationContext();
        synchronized (LOCK) {
            stopInternal();
            try {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build();
                MediaPlayer mp = createAlertPlayer(appCtx, "fleet_notify_loud.wav", R.raw.fleet_notify_loud, attrs);
                if (mp != null) {
                    mp.setLooping(false);
                    mp.setVolume(1.0f, 1.0f);
                    mp.setOnCompletionListener(player -> stopAlarm(appCtx));
                    mp.start();
                    mediaPlayer = mp;
                }
            } catch (Throwable ignored) {}

            vibratePattern(appCtx, new long[]{0, 280, 140, 320}, -1);
            autoStopRunnable = () -> stopAlarm(appCtx);
            MAIN_HANDLER.postDelayed(autoStopRunnable, 5_000L);
        }
    }

    public static void stopAlarm(Context ctx) {
        synchronized (LOCK) {
            stopInternal();
        }
        try {
            Vibrator v = getVibrator(ctx.getApplicationContext());
            if (v != null) {
                v.cancel();
            }
        } catch (Throwable ignored) {}
    }

    private static void stopInternal() {
        urgentRinging = false;
        if (autoStopRunnable != null) {
            MAIN_HANDLER.removeCallbacks(autoStopRunnable);
            autoStopRunnable = null;
        }
        if (mediaPlayer != null) {
            try {
                if (mediaPlayer.isPlaying()) {
                    mediaPlayer.stop();
                }
            } catch (Throwable ignored) {}
            try {
                mediaPlayer.release();
            } catch (Throwable ignored) {}
            mediaPlayer = null;
        }
        if (alertWakeLock != null) {
            try {
                if (alertWakeLock.isHeld()) {
                    alertWakeLock.release();
                }
            } catch (Throwable ignored) {}
            alertWakeLock = null;
        }
    }

    private static Vibrator getVibrator(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager vm = (VibratorManager) ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            return vm != null ? vm.getDefaultVibrator() : null;
        }
        return (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
    }

    @SuppressWarnings("deprecation")
    private static void vibratePattern(Context ctx, long[] pattern, int repeatIndex) {
        try {
            Vibrator vib = getVibrator(ctx);
            if (vib == null || !vib.hasVibrator()) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vib.vibrate(VibrationEffect.createWaveform(pattern, repeatIndex));
            } else {
                vib.vibrate(pattern, repeatIndex);
            }
        } catch (Throwable ignored) {}
    }
}
