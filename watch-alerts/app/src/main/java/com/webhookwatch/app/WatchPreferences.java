package com.webhookwatch.app;

import android.content.Context;
import android.content.SharedPreferences;

final class WatchPreferences {
    static final String SOUND = "sound";
    static final String VIBRATION = "vibration";
    static final String LAST_TITLE = "lastTitle";
    static final String LAST_MESSAGE = "lastMessage";
    static final String LAST_TIME = "lastTime";

    private WatchPreferences() {}

    static SharedPreferences open(Context context) {
        return context.getSharedPreferences("webhook_watch", Context.MODE_PRIVATE);
    }
}
