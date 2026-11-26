package com.webhookwatch.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;

final class WatchPreferences {
    static final String PORT = "port";
    static final String CREDENTIAL = "pairedTokenHash";
    static final String SOUND = "sound";
    static final String VIBRATION = "vibration";
    static final String LAST_TITLE = "lastTitle";
    static final String LAST_MESSAGE = "lastMessage";
    static final String LAST_TIME = "lastTime";
    static final int DEFAULT_PORT = 8787;
    private static final String LEGACY_TOKEN = "token";
    private static DevicePairing pairing;

    private WatchPreferences() {}

    static SharedPreferences open(Context context) {
        return context.getSharedPreferences("webhook_watch", Context.MODE_PRIVATE);
    }

    static synchronized DevicePairing pairing(SharedPreferences preferences) {
        if (pairing == null) {
            String storedHash = preferences.getString(CREDENTIAL, null);
            if (storedHash == null) {
                String legacy = preferences.getString(LEGACY_TOKEN, "");
                storedHash = legacy.isEmpty() ? "" : DevicePairing.hash(legacy);
            }
            pairing = new DevicePairing(storedHash, SystemClock::elapsedRealtime, hash -> {
                String lastHash = preferences.getString(CREDENTIAL, null);
                String legacy = preferences.getString(LEGACY_TOKEN, null);
                if (preferences.edit().putString(CREDENTIAL, hash).remove(LEGACY_TOKEN).commit()) {
                    return true;
                }
                // SharedPreferences can update memory even when its disk write fails.
                preferences.edit().putString(CREDENTIAL, lastHash).putString(LEGACY_TOKEN, legacy).apply();
                return false;
            });
        }
        return pairing;
    }
}
