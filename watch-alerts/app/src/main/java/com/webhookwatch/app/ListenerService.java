package com.webhookwatch.app;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;

import java.io.IOException;

public final class ListenerService extends Service {
    private static final int NOTIFICATION_ID = 10;

    record State(WatchSocket.Status socketStatus, String error) {
        boolean listening() {
            return socketStatus != WatchSocket.Status.OFF;
        }
    }

    // Status and its observer belong to the main thread and are never persisted.
    static State state = new State(WatchSocket.Status.OFF, null);
    static Runnable onStateChanged;

    private WatchSocket client;
    private String error;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (client != null) {
            return START_STICKY;
        }
        startForeground(NOTIFICATION_ID, WatchNotifications.listener(this));
        try {
            client = new WatchSocket(ServerConfig.loadRequest(this),
                    status -> publish(new State(status, null)),
                    alert -> WatchNotifications.post(this, alert, false));
            client.start();
            return START_STICKY;
        } catch (IOException e) {
            error = e.getMessage();
            publish(new State(WatchSocket.Status.OFF, error));
            stopSelf(startId);
            return START_NOT_STICKY;
        }
    }

    private static void publish(State next) {
        state = next;
        if (onStateChanged != null) {
            onStateChanged.run();
        }
    }

    @Override
    public void onDestroy() {
        if (client != null) {
            client.stop();
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        publish(new State(WatchSocket.Status.OFF, error));
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
