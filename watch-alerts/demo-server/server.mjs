import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

const port = Number(process.env.WATCH_ALERTS_PORT ?? 8788);
const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
const page = readFileSync(new URL('./index.html', import.meta.url));
const tokenFile = new URL('./.watch-token', import.meta.url);
try {
  writeFileSync(tokenFile, randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const token = readFileSync(tokenFile, 'utf8').trim();
if (!/^[\w-]{43}$/.test(token)) throw new Error('Invalid watch token file');
const authorization = Buffer.from('Bearer ' + token);
const sockets = new WebSocketServer({ noServer: true, maxPayload: 8192 });
const pending = new Map();
let watch;

const connected = () => watch?.readyState === WebSocket.OPEN;
function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

const server = createServer({ requestTimeout: 10_000 }, async (request, response) => {
  if (request.socket.remoteAddress !== '127.0.0.1' || !allowedHosts.has(request.headers.host)) {
    return json(response, 403, { error: 'Open the sender on this Mac.' });
  }
  if (request.method === 'GET' && request.url === '/') {
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"
    });
    response.end(page);
    return;
  }
  if (request.method === 'GET' && request.url === '/status') {
    return json(response, 200, { connected: connected() });
  }
  if (request.method !== 'POST' || request.url !== '/alerts') {
    return json(response, 404, { error: 'Page not found.' });
  }
  if (request.headers.origin !== `http://${request.headers.host}` ||
      request.headers['content-type'] !== 'application/json') {
    return json(response, 403, { error: 'Open the local sender page.' });
  }

  let message;
  try {
    let body = '';
    request.setEncoding('utf8');
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 8192) {
        return json(response, 413, { error: 'Message is too long.' });
      }
    }
    const input = JSON.parse(body);
    message = typeof input?.message === 'string' ? input.message.trim() : '';
    if (!message || message.length > 1000) throw new Error();
  } catch {
    return json(response, 400, { error: 'Enter an error message of up to 1,000 characters.' });
  }
  if (!connected()) return json(response, 409, { error: 'Connect the watch first.' });

  const socket = watch;
  const id = randomUUID();
  const reply = await new Promise(resolve => {
    const finish = status => {
      clearTimeout(timer);
      pending.delete(id);
      resolve(status);
    };
    const timer = setTimeout(() => finish('timeout'), 5000);
    pending.set(id, { socket, finish });
    socket.send(JSON.stringify({ id, title: 'Gesture error', message }), error => {
      if (error) finish('disconnected');
    });
  });
  if (reply === 'posted') return json(response, 200, { posted: true });
  const errors = {
    timeout: 'The watch did not confirm delivery.',
    blocked: 'The watch blocked the notification. Check its notification settings.',
    disconnected: 'The watch disconnected before confirming delivery.'
  };
  return json(response, reply === 'timeout' ? 504 : 409, { error: errors[reply] });
});

server.on('upgrade', (request, socket, head) => {
  socket.on('error', () => socket.destroy());
  const supplied = Buffer.from(request.headers.authorization ?? '');
  if (request.url !== '/ws' || supplied.length !== authorization.length ||
      !timingSafeEqual(supplied, authorization)) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  sockets.handleUpgrade(request, socket, head, client => sockets.emit('connection', client));
});

sockets.on('connection', socket => {
  watch?.close(1000, 'Watch reconnected');
  watch = socket;
  socket.on('error', () => socket.terminate());
  socket.on('close', () => {
    if (watch === socket) watch = undefined;
    for (const delivery of pending.values()) {
      if (delivery.socket === socket) delivery.finish('disconnected');
    }
  });
  socket.on('message', data => {
    try {
      const { id, type } = JSON.parse(data.toString('utf8'));
      const delivery = pending.get(id);
      if (delivery?.socket === socket && (type === 'posted' || type === 'blocked')) {
        delivery.finish(type);
      }
    } catch {
      socket.close(1007, 'Expected a JSON acknowledgment');
    }
  });
});

server.listen(port, '0.0.0.0', () => console.log(`Open http://127.0.0.1:${port} on this Mac.`));
