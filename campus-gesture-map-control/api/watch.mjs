import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import Redis from 'ioredis';
import { WebSocket, WebSocketServer } from 'ws';

const watchHash = process.env.WATCH_TOKEN_SHA256?.toLowerCase();
const publisherHash = process.env.WATCH_PUBLISH_TOKEN_SHA256?.toLowerCase();
const redisUrl = process.env.WATCH_REDIS_URL || process.env.REDIS_URL;
const isHash = (value) => /^[a-f0-9]{64}$/.test(value ?? '');
const configured = redisUrl && isHash(watchHash) && isHash(publisherHash) && watchHash !== publisherHash;
const channel = `watch-alerts:${watchHash}`;
const ackChannel = (id) => `${channel}:ack:${id}`;
const deliveryWindow = 5000;
const sockets = new WebSocketServer({ noServer: true, maxPayload: 8192 });

function isAuthorized(request, hash) {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.authorization ?? '')?.[1];
  return token && timingSafeEqual(createHash('sha256').update(token).digest(), Buffer.from(hash, 'hex'));
}

function redisConnection() {
  return new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: 2500,
    commandTimeout: 2500,
    retryStrategy: () => null,
  });
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function readMessage(request) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 8192) return null;
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const message = typeof input?.message === 'string' ? input.message.trim() : '';
  return message.length > 0 && message.length <= 1000 ? message : null;
}

async function deliver(message) {
  const id = randomUUID();
  const redis = redisConnection();
  const replies = redisConnection();
  let timer;
  try {
    await replies.subscribe(ackChannel(id));
    const expiresAt = Date.now() + deliveryWindow;
    const outcome = new Promise((resolve) => {
      replies.on('message', (_, status) => resolve(status));
      replies.once('end', () => resolve('unavailable'));
      timer = setTimeout(() => resolve('timeout'), deliveryWindow);
    });
    const subscribers = await redis.publish(channel, JSON.stringify({
      id, title: 'Gesture error', message, expiresAt,
    }));
    return subscribers === 0 ? 'offline' : await outcome;
  } finally {
    clearTimeout(timer);
    replies.disconnect();
    redis.disconnect();
  }
}

const server = createServer(async (request, response) => {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    return json(response, 405, { error: 'Use POST to send an alert.' });
  }
  if (!configured) return json(response, 503, { error: 'Watch relay is not configured.' });
  if (!isAuthorized(request, publisherHash)) {
    response.setHeader('WWW-Authenticate', 'Bearer');
    return json(response, 401, { error: 'Invalid publisher token.' });
  }

  const message = await readMessage(request).catch(() => null);
  if (!message) return json(response, 400, { error: 'Enter an error message of up to 1,000 characters.' });

  switch (await deliver(message).catch(() => 'unavailable')) {
    case 'posted': return json(response, 200, { posted: true });
    case 'blocked': return json(response, 409, { error: 'The watch blocked the alert.' });
    case 'offline': return json(response, 409, { error: 'The watch is disconnected.' });
    case 'timeout': return json(response, 504, { error: 'The watch did not confirm delivery.' });
    default: return json(response, 503, { error: 'The watch relay is temporarily unavailable.' });
  }
});

server.on('upgrade', async (request, socket, head) => {
  socket.on('error', () => socket.destroy());
  if (!configured) return socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
  if (!isAuthorized(request, watchHash)) {
    return socket.end('HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Bearer\r\nConnection: close\r\n\r\n');
  }

  let redis;
  let alerts;
  const pending = new Map();
  const cleanup = () => {
    for (const timer of pending.values()) clearTimeout(timer);
    pending.clear();
    alerts?.disconnect();
    redis?.disconnect();
  };
  socket.once('close', cleanup);

  let watch;
  try {
    redis = redisConnection();
    alerts = redisConnection();
    await alerts.subscribe(channel);
    if (socket.destroyed) return;
    sockets.handleUpgrade(request, socket, head, (connection) => {
      watch = connection;
      watch.on('error', () => watch.terminate());
      watch.on('message', (data, binary) => {
        if (binary) return;
        let ack;
        try {
          ack = JSON.parse(data.toString('utf8'));
        } catch {
          return;
        }
        if (!pending.has(ack?.id) || !['posted', 'blocked'].includes(ack.type)) return;
        clearTimeout(pending.get(ack.id));
        pending.delete(ack.id);
        redis.publish(ackChannel(ack.id), ack.type).catch(() => watch.terminate());
      });
    });
  } catch {
    cleanup();
    return socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
  }

  alerts.once('end', () => watch?.terminate());
  alerts.on('message', async (_, payload) => {
    try {
      const { id, title, message, expiresAt } = JSON.parse(payload);
      if (watch?.readyState !== WebSocket.OPEN || expiresAt <= Date.now()) return;

      // Only one socket forwards an alert if two connections overlap during a reconnect.
      const claimed = await redis.set(`${channel}:sent:${id}`, '1', 'PX', deliveryWindow, 'NX');
      const remaining = expiresAt - Date.now();
      if (!claimed || remaining <= 0 || watch.readyState !== WebSocket.OPEN) return;
      pending.set(id, setTimeout(() => pending.delete(id), remaining));
      watch.send(JSON.stringify({ id, title, message }), (error) => {
        if (error) watch.terminate();
      });
    } catch {
      watch?.terminate();
    }
  });
});

export default server;
