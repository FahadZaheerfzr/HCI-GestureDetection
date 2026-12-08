const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { makeXlsx } = require('./xlsx');
const { isResearcher, sessionCookie } = require('./researcher-access');
const store = require('./study-store');
const study = require('./study');

const PORT = process.env.PORT || 3000;
const password = process.env.CAMPUS_OPERATOR_PASSWORD;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wav': 'audio/wav',
  '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.task': 'application/octet-stream' };

function excelFile(s) {
  return makeXlsx(s.participant, [
    ['Participant', s.participant], ['Condition', study.conditions[s.condition] || ''], ['Scenario', s.scenario || ''],
    ['Started', s.start],
    ['Stopped', s.end || '(still logging)'], [],
    ['Time', 'Seconds since start', 'Type', 'Event', 'Detail'],
    ...s.events.map((e) => [new Date(e.time).toLocaleTimeString('en-GB') + '.' + e.time.slice(20, 23),
      e.seconds, e.type, e.event, e.detail]),
  ]);
}

async function readBody(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 16384) throw new TypeError('Request body is too large.');
    chunks.push(chunk);
  }
  const data = length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new TypeError('Expected a JSON object.');
  return data;
}

function isCrossOrigin(request) {
  return request.headers.origin && new URL(request.headers.origin).host !== request.headers.host;
}

async function streamEvents(response, researcher, session) {
  const buffered = [];
  let ready = false;
  const send = (event) => {
    if (researcher ? event.type !== 'log_entry' : event.session !== session || event.type === 'log_entry') return;
    if (!ready) buffered.push(event);
    else if (!response.destroyed) response.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  const subscription = store.subscribe(send, () => response.end());
  const heartbeat = setInterval(() => response.write(': still here\n\n'), 25000);
  response.once('close', () => { clearInterval(heartbeat); subscription.close(); });
  try {
    await subscription.ready;
    const snapshot = researcher ? null : study.displayEvent(await study.readSession(session));
    if (response.destroyed) return;
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    response.write(': connected\n\n');
    ready = true;
    if (snapshot) send(snapshot);
    for (const event of buffered) send(event);
  } catch (error) {
    clearInterval(heartbeat);
    subscription.close();
    throw error;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname === '/api/campus' ? url.searchParams.get('route') : url.pathname;
  const privatePage = pathname === '/control.html' || pathname === '/log.html';
  const researcherEvents = pathname === '/events' && url.searchParams.get('audience') === 'researcher';
  const sessionId = url.searchParams.get('session');
  const restricted = researcherEvents || privatePage
    || pathname === '/api/error' || pathname === '/api/logs'
    || pathname?.startsWith('/api/logs/');
  const send = (status, data, type = 'application/json') => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data));
  };
  try {
    if (!pathname) return send(404, { error: 'Not found.' });
    if (pathname === '/with-watch' && req.method === 'GET') {
      res.setHeader('Location', '/');
      return send(302, '');
    }
    if (pathname === '/api/experiment' && req.method === 'GET') {
      const session = await study.readSession(sessionId);
      return send(200, { scenario: session.scenario, state: study.displayEvent(session), serverTime: Date.now() });
    }
    if (['/api/log', '/api/journey-action', '/api/journey-progress'].includes(pathname) && req.method === 'POST' && (!req.headers.origin || isCrossOrigin(req))) {
      return send(403, { error: 'Submit events from the participant map.' });
    }
    if (pathname === '/api/researcher/access' && req.method === 'POST') {
      if (!password) return send(503, { error: 'Researcher access is not configured.' });
      if (isCrossOrigin(req)) return send(403, { error: 'Open the private link on the campus site.' });
      const cookie = sessionCookie((await readBody(req)).token, password);
      if (!cookie) return send(401, { error: 'Invalid researcher link.' });
      res.setHeader('Set-Cookie', cookie);
      return send(204, '');
    }
    if (restricted && (store.hosted || password)) {
      const authenticated = password && isResearcher(req, password);
      if (!password) return send(503, { error: 'Researcher access is not configured.' });
      if (!authenticated) {
        if (privatePage && req.method === 'GET') {
          res.setHeader('Location', '/researcher-access.html');
          return send(303, '');
        }
        return send(401, { error: 'Open your private researcher link first.' });
      }
      if (req.method === 'POST' && isCrossOrigin(req)) {
        return send(403, { error: 'Use the campus site to submit this request.' });
      }
      res.setHeader('X-Frame-Options', 'DENY');
    }
    if (pathname === '/events') {
      if (!researcherEvents) await study.readSession(sessionId);
      return await streamEvents(res, researcherEvents, sessionId);
    }
    const route = study.routes[`${req.method} ${pathname}`];
    if (route) return send(200, await route(await readBody(req)));
    const logMatch = pathname.match(/^\/api\/logs\/([\w-]+)(\/excel)?$/);
    if (logMatch && req.method === 'GET') {
      const session = (await store.read()).sessions.find((item) => item.id === logMatch[1]);
      if (!session) return send(404, { error: 'Session not found.' });
      if (!logMatch[2]) return send(200, session);
      res.setHeader('Content-Disposition', `attachment; filename="log-${session.participant.replace(/[^\w-]/g, '_')}.xlsx"`);
      return send(200, excelFile(session), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    }
    const dir = path.join(__dirname, privatePage ? 'researcher' : 'public');
    const file = path.resolve(dir, '.' + decodeURIComponent(pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return send(404, 'Not found', 'text/plain');
    }
    send(200, fs.readFileSync(file), types[path.extname(file)] || 'application/octet-stream');
  } catch (error) {
    const inputError = error instanceof TypeError || error instanceof SyntaxError || error instanceof URIError;
    const status = error instanceof study.StudyError ? error.status : inputError ? 400 : 503;
    if (!res.headersSent) send(status, { error: status === 503 ? 'Study service is temporarily unavailable.' : error.message });
    else res.end();
  }
});

if (require.main === module) server.listen(PORT, () => console.log(`Campus map: http://localhost:${PORT}/`));
module.exports = server;
