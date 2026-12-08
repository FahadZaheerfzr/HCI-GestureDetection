const { createHash, randomInt, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { waitUntil } = require('@vercel/functions');
const { sendSmartwatchNotification } = require('./smartwatch');
const store = require('./study-store');
const journeys = require('./public/journeys.json');
const journeyActions = import('./public/journey-action.mjs');

const message = 'Gesture not recognised. Please try again.';
const conditions = { none: 'No message', public: 'Public screen', smartwatch: 'Smartwatch' };
const validSessionId = (id) => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
const participantEvents = new Set([
  'scenario opened', 'scenario reviewed', 'participant left', 'camera start requested', 'camera started', 'camera startup failed',
  'gesture tracking stopped', 'unsupported gesture', 'select', 'pinch button', 'pinch empty space',
  'click empty space', 'close card', 'pan', 'zoom in', 'zoom out', 'reset view', 'pause', 'resume',
  'gesture attempt during interruption', 'public message shown', 'public message closed',
  'public sound playback started', 'public sound blocked',
  'journey step completed', 'journey step revisited', 'journey completed',
]);
const cameraEvents = new Set(['camera started', 'gesture tracking stopped', 'camera startup failed', 'camera start requested', 'participant left']);
const cameraDiagnostics = new Set(['gesture tracking stopped', 'camera startup failed']);
const journeyEvents = new Set(['select', 'close card', 'pan', 'zoom in', 'zoom out']);
const cuePending = ({ cue }) => cue && (!cue.finished || cue.delivery === 'pending');
const failuresPlanned = (point) => point.failures ?? 1;
const failuresTriggered = (point) => point.rejections ?? Number(Boolean(point.fired));

class StudyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function findSession(state, id) {
  const session = state.sessions.find((item) => item.id === id && item.condition);
  if (!session) throw new StudyError(404, 'Experiment not found. Open your participant link.');
  return session;
}

function log(session, events, type, event, detail = '', at = Date.now(), id = randomUUID()) {
  const start = Date.parse(session.start);
  const time = Math.max(start, Math.min(at, Date.now()));
  const entry = {
    id, time: new Date(time).toISOString(), seconds: +((time - start) / 1000).toFixed(2), type, event, detail,
  };
  session.events.push(entry);
  events.push({ type: 'log_entry', session: session.id, entry });
  return entry;
}

function displayEvent(session) {
  const { cue } = session;
  const state = { session: session.id, revision: session.revision || 0 };
  if (session.journey) {
    const { started, step, total, tasks, lastAttempt } = session.journey;
    state.journey = { started, step, total, automatic: Boolean(tasks), goal: tasks?.[step - 1] };
    if (lastAttempt) state.lastAttempt = lastAttempt;
  }
  if (session.end) return { ...state, type: 'study_ended' };
  if (cue && session.condition === 'public' && (cue.announceAtStart || cue.finished)) state.message = cue.message || message;
  if (cue && (!cue.finished || (cue.retryAction && cue.delivery === 'pending'))) {
    const remainingMs = cue.finished ? 750 : Math.max(0, cue.endsAt - Date.now());
    return { ...state, type: 'gestures_off', id: cue.id, remainingMs };
  }
  return { ...state, type: 'gestures_on', id: cue?.id };
}

function announceCue(session, events) {
  if (session.condition === 'none') log(session, events, 'error', 'no error message shown');
  if (session.condition === 'public') {
    log(session, events, 'error', 'public message sent to display', session.cue.message || message);
  }
  if (session.condition === 'smartwatch') {
    session.cue.delivery = 'pending';
    session.cue.deliveryStartedAt = Date.now();
    log(session, events, 'error', 'smartwatch delivery started');
  }
}

async function finishCue(sessionId, cue) {
  const shouldNotify = await store.update((state, events) => {
    const session = findSession(state, sessionId);
    if (session.cue?.id !== cue.id || session.cue.finished || cue.endsAt > Date.now()) return false;
    session.cue.finished = true;
    session.revision++;
    log(session, events, 'error', 'gestures back on', conditions[session.condition]);
    // Let interruptions that started before this deployment finish on their original schedule.
    if (!session.cue.announceAtStart) announceCue(session, events);
    advanceAfterCue(session, events);
    events.push(displayEvent(session));
    return !session.cue.announceAtStart && session.condition === 'smartwatch';
  });
  if (shouldNotify) await notifyWatch(sessionId, cue);
}

async function notifyWatch(sessionId, cue) {
  const alert = cue.message || message;
  let failure;
  try { await sendSmartwatchNotification(alert); }
  catch (error) { failure = error.message; }
  await store.update((state, events) => {
    const session = findSession(state, sessionId);
    if (session.cue?.id !== cue.id || session.cue.delivery !== 'pending') return;
    session.cue.delivery = failure ? 'failed' : 'posted';
    log(session, events, 'error', failure ? 'smartwatch failed' : 'smartwatch notified', failure || alert);
    if (advanceAfterCue(session, events) || (cue.retryAction && session.cue.finished)) publishJourneyProgress(session, events);
  });
}

async function readSession(id) {
  const session = findSession(await store.read(), id);
  if (upgradeTemplate(session) || needsRetryPlan(session)) {
    return store.update((state, events) => {
      const current = findSession(state, id);
      const template = upgradeTemplate(current);
      if (template) {
        const started = Boolean(current.journey?.started || current.events.some(({ event }) => event === 'scenario opened'));
        current.journey = buildJourney(template, template.title, current.journey?.seconds ?? 5);
        current.scenario = templateScenario(template);
        if (started) {
          current.journey.started = true;
          current.journey.stepStartedAt = Date.now();
          if (!current.events.some(({ event }) => event === 'journey started')) {
            log(current, events, 'study', 'journey started', template.title);
          }
        }
        log(current, events, 'study', 'journey template updated', template.title);
      } else if (needsRetryPlan(current)) {
        const { id, plan } = current.journey;
        addRepeatedFailure(plan, journeys.find((journey) => journey.id === id)?.fixedCueStep);
      } else {
        return current;
      }
      recordErrorPlan(current, events);
      publishJourneyProgress(current, events);
      return current;
    });
  }
  const { cue } = session;
  if (cue && !cue.finished && cue.endsAt <= Date.now()) {
    await finishCue(id, cue);
    return findSession(await store.read(), id);
  }
  if (cue?.delivery === 'pending' && cue.deliveryStartedAt + 20000 <= Date.now()) {
    return store.update((state, events) => {
      const current = findSession(state, id);
      if (current.cue?.id === cue.id && current.cue.delivery === 'pending') {
        current.cue.delivery = 'failed';
        log(current, events, 'error', 'smartwatch failed', 'Delivery confirmation was interrupted.');
        if (advanceAfterCue(current, events) || (current.cue.retryAction && current.cue.finished)) publishJourneyProgress(current, events);
      }
      return current;
    });
  }
  return session;
}

const scenarioLines = (scenario) => scenario.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

function templateScenario({ title, tasks }) {
  return title + '\n\n' + tasks.map(({ text }, index) => `${index + 1}. ${text}`).join('\n');
}

function stockTemplate(scenario) {
  const lines = scenarioLines(scenario);
  const template = journeys.find(({ title }) => title === lines[0]);
  if (!template) return;
  const normalized = lines.join('\n');
  const fingerprint = createHash('sha256').update(normalized).digest('hex');
  if (normalized === scenarioLines(templateScenario(template)).join('\n') ||
      [template.legacyScenarioFingerprint, template.previousScenarioFingerprint].includes(fingerprint)) return template;
}

function upgradeTemplate(session) {
  const { journey } = session;
  if (session.end || session.customInstructions || (journey && journey.step !== 1) ||
      session.cue || session.events.some(({ event }) => ['error started', 'journey step completed'].includes(event))) return;
  const template = stockTemplate(session.scenario);
  if (journey?.tasks && template && scenarioLines(session.scenario).join('\n') === scenarioLines(templateScenario(template)).join('\n')) return;
  if (!journey || template?.id === journey.id) return template;
}

function buildJourney(template, title, seconds) {
  const tasks = template.tasks.map(({ event, target, zoom }) => ({ event, target, zoom }));
  const plan = [[1, 2], [3, 5], [6, 8]].map(([first, last]) => {
    const fixed = template.fixedCueStep;
    const step = fixed >= first && fixed <= last ? fixed : randomInt(first, last + 1);
    return { ...tasks[step - 1], step };
  });
  addRepeatedFailure(plan, template.fixedCueStep);
  return { id: template.id, title, total: tasks.length, tasks, step: 1, started: false, seconds, plan };
}

function needsRetryPlan({ journey, end, cue }) {
  return !end && !cue && journey?.tasks && journey.step === 1 && journey.plan.length === 3 &&
    journey.plan.every((point) => failuresPlanned(point) === 1 && failuresTriggered(point) === 0);
}

function addRepeatedFailure(plan, fixedStep) {
  const repeat = plan.find(({ step }) => step === fixedStep) || plan[randomInt(plan.length)];
  repeat.failures = 2;
}

function recordErrorPlan(session, events) {
  log(session, events, 'study', 'journey error plan', session.journey.plan.map((point) =>
    `${point.step}. ${point.event}${point.target ? ' at ' + point.target : ''} (${failuresPlanned(point)} attempt(s) rejected)`).join(' / '));
}

function interruptionSeconds(value, minimum = 0) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < minimum || seconds > 240) {
    throw new TypeError(`Choose an interruption between ${minimum} and 240 seconds.`);
  }
  return seconds;
}

function beginCue(session, events, seconds, point, observed, { advanceJourney = false, retryMessage } = {}) {
  const next = { id: randomUUID(), endsAt: Date.now() + seconds * 1000, announceAtStart: true };
  if (point) {
    point.rejections = failuresTriggered(point) + 1;
    point.fired = point.rejections === failuresPlanned(point);
    next.journeyStep = point.step;
    next.advanceJourney = advanceJourney;
  }
  if (retryMessage) {
    next.retryAction = true;
    next.message = retryMessage;
  }
  session.cue = next;
  session.revision++;
  const source = point ? `Step ${point.step}, ${observed}. ` : '';
  const retry = retryMessage ? `Rejected attempt ${point.rejections} of ${failuresPlanned(point)}. ` : '';
  log(session, events, 'error', 'error started', `${source}${retry}${conditions[session.condition]}, gestures off for ${seconds} s`);
  announceCue(session, events);
  events.push(displayEvent(session));
  return next;
}

function runCue(sessionId, cue) {
  if (!cue) return;
  const restore = delay(Math.max(0, cue.endsAt - Date.now())).then(() => finishCue(sessionId, cue))
    .catch((error) => console.error('Could not complete the study cue.', error.message));
  const deliver = cue.delivery === 'pending' && notifyWatch(sessionId, cue)
    .catch((error) => console.error('Could not record smartwatch delivery.', error.message));
  if (process.env.VERCEL === '1') waitUntil(Promise.all([restore, deliver]));
}

function pendingPoint(session) {
  const { journey } = session;
  return journey?.started && journey.plan.find((point) => point.step === journey.step && failuresTriggered(point) < failuresPlanned(point));
}

function moveJourney(session, events, direction) {
  const { journey } = session;
  if (direction === 'next') {
    log(session, events, 'study', 'journey step completed', String(journey.step));
    journey.step++;
    if (journey.step > journey.total) log(session, events, 'study', 'journey completed', journey.title);
  } else {
    journey.step--;
    log(session, events, 'study', 'journey step revisited', String(journey.step));
  }
  journey.stepStartedAt = Date.now();
}

function advanceAfterCue(session, events) {
  const { cue, journey } = session;
  if (!cue.advanceJourney || !cue.finished || cue.journeyStep !== journey?.step || (journey.tasks && cue.delivery === 'pending')) return false;
  cue.advanceJourney = false;
  moveJourney(session, events, 'next');
  return true;
}

function publishJourneyProgress(session, events) {
  session.revision++;
  const state = displayEvent(session);
  events.push(state);
  return state;
}

async function triggerError(body) {
  const seconds = interruptionSeconds(body.seconds ?? 0);
  await readSession(body.session);
  const cue = await store.update((state, events) => {
    const session = findSession(state, body.session);
    if (session.end) throw new StudyError(409, 'This experiment has ended.');
    if (session.journey) throw new StudyError(409, 'This journey uses its scheduled errors.');
    if (!session.ready) throw new StudyError(409, 'Wait for the participant to start the camera.');
    if (cuePending(session)) throw new StudyError(409, 'Wait for the current error to finish.');
    return beginCue(session, events, seconds);
  });
  runCue(body.session, cue);
  return { endsAt: cue.endsAt };
}

function summary(session) {
  const { id, participant, condition, scenario, start, end, ready, cue, events } = session;
  const { journey } = session;
  return { id, participant, condition, scenario, start, end, ready, cue, count: events.length, journey: journey && {
    title: journey.title, step: journey.step, total: journey.total, started: journey.started,
    errors: journey.plan.reduce((total, point) => total + failuresTriggered(point), 0),
    errorTotal: journey.plan.reduce((total, point) => total + failuresPlanned(point), 0),
  } };
}

async function recordParticipantEvents(body) {
  if (!Array.isArray(body.events) || !body.events.length || body.events.length > 20 || body.events.some((entry) =>
    !entry || !validSessionId(entry.id) || !participantEvents.has(entry.event) || !Number.isFinite(entry.at) ||
    typeof entry.detail !== 'string' || entry.detail.length > 350 || !['study', 'gesture', 'error', 'diagnostic'].includes(entry.category) ||
    (entry.step !== undefined && (!Number.isInteger(entry.step) || entry.step < 1 || entry.step > 10)) ||
    (entry.target !== undefined && (typeof entry.target !== 'string' || !/^[a-z0-9-]{1,80}$/.test(entry.target))) ||
    (entry.zoom !== undefined && !['campus', 'street', 'close'].includes(entry.zoom)))) {
    throw new TypeError('Invalid participant events.');
  }

  const { matchesJourneyAction } = await journeyActions;
  const result = await store.update((state, events) => {
    const session = findSession(state, body.session);
    const seen = new Set(session.events.map((entry) => entry.id));
    const { journey } = session;
    let started;
    for (const entry of body.events) {
      // Older tabs can still have this alert detector's events queued with valid study events.
      if (entry.event === 'unsupported gesture') continue;
      if (seen.has(entry.id) || (session.end && entry.at > Date.parse(session.end))) continue;
      seen.add(entry.id);
      if (cameraEvents.has(entry.event) && entry.at >= (session.cameraEventAt || 0)) {
        session.ready = entry.event === 'camera started';
        session.cameraEventAt = entry.at;
      }
      const category = cameraDiagnostics.has(entry.event) ? 'diagnostic' : entry.category;
      log(session, events, category, entry.event, entry.detail, entry.at, entry.id);
      if (!session.end && journey && !journey.started && entry.event === 'scenario opened') {
        journey.started = true;
        journey.stepStartedAt = Date.now();
        log(session, events, 'study', 'journey started', journey.title);
        publishJourneyProgress(session, events);
      }
      if (session.end || !session.ready || cuePending(session) || !journey?.started || journey.tasks || entry.category !== 'gesture' ||
          entry.step !== journey.step || entry.at < journey.stepStartedAt - 500) continue;
      const point = pendingPoint(session);
      if (!matchesJourneyAction(point, entry)) continue;
      started = beginCue(session, events, journey.seconds, point, entry.event + (entry.target ? ' at ' + entry.target : ''));
    }
    session.events.sort((a, b) => a.time.localeCompare(b.time));
    const opened = journey && body.events.some(({ event }) => event === 'scenario opened');
    return { cue: started, state: opened ? displayEvent(session) : undefined };
  });
  runCue(body.session, result.cue);
  return { ok: true, state: result.state };
}

async function attemptJourneyAction({ session: id, attempt }) {
  if (!attempt || !validSessionId(attempt.id) || !journeyEvents.has(attempt.event) ||
      !Number.isInteger(attempt.step) || typeof attempt.detail !== 'string' || attempt.detail.length > 350 ||
      (attempt.target !== undefined && (typeof attempt.target !== 'string' || !/^[a-z0-9-]{1,80}$/.test(attempt.target))) ||
      !['campus', 'street', 'close'].includes(attempt.zoom)) throw new TypeError('Invalid journey action.');
  await readSession(id);
  const { matchesJourneyAction } = await journeyActions;
  const result = await store.update((state, events) => {
    const session = findSession(state, id);
    const { journey } = session;
    const saved = session.events.find((entry) => entry.id === attempt.id);
    if (saved) return { accepted: saved.accepted === true, state: displayEvent(session) };
    if (session.end) return { accepted: false, state: displayEvent(session) };
    const detail = `Task ${attempt.step}: ${attempt.detail || attempt.event}`;
    const entry = log(session, events, 'gesture', attempt.event, detail, Date.now(), attempt.id);
    const goal = journey?.tasks?.[journey.step - 1];
    if (!session.ready || !journey?.started || cuePending(session) ||
        attempt.step !== journey.step || !matchesJourneyAction(goal, attempt)) {
      entry.accepted = false;
      log(session, events, 'study', 'journey action ignored', detail);
      return { accepted: false, state: displayEvent(session) };
    }
    const point = pendingPoint(session);
    entry.accepted = !point;
    journey.lastAttempt = { id: entry.id, accepted: entry.accepted };
    if (point) {
      const task = scenarioLines(session.scenario)[journey.step]?.replace(/^\d+\.\s*/, '');
      const retryMessage = (`Please try this action again. ${task || ''}`).trim().slice(0, 350);
      const observed = attempt.event + (attempt.target ? ' at ' + attempt.target : '');
      const cue = beginCue(session, events, journey.seconds, point, observed, { retryMessage });
      return { accepted: false, state: displayEvent(session), cue };
    }
    moveJourney(session, events, 'next');
    return { accepted: true, state: publishJourneyProgress(session, events) };
  });
  runCue(id, result.cue);
  return { accepted: result.accepted, state: result.state };
}

function createSession({ participant, scenario, condition, journeyId, seconds }) {
  participant = typeof participant === 'string' ? participant.trim() : '';
  scenario = typeof scenario === 'string' ? scenario.trim() : '';
  if (!participant || participant.length > 100) throw new TypeError('Enter a participant ID of up to 100 characters.');
  if (!scenario || scenario.length > 2000) throw new TypeError('Enter a scenario of up to 2,000 characters.');
  if (typeof condition !== 'string' || !Object.hasOwn(conditions, condition)) throw new TypeError('Choose an experiment condition.');
  const custom = journeyId === 'custom';
  const stock = custom ? undefined : stockTemplate(scenario);
  const template = custom ? undefined : journeyId ? journeys.find(({ id }) => id === journeyId) : stock;
  if (journeyId && !custom && !template) throw new TypeError('Choose a journey template.');
  let journey;
  if (template) {
    if (stock?.id === template.id) scenario = templateScenario(template);
    const [title, ...steps] = scenarioLines(scenario);
    if (/^\d+\.\s/.test(title) || steps.length !== template.tasks.length ||
        !steps.every((line, index) => line.startsWith(`${index + 1}. `) && line.slice(line.indexOf('.') + 1).trim())) {
      throw new TypeError('Keep the title and all 8 numbered tasks for the selected journey.');
    }
    journey = buildJourney(template, title, interruptionSeconds(seconds ?? 5, 0.5));
  }
  return store.update((state, events) => {
    const session = { id: randomUUID(), participant, condition, scenario, start: new Date().toISOString(), end: null, revision: 0, events: [] };
    if (custom) session.customInstructions = true;
    if (journey) session.journey = journey;
    state.sessions.push(session);
    log(session, events, 'study', 'experiment created', conditions[condition]);
    if (journey) recordErrorPlan(session, events);
    return summary(session);
  });
}

async function progressJourney({ session: id, step, direction }) {
  if (!Number.isInteger(step) || !['next','back'].includes(direction)) throw new TypeError('Choose a valid journey step.');
  await readSession(id);
  const result = await store.update((state, events) => {
    const session = findSession(state, id);
    const { journey } = session;
    if (session.end || !session.ready || !journey?.started || journey.tasks || journey.step !== step || cuePending(session)) {
      return { state: displayEvent(session) };
    }
    if ((direction === 'back' && step <= 1) || (direction === 'next' && step > journey.total)) {
      return { state: displayEvent(session) };
    }
    const point = pendingPoint(session);
    if (direction === 'next' && point) {
      const cue = beginCue(session, events, journey.seconds, point, 'step confirmation', { advanceJourney: true });
      return { state: displayEvent(session), cue };
    }
    moveJourney(session, events, direction);
    return { state: publishJourneyProgress(session, events) };
  });
  runCue(id, result.cue);
  return { state: result.state };
}

async function endSession({ session: id }) {
  await readSession(id);
  return store.update((state, events) => {
    const session = findSession(state, id);
    if (session.end) return { ok: true };
    if (cuePending(session)) throw new StudyError(409, 'Wait for the current error to finish before ending the experiment.');
    session.end = new Date().toISOString();
    session.revision++;
    log(session, events, 'study', 'experiment ended');
    events.push(displayEvent(session));
    return { ok: true };
  });
}

async function listSessions() {
  let state = await store.read();
  const now = Date.now();
  const overdue = state.sessions.filter(({ cue }) => cue && (
    (!cue.finished && cue.endsAt <= now) || (cue.delivery === 'pending' && cue.deliveryStartedAt + 20000 <= now)
  ));
  if (overdue.length) {
    await Promise.all(overdue.map(({ id }) => readSession(id)));
    state = await store.read();
  }
  return { sessions: state.sessions.map(summary) };
}

const routes = {
  'POST /api/error': triggerError,
  'POST /api/log': recordParticipantEvents,
  'POST /api/journey-action': attemptJourneyAction,
  'POST /api/journey-progress': progressJourney,
  'GET /api/logs': listSessions,
  'POST /api/logs/start': createSession,
  'POST /api/logs/stop': endSession,
};

module.exports = { StudyError, routes, readSession, displayEvent, conditions };
