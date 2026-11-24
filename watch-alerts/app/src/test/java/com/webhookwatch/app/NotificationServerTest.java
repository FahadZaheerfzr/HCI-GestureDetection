package com.webhookwatch.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import com.google.gson.JsonParser;

import io.netty.bootstrap.Bootstrap;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInitializer;
import io.netty.channel.SimpleChannelInboundHandler;
import io.netty.channel.nio.NioEventLoopGroup;
import io.netty.channel.socket.SocketChannel;
import io.netty.channel.socket.nio.NioSocketChannel;
import io.netty.handler.codec.http.HttpClientCodec;
import io.netty.handler.codec.http.HttpObjectAggregator;
import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketClientProtocolConfig;
import io.netty.handler.codec.http.websocketx.WebSocketClientProtocolHandler;
import io.netty.handler.codec.http.websocketx.WebSocketFrame;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

public final class NotificationServerTest {
    private static final String VALID = "{\"title\":\"Doorbell\",\"message\":\"Someone’s at the door.\"}";
    private final AtomicLong now = new AtomicLong();
    private final AtomicReference<String> savedHash = new AtomicReference<>(DevicePairing.hash("first-token"));
    private final DevicePairing pairing = new DevicePairing(savedHash.get(), now::get, hash -> {
        savedHash.set(hash);
        return true;
    });
    private final AtomicReference<NotificationServer.Alert> received = new AtomicReference<>();
    private NotificationServer server;
    private final NioEventLoopGroup clients = new NioEventLoopGroup(1);
    private volatile boolean notificationsEnabled = true;

    @Before
    public void start() throws IOException {
        server = new NotificationServer(0, pairing, alert -> {
            if (notificationsEnabled) {
                received.set(alert);
            }
            return notificationsEnabled;
        });
        server.start();
    }

    @After
    public void stop() {
        server.stop();
        clients.shutdownGracefully(0, 0, TimeUnit.MILLISECONDS).awaitUninterruptibly();
    }

    @Test
    public void deliversMultipleAlertsOnOneConnectionAndRevokesTheOldSender() throws Exception {
        try (Sender old = new Sender()) {
            old.authenticate("first-token");
            old.send(VALID);
            assertEquals("posted", old.nextType());
            assertEquals(new NotificationServer.Alert("Doorbell", "Someone’s at the door."), received.get());

            old.send("{\"message\":\"Second alert\"}");
            assertEquals("posted", old.nextType());
            assertEquals(new NotificationServer.Alert("Watch alert", "Second alert"), received.get());

            var challenge = pairing.start();
            var result = pair(challenge.code());
            assertEquals(200, result.status());
            var setup = JsonParser.parseString(result.body()).getAsJsonObject();
            assertEquals("/ws", setup.get("webSocketPath").getAsString());
            String token = setup.get("token").getAsString();
            assertEquals(43, token.length());
            assertEquals(DevicePairing.hash(token), savedHash.get());
            assertEquals(401, pair(challenge.code()).status());

            old.send(VALID);
            assertEquals(1008, old.next());
            try (Sender current = new Sender()) {
                current.authenticate(token);
                current.send(VALID);
                assertEquals("posted", current.nextType());
                pairing.disconnect();
                current.send(VALID);
                assertEquals(1008, current.next());
            }
        }
    }

    @Test
    public void rejectsUnauthenticatedSendersAndInvalidMessages() throws Exception {
        try (Sender sender = new Sender()) {
            sender.send(VALID);
            assertEquals(1008, sender.next());
        }
        try (Sender sender = new Sender()) {
            sender.send("{\"token\":\"wrong-token\"}");
            assertEquals(1008, sender.next());
        }
        try (Sender sender = new Sender()) {
            sender.authenticate("first-token");
            for (String invalid : new String[]{"[]", "{}", "{message:\"Hello\"}",
                    "{\"message\":7}", "{\"message\":\" \"}", VALID + "{}", "{\"message\":\"a\",\"message\":\"b\"}"}) {
                sender.send(invalid);
                assertEquals(invalid, "error", sender.nextType());
            }
        }
        assertNull(received.get());
    }

    @Test
    public void reportsWhenWatchCannotPostNotifications() throws Exception {
        notificationsEnabled = false;
        try (Sender sender = new Sender()) {
            sender.authenticate("first-token");
            sender.send(VALID);
            assertEquals("error", sender.nextType());
            assertNull(received.get());
        }
    }

    @Test
    public void servesBrowserSetupAndRequiresAnActiveCode() throws IOException {
        var page = request("/pair", "GET", null, "", "application/json");
        assertEquals(200, page.status());
        assertTrue(page.body().contains("Code shown on your watch"));
        assertEquals(401, pair("000000").status());
        assertEquals(400, send("/pair", "POST", null, "{\"code\":123456}", "application/json"));

        var challenge = pairing.start();
        now.set(challenge.expiresAt());
        assertEquals(401, pair(challenge.code()).status());

        challenge = pairing.start();
        String wrong = challenge.code().equals("000000") ? "000001" : "000000";
        for (int attempt = 0; attempt < 5; attempt++) {
            assertEquals(401, pair(wrong).status());
        }
        assertEquals(401, pair(challenge.code()).status());
        assertTrue(pairing.authorizes("first-token"));
        assertEquals(404, send("/webhook", "POST", null, VALID, "application/json"));
    }

    @Test
    public void durableTokenHasNoExpiryAndDisconnectRevokesIt() throws IOException {
        String token = pairing.exchange(pairing.start().code());
        now.set(Long.MAX_VALUE);
        var restarted = new DevicePairing(savedHash.get(), now::get, hash -> {
            savedHash.set(hash);
            return true;
        });
        assertTrue(restarted.authorizes(token));
        restarted.disconnect();
        assertEquals("", savedHash.get());
        assertTrue(!restarted.authorizes(token));
    }

    @Test
    public void failedPersistenceKeepsTheExistingCredentialAndCode() throws IOException {
        var failing = new DevicePairing(savedHash.get(), now::get, hash -> false);
        var challenge = failing.start();
        org.junit.Assert.assertThrows(IOException.class, () -> failing.exchange(challenge.code()));
        assertEquals(challenge, failing.activeChallenge());
        assertTrue(failing.authorizes("first-token"));
    }

    private final class Sender implements AutoCloseable {
        private final CountDownLatch handshake = new CountDownLatch(1);
        private final BlockingQueue<Object> replies = new LinkedBlockingQueue<>();
        private final Channel channel;

        Sender() throws InterruptedException {
            var protocol = WebSocketClientProtocolConfig.newBuilder()
                    .webSocketUri(URI.create("ws://127.0.0.1:" + server.getListeningPort() + "/ws"))
                    .handleCloseFrames(false)
                    .build();
            channel = new Bootstrap().group(clients)
                    .channel(NioSocketChannel.class)
                    .handler(new ChannelInitializer<SocketChannel>() {
                        @Override
                        protected void initChannel(SocketChannel socket) {
                            socket.pipeline().addLast(new HttpClientCodec(), new HttpObjectAggregator(8192),
                                    new WebSocketClientProtocolHandler(protocol),
                                    new SimpleChannelInboundHandler<WebSocketFrame>() {
                                        @Override
                                        public void userEventTriggered(ChannelHandlerContext context, Object event) {
                                            if (event == WebSocketClientProtocolHandler.ClientHandshakeStateEvent.HANDSHAKE_COMPLETE) {
                                                handshake.countDown();
                                            }
                                        }

                                        @Override
                                        protected void channelRead0(ChannelHandlerContext context, WebSocketFrame frame) {
                                            if (frame instanceof TextWebSocketFrame text) {
                                                replies.add(text.text());
                                            } else if (frame instanceof CloseWebSocketFrame close) {
                                                replies.add(close.statusCode());
                                            }
                                        }
                                    });
                        }
                    })
                    .connect("127.0.0.1", server.getListeningPort()).sync().channel();
            assertTrue("WebSocket handshake timed out", handshake.await(5, TimeUnit.SECONDS));
        }

        void authenticate(String token) throws InterruptedException {
            send("{\"token\":\"" + token + "\"}");
            assertEquals("ready", nextType());
        }

        void send(String body) throws InterruptedException {
            channel.writeAndFlush(new TextWebSocketFrame(body)).sync();
        }

        Object next() throws InterruptedException {
            Object value = replies.poll(5, TimeUnit.SECONDS);
            assertNotNull("WebSocket response timed out", value);
            return value;
        }

        String nextType() throws InterruptedException {
            return JsonParser.parseString((String) next()).getAsJsonObject().get("type").getAsString();
        }

        @Override
        public void close() {
            channel.close().awaitUninterruptibly();
        }
    }

    private record Response(int status, String body) {}

    private Response pair(String code) throws IOException {
        return request("/pair", "POST", null, "{\"code\":\"" + code + "\"}", "application/json");
    }

    private int send(String path, String method, String token, String payload, String contentType)
            throws IOException {
        return request(path, method, token, payload, contentType).status();
    }

    private Response request(String path, String method, String token, String payload, String contentType)
            throws IOException {
        var uri = URI.create("http://127.0.0.1:" + server.getListeningPort() + path);
        var connection = (HttpURLConnection) uri.toURL().openConnection();
        try {
            connection.setConnectTimeout(6000);
            connection.setReadTimeout(6000);
            connection.setRequestMethod(method);
            connection.setRequestProperty("Content-Type", contentType);
            if (token != null) {
                connection.setRequestProperty("Authorization", "Bearer " + token);
            }
            if ("POST".equals(method)) {
                byte[] body = payload.getBytes(StandardCharsets.UTF_8);
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(body.length);
                try (var out = connection.getOutputStream()) {
                    out.write(body);
                }
            }
            int status = connection.getResponseCode();
            try (var in = status >= 400 ? connection.getErrorStream() : connection.getInputStream()) {
                return new Response(status, in == null ? "" : new String(in.readAllBytes(), StandardCharsets.UTF_8));
            }
        } finally {
            connection.disconnect();
        }
    }
}
