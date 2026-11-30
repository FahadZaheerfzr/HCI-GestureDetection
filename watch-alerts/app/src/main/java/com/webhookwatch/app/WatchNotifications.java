package com.webhookwatch.app;

import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.util.Log;

import java.util.UUID;
import java.util.function.Consumer;

final class WatchNotifications {
    static final String OPEN_ALERT = "com.webhookwatch.app.OPEN_ALERT";
    static final String ALERT_TITLE = "title";
    static final String ALERT_MESSAGE = "message";
    static final String LISTENER_CHANNEL = "listener";

    // A resumed activity owns this observer. Reads and writes happen on the main thread.
    static Consumer<NotificationServer.Alert> onAlertPosted;

    private static final AudioAttributes ALERT_AUDIO = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
    private static final AudioAttributes IN_APP_AUDIO = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
    private static MediaPlayer activeTone;

    private WatchNotifications() {}

    static Notification listener(Context context) {
        var manager = context.getSystemService(NotificationManager.class);
        var channel = new NotificationChannel(
                LISTENER_CHANNEL, "Notification listener", NotificationManager.IMPORTANCE_LOW);
        channel.setShowBadge(false);
        channel.setSound(null, null);
        channel.enableVibration(false);
        manager.createNotificationChannel(channel);

        var intent = new Intent(context, MainActivity.class);
        var pending = PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE);
        var notification = new Notification.Builder(context, LISTENER_CHANNEL)
                .setSmallIcon(R.drawable.ic_webhook)
                .setContentTitle("Notification listener is on")
                .setContentText("Tap to manage the listener")
                .setContentIntent(pending)
                .setShowWhen(false)
                .setLocalOnly(true)
                .setOngoing(true);
        if (Build.VERSION.SDK_INT >= 31) {
            notification.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }
        return notification.build();
    }

    static boolean post(Context context, NotificationServer.Alert alert, boolean test) {
        var manager = context.getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) {
            return false;
        }

        var preferences = WatchPreferences.open(context);
        // Read a single snapshot so one request uses one pair of settings.
        var settings = preferences.getAll();
        boolean sound = Boolean.TRUE.equals(settings.get(WatchPreferences.SOUND));
        boolean vibration = !Boolean.FALSE.equals(settings.get(WatchPreferences.VIBRATION));
        String channelId = "alerts_silent_still";
        if (manager.getNotificationChannel(channelId) == null) {
            var channel = new NotificationChannel(channelId,
                    "Watch alerts", NotificationManager.IMPORTANCE_HIGH);
            channel.setSound(null, ALERT_AUDIO);
            channel.enableVibration(false);
            manager.createNotificationChannel(channel);
        }
        if (manager.getNotificationChannel(channelId).getImportance() == NotificationManager.IMPORTANCE_NONE) {
            return false;
        }

        String id = UUID.randomUUID().toString();
        var intent = new Intent(context, MainActivity.class)
                .setAction(OPEN_ALERT)
                .setData(Uri.fromParts("webhookwatch", id, null))
                .putExtra(ALERT_TITLE, alert.title())
                .putExtra(ALERT_MESSAGE, alert.message());
        var pending = PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE);
        var notification = new Notification.Builder(context, channelId)
                .setSmallIcon(R.drawable.ic_webhook)
                .setContentTitle(alert.title())
                .setContentText(alert.message())
                .setStyle(new Notification.BigTextStyle().bigText(alert.message()))
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setLocalOnly(true)
                .setAutoCancel(true)
                .setContentIntent(pending)
                .build();

        manager.notify(id, 1, notification);
        if (!test) {
            preferences.edit()
                    .putString(WatchPreferences.LAST_TITLE, alert.title())
                    .putString(WatchPreferences.LAST_MESSAGE, alert.message())
                    .putLong(WatchPreferences.LAST_TIME, System.currentTimeMillis())
                    .apply();
        }
        context.getMainExecutor().execute(() -> {
            Context app = context.getApplicationContext();
            boolean inApp = onAlertPosted != null
                    && app.getSystemService(PowerManager.class).isInteractive()
                    && !app.getSystemService(KeyguardManager.class).isKeyguardLocked();
            if (manager.getCurrentInterruptionFilter() == NotificationManager.INTERRUPTION_FILTER_ALL) {
                if (sound && preferences.getBoolean(WatchPreferences.SOUND, false)) {
                    playAudio(app, inApp);
                }
                if (vibration && preferences.getBoolean(WatchPreferences.VIBRATION, true)) {
                    vibrate(app, inApp);
                }
            }
            if (!test && onAlertPosted != null) {
                onAlertPosted.accept(alert);
            }
        });
        return true;
    }

    private static void playAudio(Context context, boolean inApp) {
        var audio = context.getSystemService(AudioManager.class);
        int stream = inApp ? AudioManager.STREAM_SYSTEM : AudioManager.STREAM_NOTIFICATION;
        if (audio.getRingerMode() != AudioManager.RINGER_MODE_NORMAL
                || audio.getStreamVolume(stream) == 0) {
            return;
        }

        stopAudio();
        try {
            activeTone = MediaPlayer.create(context, R.raw.alert_tone, inApp ? IN_APP_AUDIO : ALERT_AUDIO, 0);
            if (activeTone == null) {
                Log.w("WatchAlerts", "Could not load the alert sound");
                return;
            }
            activeTone.setOnCompletionListener(WatchNotifications::releaseAudio);
            activeTone.setOnErrorListener((player, what, extra) -> {
                releaseAudio(player);
                return true;
            });
            activeTone.start();
        } catch (RuntimeException e) {
            stopAudio();
            Log.w("WatchAlerts", "Could not play the alert sound", e);
        }
    }

    @SuppressWarnings("deprecation")
    private static void vibrate(Context context, boolean inApp) {
        var vibrator = context.getSystemService(Vibrator.class);
        var audio = context.getSystemService(AudioManager.class);
        if (vibrator == null || !vibrator.hasVibrator() || audio.getRingerMode() == AudioManager.RINGER_MODE_SILENT) {
            return;
        }
        if (inApp && Settings.System.getInt(context.getContentResolver(),
                Settings.System.HAPTIC_FEEDBACK_ENABLED, 1) == 0) {
            return;
        }
        var effect = VibrationEffect.createWaveform(new long[]{0, 320, 100, 320}, -1);
        if (Build.VERSION.SDK_INT >= 33) {
            int usage = inApp ? VibrationAttributes.USAGE_TOUCH : VibrationAttributes.USAGE_NOTIFICATION;
            vibrator.vibrate(effect, VibrationAttributes.createForUsage(usage));
        } else {
            vibrator.vibrate(effect, inApp ? IN_APP_AUDIO : ALERT_AUDIO);
        }
    }

    static void stopVibration(Context context) {
        var vibrator = context.getSystemService(Vibrator.class);
        if (vibrator != null) vibrator.cancel();
    }

    static void stopAudio() {
        if (activeTone != null) {
            activeTone.release();
            activeTone = null;
        }
    }

    private static void releaseAudio(MediaPlayer player) {
        if (activeTone == player) stopAudio();
    }
}
