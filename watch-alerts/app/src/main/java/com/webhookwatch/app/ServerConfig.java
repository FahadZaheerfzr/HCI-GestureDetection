package com.webhookwatch.app;

import android.content.Context;

import com.google.gson.Gson;
import com.google.gson.JsonParseException;

import java.io.IOException;
import java.io.InputStreamReader;
import java.net.URI;
import java.nio.charset.StandardCharsets;

import okhttp3.Request;

record ServerConfig(String url, String token) {
    private static final String FILE = "watch-server.json";

    static boolean exists(Context context) {
        return context.getFileStreamPath(FILE).isFile();
    }

    static ServerConfig load(Context context) throws IOException {
        try (var reader = new InputStreamReader(context.openFileInput(FILE), StandardCharsets.UTF_8)) {
            var config = new Gson().fromJson(reader, ServerConfig.class);
            if (config == null || config.url == null || config.token == null
                    || !config.token.matches("[A-Za-z0-9._~+/-]{1,512}=*")) {
                throw new IllegalArgumentException();
            }
            URI address = URI.create(config.url);
            String host = address.getHost();
            if (host == null || address.getRawUserInfo() != null || address.getRawFragment() != null
                    || !("wss".equals(address.getScheme()) || ("ws".equals(address.getScheme()) && local(host)))) {
                throw new IllegalArgumentException();
            }
            config.request();
            return config;
        } catch (IllegalArgumentException | JsonParseException e) {
            throw new IOException("Check the server address and token.");
        }
    }

    Request request() {
        return new Request.Builder().url(url).header("Authorization", "Bearer " + token).build();
    }

    private static boolean local(String host) {
        return host.equals("localhost") || host.matches("(127|10)\\.\\d+\\.\\d+\\.\\d+")
                || host.matches("192\\.168\\.\\d+\\.\\d+")
                || host.matches("172\\.(1[6-9]|2[0-9]|3[01])\\.\\d+\\.\\d+");
    }
}
