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
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

public class IncomingAlertActivity extends AppCompatActivity {
    public static final String ACTION_CLOSE_ALERT = "com.galaxyfleet.app.ACTION_CLOSE_ALERT";
    public static final String EXTRA_TITLE = "alert_title";
    public static final String EXTRA_BODY = "alert_body";
    public static final String EXTRA_TRIGGER = "alert_trigger";
    public static final String EXTRA_URGENT = "alert_urgent";
    public static final String EXTRA_NOTIF_ID = "alert_notif_id";

    private TextView badgeView;
    private TextView titleView;
    private TextView bodyView;
    private TextView timeView;
    private int currentNotifId = -1;

    private final BroadcastReceiver closeReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            finish();
        }
    };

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
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null) {
                km.requestDismissKeyguard(this, null);
            }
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
        root.setBackgroundColor(Color.parseColor("#060D37"));
        int pad = dp(22);
        root.setPadding(pad, pad, pad, pad);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(Color.parseColor("#0F1B54"));
        cardBg.setCornerRadius(dp(22));
        cardBg.setStroke(dp(2), Color.parseColor("#258CFB"));
        card.setBackground(cardBg);
        int cPad = dp(22);
        card.setPadding(cPad, cPad, cPad, cPad);

        badgeView = new TextView(this);
        badgeView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        badgeView.setTypeface(Typeface.DEFAULT_BOLD);
        badgeView.setTextColor(Color.WHITE);
        badgeView.setPadding(dp(12), dp(6), dp(12), dp(6));
        LinearLayout.LayoutParams badgeLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        badgeLp.bottomMargin = dp(14);
        card.addView(badgeView, badgeLp);

        titleView = new TextView(this);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        titleView.setTypeface(Typeface.DEFAULT_BOLD);
        titleView.setTextColor(Color.WHITE);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        titleLp.bottomMargin = dp(10);
        card.addView(titleView, titleLp);

        bodyView = new TextView(this);
        bodyView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        bodyView.setTextColor(Color.parseColor("#DBEAFE"));
        bodyView.setLineSpacing(dp(4), 1.0f);
        LinearLayout.LayoutParams bodyLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        bodyLp.bottomMargin = dp(14);
        card.addView(bodyView, bodyLp);

        timeView = new TextView(this);
        timeView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        timeView.setTextColor(Color.parseColor("#93C5FD"));
        LinearLayout.LayoutParams timeLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        timeLp.bottomMargin = dp(22);
        card.addView(timeView, timeLp);

        Button openBtn = new Button(this);
        openBtn.setText("BUKA GALAXYFLEET");
        openBtn.setTextColor(Color.WHITE);
        openBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        openBtn.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable openBg = new GradientDrawable();
        openBg.setColor(Color.parseColor("#0072DE"));
        openBg.setCornerRadius(dp(14));
        openBtn.setBackground(openBg);
        openBtn.setPadding(dp(16), dp(14), dp(16), dp(14));
        openBtn.setOnClickListener(v -> {
            AlarmSoundPlayer.stopAlarm(this);
            NotificationHelper.cancelNotification(this, currentNotifId);
            Intent openIntent = new Intent(this, MainActivity.class);
            openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            startActivity(openIntent);
            finish();
        });
        LinearLayout.LayoutParams openLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        openLp.bottomMargin = dp(10);
        card.addView(openBtn, openLp);

        Button dismissBtn = new Button(this);
        dismissBtn.setText("MATIKAN ALARM / TUTUP");
        dismissBtn.setTextColor(Color.parseColor("#E2E8F0"));
        dismissBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        dismissBtn.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable dismissBg = new GradientDrawable();
        dismissBg.setColor(Color.parseColor("#1E293B"));
        dismissBg.setStroke(dp(1), Color.parseColor("#475569"));
        dismissBg.setCornerRadius(dp(14));
        dismissBtn.setBackground(dismissBg);
        dismissBtn.setPadding(dp(16), dp(12), dp(16), dp(12));
        dismissBtn.setOnClickListener(v -> {
            AlarmSoundPlayer.stopAlarm(this);
            NotificationHelper.cancelNotification(this, currentNotifId);
            finish();
        });
        card.addView(dismissBtn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        root.addView(card, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        ));
        setContentView(root);
    }

    private void applyIntentData(Intent intent) {
        if (intent == null) return;
        String title = intent.getStringExtra(EXTRA_TITLE);
        String body = intent.getStringExtra(EXTRA_BODY);
        String trigger = intent.getStringExtra(EXTRA_TRIGGER);
        boolean isSos = trigger != null && trigger.toUpperCase(Locale.ROOT).contains("SOS");
        currentNotifId = intent.getIntExtra(EXTRA_NOTIF_ID, -1);

        GradientDrawable pill = new GradientDrawable();
        pill.setColor(Color.parseColor(isSos ? "#DC2626" : "#0072DE"));
        pill.setCornerRadius(dp(99));
        badgeView.setBackground(pill);
        badgeView.setText(isSos ? "DARURAT SOS • GALAXYFLEET" : "GALAXYFLEET ALERT");

        titleView.setText(title != null && !title.isEmpty() ? title : "Pembaruan Tugas / Order Masuk");
        bodyView.setText(body != null && !body.isEmpty() ? body : "Silakan buka GalaxyFleet untuk melihat detail terbaru.");
        String nowStr = new SimpleDateFormat("dd MMM yyyy • HH:mm:ss", Locale.getDefault()).format(new Date());
        timeView.setText(nowStr);
    }

    private int dp(int val) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, val, getResources().getDisplayMetrics()
        ));
    }
}
