package com.galaxyfleet.app;

import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class NotificationHelper {
    public static final String CHANNEL_URGENT = "galaxyfleet_urgent_v3";
    public static final String CHANNEL_GENERAL = "galaxyfleet_general_v3";
    public static final String CHANNEL_SERVICE = "galaxyfleet_service_v2";

    private NotificationHelper() {}

    public static String sysLang() {
        String lang = Locale.getDefault().getLanguage();
        if (lang == null) return "en";
        String l = lang.toLowerCase(Locale.ROOT);
        if (l.equals("id") || l.equals("in")) return "id";
        if (l.equals("ko")) return "ko";
        return "en";
    }

    public static String tr(String idText, String koText, String enText) {
        String l = sysLang();
        if ("id".equals(l)) return idText;
        if ("ko".equals(l)) return koText;
        return enText;
    }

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
                tr("Order, Pengingat Berangkat & Darurat (Pop-Up)", "배차, 출발 알림 및 긴급 경보", "Dispatch, Departure Reminders & Emergency (Alarm Pop-Up)"),
                NotificationManager.IMPORTANCE_HIGH
        );
        urgentCh.setDescription(tr(
                "Notifikasi pop-up layar penuh untuk order driver, pengingat berangkat 10 menit, dan darurat SOS.",
                "기사 배차, 출발 10분 전 반복 알림 및 긴급 SOS 전체 화면 경보.",
                "Lock-screen pop-up alerts for driver dispatch, 10-min departure reminders, and SOS."
        ));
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
                tr("Pembaruan Operasional Armada", "차량 운영 업데이트", "Fleet Operations Updates"),
                NotificationManager.IMPORTANCE_HIGH
        );
        generalCh.setDescription(tr(
                "Pemberitahuan persetujuan, pengajuan, biaya operasional, dan status perjalanan GalaxyFleet.",
                "예약 승인, 요청, 운영 비용 및 운행 상태 알림.",
                "Operational alerts for approvals, requests, expenses, and trip updates."
        ));
        generalCh.enableLights(true);
        generalCh.setLightColor(Color.parseColor("#0072DE"));
        generalCh.enableVibration(true);
        generalCh.setVibrationPattern(new long[]{0, 280, 140, 320});
        generalCh.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        generalCh.setSound(null, null);
        nm.createNotificationChannel(generalCh);

        NotificationChannel serviceCh = new NotificationChannel(
                CHANNEL_SERVICE,
                tr("Layanan Latar Belakang GalaxyFleet", "GalaxyFleet 백그라운드 서비스", "GalaxyFleet Background Service"),
                NotificationManager.IMPORTANCE_LOW
        );
        serviceCh.setDescription(tr(
                "Menjaga koneksi notifikasi & GPS Driver saat layar HP mati.",
                "화면이 꺼진 상태에서도 알림 연결 및 기사 GPS를 유지합니다.",
                "Maintains notification sync and Driver GPS while screen is off."
        ));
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
        String title = isDriver
                ? tr("GalaxyFleet Driver • GPS Aktif", "GalaxyFleet 기사 • GPS 활성", "GalaxyFleet Driver • GPS Active")
                : tr("GalaxyFleet • Siaga Notifikasi", "GalaxyFleet • 알림 대기", "GalaxyFleet • Alerts Active");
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
        String displayTitle = localizeTitle(title, triggerType);
        String displayBody = cleanBodyForDisplay(body);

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
        fullScreenIntent.putExtra(IncomingAlertActivity.EXTRA_TITLE, displayTitle);
        fullScreenIntent.putExtra(IncomingAlertActivity.EXTRA_BODY, displayBody);
        fullScreenIntent.putExtra(IncomingAlertActivity.EXTRA_TRIGGER, triggerType);
        fullScreenIntent.putExtra(IncomingAlertActivity.EXTRA_URGENT, urgent);
        fullScreenIntent.putExtra(IncomingAlertActivity.EXTRA_NOTIF_ID, safeId);
        PendingIntent fullScreenPi = PendingIntent.getActivity(
                ctx, safeId + 100000, fullScreenIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        String channelId = urgent ? CHANNEL_URGENT : CHANNEL_GENERAL;
        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, channelId)
                .setSmallIcon(R.drawable.ic_stat_fleet)
                .setColor(Color.parseColor("#0072DE"))
                .setContentTitle(displayTitle)
                .setContentText(displayBody)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(displayBody))
                .setPriority(urgent ? NotificationCompat.PRIORITY_MAX : NotificationCompat.PRIORITY_HIGH)
                .setCategory(urgent ? NotificationCompat.CATEGORY_CALL : NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setContentIntent(openPi)
                .addAction(0, tr("Buka", "열기", "Open"), openPi);

        if (urgent) {
            builder.addAction(0, tr("Matikan Suara", "음소거", "Silence"), stopPi);
            builder.setDeleteIntent(stopPi);
            builder.setFullScreenIntent(fullScreenPi, true);
        }

        nm.notify(safeId, builder.build());

        boolean screenOffOrLocked = isScreenOffOrLocked(ctx);
        if (urgent) {
            AlarmSoundPlayer.startUrgentAlarm(ctx, true);
            if (screenOffOrLocked || forceOverlay) {
                try {
                    ctx.startActivity(fullScreenIntent);
                } catch (Throwable ignored) {}
            }
        } else {
            AlarmSoundPlayer.playGeneralAlert(ctx);
        }
    }

    public static String localizeTitle(String rawTitle, String triggerType) {
        String u = triggerType != null ? triggerType.toUpperCase(Locale.ROOT) : "";
        String raw = rawTitle != null ? rawTitle.trim() : "";

        // Preserve timing/plate details for reminders where helpful
        String plateSuffix = "";
        Matcher plateM = Pattern.compile("\\(([A-Z0-9\\s-]+)\\)$").matcher(raw);
        if (plateM.find()) {
            plateSuffix = " (" + plateM.group(1).trim() + ")";
        }

        if (u.contains("DISPATCH_ORDER") || u.equals("DISPATCH_REMINDER")) {
            return tr("Order Perjalanan Baru", "새 배차 요청", "New Dispatch Order");
        }
        if (u.equals("DRIVER_10MIN_DEPARTURE_REMINDER")) {
            Matcher minM = Pattern.compile("(\\d+)\\s*Min", Pattern.CASE_INSENSITIVE).matcher(raw);
            if (minM.find()) {
                String mins = minM.group(1);
                return tr(
                        "Driver Siap Jemput dalam " + mins + " Menit" + plateSuffix,
                        "출발 " + mins + "분 전 픽업 준비" + plateSuffix,
                        "Mobilize to Pickup in " + mins + " Min" + plateSuffix
                );
            }
            return tr("Waktu Penjemputan Tiba" + plateSuffix, "픽업 시간 도착" + plateSuffix, "Pickup Time Reached" + plateSuffix);
        }
        if (u.contains("10MIN_DEPARTURE_REMINDER") || u.contains("DEPARTURE_REMINDER")) {
            Matcher minM = Pattern.compile("(\\d+)\\s*Min", Pattern.CASE_INSENSITIVE).matcher(raw);
            boolean waiting = raw.toLowerCase(Locale.ROOT).contains("waiting") || raw.toLowerCase(Locale.ROOT).contains("auto-cancel");
            if (waiting && minM.find()) {
                String mins = minM.group(1);
                return tr(
                        "Mobil Menunggu (" + mins + " Mnt Sebelum Batal)",
                        "차량 대기 중 (자동 취소까지 " + mins + "분)",
                        "Car Waiting at Pickup (" + mins + " Min Left)"
                );
            }
            if (minM.find()) {
                String mins = minM.group(1);
                return tr(
                        "Mobil Berangkat dalam " + mins + " Menit" + plateSuffix,
                        "차량 출발 " + mins + "분 전" + plateSuffix,
                        "Car Departing in " + mins + " Min" + plateSuffix
                );
            }
            return tr("Pengingat Keberangkatan", "출발 알림", "Departure Reminder");
        }
        if (u.contains("DISPATCH_AUTO_CANCEL") || u.contains("DISPATCH_CANCELLED") || raw.toLowerCase(Locale.ROOT).contains("cancelled by passenger")) {
            return tr("Order Perjalanan Dibatalkan", "배차가 취소됨", "Dispatch Order Cancelled");
        }
        if (u.contains("BOOKING_AUTO_CANCEL")) {
            return tr("Booking Batal Otomatis (Tidak Hadir)", "예약 자동 취소 (미탑승)", "Booking Auto-Cancelled (No-Show)");
        }
        if (u.contains("SOS_ALERT")) {
            return tr("Peringatan Darurat SOS", "긴급 SOS 경보", "Emergency SOS Alert");
        }
        if (u.contains("SOS_UPDATED")) {
            return tr("Pembaruan Status Darurat SOS", "SOS 경보 상태 업데이트", "SOS Alert Update");
        }
        if (u.equals("PENDING_APPROVAL_REMINDER")) {
            boolean isHws = raw.toLowerCase(Locale.ROOT).contains("head of ws");
            return isHws
                    ? tr("Pengingat: Butuh Persetujuan Head of WS", "알림: Head of WS 승인 대기 중", "Reminder: Pending Head of WS Approval")
                    : tr("Pengingat: Butuh Persetujuan Fleet PIC", "알림: Fleet PIC 승인 대기 중", "Reminder: Pending Fleet PIC Approval");
        }
        if (u.contains("URGENT_TRIP_NEEDS")) {
            return tr("Permintaan Perjalanan Urgent Baru", "긴급 차량 예약 승인 요청", "Urgent Trip Approval Needed");
        }
        if (u.equals("TRIP_NEEDS_HWS_APPROVAL")) {
            return tr("Menunggu Persetujuan Head of WS", "Head of WS 승인 대기 중", "Pending Head of WS Approval");
        }
        if (u.equals("TRIP_NEEDS_PIC_APPROVAL") || u.equals("TRIP_REQUEST_SUBMITTED") || u.equals("TRIP_TRANSFERRED_NEEDS_APPROVAL")) {
            return tr("Permintaan Booking Mobil Baru", "새 차량 예약 승인 요청", "New Trip Approval Request");
        }
        if (u.equals("TRIP_APPROVED") || u.equals("TRIP_APPROVED_AND_DISPATCHED")) {
            return tr("Pesanan Mobil Disetujui", "차량 예약 승인됨", "Booking Approved & Dispatched");
        }
        if (u.equals("TRIP_STAGE_APPROVED")) {
            return tr("Disetujui Tahap 1 (Menunggu Tahap 2)", "1차 승인 완료 (최종 승인 대기)", "Stage-1 Approved");
        }
        if (u.equals("TRIP_REJECTED")) {
            return tr("Permintaan Booking Ditolak", "차량 예약 거절됨", "Booking Request Rejected");
        }
        if (u.equals("TRIP_CANCELLED_BY_REQUESTER")) {
            return tr("Booking Dibatalkan Pemesan", "요청자가 예약을 취소함", "Booking Cancelled");
        }
        if (u.equals("PASSENGER_CONFIRMED_BOARDING")) {
            return tr("Penumpang Siap di Kendaraan", "탑승객 탑승 확인", "Passenger Confirmed Boarding");
        }
        if (u.equals("NEGOTIATE_HITCHHIKE_REQUEST")) {
            return tr("Permintaan Nebeng (Hitchhike)", "동승 요청 도착", "Hitchhike Request");
        }
        if (u.equals("HITCHHIKE_ACCEPTED")) {
            return tr("Permintaan Nebeng Disetujui", "동승 요청 승인됨", "Hitchhike Accepted");
        }
        if (u.equals("HITCHHIKE_REJECTED")) {
            return tr("Permintaan Nebeng Ditolak", "동승 요청 거절됨", "Hitchhike Rejected");
        }
        if (u.equals("NEGOTIATE_CANCEL_REQUEST")) {
            return tr("Permintaan Pengalihan Slot Mobil", "차량 시간대 양도 요청", "Slot Transfer Request");
        }
        if (u.equals("CANCEL_NEGOTIATION_ACCEPTED")) {
            return tr("Pengalihan Slot Mobil Disetujui", "차량 양도 승인됨", "Slot Transfer Accepted");
        }
        if (u.equals("CANCEL_NEGOTIATION_REJECTED")) {
            return tr("Pengalihan Slot Mobil Ditolak", "차량 양도 거절됨", "Slot Transfer Rejected");
        }
        if (u.equals("BOOKING_SUBMITTED")) {
            return tr("Pengajuan Booking Terkirim", "차량 예약 제출됨", "Booking Request Submitted");
        }
        if (u.equals("BOOKING_REMINDER")) {
            return tr("Pengingat Booking Anda", "예약 출발 알림", "Booking Reminder");
        }
        if (u.equals("TRIP_STARTED")) {
            return tr("Perjalanan Dimulai", "운행 시작됨", "Trip Started");
        }
        if (u.equals("TRIP_COMPLETED")) {
            return tr("Perjalanan Selesai • Beri Penilaian", "운행 완료 • 평가하기", "Trip Completed • Rate Trip");
        }
        if (u.equals("TRIP_STOP_LOGGED")) {
            return tr("Driver Singgah Sementara", "운행 중 경유지 기록됨", "Quick Stop Logged");
        }
        if (u.equals("TRIP_STOP_CONFIRMED")) {
            return tr("Singgah Dikonfirmasi Penumpang", "경유지 확인 완료", "Quick Stop Confirmed");
        }
        if (u.contains("OPERATIONAL_FUNDS_LOW")) {
            return tr("Saldo Dana Operasional Menipis", "운영 자금 잔액 부족", "Operational Funds Low");
        }
        if (u.contains("EXPENSE") && u.contains("APPROVED")) {
            return tr("Biaya Operasional Disetujui", "운영 비용 승인됨", "Operational Expense Approved");
        }
        if (u.contains("EXPENSE") && u.contains("REJECTED")) {
            return tr("Biaya Operasional Ditolak", "운영 비용 거절됨", "Operational Expense Rejected");
        }
        if (u.contains("EXPENSE")) {
            return tr("Biaya Operasional Menunggu Persetujuan", "운영 비용 승인 대기", "Operational Expense Pending");
        }
        if (u.contains("TOPUP") && (u.contains("APPROVED") || u.contains("DIRECT"))) {
            return tr("Top-Up Dana Operasional Disetujui", "운영 자금 충전 승인됨", "Operational Top-Up Approved");
        }
        if (u.contains("TOPUP") && u.contains("REJECTED")) {
            return tr("Top-Up Dana Operasional Ditolak", "운영 자금 충전 거절됨", "Operational Top-Up Rejected");
        }
        if (u.contains("TOPUP")) {
            return tr("Permintaan Top-Up Dana Operasional", "운영 자금 충전 요청", "Operational Top-Up Request");
        }
        if (u.contains("DRIVER_HOME") && u.contains("APPROVED")) {
            return tr("Alamat Home Base Disetujui", "차고지 등록 승인됨", "Driver Home Base Approved");
        }
        if (u.contains("DRIVER_HOME") && u.contains("REJECTED")) {
            return tr("Alamat Home Base Ditolak", "차고지 등록 거절됨", "Driver Home Base Rejected");
        }
        if (u.contains("DRIVER_HOME")) {
            return tr("Persetujuan Home Base Driver", "기사 차고지 승인 요청", "Driver Home Base Request");
        }
        if (u.contains("DRIVER_STANDBY") && u.contains("REJECTED")) {
            return tr("Permintaan Standby Ditolak", "대기 요청 거절됨", "Standby Request Rejected");
        }
        if (u.contains("DRIVER_STANDBY") && (u.contains("APPROVED") || u.contains("ACTIVATED"))) {
            return tr("Status Standby Disetujui", "대기 상태 승인/활성화됨", "Standby Approved");
        }
        if (u.contains("DRIVER_STANDBY")) {
            return tr("Pembaruan Status Standby Driver", "기사 대기 상태 요청/변경", "Driver Standby Update");
        }
        if (u.equals("PRETRIP_ISSUE_FLAGGED")) {
            return tr("Temuan Masalah Cek Kendaraan Harian", "차량 일일 점검 이상 발견", "Pre-Trip Inspection Issue");
        }
        if (u.equals("DAMAGE_REPORTED")) {
            return tr("Laporan Kerusakan Kendaraan", "차량 손상 보고됨", "Vehicle Damage Reported");
        }
        if (u.equals("ETOLL_LOW_BALANCE")) {
            return tr("Peringatan Saldo e-Toll Menipis", "하이패스(e-Toll) 잔액 부족", "e-Toll Low Balance");
        }
        if (u.equals("TRIP_RATING_FLAGGED")) {
            return tr("Ulasan Perjalanan Perlu Perhatian", "운행 평가 주의 알림", "Low Trip Rating Flagged");
        }
        if (u.equals("REPORT_APPROVAL")) {
            return tr("Persetujuan Laporan Bulanan", "월간 보고서 승인 알림", "Monthly Report Approval");
        }
        if (u.equals("USER_REGISTRATION_PENDING")) {
            return tr("Pendaftaran Akun Baru Menunggu Persetujuan", "신규 회원 가입 승인 대기", "New User Registration Pending");
        }
        if (u.equals("PASSWORD_RESET_REQUESTED")) {
            return tr("Permintaan Reset Kata Sandi Baru", "비밀번호 재설정 요청", "Password Reset Requested");
        }
        if (u.contains("PASSWORD_RESET") || u.startsWith("ACCOUNT_")) {
            return tr("Pembaruan Akun GalaxyFleet", "계정 상태 업데이트", "Account Security Update");
        }
        if (!raw.isEmpty()) return raw;
        return tr("Pembaruan Armada GalaxyFleet", "GalaxyFleet 운영 알림", "GalaxyFleet Update");
    }

    public static String cleanBodyForDisplay(String input) {
        if (input == null || input.isEmpty()) return "";
        Pattern isoPat = Pattern.compile("\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2})?(?:\\.\\d+)?Z");
        Matcher m = isoPat.matcher(input);
        StringBuffer sb = new StringBuffer();
        SimpleDateFormat outFmt = new SimpleDateFormat("HH:mm, dd MMM yyyy", Locale.getDefault());
        while (m.find()) {
            String iso = m.group();
            String replacement = iso;
            try {
                String norm = iso.replaceAll("\\.\\d+Z$", "Z");
                SimpleDateFormat inFmt = new SimpleDateFormat(
                        norm.length() == 17 ? "yyyy-MM-dd'T'HH:mm'Z'" : "yyyy-MM-dd'T'HH:mm:ss'Z'",
                        Locale.US
                );
                inFmt.setTimeZone(TimeZone.getTimeZone("UTC"));
                Date d = inFmt.parse(norm);
                if (d != null) {
                    replacement = outFmt.format(d);
                }
            } catch (Throwable ignored) {}
            m.appendReplacement(sb, Matcher.quoteReplacement(replacement));
        }
        m.appendTail(sb);
        return sb.toString();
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
