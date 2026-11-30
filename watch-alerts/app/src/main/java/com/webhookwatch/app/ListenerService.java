package com.webhookwatch.app;

import android.app.Service;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import java.io.IOException;
import java.net.Inet4Address;

public final class ListenerService extends Service {
    private static final int NOTIFICATION_ID = 10;

    record State(int port, String baseUrl, String error, WatchSocket.Status socketStatus) {
        State(int port, String baseUrl, String error) {
            this(port, baseUrl, error, WatchSocket.Status.OFF);
        }

        boolean listening() {
            return port != 0 || socketStatus != WatchSocket.Status.OFF;
        }
    }

    // Status and its observer belong to the main thread and are never persisted.
    static State state = new State(0, null, null);
    static Runnable onStateChanged;

    private NotificationServer server;
    private WatchSocket client;
    private DevicePairing pairing;
    private ConnectivityManager connectivity;
    private ConnectivityManager.NetworkCallback wifiRequest;
    private Network wifi;
    private String error;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (server != null || client != null) {
            return START_STICKY;
        }
        startForeground(NOTIFICATION_ID, WatchNotifications.listener(this));
        if (ServerConfig.exists(this)) {
            try {
                var config = ServerConfig.load(this);
                client = new WatchSocket(config,
                        status -> publish(new State(0, null, null, status)),
                        alert -> WatchNotifications.post(this, alert, false));
                client.start();
                return START_STICKY;
            } catch (IOException e) {
                error = e.getMessage();
                publish(new State(0, null, error));
                stopSelf(startId);
                return START_NOT_STICKY;
            }
        }

        var preferences = WatchPreferences.open(this);
        pairing = WatchPreferences.pairing(preferences);
        int port = preferences.getInt(WatchPreferences.PORT, WatchPreferences.DEFAULT_PORT);
        server = new NotificationServer(port, pairing,
                alert -> WatchNotifications.post(this, alert, false));
        try {
            server.start();
        } catch (IOException e) {
            error = "Couldn’t open port " + port + ".";
            publish(new State(0, null, error));
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        publish(new State(port, null, null));

        // Keep the watch on Wi-Fi for this user-started session, even when paired.
        connectivity = getSystemService(ConnectivityManager.class);
        wifiRequest = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onLinkPropertiesChanged(Network network, LinkProperties properties) {
                if (wifiRequest != this) {
                    return;
                }
                wifi = network;
                String baseUrl = null;
                for (LinkAddress link : properties.getLinkAddresses()) {
                    if (link.getAddress() instanceof Inet4Address address) {
                        baseUrl = "http://" + address.getHostAddress() + ":" + port;
                        break;
                    }
                }
                publish(new State(port, baseUrl, null));
            }

            @Override
            public void onLost(Network network) {
                if (wifiRequest == this && network.equals(wifi)) {
                    wifi = null;
                    publish(new State(port, null, null));
                }
            }
        };
        var request = new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .build();
        connectivity.requestNetwork(request, wifiRequest, new Handler(Looper.getMainLooper()));
        return START_STICKY;
    }

    private static void publish(State next) {
        state = next;
        if (onStateChanged != null) {
            onStateChanged.run();
        }
    }

    @Override
    public void onDestroy() {
        if (wifiRequest != null) {
            connectivity.unregisterNetworkCallback(wifiRequest);
            wifiRequest = null;
        }
        if (server != null) {
            server.stop();
        }
        if (client != null) {
            client.stop();
        }
        if (pairing != null) {
            pairing.cancel();
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        publish(new State(0, null, error));
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
