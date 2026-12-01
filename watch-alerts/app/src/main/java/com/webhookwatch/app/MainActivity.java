package com.webhookwatch.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.text.LineBreaker;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.Layout;
import android.view.Gravity;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.WriterException;
import com.google.zxing.qrcode.QRCodeWriter;

import java.io.IOException;
import java.text.DateFormat;
import java.util.Date;
import java.util.Objects;
import java.util.function.Consumer;

import static com.webhookwatch.app.WatchPreferences.*;

public final class MainActivity extends Activity {
    private static final int BACKGROUND = 0xFF17132D;
    private static final int BACKGROUND_BOTTOM = 0xFF251A39;
    private static final int SURFACE = 0xFF32254A;
    private static final int SURFACE_EDGE = 0xFF4F3E69;
    private static final int FOREGROUND = 0xFFF9F2FF;
    private static final int MUTED = 0xFFCBBFDD;
    private static final int ACCENT = 0xFFC9BEFF;
    private static final int INK = 0xFF262042;
    private static final int PEACH = 0xFFFFC5AE;
    private static final int PLUM = 0xFF4C2B4D;
    private static final int ALERT_INK = 0xFF321C38;
    private static final int ALERT_BACKGROUND = 0xFFFFF1E8;
    private static final int ALERT_BOTTOM = 0xFFFFD5C2;
    private static final int REQUEST_NOTIFICATIONS = 1;

    private enum Page { HOME, CONNECT, SETTINGS, ALERT }
    private enum Action { START, TEST }

    private SharedPreferences preferences;
    private DevicePairing pairing;
    private boolean serverConfigured;
    private boolean serverPaused;
    private boolean serverPermissionRequested;
    private ScrollView scroll;
    private LinearLayout content;
    private Page page = Page.HOME;
    private Action pendingAction;
    private boolean starting;
    private boolean stopping;
    private boolean waitingForCode;
    private boolean backRegistered;
    private OnBackInvokedCallback backCallback;
    private NotificationServer.Alert openAlert;
    private Page alertReturnPage = Page.HOME;

    private Button homeAction;
    private Button deviceButton;
    private TextView status;
    private TextView latestTitle;
    private TextView latestMessage;
    private TextView latestTime;
    private TextView connectionStatus;
    private ImageView pairingQr;
    private String pairingQrUrl;
    private TextView pairingCode;
    private TextView pairingAddress;
    private Button pairingAction;
    private TextView replacementNote;
    private Button disconnect;
    private Button notificationSettings;
    private TextView testResult;
    private Boolean testPosted;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable codeExpired = this::refreshConnection;
    private final Consumer<NotificationServer.Alert> alertObserver = alert -> {
        if (getSystemService(PowerManager.class).isInteractive()) {
            showAlert(alert);
        }
    };

    private final Runnable stateObserver = () -> {
        starting = false;
        stopping = false;
        refreshScreenAwake();
        refreshConnection();
    };
    private final SharedPreferences.OnSharedPreferenceChangeListener preferenceObserver =
            (prefs, key) -> {
                if (page == Page.HOME && LAST_TIME.equals(key)) {
                    refreshLatest();
                } else if (CREDENTIAL.equals(key)) {
                    refreshConnection();
                }
            };

    @Override
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        preferences = WatchPreferences.open(this);
        pairing = WatchPreferences.pairing(preferences);
        serverConfigured = ServerConfig.exists(this);
        if (saved != null) {
            serverPaused = saved.getBoolean("server_paused");
            serverPermissionRequested = saved.getBoolean("server_permission_requested");
        }
        if (Build.VERSION.SDK_INT >= 33) {
            backCallback = this::goBack;
        }
        if (saved != null && saved.getString("pending") != null) {
            pendingAction = Action.valueOf(saved.getString("pending"));
        }
        if (saved != null && saved.containsKey("test_posted")) {
            testPosted = saved.getBoolean("test_posted");
        }
        if (saved != null && saved.containsKey("alert_title")) {
            openAlert = new NotificationServer.Alert(saved.getString("alert_title"), saved.getString("alert_message"));
            alertReturnPage = Page.valueOf(saved.getString("alert_return_page"));
            show(Page.ALERT);
        } else if (saved != null && saved.getBoolean("settings")) {
            show(Page.SETTINGS);
        } else if (saved != null && saved.getBoolean("connect")) {
            show(Page.CONNECT);
        } else {
            open(getIntent());
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putBoolean("settings", page == Page.SETTINGS);
        outState.putBoolean("connect", page == Page.CONNECT);
        outState.putBoolean("server_paused", serverPaused);
        outState.putBoolean("server_permission_requested", serverPermissionRequested);
        if (testPosted != null) {
            outState.putBoolean("test_posted", testPosted);
        }
        if (page == Page.ALERT) {
            outState.putString("alert_title", openAlert.title());
            outState.putString("alert_message", openAlert.message());
            outState.putString("alert_return_page", alertReturnPage.name());
        }
        if (pendingAction != null) {
            outState.putString("pending", pendingAction.name());
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (Intent.ACTION_MAIN.equals(intent.getAction())) {
            serverPaused = false;
        }
        open(intent);
    }

    @Override
    protected void onStart() {
        super.onStart();
        ListenerService.onStateChanged = stateObserver;
        preferences.registerOnSharedPreferenceChangeListener(preferenceObserver);
        refreshConnection();
        if (page == Page.HOME) {
            refreshLatest();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        WatchNotifications.onAlertPosted = alertObserver;
        if (page == Page.SETTINGS) {
            refreshPermission();
        } else if (page == Page.CONNECT) {
            refreshConnection();
        }
        startConfiguredServer();
    }

    @Override
    protected void onPause() {
        if (WatchNotifications.onAlertPosted == alertObserver) {
            WatchNotifications.onAlertPosted = null;
        }
        super.onPause();
    }

    @Override
    protected void onStop() {
        handler.removeCallbacks(codeExpired);
        if (ListenerService.onStateChanged == stateObserver) {
            ListenerService.onStateChanged = null;
        }
        preferences.unregisterOnSharedPreferenceChangeListener(preferenceObserver);
        super.onStop();
    }

    private void open(Intent intent) {
        if (WatchNotifications.OPEN_ALERT.equals(intent.getAction())) {
            String title = intent.getStringExtra(WatchNotifications.ALERT_TITLE);
            String message = intent.getStringExtra(WatchNotifications.ALERT_MESSAGE);
            if (title != null && message != null && title.length() <= 80 && message.length() <= 1000) {
                showAlert(new NotificationServer.Alert(title, message));
                return;
            }
        }
        show(Page.HOME);
    }

    private void showAlert(NotificationServer.Alert alert) {
        if (page != Page.ALERT) {
            alertReturnPage = page;
        }
        openAlert = alert;
        show(Page.ALERT);
    }

    private void goBack() {
        if (page == Page.ALERT) {
            setIntent(new Intent(this, MainActivity.class));
            show(alertReturnPage);
        } else {
            goHome();
        }
    }

    private void goHome() {
        setIntent(new Intent(this, MainActivity.class));
        show(Page.HOME);
    }

    // Android 13 and later use the OnBackInvokedCallback registered in show().
    @SuppressLint("GestureBackNavigation")
    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (page == Page.HOME) {
            super.onBackPressed();
        } else {
            goBack();
        }
    }

    private void show(Page next) {
        if (serverConfigured && next == Page.CONNECT) next = Page.HOME;
        Page previous = page == Page.ALERT ? alertReturnPage : page;
        if (previous == Page.CONNECT && next != Page.CONNECT && next != Page.ALERT) {
            pairing.cancel();
            waitingForCode = false;
            handler.removeCallbacks(codeExpired);
        }
        page = next;
        if (Build.VERSION.SDK_INT >= 33) {
            var dispatcher = getOnBackInvokedDispatcher();
            if (next != Page.HOME && !backRegistered) {
                dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, backCallback);
                backRegistered = true;
            } else if (next == Page.HOME && backRegistered) {
                dispatcher.unregisterOnBackInvokedCallback(backCallback);
                backRegistered = false;
            }
        }

        boolean alert = page == Page.ALERT;
        boolean settings = page == Page.SETTINGS;
        refreshScreenAwake();
        int background = alert ? ALERT_BACKGROUND : BACKGROUND;
        getWindow().setBackgroundDrawable(new ColorDrawable(background));

        scroll = new ScrollView(this);
        scroll.setBackground(new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                new int[]{background, alert ? ALERT_BOTTOM : BACKGROUND_BOTTOM}));
        scroll.setFillViewport(true);
        scroll.setVerticalScrollBarEnabled(false);
        scroll.setClipToPadding(false);

        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity((alert ? Gravity.CENTER_VERTICAL : Gravity.TOP) | Gravity.CENTER_HORIZONTAL);
        var screen = getResources().getConfiguration();
        int side = dp(!screen.isScreenRound() ? 14 : settings ? 24 : Math.round(screen.screenWidthDp * 0.115f));
        float topFraction = page == Page.HOME ? 0.105f : 0.12f;
        int top = dp(settings ? 31 : screen.isScreenRound() ? Math.round(screen.screenHeightDp * topFraction) : 16);
        int bottom = dp(settings ? 32 : screen.isScreenRound() ? Math.round(screen.screenHeightDp * 0.15f) : 16);
        content.setPadding(side, top, side, bottom);
        scroll.setOnApplyWindowInsetsListener((view, insets) -> {
            var safe = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            content.setPadding(Math.max(side, safe.left), Math.max(top, safe.top),
                    Math.max(side, safe.right), Math.max(bottom, safe.bottom));
            return insets;
        });
        scroll.addView(content);
        setContentView(scroll);

        switch (page) {
            case HOME -> buildHome();
            case CONNECT -> buildConnection();
            case SETTINGS -> buildSettings();
            case ALERT -> buildAlert();
        }
    }

    private void refreshScreenAwake() {
        if (page == Page.ALERT || (serverConfigured && ListenerService.state.listening())) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
    }

    private void buildHome() {
        heading(getString(R.string.app_name));
        status = label("", 13, MUTED);
        status.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        status.setPadding(dp(13), dp(3), dp(13), dp(3));
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        var statusLayout = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        statusLayout.topMargin = dp(4);
        content.addView(status, statusLayout);

        if (serverConfigured) {
            var settings = button("Settings", true, () -> show(Page.SETTINGS));
            homeAction = button("Disconnect", false, this::stopListener);
            styleButton(homeAction, PLUM, PEACH);
            var screen = getResources().getConfiguration();
            if (screen.screenWidthDp >= 210 && screen.fontScale <= 1.12f) {
                var actions = new LinearLayout(this);
                actions.setGravity(Gravity.CENTER);
                actions.addView(settings, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
                var disconnectLayout = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
                disconnectLayout.setMarginStart(dp(6));
                actions.addView(homeAction, disconnectLayout);
                add(actions, 7);
            } else {
                add(settings, 7);
                add(homeAction, 5);
            }
        } else {
            homeAction = button("", true, () -> {
                if (pairing.hasDevice()) {
                    toggleListener();
                } else {
                    openConnection();
                }
            });
            add(homeAction, 8);
            add(button("Settings", false, () -> show(Page.SETTINGS)), 5);
            deviceButton = button("", false, () -> {
                if (pairing.hasDevice()) {
                    openConnection();
                } else {
                    toggleListener();
                }
            });
            add(deviceButton, 5);
        }

        var card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(16), dp(8), dp(16), dp(10));
        var border = round(SURFACE, 19);
        border.setStroke(dp(1), SURFACE_EDGE);
        card.setBackground(border);
        var latest = label("Latest alert", 12, ACCENT);
        latest.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        latest.setAccessibilityHeading(true);
        latest.setGravity(Gravity.START);
        latestTitle = label("", 16, FOREGROUND);
        latestTitle.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        latestMessage = label("", 14, FOREGROUND);
        latestTime = label("", 12, MUTED);
        latestTitle.setGravity(Gravity.START);
        latestMessage.setGravity(Gravity.START);
        latestTime.setGravity(Gravity.START);
        latest.setIncludeFontPadding(false);
        latestTitle.setIncludeFontPadding(false);
        latestMessage.setIncludeFontPadding(false);
        latestTime.setPadding(0, dp(4), 0, 0);
        card.addView(latest);
        card.addView(latestTitle);
        card.addView(latestMessage);
        card.addView(latestTime);
        add(card, 7);
        refreshLatest();
        refreshConnection();
    }

    private void buildSettings() {
        var title = label("Settings", 18, FOREGROUND);
        title.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        title.setAccessibilityHeading(true);
        add(title, 0);

        var alerts = label("Alerts", 12, ACCENT);
        alerts.setAccessibilityHeading(true);
        add(alerts, 14);

        add(toggle("Sound", SOUND, false), 3);
        add(toggle("Vibration", VIBRATION, true), 4);
        add(settingsButton("Send test alert", () -> withPermission(Action.TEST)), 5);

        testResult = label("", 13, MUTED);
        testResult.setBackground(round(SURFACE, 15));
        testResult.setPadding(dp(10), dp(10), dp(10), dp(10));
        testResult.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        testResult.setVisibility(View.GONE);
        add(testResult, 5);

        notificationSettings = settingsButton("", this::openSystemNotificationSettings);
        add(notificationSettings, 4);
        add(settingsButton("Back", this::goHome), 14);
        if (testPosted == null) {
            refreshPermission();
        } else {
            showTestResult(testPosted);
        }
    }

    private void openConnection() {
        show(Page.CONNECT);
        if (!pairing.hasDevice()) {
            requestPairingCode();
        }
    }

    private void buildConnection() {
        heading("Connect device");
        pairingQr = new ImageView(this);
        pairingQr.setContentDescription(getString(R.string.pairing_qr_description));
        pairingQr.setScaleType(ImageView.ScaleType.CENTER_INSIDE);
        pairingQr.setVisibility(View.GONE);
        pairingQrUrl = null;
        var screen = getResources().getConfiguration();
        int size = dp(Math.min(104, Math.min(screen.screenWidthDp, screen.screenHeightDp) / 2));
        var qrLayout = new LinearLayout.LayoutParams(size, size);
        qrLayout.gravity = Gravity.CENTER_HORIZONTAL;
        qrLayout.topMargin = dp(4);
        content.addView(pairingQr, qrLayout);

        pairingCode = label("", 20, ACCENT);
        pairingCode.setTypeface(Typeface.MONOSPACE);
        add(pairingCode, 4);
        connectionStatus = label("", 13, MUTED);
        connectionStatus.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        add(connectionStatus, 4);
        pairingAddress = label("", 13, FOREGROUND);
        add(pairingAddress, 7);
        pairingAction = button("", true, this::requestPairingCode);
        add(pairingAction, 8);
        replacementNote = label("A new pairing replaces the current token.", 12, MUTED);
        add(replacementNote, 4);
        disconnect = button("Disconnect device", false, this::confirmDisconnect);
        add(disconnect, 5);
        add(button("Back", false, this::goHome), 14);
        refreshConnection();
    }

    private void requestPairingCode() {
        waitingForCode = true;
        if (!ListenerService.state.listening()) {
            withPermission(Action.START);
        }
        refreshConnection();
    }

    private void buildAlert() {
        var mark = new ImageView(this);
        mark.setImageResource(R.drawable.watch_alerts_mark);
        mark.setBackground(round(PLUM, 19));
        mark.setScaleType(ImageView.ScaleType.FIT_CENTER);
        mark.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        content.addView(mark, new LinearLayout.LayoutParams(dp(36), dp(36)));

        var title = label(openAlert.title(), 23, ALERT_INK);
        title.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        title.setAccessibilityHeading(true);
        add(title, 5);
        var message = label(openAlert.message(), 16, ALERT_INK);
        message.setLineSpacing(dp(2), 1f);
        add(message, 4);

        var dismiss = button(getString(R.string.dismiss_alert), false, this::goBack);
        styleButton(dismiss, PLUM, ALERT_BACKGROUND);
        var dismissLayout = new LinearLayout.LayoutParams(dp(122), LinearLayout.LayoutParams.WRAP_CONTENT);
        dismissLayout.topMargin = dp(11);
        content.addView(dismiss, dismissLayout);
    }

    private void refreshLatest() {
        String title = preferences.getString(LAST_TITLE, null);
        latestTitle.setText(title == null ? "No notifications yet" : title);
        latestMessage.setVisibility(title == null ? View.GONE : View.VISIBLE);
        latestTime.setVisibility(title == null ? View.GONE : View.VISIBLE);
        if (title != null) {
            latestMessage.setText(preferences.getString(LAST_MESSAGE, ""));
            var received = new Date(preferences.getLong(LAST_TIME, 0));
            latestTime.setText(DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(received));
        }
    }

    private void refreshConnection() {
        var state = ListenerService.state;
        if (serverConfigured) {
            if (page == Page.HOME) refreshServerConnection(state);
            return;
        }
        boolean paired = pairing.hasDevice();
        if (page == Page.HOME) {
            String text = state.error();
            if (starting) {
                text = "Starting…";
            } else if (stopping) {
                text = "Stopping…";
            } else if (text == null) {
                text = !state.listening() ? (paired ? "Listener off" : "No device connected")
                        : state.baseUrl() == null ? "Waiting for Wi‑Fi"
                        : paired ? "Listening on Wi‑Fi" : "Ready to connect";
            }
            showStatus(text, state.baseUrl() != null, state.error() != null);
            homeAction.setText(paired ? (state.listening() ? "Stop listening" : "Start listening") : "Connect device");
            homeAction.setEnabled(!starting && !stopping);
            deviceButton.setVisibility(paired || state.listening() ? View.VISIBLE : View.GONE);
            deviceButton.setText(paired ? "Device connection" : "Stop listening");
            deviceButton.setEnabled(!stopping);
        } else if (page == Page.CONNECT) {
            refreshPairing(state, paired);
        }
    }

    private void refreshServerConnection(ListenerService.State state) {
        String text = switch (state.socketStatus()) {
            case OFF -> state.error() == null ? "Disconnected" : state.error();
            case CONNECTING -> "Connecting…";
            case CONNECTED -> "Connected";
            case RECONNECTING -> "Reconnecting…";
            case REJECTED -> "Token rejected";
        };
        if (starting) text = "Connecting…";
        if (stopping) text = "Disconnecting…";
        showStatus(text, state.socketStatus() == WatchSocket.Status.CONNECTED && !stopping,
                state.error() != null || state.socketStatus() == WatchSocket.Status.REJECTED);
        homeAction.setVisibility(state.listening() ? View.VISIBLE : View.GONE);
        homeAction.setEnabled(!stopping);
    }

    private void showStatus(String text, boolean connected, boolean error) {
        status.setText(text);
        status.setTextColor(error ? PEACH : connected ? ACCENT : MUTED);
        status.setBackground(round(error ? PLUM : connected ? SURFACE_EDGE : SURFACE, 20));
    }

    private void refreshPairing(ListenerService.State state, boolean paired) {
        handler.removeCallbacks(codeExpired);
        String url = state.baseUrl();
        if (waitingForCode && url != null) {
            pairing.start();
            waitingForCode = false;
        }
        var challenge = url == null ? null : pairing.activeChallenge();
        String pairingUrl = challenge == null ? null : url + NotificationServer.PAIR_PATH;
        updatePairingQr(pairingUrl);

        pairingCode.setVisibility(challenge == null ? View.GONE : View.VISIBLE);
        pairingAddress.setVisibility(url != null && (challenge != null || paired) ? View.VISIBLE : View.GONE);
        if (challenge != null) {
            connectionStatus.setText("Code valid for 2 minutes");
            pairingCode.setText(challenge.code());
            pairingAddress.setText(getString(R.string.pairing_address, pairingUrl));
            handler.postDelayed(codeExpired, Math.max(1, challenge.expiresAt() - SystemClock.elapsedRealtime()));
        } else if (waitingForCode && state.listening()) {
            connectionStatus.setText("Waiting for Wi‑Fi");
        } else if (starting) {
            connectionStatus.setText("Starting listener…");
        } else {
            connectionStatus.setText(state.error() != null ? state.error()
                    : paired ? "Device connected" : "No active pairing code");
        }

        if (challenge == null && paired && url != null) {
            pairingAddress.setText(getString(R.string.socket_address, "ws://" + url.substring("http://".length()) + NotificationServer.SOCKET_PATH));
        }

        pairingAction.setText(challenge != null ? "Get new code" : paired ? "Pair new device" : "Get pairing code");
        pairingAction.setEnabled(!starting && !(waitingForCode && state.listening()));
        replacementNote.setVisibility(paired ? View.VISIBLE : View.GONE);
        disconnect.setVisibility(paired ? View.VISIBLE : View.GONE);
    }

    private void updatePairingQr(String pairingUrl) {
        if (Objects.equals(pairingQrUrl, pairingUrl)) {
            return;
        }
        pairingQrUrl = pairingUrl;
        pairingQr.setImageDrawable(null);
        pairingQr.setVisibility(View.GONE);
        if (pairingUrl == null) {
            return;
        }

        int size = pairingQr.getLayoutParams().width;
        try {
            var matrix = new QRCodeWriter().encode(pairingUrl, BarcodeFormat.QR_CODE, size, size);
            var pixels = new int[size * size];
            for (int y = 0; y < size; y++) {
                for (int x = 0; x < size; x++) {
                    pixels[y * size + x] = matrix.get(x, y) ? Color.BLACK : Color.WHITE;
                }
            }
            var bitmap = Bitmap.createBitmap(pixels, size, size, Bitmap.Config.ARGB_8888);
            bitmap.setDensity(Bitmap.DENSITY_NONE);
            pairingQr.setImageBitmap(bitmap);
            pairingQr.setVisibility(View.VISIBLE);
        } catch (WriterException e) {
            // The address stays available as text if the QR code cannot be generated.
        }
    }

    private void refreshPermission() {
        boolean enabled = notificationsEnabled();
        notificationSettings.setText(enabled ? R.string.notification_settings : R.string.allow_notifications);
        notificationSettings.setVisibility(enabled && !Boolean.FALSE.equals(testPosted) ? View.GONE : View.VISIBLE);
    }

    private void showTestResult(boolean posted) {
        testPosted = posted;
        if (page != Page.SETTINGS) {
            return;
        }

        testResult.setText(posted ? R.string.test_alert_sent : R.string.test_alert_blocked);
        testResult.setTextColor(posted ? ACCENT : PEACH);
        testResult.setVisibility(View.VISIBLE);
        refreshPermission();

        var result = testResult;
        var settingsScroll = scroll;
        result.post(() -> settingsScroll.smoothScrollTo(0,
                result.getTop() - (settingsScroll.getHeight() - result.getHeight()) / 2));
    }

    private boolean notificationsEnabled() {
        return getSystemService(NotificationManager.class).areNotificationsEnabled();
    }

    private void toggleListener() {
        if (ListenerService.state.listening()) {
            stopListener();
        } else {
            withPermission(Action.START);
        }
    }

    private void stopListener() {
        if (!ListenerService.state.listening() || stopping) return;
        serverPaused = serverConfigured;
        stopping = true;
        refreshConnection();
        if (!stopService(new Intent(this, ListenerService.class))) {
            stateObserver.run();
        }
    }

    private void startConfiguredServer() {
        var state = ListenerService.state;
        if (!serverConfigured || serverPaused || starting || stopping || pendingAction != null
                || state.listening() || state.error() != null) return;

        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            if (serverPermissionRequested) return;
            serverPermissionRequested = true;
        }
        withPermission(Action.START);
    }

    private void withPermission(Action action) {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            pendingAction = action;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQUEST_NOTIFICATIONS);
        } else if (notificationsEnabled()) {
            perform(action);
        } else if (action == Action.TEST) {
            showTestResult(false);
        } else {
            openSystemNotificationSettings();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(requestCode, permissions, grants);
        if (requestCode == REQUEST_NOTIFICATIONS) {
            Action action = pendingAction;
            pendingAction = null;
            if (page == Page.SETTINGS) {
                refreshPermission();
            }
            if (grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED && action != null) {
                perform(action);
            } else if (action == Action.TEST) {
                showTestResult(false);
            } else {
                Toast.makeText(this, "Allow notifications in Settings to receive alerts.", Toast.LENGTH_SHORT).show();
            }
        }
    }

    private void perform(Action action) {
        if (action == Action.START) {
            starting = true;
            refreshConnection();
            startForegroundService(new Intent(this, ListenerService.class));
        } else {
            var alert = new NotificationServer.Alert("Test alert", "This checks your watch’s alert settings.");
            if (WatchNotifications.post(this, alert, true)) {
                testPosted = true;
                showAlert(alert);
            } else {
                showTestResult(false);
            }
        }
    }

    private void openSystemNotificationSettings() {
        startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
    }

    private void confirmDisconnect() {
        var dialog = new AlertDialog.Builder(this).setTitle("Disconnect device?")
                .setMessage("The current token will stop working.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Disconnect", (confirmation, which) -> {
                    waitingForCode = false;
                    new Thread(() -> {
                        try {
                            pairing.disconnect();
                        } catch (IOException e) {
                            runOnUiThread(() -> Toast.makeText(this, e.getMessage(), Toast.LENGTH_SHORT).show());
                        }
                    }, "Disconnect device").start();
                })
                .create();
        dialog.show();
        for (int action : new int[]{AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE}) {
            var button = dialog.getButton(action);
            button.setGravity(Gravity.CENTER);
            button.setAllCaps(false);
        }
    }

    private Switch toggle(String text, String key, boolean initial) {
        var control = new Switch(this);
        control.setText(text);
        control.setTextColor(FOREGROUND);
        control.setTextSize(15);
        control.setMinHeight(dp(48));
        control.setPadding(dp(9), 0, dp(9), 0);
        control.setBackground(ripple(SURFACE, FOREGROUND, 15));
        int[][] states = {{android.R.attr.state_checked}, {}};
        control.setThumbTintList(new ColorStateList(states, new int[]{ACCENT, MUTED}));
        control.setTrackTintList(new ColorStateList(states, new int[]{0xFF7763B3, 0xFF554768}));
        control.setChecked(preferences.getBoolean(key, initial));
        control.setOnCheckedChangeListener((button, checked) -> {
            preferences.edit().putBoolean(key, checked).apply();
            if (SOUND.equals(key) && !checked) WatchNotifications.stopAudio();
            if (VIBRATION.equals(key) && !checked) WatchNotifications.stopVibration(this);
        });
        return control;
    }

    private Button settingsButton(String text, Runnable click) {
        var control = button(text, false, click);
        control.setPadding(dp(7), 0, dp(7), 0);
        return control;
    }

    private void heading(String text) {
        var view = label(text, 23, FOREGROUND);
        view.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        view.setLetterSpacing(-0.02f);
        view.setAccessibilityHeading(true);
        add(view, 0);
    }

    private TextView label(String text, int size, int color) {
        var view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setGravity(Gravity.CENTER);
        return view;
    }

    private Button button(String text, boolean primary, Runnable click) {
        var view = new Button(this);
        view.setText(text);
        view.setTextSize(14);
        view.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        view.setLetterSpacing(0);
        view.setAllCaps(false);
        view.setMinHeight(dp(48));
        view.setMinimumHeight(dp(48));
        view.setPadding(dp(5), 0, dp(5), 0);
        view.setBreakStrategy(LineBreaker.BREAK_STRATEGY_SIMPLE);
        view.setHyphenationFrequency(Layout.HYPHENATION_FREQUENCY_NONE);
        view.setBackgroundTintList(null);
        view.setStateListAnimator(null);
        styleButton(view, primary ? ACCENT : SURFACE, primary ? INK : FOREGROUND);
        view.setOnClickListener(button -> click.run());
        return view;
    }

    private void styleButton(Button button, int fill, int text) {
        button.setTextColor(text);
        button.setBackground(ripple(fill, text, 24));
    }

    private void add(View view, int topMargin) {
        var params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(topMargin);
        content.addView(view, params);
    }

    private GradientDrawable round(int color, int radius) {
        var shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }

    private RippleDrawable ripple(int color, int textColor, int radius) {
        return new RippleDrawable(ColorStateList.valueOf((textColor & 0x00FFFFFF) | 0x33000000),
                round(color, radius), null);
    }

    private int dp(int size) {
        return Math.round(size * getResources().getDisplayMetrics().density);
    }

    @Override
    public boolean onGenericMotionEvent(MotionEvent event) {
        if (event.getAction() == MotionEvent.ACTION_SCROLL
                && event.isFromSource(InputDevice.SOURCE_ROTARY_ENCODER)) {
            int amount = Math.round(-event.getAxisValue(MotionEvent.AXIS_SCROLL) * dp(36));
            scroll.smoothScrollBy(0, amount);
            return true;
        }
        return super.onGenericMotionEvent(event);
    }
}
