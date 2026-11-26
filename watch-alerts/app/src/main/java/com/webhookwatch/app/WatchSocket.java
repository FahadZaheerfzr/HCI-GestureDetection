package com.webhookwatch.app;

import android.os.Handler;
import android.os.Looper;

import com.google.gson.Gson;
import com.google.gson.JsonParser;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.function.Predicate;

import okhttp3.OkHttpClient;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

final class WatchSocket {
    enum Status { OFF, CONNECTING, CONNECTED, RECONNECTING, REJECTED }

    private static final Gson GSON = new Gson();
    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.SECONDS)
            .pingInterval(15, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build();

    private final ServerConfig config;
    private final Consumer<Status> status;
    private final Predicate<NotificationServer.Alert> deliver;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable reconnect = this::open;
    private WebSocket socket;
    private boolean stopped;

    WatchSocket(ServerConfig config, Consumer<Status> status, Predicate<NotificationServer.Alert> deliver) {
        this.config = config;
        this.status = status;
        this.deliver = deliver;
    }

    void start() {
        status.accept(Status.CONNECTING);
        open();
    }

    private void open() {
        if (stopped) return;
        socket = HTTP.newWebSocket(config.request(), new WebSocketListener() {
            @Override
            public void onOpen(WebSocket source, Response response) {
                main.post(() -> {
                    if (source == socket) status.accept(Status.CONNECTED);
                });
            }

            @Override
            public void onMessage(WebSocket source, String text) {
                main.post(() -> {
                    if (source == socket) receive(text);
                });
            }

            @Override
            public void onClosing(WebSocket source, int code, String reason) {
                source.close(code, null);
            }

            @Override
            public void onClosed(WebSocket source, int code, String reason) {
                main.post(() -> disconnected(source, false));
            }

            @Override
            public void onFailure(WebSocket source, Throwable cause, Response response) {
                boolean rejected = response != null && (response.code() == 401 || response.code() == 403);
                main.post(() -> disconnected(source, rejected));
            }
        });
    }

    private void receive(String text) {
        if (text.length() > 8192 || text.getBytes(StandardCharsets.UTF_8).length > 8192) {
            return;
        }
        try {
            var alert = NotificationServer.parseAlert(text);
            var id = JsonParser.parseString(text).getAsJsonObject().get("id");
            boolean posted = deliver.test(alert);
            if (id != null && id.isJsonPrimitive() && id.getAsJsonPrimitive().isString()) {
                socket.send(GSON.toJson(Map.of("id", id.getAsString(),
                        "type", posted ? "posted" : "blocked")));
            }
        } catch (IOException | IllegalArgumentException | IllegalStateException ignored) {
            // Other server message types do not create watch alerts.
        }
    }

    private void disconnected(WebSocket source, boolean rejected) {
        if (source != socket) return;
        socket = null;
        if (rejected) {
            status.accept(Status.REJECTED);
        } else {
            status.accept(Status.RECONNECTING);
            main.postDelayed(reconnect, 2500);
        }
    }

    void stop() {
        stopped = true;
        main.removeCallbacks(reconnect);
        if (socket != null) {
            WebSocket closing = socket;
            socket = null;
            if (!closing.close(1000, "Disconnected on watch")) {
                closing.cancel();
            }
        }
    }
}
