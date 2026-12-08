package com.webhookwatch.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;

import org.junit.Test;

import java.io.IOException;

public final class WatchSocketTest {
    @Test
    public void preservesTheAcknowledgmentIdAndTrimsAlertText() throws IOException {
        var incoming = WatchSocket.parseMessage("""
                {"id":" 123 ","title":" Gesture error ","message":" Try again. ","metadata":{"device":2}}
                """);
        assertEquals(new Alert("Gesture error", "Try again."), incoming.alert());
        assertEquals(" 123 ", incoming.id());
    }

    @Test
    public void deliversAlertsWithMissingOrNonStringIds() throws IOException {
        for (String text : new String[]{"{\"message\":\"Try again.\"}",
                "{\"id\":12,\"message\":\"Try again.\"}"}) {
            var incoming = WatchSocket.parseMessage(text);
            assertEquals(new Alert("Watch alert", "Try again."), incoming.alert());
            assertNull(incoming.id());
        }
    }

    @Test
    public void rejectsMalformedAndInvalidAlerts() {
        assertThrows(IllegalStateException.class, () -> WatchSocket.parseMessage("[]"));
        assertThrows(IOException.class, () -> WatchSocket.parseMessage("{message:\"Hello\"}"));
        assertThrows(IOException.class, () -> WatchSocket.parseMessage("{\"message\":\"Hello\"}{}"));
        for (String text : new String[]{"{}", "{\"message\":7}", "{\"message\":\" \"}",
                "{\"message\":\"a\",\"message\":\"b\"}"}) {
            assertThrows(text, IllegalArgumentException.class, () -> WatchSocket.parseMessage(text));
        }
    }

    @Test
    public void rejectsOversizeTextAndUtf8Payloads() {
        assertThrows(IllegalArgumentException.class,
                () -> WatchSocket.parseMessage("{\"message\":\"" + "a".repeat(1001) + "\"}"));
        assertThrows(IllegalArgumentException.class,
                () -> WatchSocket.parseMessage("{\"message\":\"Hello\",\"padding\":\""
                        + "é".repeat(4100) + "\"}"));
    }
}
