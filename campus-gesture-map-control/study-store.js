const fs = require('node:fs');
const path = require('node:path');
const Redis = require('ioredis');

const stateKey = 'campus-gesture:study:v1';
const channel = stateKey + ':events';
const file = path.join(__dirname, 'logs', 'sessions.json');
const redisUrl = process.env.WATCH_REDIS_URL || process.env.REDIS_URL;
const hosted = process.env.VERCEL === '1' || Boolean(redisUrl);
const localListeners = new Set();
let localState;
let client;

function redisConnection() {
  if (!redisUrl) throw new Error('Study storage is not configured.');
  return new Redis(redisUrl, { lazyConnect: true, connectTimeout: 2500, commandTimeout: 3000,
    maxRetriesPerRequest: 1, retryStrategy: () => null });
}

function redis() {
  if (!client || client.status === 'end') client = redisConnection();
  return client;
}

function empty() {
  return { sessions: [] };
}

function readLocal() {
  if (!localState) {
    localState = empty();
    if (fs.existsSync(file)) localState.sessions = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  return localState;
}

async function read() {
  return hosted ? JSON.parse(await redis().get(stateKey)) ?? empty() : readLocal();
}

async function update(change) {
  if (!hosted) {
    const state = structuredClone(readLocal());
    const events = [];
    const result = change(state, events);
    if (JSON.stringify(state.sessions) !== JSON.stringify(localState.sessions)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(state.sessions, null, 1));
      fs.renameSync(file + '.tmp', file);
    }
    localState = state;
    for (const event of events) for (const callback of localListeners) callback(event);
    return result;
  }

  const connection = redis();
  for (let attempt = 0; attempt < 8; attempt++) {
    const previous = await connection.get(stateKey);
    const state = JSON.parse(previous) ?? empty();
    const events = [];
    const result = change(state, events);
    const next = JSON.stringify(state);
    if (!events.length && next === previous) return result;
    const saved = await connection.eval(
      `if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
       redis.call('SET', KEYS[1], ARGV[2])
       for i = 3, #ARGV do redis.call('PUBLISH', KEYS[2], ARGV[i]) end
       return 1`,
      2, stateKey, channel, previous ?? '', next, ...events.map((event) => JSON.stringify(event))
    );
    if (saved) return result;
  }
  throw new Error('Study data is busy. Please retry.');
}

function subscribe(onEvent, onEnd) {
  if (!hosted) {
    localListeners.add(onEvent);
    return { ready: Promise.resolve(), close: () => localListeners.delete(onEvent) };
  }
  const listener = redisConnection();
  listener.on('message', (_, data) => onEvent(JSON.parse(data)));
  listener.once('end', onEnd);
  return { ready: listener.subscribe(channel), close: () => listener.disconnect() };
}

module.exports = { hosted, read, update, subscribe };
