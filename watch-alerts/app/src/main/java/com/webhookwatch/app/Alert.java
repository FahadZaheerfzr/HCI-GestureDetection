package com.webhookwatch.app;

record Alert(String title, String message) {
    static final int MAX_TITLE_LENGTH = 80;
    static final int MAX_MESSAGE_LENGTH = 1000;
}
