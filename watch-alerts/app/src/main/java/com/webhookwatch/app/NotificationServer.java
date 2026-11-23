package com.webhookwatch.app;

import static io.netty.handler.codec.http.HttpHeaderNames.*;
import static io.netty.handler.codec.http.HttpHeaderValues.CLOSE;
import static io.netty.handler.codec.http.HttpResponseStatus.*;
import static io.netty.handler.codec.http.HttpVersion.HTTP_1_1;

import com.google.gson.Gson;
import com.google.gson.Strictness;
import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;

import io.netty.bootstrap.ServerBootstrap;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelFutureListener;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInitializer;
import io.netty.channel.ChannelOption;
import io.netty.channel.SimpleChannelInboundHandler;
import io.netty.channel.nio.NioEventLoopGroup;
import io.netty.channel.socket.SocketChannel;
import io.netty.channel.socket.nio.NioServerSocketChannel;
import io.netty.handler.codec.http.DefaultFullHttpResponse;
import io.netty.handler.codec.http.FullHttpRequest;
import io.netty.handler.codec.http.HttpMethod;
import io.netty.handler.codec.http.HttpObjectAggregator;
import io.netty.handler.codec.http.HttpResponseStatus;
import io.netty.handler.codec.http.HttpServerCodec;
import io.netty.handler.codec.http.QueryStringDecoder;
import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketCloseStatus;
import io.netty.handler.codec.http.websocketx.WebSocketFrameAggregator;
import io.netty.handler.codec.http.websocketx.WebSocketServerProtocolConfig;
import io.netty.handler.codec.http.websocketx.WebSocketServerProtocolHandler;

import java.io.IOException;
import java.io.StringReader;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;

final class NotificationServer {
    static final String SOCKET_PATH = "/ws";
    static final String PAIR_PATH = "/pair";
    private static final Gson GSON = new Gson();
    private static final int MAX_BYTES = 8192;
    private static final int MAX_CONNECTIONS = 8;
    private static final int AUTH_SECONDS = 10;

    record Alert(String title, String message) {}

    private final int port;
    private final DevicePairing pairing;
    private final Predicate<Alert> deliver;
    private final NioEventLoopGroup network = new NioEventLoopGroup(1);
    // Child channels share this event loop.
    private int connections;
    private Channel listener;

    NotificationServer(int port, DevicePairing pairing, Predicate<Alert> deliver) {
        this.port = port;
        this.pairing = pairing;
        this.deliver = deliver;
    }

    void start() throws IOException {
        var protocol = WebSocketServerProtocolConfig.newBuilder()
                .websocketPath(SOCKET_PATH)
                .maxFramePayloadLength(MAX_BYTES)
                .handshakeTimeoutMillis(TimeUnit.SECONDS.toMillis(AUTH_SECONDS))
                .build();
        var binding = new ServerBootstrap()
                .group(network)
                .channel(NioServerSocketChannel.class)
                .childOption(ChannelOption.SO_KEEPALIVE, true)
                .childHandler(new ChannelInitializer<SocketChannel>() {
                    @Override
                    protected void initChannel(SocketChannel channel) {
                        if (connections >= MAX_CONNECTIONS) {
                            channel.close();
                            return;
                        }
                        connections++;
                        channel.closeFuture().addListener(ignored -> connections--);
                        channel.pipeline().addLast(new HttpServerCodec(), new HttpObjectAggregator(MAX_BYTES),
                                new WebSocketServerProtocolHandler(protocol),
                                new WebSocketFrameAggregator(MAX_BYTES), new Connection());
                    }
                })
                .bind(port).awaitUninterruptibly();
        if (!binding.isSuccess()) {
            throw new IOException("Couldn’t open the notification listener.", binding.cause());
        }
        listener = binding.channel();
    }

    int getListeningPort() {
        return ((InetSocketAddress) listener.localAddress()).getPort();
    }

    void stop() {
        if (listener != null) {
            listener.close().awaitUninterruptibly();
        }
        network.shutdownGracefully(0, 0, TimeUnit.MILLISECONDS);
    }

    private final class Connection extends SimpleChannelInboundHandler<Object> {
        private ScheduledFuture<?> deadline;
        private String token;

        @Override
        public void channelActive(ChannelHandlerContext context) {
            deadline = context.executor().schedule(() -> {
                context.close();
            }, AUTH_SECONDS, TimeUnit.SECONDS);
            context.fireChannelActive();
        }

        @Override
        public void channelInactive(ChannelHandlerContext context) {
            if (deadline != null) {
                deadline.cancel(false);
            }
            context.fireChannelInactive();
        }

        @Override
        protected void channelRead0(ChannelHandlerContext context, Object message) {
            if (message instanceof FullHttpRequest request) {
                servePairing(context, request);
            } else if (message instanceof TextWebSocketFrame text) {
                receive(context, text.text());
            } else {
                close(context, WebSocketCloseStatus.INVALID_MESSAGE_TYPE, "Send JSON text messages.");
            }
        }

        private void receive(ChannelHandlerContext context, String message) {
            if (token == null) {
                authenticate(context, message);
                return;
            }
            if (!pairing.authorizes(token)) {
                close(context, WebSocketCloseStatus.POLICY_VIOLATION, "Token revoked.");
                return;
            }

            Alert alert;
            try {
                alert = parseAlert(message);
            } catch (IOException | IllegalArgumentException | IllegalStateException e) {
                send(context, Map.of("type", "error", "message", "Send JSON with a message and an optional title."));
                return;
            }
            if (deliver.test(alert)) {
                send(context, Map.of("type", "posted"));
            } else {
                send(context, Map.of("type", "error", "message", "Notifications are disabled on the watch."));
            }
        }

        private void authenticate(ChannelHandlerContext context, String message) {
            try {
                String candidate = parseField(message, "token", 96);
                if (pairing.authorizes(candidate)) {
                    token = candidate;
                    deadline.cancel(false);
                    send(context, Map.of("type", "ready"));
                    return;
                }
            } catch (IOException | IllegalArgumentException | IllegalStateException e) {
                // Invalid authentication frames get the same response as a wrong token.
            }
            close(context, WebSocketCloseStatus.POLICY_VIOLATION, "A valid token is required.");
        }

        @Override
        public void exceptionCaught(ChannelHandlerContext context, Throwable cause) {
            context.close();
        }
    }

    private void servePairing(ChannelHandlerContext context, FullHttpRequest request) {
        if (!request.decoderResult().isSuccess()) {
            reply(context, BAD_REQUEST, "Invalid HTTP request.");
            return;
        }
        if (!PAIR_PATH.equals(new QueryStringDecoder(request.uri()).rawPath())) {
            reply(context, NOT_FOUND, "Open /pair to connect a device.");
            return;
        }
        if (HttpMethod.GET.equals(request.method())) {
            var response = response(OK, "text/html; charset=utf-8", PairingPage.HTML);
            response.headers().set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; "
                    + "style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
            context.writeAndFlush(response).addListener(ChannelFutureListener.CLOSE);
            return;
        }
        if (!HttpMethod.POST.equals(request.method())) {
            var response = response(METHOD_NOT_ALLOWED, "text/plain; charset=utf-8", "Use GET or POST.");
            response.headers().set(ALLOW, "GET, POST");
            context.writeAndFlush(response).addListener(ChannelFutureListener.CLOSE);
            return;
        }
        String contentType = request.headers().get(CONTENT_TYPE, "").split(";", 2)[0].trim();
        if (!"application/json".equalsIgnoreCase(contentType)) {
            reply(context, UNSUPPORTED_MEDIA_TYPE, "Use application/json.");
            return;
        }

        String code;
        try {
            var decoder = StandardCharsets.UTF_8.newDecoder();
            String body = decoder.decode(request.content().nioBuffer()).toString();
            code = parseField(body, "code", 6);
            if (!code.matches("[0-9]{6}")) {
                throw new IllegalArgumentException();
            }
        } catch (IOException | IllegalArgumentException | IllegalStateException e) {
            reply(context, BAD_REQUEST, "Send JSON with the six-digit code.");
            return;
        }

        String token;
        try {
            token = pairing.exchange(code);
        } catch (IOException e) {
            reply(context, SERVICE_UNAVAILABLE, e.getMessage());
            return;
        }
        if (token == null) {
            reply(context, UNAUTHORIZED, "Code invalid or expired. Get a new code on the watch if needed.");
            return;
        }
        String body = GSON.toJson(Map.of("webSocketPath", SOCKET_PATH, "token", token));
        context.writeAndFlush(response(OK, "application/json; charset=utf-8", body))
                .addListener(ChannelFutureListener.CLOSE);
    }

    private static void send(ChannelHandlerContext context, Map<String, String> message) {
        context.writeAndFlush(new TextWebSocketFrame(GSON.toJson(message)));
    }

    private static void close(ChannelHandlerContext context, WebSocketCloseStatus status, String reason) {
        context.writeAndFlush(new CloseWebSocketFrame(status, reason)).addListener(ChannelFutureListener.CLOSE);
    }

    private static void reply(ChannelHandlerContext context, HttpResponseStatus status, String message) {
        context.writeAndFlush(response(status, "text/plain; charset=utf-8", message + "\n"))
                .addListener(ChannelFutureListener.CLOSE);
    }

    private static DefaultFullHttpResponse response(HttpResponseStatus status, String contentType, String body) {
        var response = new DefaultFullHttpResponse(HTTP_1_1, status,
                Unpooled.copiedBuffer(body, StandardCharsets.UTF_8));
        response.headers().set(CONTENT_TYPE, contentType)
                .setInt(CONTENT_LENGTH, response.content().readableBytes())
                .set(CONNECTION, CLOSE)
                .set(CACHE_CONTROL, "no-store")
                .set("X-Content-Type-Options", "nosniff");
        return response;
    }

    private static String parseField(String body, String name, int maxLength) throws IOException {
        try (JsonReader json = new JsonReader(new StringReader(body))) {
            json.setStrictness(Strictness.STRICT);
            json.beginObject();
            if (!json.hasNext() || !name.equals(json.nextName())) {
                throw new IllegalArgumentException();
            }
            String value = readText(json, null, maxLength);
            json.endObject();
            if (json.peek() != JsonToken.END_DOCUMENT) {
                throw new IllegalArgumentException();
            }
            return value;
        }
    }

    static Alert parseAlert(String body) throws IOException {
        try (JsonReader json = new JsonReader(new StringReader(body))) {
            json.setStrictness(Strictness.STRICT);
            json.beginObject();
            String title = null;
            String message = null;
            while (json.hasNext()) {
                switch (json.nextName()) {
                    case "title" -> title = readText(json, title, 80);
                    case "message" -> message = readText(json, message, 1000);
                    default -> json.skipValue();
                }
            }
            json.endObject();
            if (message == null || json.peek() != JsonToken.END_DOCUMENT) {
                throw new IllegalArgumentException();
            }
            return new Alert(title == null ? "Watch alert" : title, message);
        }
    }

    private static String readText(JsonReader json, String previous, int maxLength) throws IOException {
        if (previous != null || json.peek() != JsonToken.STRING) {
            throw new IllegalArgumentException();
        }
        String value = json.nextString().trim();
        if (value.isEmpty() || value.length() > maxLength) {
            throw new IllegalArgumentException();
        }
        return value;
    }

}
