package com.webhookwatch.app;

import android.os.Handler;
import android.os.Looper;

import com.google.gson.Gson;
import com.google.gson.Strictness;
import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;

import java.io.IOException;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.function.Predicate;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

final class WatchSocket {
    enum Status { OFF, CONNECTING, CONNECTED, RECONNECTING, REJECTED }

    record IncomingAlert(Alert alert, String id) {}

    private static final int MAX_MESSAGE_BYTES = 8192;
    private static final Gson GSON = new Gson();
    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.SECONDS)
            .pingInterval(15, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build();

    private final Request request;
    private final Consumer<Status> status;
    private final Predicate<Alert> deliver;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable reconnect = this::open;
    private WebSocket socket;
    private boolean stopped;

    WatchSocket(Request request, Consumer<Status> status, Predicate<Alert> deliver) {
        this.request = request;
        this.status = status;
        this.deliver = deliver;
    }

    void start() {
        status.accept(Status.CONNECTING);
        open();
    }

    private void open() {
        if (stopped) return;
        socket = HTTP.newWebSocket(request, new WebSocketListener() {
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
        try {
            var incoming = parseMessage(text);
            boolean posted = deliver.test(incoming.alert());
            if (incoming.id() != null) {
                socket.send(GSON.toJson(Map.of("id", incoming.id(),
                        "type", posted ? "posted" : "blocked")));
            }
        } catch (IOException | IllegalArgumentException | IllegalStateException ignored) {
            // Other server message types do not create watch alerts.
        }
    }

    static IncomingAlert parseMessage(String text) throws IOException {
        if (text.length() > MAX_MESSAGE_BYTES
                || text.getBytes(StandardCharsets.UTF_8).length > MAX_MESSAGE_BYTES) {
            throw new IllegalArgumentException("Alert payload is too large");
        }
        try (var json = new JsonReader(new StringReader(text))) {
            json.setStrictness(Strictness.STRICT);
            json.beginObject();
            String title = null;
            String message = null;
            String id = null;
            while (json.hasNext()) {
                switch (json.nextName()) {
                    case "title" -> title = readText(json, title, Alert.MAX_TITLE_LENGTH);
                    case "message" -> message = readText(json, message, Alert.MAX_MESSAGE_LENGTH);
                    case "id" -> {
                        if (json.peek() == JsonToken.STRING) {
                            id = json.nextString();
                        } else {
                            json.skipValue();
                            id = null;
                        }
                    }
                    default -> json.skipValue();
                }
            }
            json.endObject();
            if (message == null || json.peek() != JsonToken.END_DOCUMENT) {
                throw new IllegalArgumentException("Expected one alert with a message");
            }
            return new IncomingAlert(new Alert(title == null ? "Watch alert" : title, message), id);
        }
    }

    private static String readText(JsonReader json, String previous, int maxLength) throws IOException {
        if (previous != null || json.peek() != JsonToken.STRING) {
            throw new IllegalArgumentException("Expected a single text field");
        }
        String value = json.nextString().trim();
        if (value.isEmpty() || value.length() > maxLength) {
            throw new IllegalArgumentException("Alert text has an invalid length");
        }
        return value;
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
