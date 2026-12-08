// Campus gesture map server: serves the pages, runs the error timer and keeps the participant logs.
// Uses only Node.js itself, so there is nothing to install. Start with: node server.js

const http = require('http');
const fs = require('fs');
const path = require('path');
const { sendSmartwatchNotification } = require('./smartwatch');
const { makeXlsx } = require('./xlsx');

const PORT = process.env.PORT || 3000;
const ERROR_MESSAGE = 'Gesture not recognised. Please try again.';
const CUE_NAMES = { none: 'no message', public: 'public message', smartwatch: 'smartwatch' };

// ===================== Live updates to the browser pages =====================
// The map and log pages keep a connection open to /events and receive messages here.
const listeners = new Set();
function sendToPages(msg) {
  for (const res of listeners) res.write(`data: ${JSON.stringify(msg)}\n\n`);
}
setInterval(() => { for (const res of listeners) res.write(': still here\n\n'); }, 25000); // keeps idle connections open

// ===================== Logging =====================
// Logging only happens between "Start" and "Stop" on the log page, one session per participant.
// All sessions are saved in logs/sessions.json so they survive a restart.
const LOG_FILE = path.join(__dirname, 'logs', 'sessions.json');
fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
const sessions = fs.existsSync(LOG_FILE) ? JSON.parse(fs.readFileSync(LOG_FILE, 'utf8')) : [];
let current = sessions.find((x) => !x.end) || null; // the session being logged right now
const save = () => fs.writeFileSync(LOG_FILE, JSON.stringify(sessions, null, 1));

// type is "gesture" or "error"
function log(type, event, detail = '') {
  console.log(new Date().toLocaleTimeString(), type, event, detail);
  if (!current) return;
  const now = new Date();
  const entry = { time: now.toISOString(), seconds: +((now - new Date(current.start)) / 1000).toFixed(2), type, event, detail: String(detail) };
  current.events.push(entry);
  save();
  sendToPages({ type: 'log_entry', session: current.id, entry });
}

// ===================== The error =====================
// Gestures stop for `seconds`, then come back with the chosen cue.
let errorTimer = null;
function triggerError(cue, seconds) {
  if (!CUE_NAMES[cue]) throw new Error('cue must be none, public or smartwatch');
  seconds = Math.max(0, Number(seconds) || 0);
  clearTimeout(errorTimer);
  log('error', 'error started', `${CUE_NAMES[cue]}, gestures off for ${seconds} s`);
  sendToPages({ type: 'gestures_off', cue });

  errorTimer = setTimeout(() => {
    log('error', 'gestures back on', CUE_NAMES[cue]);
    sendToPages({ type: 'gestures_on', cue, message: ERROR_MESSAGE }); // the map shows the public message
    if (cue === 'smartwatch') {
      Promise.resolve(sendSmartwatchNotification(ERROR_MESSAGE))
        .then(() => log('error', 'smartwatch notified', ERROR_MESSAGE))
        .catch((e) => log('error', 'smartwatch failed', e.message));
    }
  }, seconds * 1000);
}

// ===================== Requests =====================
const summary = (x) => ({ id: x.id, participant: x.participant, start: x.start, end: x.end, count: x.events.length });

const routes = {
  // Control page: {"cue": "public", "seconds": 5}
  'POST /api/error': (body) => { triggerError(body.cue, body.seconds); return { ok: true }; },
  // The map reports gestures: {"category": "gesture", "event": "select", "detail": "..."}
  'POST /api/log': (body) => { log(body.category === 'error' ? 'error' : 'gesture', String(body.event), body.detail || ''); return { ok: true }; },
  // Log page
  'GET /api/logs': () => ({ current: current && current.id, sessions: sessions.map(summary) }),
  'POST /api/logs/start': (body) => {
    const participant = String(body.participant || '').trim();
    if (!participant) throw new Error('Enter a participant ID first');
    if (current) current.end = new Date().toISOString();
    current = { id: String(Date.now()), participant, start: new Date().toISOString(), end: null, events: [] };
    sessions.push(current);
    save();
    return summary(current);
  },
  'POST /api/logs/stop': () => {
    if (current) { current.end = new Date().toISOString(); save(); }
    current = null;
    return { ok: true };
  },
};

function excelFile(x) {
  const rows = [
    ['Participant', x.participant],
    ['Started', new Date(x.start).toLocaleString()],
    ['Stopped', x.end ? new Date(x.end).toLocaleString() : '(still logging)'],
    [],
    ['Time', 'Seconds since start', 'Type', 'Event', 'Detail'],
    ...x.events.map((e) => [new Date(e.time).toLocaleTimeString('en-GB') + '.' + e.time.slice(20, 23), e.seconds, e.type, e.event, e.detail]),
  ];
  return makeXlsx(x.participant, rows);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.task': 'application/octet-stream' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const send = (status, data, type = 'application/json') => {
    res.writeHead(status, { 'Content-Type': type });
    res.end(Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data));
  };
  try {
    // Live updates
    if (url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      listeners.add(res);
      req.on('close', () => listeners.delete(res));
      return;
    }
    // API
    const route = routes[`${req.method} ${url.pathname}`];
    if (route) {
      let body = '';
      for await (const chunk of req) body += chunk;
      try { return send(200, route(body ? JSON.parse(body) : {})); }
      catch (e) { return send(400, { error: e.message }); }
    }
    const logMatch = url.pathname.match(/^\/api\/logs\/(\w+)(\/excel)?$/);
    if (logMatch) {
      const x = sessions.find((y) => y.id === logMatch[1]);
      if (!x) return send(404, { error: 'not found' });
      if (!logMatch[2]) return send(200, x);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="log-${x.participant.replace(/[^\w-]/g, '_')}.xlsx"`,
      });
      return res.end(excelFile(x));
    }
    // Files in public/
    const publicDir = path.join(__dirname, 'public');
    const file = path.join(publicDir, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
    if (!file.startsWith(publicDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(404, 'Not found', 'text/plain');
    send(200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream');
  } catch (e) {
    console.error(e);
    send(500, { error: e.message });
  }
});

server.listen(PORT, () => {
  console.log(`\nCampus map:   http://localhost:${PORT}/`);
  console.log(`Control page: http://localhost:${PORT}/control.html`);
  console.log(`Log page:     http://localhost:${PORT}/log.html\n`);
});
