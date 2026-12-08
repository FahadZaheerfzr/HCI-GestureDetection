export function connectExperiment(session, { onScenario, onState, onUnavailable }) {
  const url = '/api/experiment?session=' + encodeURIComponent(session);
  const prefix = 'campus-study:' + session + ':';
  const queue = new Map();
  let sending = false;
  let retry;
  let finishTimer;
  let stopped = false;
  let opened = false;
  let revision = -1;
  let clockOffset = 0;
  let checkingAction = false;
  let deferredState;

  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const event = JSON.parse(localStorage.getItem(key));
      if (event) queue.set(event.id, event);
    }
  } catch {
    // Events can still be sent from memory when browser storage is unavailable.
  }

  const nextBatch = () => [...queue.values()].sort((a, b) => a.at - b.at).slice(0, 5);
  const payload = (events) => JSON.stringify({ session, events });
  function flush() {
    if (!opened || sending || !queue.size) return;
    clearTimeout(retry);
    sending = true;
    const batch = nextBatch();
    fetch('/api/log', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: payload(batch), keepalive: true, signal: AbortSignal.timeout(6000),
    }).then(async (response) => {
      if (!response.ok) throw new Error('Could not save participant events.');
      const { state } = await response.json();
      if (state) handleState(state);
      for (const { id } of batch) {
        queue.delete(id);
        try { localStorage.removeItem(prefix + id); } catch {}
      }
      sending = false;
      flush();
    }).catch(() => {
      sending = false;
      retry = setTimeout(flush, 1500);
    });
  }

  function log(event, detail = '', category = 'gesture', action) {
    if (stopped) return;
    const entry = { id: crypto.randomUUID(), at: Date.now() + clockOffset, event, detail: String(detail).slice(0, 350), category, ...action };
    queue.set(entry.id, entry);
    try { localStorage.setItem(prefix + entry.id, JSON.stringify(entry)); } catch {}
    flush();
  }

  function handleState(state) {
    if (stopped || state.revision <= revision) return;
    if (checkingAction) {
      if (!deferredState || state.revision > deferredState.revision) deferredState = state;
      return;
    }
    revision = state.revision;
    clearTimeout(finishTimer);
    finishTimer = null;
    onState(state);
    if (state.type === 'study_ended') {
      stopped = true;
      stream.close();
    }
    if (state.type === 'gestures_off') {
      scheduleCheck(state.remainingMs + 200);
    }
  }

  function scheduleCheck(ms) {
    finishTimer = setTimeout(() => {
      finishTimer = null;
      checkState(true);
    }, Math.max(250, ms));
  }

  async function checkState(checkingCue = false) {
    try {
      const requestedAt = Date.now();
      const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error('Could not open this experiment. Check the participant link and reload.');
      const { scenario, state, serverTime } = await response.json();
      clockOffset = serverTime - (requestedAt + Date.now()) / 2;
      onScenario(scenario, state.journey);
      handleState(state);
      if (state.type === 'gestures_off' && state.revision === revision && !finishTimer) scheduleCheck(state.remainingMs + 200);
      if (!opened) {
        opened = true;
        log('scenario opened', '', 'study');
        flush();
      }
    } catch (error) {
      onUnavailable(error.message);
      if (checkingCue && !finishTimer && !stopped) scheduleCheck(1500);
    }
  }

  const stream = new EventSource('/events?session=' + encodeURIComponent(session));
  stream.onmessage = (event) => handleState(JSON.parse(event.data));
  stream.addEventListener('open', flush);
  window.addEventListener('online', () => { checkState(); flush(); });
  window.addEventListener('pagehide', () => {
    if (!opened) return;
    log('participant left', '', 'study');
    if (queue.size) navigator.sendBeacon('/api/log', new Blob([payload(nextBatch())], { type: 'application/json' }));
  });
  window.addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });

  checkState();

  async function progress(direction, step) {
    const response = await fetch('/api/journey-progress', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session, step, direction }), signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) throw new Error('Could not update the task. Try again.');
    handleState((await response.json()).state);
  }

  async function attemptAction(action, onOutcome) {
    const id = crypto.randomUUID();
    const body = JSON.stringify({ session, attempt: { ...action, id } });
    const submit = async () => {
      const response = await fetch('/api/journey-action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body, signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) throw new Error('Could not confirm the action.');
      return response.json();
    };
    checkingAction = true;
    try {
      const { accepted, state } = await submit().catch(submit).catch((error) => {
        if (deferredState?.lastAttempt?.id === id) return { accepted: deferredState.lastAttempt.accepted };
        console.error(error.message);
        return { accepted: false };
      });
      onOutcome(accepted);
      if (state) handleState(state);
    } finally {
      checkingAction = false;
      if (deferredState) {
        const state = deferredState;
        deferredState = null;
        handleState(state);
      }
    }
  }

  return { log, progress, attemptAction };
}
