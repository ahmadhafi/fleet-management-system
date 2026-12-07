package com.galaxyfleet.app;

import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class IncomingAlertActivity extends AppCompatActivity {
    public static final String ACTION_CLOSE_ALERT = "com.galaxyfleet.app.ACTION_CLOSE_ALERT";
    public static final String EXTRA_TITLE = "alert_title";
    public static final String EXTRA_BODY = "alert_body";
    public static final String EXTRA_TRIGGER = "alert_trigger";
    public static final String EXTRA_URGENT = "alert_urgent";
    public static final String EXTRA_NOTIF_ID = "alert_notif_id";

    private TextView badgeView;
    private TextView titleView;
    private LinearLayout detailsContainer;
    private TextView fallbackBodyView;
    private TextView timeView;
    private Button openBtn;
    private Button dismissBtn;
    private int currentNotifId = -1;

    private final BroadcastReceiver closeReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            finish();
        }
    };

    private static String sysLang() {
        String lang = Locale.getDefault().getLanguage();
        if (lang == null) return "en";
        String l = lang.toLowerCase(Locale.ROOT);
        if (l.equals("id") || l.equals("in")) return "id";
        if (l.equals("ko")) return "ko";
        return "en";
    }

    private static String tr(String idText, String koText, String enText) {
        String l = sysLang();
        if ("id".equals(l)) return idText;
        if ("ko".equals(l)) return koText;
        return enText;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        configureLockScreenWindow();
        buildUi();
        applyIntentData(getIntent());

        IntentFilter filter = new IntentFilter(ACTION_CLOSE_ALERT);
        ContextCompat.registerReceiver(this, closeReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        applyIntentData(intent);
    }

    @Override
    protected void onDestroy() {
        try {
            unregisterReceiver(closeReceiver);
        } catch (Throwable ignored) {}
        super.onDestroy();
    }

    @SuppressWarnings("deprecation")
    private void configureLockScreenWindow() {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
        window.addFlags(
                WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                        | WindowManager.LayoutParams.FLAG_ALLOW_LOCK_WHILE_SCREEN_ON
                        | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                        | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
        );
    }

    private void buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.parseColor("#060B19"));
        int pad = dp(18);
        root.setPadding(pad, dp(28), pad, dp(24));

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(false);
        scroll.setOverScrollMode(View.OVER_SCROLL_NEVER);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(Color.parseColor("#0F172A"));
        cardBg.setCornerRadius(dp(26));
        cardBg.setStroke(dp(1), Color.parseColor("#243452"));
        card.setBackground(cardBg);
        card.setPadding(dp(20), dp(20), dp(20), dp(20));

        // Top row: badge + timestamp
        LinearLayout headerRow = new LinearLayout(this);
        headerRow.setOrientation(LinearLayout.HORIZONTAL);
        headerRow.setGravity(Gravity.CENTER_VERTICAL);

        badgeView = new TextView(this);
        badgeView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        badgeView.setTypeface(Typeface.DEFAULT_BOLD);
        badgeView.setTextColor(Color.WHITE);
        badgeView.setPadding(dp(11), dp(5), dp(11), dp(5));
        headerRow.addView(badgeView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        View spacer = new View(this);
        headerRow.addView(spacer, new LinearLayout.LayoutParams(0, 1, 1f));

        timeView = new TextView(this);
        timeView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        timeView.setTextColor(Color.parseColor("#94A3B8"));
        headerRow.addView(timeView);

        LinearLayout.LayoutParams headerLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        headerLp.bottomMargin = dp(14);
        card.addView(headerRow, headerLp);

        titleView = new TextView(this);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        titleView.setTypeface(Typeface.DEFAULT_BOLD);
        titleView.setTextColor(Color.WHITE);
        titleView.setLineSpacing(dp(2), 1.0f);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        titleLp.bottomMargin = dp(14);
        card.addView(titleView, titleLp);

        // Structured details card container (Pickup, Destination, Pickup Time, Requester, Passengers)
        detailsContainer = new LinearLayout(this);
        detailsContainer.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable detailsBg = new GradientDrawable();
        detailsBg.setColor(Color.parseColor("#162036"));
        detailsBg.setCornerRadius(dp(16));
        detailsBg.setStroke(dp(1), Color.parseColor("#243452"));
        detailsContainer.setBackground(detailsBg);
        detailsContainer.setPadding(dp(14), dp(12), dp(14), dp(12));
        LinearLayout.LayoutParams detailsLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        detailsLp.bottomMargin = dp(18);
        card.addView(detailsContainer, detailsLp);

        fallbackBodyView = new TextView(this);
        fallbackBodyView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f);
        fallbackBodyView.setTextColor(Color.parseColor("#CBD5E1"));
        fallbackBodyView.setLineSpacing(dp(4), 1.0f);
        fallbackBodyView.setVisibility(View.GONE);
        LinearLayout.LayoutParams bodyLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        bodyLp.bottomMargin = dp(18);
        card.addView(fallbackBodyView, bodyLp);

        openBtn = new Button(this);
        openBtn.setText(tr("Buka GalaxyFleet", "GalaxyFleet 열기", "Open GalaxyFleet"));
        openBtn.setAllCaps(false);
        openBtn.setTextColor(Color.WHITE);
        openBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        openBtn.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable openBg = new GradientDrawable();
        openBg.setColor(Color.parseColor("#0072DE"));
        openBg.setCornerRadius(dp(14));
        openBtn.setBackground(openBg);
        openBtn.setPadding(dp(16), dp(13), dp(16), dp(13));
        openBtn.setOnClickListener(v -> openGalaxyFleetAfterUnlock());
        LinearLayout.LayoutParams openLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        openLp.bottomMargin = dp(10);
        card.addView(openBtn, openLp);

        dismissBtn = new Button(this);
        dismissBtn.setText(tr("Matikan Alarm & Tutup", "알람 끄기 및 닫기", "Silence & Dismiss"));
        dismissBtn.setAllCaps(false);
        dismissBtn.setTextColor(Color.parseColor("#CBD5E1"));
        dismissBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        dismissBtn.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable dismissBg = new GradientDrawable();
        dismissBg.setColor(Color.parseColor("#1E293B"));
        dismissBg.setStroke(dp(1), Color.parseColor("#334155"));
        dismissBg.setCornerRadius(dp(14));
        dismissBtn.setBackground(dismissBg);
        dismissBtn.setPadding(dp(16), dp(12), dp(16), dp(12));
        dismissBtn.setOnClickListener(v -> {
            AlarmSoundPlayer.stopAlarm(this);
            NotificationHelper.cancelNotification(this, currentNotifId);
            try {
                Intent silenced = new Intent(StopAlarmReceiver.ACTION_ALARM_SILENCED);
                silenced.setPackage(getPackageName());
                sendBroadcast(silenced);
            } catch (Throwable ignored) {}
            finish();
        });
        card.addView(dismissBtn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        scroll.addView(card, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        setContentView(root);
    }

    private void openGalaxyFleetAfterUnlock() {
        AlarmSoundPlayer.stopAlarm(this);
        NotificationHelper.cancelNotification(this, currentNotifId);
        try {
            Intent silenced = new Intent(StopAlarmReceiver.ACTION_ALARM_SILENCED);
            silenced.setPackage(getPackageName());
            sendBroadcast(silenced);
        } catch (Throwable ignored) {}

        KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && km != null && km.isKeyguardLocked()) {
            km.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
                @Override
                public void onDismissSucceeded() {
                    launchMainApp();
                }

                @Override
                public void onDismissCancelled() {
                    // User cancelled PIN/biometric prompt; keep alert screen visible
                }

                @Override
                public void onDismissError() {
                    launchMainApp();
                }
            });
        } else {
            launchMainApp();
        }
    }

    private void launchMainApp() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.putExtra("from_alert", true);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        startActivity(openIntent);
        finish();
    }

    private void applyIntentData(Intent intent) {
        if (intent == null) return;
        String rawTitle = intent.getStringExtra(EXTRA_TITLE);
        String rawBody = intent.getStringExtra(EXTRA_BODY);
        String trigger = intent.getStringExtra(EXTRA_TRIGGER);
        String upperTrigger = trigger != null ? trigger.toUpperCase(Locale.ROOT) : "";
        boolean isSos = upperTrigger.contains("SOS");
        boolean isAutoCancel = upperTrigger.contains("AUTO_CANCEL") || upperTrigger.contains("CANCEL");
        boolean isDriverReminder = upperTrigger.equals("DRIVER_10MIN_DEPARTURE_REMINDER");
        boolean isDepReminder = upperTrigger.contains("DEPARTURE_REMINDER");
        boolean isDispatch = upperTrigger.contains("DISPATCH_ORDER");
        currentNotifId = intent.getIntExtra(EXTRA_NOTIF_ID, -1);

        GradientDrawable pill = new GradientDrawable();
        String pillHex = isSos ? "#DC2626" : isAutoCancel ? "#B45309" : (isDepReminder && !isDriverReminder) ? "#D97706" : "#0072DE";
        pill.setColor(Color.parseColor(pillHex));
        pill.setCornerRadius(dp(99));
        badgeView.setBackground(pill);
        if (isSos) {
            badgeView.setText(tr("DARURAT SOS", "긴급 SOS", "EMERGENCY SOS"));
        } else if (isAutoCancel) {
            badgeView.setText(tr("BATAL OTOMATIS", "자동 취소", "AUTO-CANCELLED"));
        } else if (isDriverReminder) {
            badgeView.setText(tr("SIAP JEMPUT", "픽업 준비", "MOBILIZE NOW"));
        } else if (isDepReminder) {
            badgeView.setText(tr("PENGINGAT BERANGKAT", "출발 알림", "DEPARTURE REMINDER"));
        } else if (isDispatch) {
            badgeView.setText(tr("ORDER MASUK", "신규 배차", "NEW DISPATCH"));
        } else {
            badgeView.setText("GALAXYFLEET");
        }

        titleView.setText(NotificationHelper.localizeTitle(rawTitle, trigger));
        openBtn.setText(tr("Buka GalaxyFleet", "GalaxyFleet 열기", "Open GalaxyFleet"));
        dismissBtn.setText(tr("Matikan Alarm & Tutup", "알람 끄기 및 닫기", "Silence & Dismiss"));

        String nowStr = new SimpleDateFormat("dd MMM • HH:mm", Locale.getDefault()).format(new Date());
        timeView.setText(nowStr);

        String cleanedBody = replaceIsoTimestampsWithLocal(rawBody != null ? rawBody : "");
        List<String[]> parsedRows = parseStructuredRows(cleanedBody);
        detailsContainer.removeAllViews();

        if (!parsedRows.isEmpty()) {
            detailsContainer.setVisibility(View.VISIBLE);
            fallbackBodyView.setVisibility(View.GONE);
            for (int i = 0; i < parsedRows.size(); i++) {
                String[] row = parsedRows.get(i);
                addDetailRow(row[0], row[1], row[2], i < parsedRows.size() - 1);
            }
        } else {
            detailsContainer.setVisibility(View.GONE);
            fallbackBodyView.setVisibility(View.VISIBLE);
            fallbackBodyView.setText(!cleanedBody.isEmpty()
                    ? cleanedBody
                    : tr("Silakan buka GalaxyFleet untuk melihat detail terbaru.",
                         "최신 세부 정보를 보려면 GalaxyFleet를 여세요.",
                         "Open GalaxyFleet to view the latest details."));
        }
    }

    private void addDetailRow(String label, String value, String dotHex, boolean showDivider) {
        LinearLayout rowWrap = new LinearLayout(this);
        rowWrap.setOrientation(LinearLayout.VERTICAL);

        LinearLayout labelRow = new LinearLayout(this);
        labelRow.setOrientation(LinearLayout.HORIZONTAL);
        labelRow.setGravity(Gravity.CENTER_VERTICAL);

        if (dotHex != null && !dotHex.isEmpty()) {
            View dot = new View(this);
            GradientDrawable dotBg = new GradientDrawable();
            dotBg.setShape(GradientDrawable.OVAL);
            dotBg.setColor(Color.parseColor(dotHex));
            dot.setBackground(dotBg);
            LinearLayout.LayoutParams dotLp = new LinearLayout.LayoutParams(dp(8), dp(8));
            dotLp.rightMargin = dp(7);
            labelRow.addView(dot, dotLp);
        }

        TextView lblView = new TextView(this);
        lblView.setText(label);
        lblView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        lblView.setTypeface(Typeface.DEFAULT_BOLD);
        lblView.setTextColor(Color.parseColor("#93C5FD"));
        labelRow.addView(lblView);
        rowWrap.addView(labelRow);

        TextView valView = new TextView(this);
        valView.setText(value);
        valView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f);
        valView.setTypeface(Typeface.DEFAULT_BOLD);
        valView.setTextColor(Color.WHITE);
        valView.setLineSpacing(dp(2), 1.0f);
        LinearLayout.LayoutParams valLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        valLp.topMargin = dp(2);
        rowWrap.addView(valView, valLp);

        detailsContainer.addView(rowWrap);

        if (showDivider) {
            View div = new View(this);
            div.setBackgroundColor(Color.parseColor("#243452"));
            LinearLayout.LayoutParams divLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, dp(1));
            divLp.topMargin = dp(10);
            divLp.bottomMargin = dp(10);
            detailsContainer.addView(div, divLp);
        }
    }

    private List<String[]> parseStructuredRows(String text) {
        List<String[]> rows = new ArrayList<>();
        if (text == null || !text.contains(":")) return rows;
        String[] lines = text.split("\\r?\\n");
        for (String line : lines) {
            String trimmed = line.trim();
            int idx = trimmed.indexOf(':');
            if (idx <= 0 || idx >= trimmed.length() - 1) continue;
            String rawKey = trimmed.substring(0, idx).trim().toLowerCase(Locale.ROOT);
            String val = trimmed.substring(idx + 1).trim();
            if (val.isEmpty()) continue;

            if (rawKey.equals("pickup") || rawKey.equals("penjemputan")) {
                rows.add(new String[]{tr("ALAMAT PENJEMPUTAN & JARAK", "픽업 주소 및 거리", "PICKUP LOCATION & DISTANCE"), val, "#3B82F6"});
            } else if (rawKey.equals("destination") || rawKey.equals("tujuan")) {
                rows.add(new String[]{tr("ALAMAT TUJUAN & JARAK", "목적지 및 거리", "DESTINATION & DISTANCE"), val, "#F8FAFC"});
            } else if (rawKey.equals("pickup time") || rawKey.equals("waktu jemput")) {
                rows.add(new String[]{tr("WAKTU PENJEMPUTAN", "픽업 시간", "PICKUP TIME"), val, "#60A5FA"});
            } else if (rawKey.equals("requester") || rawKey.equals("pemesan")) {
                rows.add(new String[]{tr("PEMESAN", "요청자", "REQUESTER"), val, null});
            } else if (rawKey.equals("passengers") || rawKey.equals("penumpang")) {
                rows.add(new String[]{tr("DAFTAR PENUMPANG", "탑승자 명단", "PASSENGERS"), val, null});
            } else if (rawKey.equals("vehicle") || rawKey.equals("kendaraan")) {
                rows.add(new String[]{tr("KENDARAAN", "차량", "VEHICLE"), val, null});
            } else if (rawKey.equals("driver") || rawKey.equals("pengemudi")) {
                rows.add(new String[]{tr("PENGEMUDI", "운전기사", "DRIVER"), val, null});
            } else if (rawKey.equals("status")) {
                rows.add(new String[]{tr("STATUS", "상태", "STATUS"), val, "#60A5FA"});
            } else if (rawKey.equals("reason") || rawKey.equals("alasan")) {
                rows.add(new String[]{tr("ALASAN", "사유", "REASON"), val, null});
            }
        }
        return rows;
    }

    private static String replaceIsoTimestampsWithLocal(String input) {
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

    private int dp(int val) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, val, getResources().getDisplayMetrics()
        ));
    }
}
