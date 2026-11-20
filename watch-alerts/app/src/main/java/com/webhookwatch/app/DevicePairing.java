package com.webhookwatch.app;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Locale;
import java.util.function.LongSupplier;
import java.util.function.Predicate;

final class DevicePairing {
    private static final long CODE_LIFETIME_MS = 120_000;
    private static final int MAX_ATTEMPTS = 5;

    record Challenge(String code, long expiresAt) {}

    private final SecureRandom random = new SecureRandom();
    private final LongSupplier now;
    private final Predicate<String> saveHash;
    private String tokenHash;
    private Challenge challenge;
    private int attempts;

    DevicePairing(String tokenHash, LongSupplier now, Predicate<String> saveHash) {
        this.tokenHash = tokenHash;
        this.now = now;
        this.saveHash = saveHash;
    }

    synchronized boolean hasDevice() {
        return !tokenHash.isEmpty();
    }

    synchronized boolean authorizes(String token) {
        return hasDevice() && equal(tokenHash, hash(token));
    }

    synchronized Challenge start() {
        challenge = new Challenge(String.format(Locale.ROOT, "%06d", random.nextInt(1_000_000)),
                now.getAsLong() + CODE_LIFETIME_MS);
        attempts = 0;
        return challenge;
    }

    synchronized Challenge activeChallenge() {
        if (challenge != null && now.getAsLong() >= challenge.expiresAt()) {
            challenge = null;
        }
        return challenge;
    }

    synchronized void cancel() {
        challenge = null;
    }

    synchronized String exchange(String code) throws IOException {
        var current = activeChallenge();
        if (current == null) {
            return null;
        }
        if (!equal(current.code(), code)) {
            if (++attempts >= MAX_ATTEMPTS) {
                cancel();
            }
            return null;
        }

        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        updateHash(hash(token));
        return token;
    }

    synchronized void disconnect() throws IOException {
        updateHash("");
    }

    private void updateHash(String nextHash) throws IOException {
        if (!saveHash.test(nextHash)) {
            throw new IOException("Couldn’t save the device connection.");
        }
        tokenHash = nextHash;
        cancel();
    }

    static String hash(String token) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(token.getBytes(StandardCharsets.UTF_8));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(digest);
        } catch (NoSuchAlgorithmException e) {
            throw new AssertionError(e);
        }
    }

    private static boolean equal(String expected, String supplied) {
        return MessageDigest.isEqual(expected.getBytes(StandardCharsets.UTF_8),
                supplied.getBytes(StandardCharsets.UTF_8));
    }
}
