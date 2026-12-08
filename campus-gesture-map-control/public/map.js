// Campus map with MediaPipe hand gesture control.
import { FilesetResolver, GestureRecognizer } from '/mediapipe/vision_bundle.mjs';
import { connectExperiment } from '/experiment.js';
import { drawDetails } from '/map-details.js';
import { formatJourney, loadJourneys, parseJourney, showJourneyPanel } from '/journeys.js';
import { matchesJourneyAction } from '/journey-action.mjs';
import { createPcCue } from '/pc-cue.js';

const MODEL_URL = '/models/gesture_recognizer.task'; // included, so no internet is needed

// Gesture sensitivity
const PINCH_START = 0.30;   // thumb-index distance (relative to hand size) that counts as a pinch
const PINCH_END = 0.45;     // ... and that releases it
const HOLD_ZOOM_MS = 200;   // hold the L shape this long before zooming starts
const ZOOM_SPEED = 0.004;   // how much moving the L shape up/down zooms
const HOLD_VICTORY_MS = 700; // victory sign to close the card / reset the view
const HOLD_PALM_MS = 1000;  // open hand to close the error message
const HOLD_PAUSE_MS = 1000; // both hands up to pause / resume
const SMOOTHING = 0.35;     // cursor smoothing (higher = faster, shakier)
const CAMERA_MARGIN = 0.15; // the middle 70% of the camera image covers the whole screen

const $ = (id) => document.getElementById(id);
const studyId = new URLSearchParams(location.hash.slice(1)).get('experiment');
const previewId = !studyId && new URLSearchParams(location.search).get('journey');
const viewport = $('viewport');
const layer = $('map-layer');
const cursorEl = $('cursor');
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ===================== Map drawing =====================
let campus;
const places = new Map(); // id -> building or icon
const view = { scale: 1, x: 0, y: 0 };

async function drawMap() {
  campus = await (await fetch('/campus.json')).json();
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', campus.width);
  svg.setAttribute('height', campus.height);
  const add = (parent, tag, attrs, text) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (text) el.textContent = text;
    parent.appendChild(el);
    return el;
  };

  for (const d of campus.districts) add(svg, 'rect', { class: 'district', x: d.x, y: d.y, width: d.w, height: d.h, rx: 30 });
  for (const a of campus.areas) {
    add(svg, 'rect', { class: `area ${a.kind}`, x: a.x, y: a.y, width: a.w, height: a.h, rx: a.kind === 'water' ? 120 : 14 });
    add(svg, 'text', { class: 'area-label', x: a.x + a.w / 2, y: a.y + a.h / 2 }, a.name);
  }
  for (const kind of ['footpath', 'road-edge', 'road', 'tram']) {
    for (const r of campus.roads) {
      if (r.kind === kind || (kind === 'road-edge' && r.kind === 'road')) add(svg, 'path', { class: kind, d: r.d });
    }
  }
  for (const r of campus.roads.filter((r) => r.name)) {
    const [x1, y1, x2, y2] = r.d.match(/[\d.]+/g).map(Number);
    const vertical = x1 === x2;
    for (const f of [0.22, 0.78]) {
      const x = x1 + (x2 - x1) * f, y = y1 + (y2 - y1) * f;
      add(svg, 'text', { class: 'road-label', x, y, transform: vertical ? `rotate(-90 ${x} ${y})` : '' }, r.name);
    }
  }
  for (const t of campus.trees) add(svg, 'circle', { class: 'tree', cx: t.x, cy: t.y, r: t.r });

  for (const b of campus.buildings) {
    places.set(b.id, b);
    const g = add(svg, 'g', { class: `place building ${b.type}`, 'data-id': b.id });
    add(g, 'rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: 8 });
    const lettered = /^Building [A-Z] – /.test(b.name);
    const label = b.name.replace(/^Building [A-Z] – /, '');
    const size = Math.max(11, Math.min(22, (b.w * 0.9) / (label.length * 0.58)));
    add(g, 'text', { class: 'code', x: b.x + b.w / 2, y: b.y + b.h / 2 - size * (lettered ? 1.1 : 0.8), 'font-size': size * (lettered ? 2.2 : 1.1) }, b.code);
    add(g, 'text', { x: b.x + b.w / 2, y: b.y + b.h / 2 + size * (lettered ? 1 : 0.6), 'font-size': size }, label);
  }
  for (const l of campus.labels) add(svg, 'text', { class: 'district-label', x: l.x, y: l.y }, l.text);
  for (const p of campus.pois) {
    places.set(p.id, p);
    const g = add(svg, 'g', { class: `place poi ${p.kind}`, 'data-id': p.id });
    add(g, 'circle', { cx: p.x, cy: p.y, r: 26 });
    add(g, 'text', { x: p.x, y: p.y + 2 }, p.icon);
    if (['bus', 'tram', 'cafe'].includes(p.kind)) add(g, 'text', { class: 'poi-label', x: p.x, y: p.y + 44 }, p.name.replace(/ – .*| \(.*\)/, ''));
  }
  drawDetails(svg, campus, add, places, (id) => selectPlace(id, 'keyboard'));
  layer.appendChild(svg);
  resetView();
  highlightTaskTarget();
}

// ===================== Moving the map =====================
function applyView() {
  layer.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  const zoom = view.scale >= 1.15 ? 'close' : view.scale >= 0.70 ? 'street' : 'campus';
  if (layer.dataset.zoom === zoom) return;
  layer.dataset.zoom = zoom;
  $('zoom-label').textContent = { campus: 'Campus overview', street: 'Streets and stops', close: 'Close-up details' }[zoom];
}
function resetView() {
  const r = viewport.getBoundingClientRect();
  view.scale = campus.start.scale;
  view.x = r.width / 2 - campus.start.x * view.scale;
  view.y = r.height / 2 - campus.start.y * view.scale;
  applyView();
}
function zoomAt(factor, screenX, screenY) {
  const r = viewport.getBoundingClientRect();
  const px = screenX - r.left, py = screenY - r.top;
  const newScale = Math.min(4, Math.max(0.12, view.scale * factor));
  view.x = px - (px - view.x) * (newScale / view.scale);
  view.y = py - (py - view.y) * (newScale / view.scale);
  view.scale = newScale;
  applyView();
}
function panBy(dx, dy) { view.x += dx; view.y += dy; applyView(); }
function restoreView(previous) {
  Object.assign(view, previous);
  applyView();
}

// ===================== Selecting places =====================
let hoverId = null;
let selectedId = null;
const placeEl = (id) => layer.querySelector(`[data-id="${id}"]`);
function placeAt(x, y) {
  const el = document.elementFromPoint(x, y);
  const g = el && el.closest && el.closest('.place');
  return g ? g.dataset.id : null;
}
function setHover(id) {
  if (id === hoverId) return;
  if (hoverId) placeEl(hoverId)?.classList.remove('hover');
  hoverId = id;
  if (id) placeEl(id)?.classList.add('hover');
}
function selectPlace(id, how) {
  if (!mapInputAllowed()) return;
  const place = places.get(id);
  applyMapAction('select', `${place.name} (${how})`, id, () => {
    if (selectedId) placeEl(selectedId)?.classList.remove('selected');
    selectedId = id;
    placeEl(id)?.classList.add('selected');
    showInfo(place);
  });
}
function closeInfo() {
  $('info-card').hidden = true;
  if (selectedId) placeEl(selectedId)?.classList.remove('selected');
  selectedId = null;
}
function requestCloseInfo(how) {
  if ($('info-card').hidden || !mapInputAllowed()) return false;
  applyMapAction('close card', how, selectedId, closeInfo);
  return true;
}
$('info-close').onclick = () => requestCloseInfo('close button');

function showInfo(p) {
  const today = DAYS[new Date().getDay()];
  const todayRow = today === 'Saturday' ? 'Sat' : today === 'Sunday' ? 'Sun' : 'Mon–Fri';
  $('info-name').textContent = p.name;
  $('info-sub').textContent = p.context || (p.district ? `${p.district} · code ${p.code}` : { bus: 'Bus stop', tram: 'Tram station', cafe: 'Café' }[p.kind] || '');
  const body = $('info-body');
  body.innerHTML = '';
  const add = (tag, text) => { const e = document.createElement(tag); if (text) e.textContent = text; body.appendChild(e); return e; };
  add('p', p.description);
  if (p.facilities) {
    add('h3', 'Facilities');
    const ul = add('ul');
    for (const f of p.facilities) { const li = document.createElement('li'); li.textContent = f; ul.appendChild(li); }
  }
  const table = (rows, highlight) => {
    const t = add('table');
    for (const [k, v] of Object.entries(rows)) {
      const tr = t.insertRow();
      if (k === highlight) tr.className = 'today';
      tr.insertCell().textContent = k === highlight ? `${k} (today)` : k;
      tr.insertCell().textContent = v;
    }
  };
  if (p.hours) { add('h3', 'Opening hours'); table(p.hours, todayRow); }
  if (p.menu) { add('h3', `Today's menu (${today})`); table(p.menu[today]); }
  $('info-card').hidden = false;
}

// ===================== Mouse (for testing without a camera) =====================
let drag = null;
viewport.onpointerdown = (e) => {
  if (!mapInputAllowed() || wheelStart || s.panStart || s.zoomStart) return;
  drag = { x: e.clientX, y: e.clientY, moved: 0, start: { ...view } };
};
viewport.onpointermove = (e) => {
  if (!mapInputAllowed() || !drag) return;
  drag.moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
  panBy(e.clientX - drag.x, e.clientY - drag.y);
  drag.x = e.clientX; drag.y = e.clientY;
};
viewport.onpointerup = (e) => {
  if (!drag) return;
  const { moved, start } = drag;
  drag = null;
  if (!mapInputAllowed()) return;
  if (moved < 6) {
    const id = placeAt(e.clientX, e.clientY);
    if (id) selectPlace(id, 'mouse');
    else sendLog('click empty space', 'mouse');
  } else {
    applyMapAction('pan', 'mouse, moved ' + Math.round(moved) + ' px', undefined, undefined, start);
  }
};
let wheelTimer;
let wheelStart;
viewport.onwheel = (e) => {
  e.preventDefault();
  if (!mapInputAllowed() || drag || s.panStart || s.zoomStart) return;
  wheelStart ??= { ...view };
  zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => {
    const start = wheelStart;
    wheelStart = null;
    if (start && view.scale !== start.scale) applyMapAction(view.scale > start.scale ? 'zoom in' : 'zoom out', 'mouse wheel',
      undefined, undefined, start);
  }, 250);
};

// ===================== Experiment display =====================
let gesturesOn = true;
let interruptionActive = false;
let experimentEnded = false;
let journeyState;
let renderJourney;
let practiceTasks;
let practiceStep = 1;
let errorShownAt = 0;
let lastDisplayedCue;
let blockedGesture;
let blockedAt = -Infinity;
let experiment;
const pcCue = studyId ? createPcCue() : null;
let completionPending = false;
let actionPending = false;
let needsGestureRelease = false;

function updateExperiment(state) {
  if (state.journey) journeyState = state.journey;
  interruptionActive = state.type === 'gestures_off';
  if (state.type === 'study_ended') {
    experimentEnded = true;
    gesturesOn = false;
    $('scenario-dialog').close();
    cameraError('This experiment has ended.');
    $('start-btn').disabled = true;
    if (state.journey) renderJourney?.(journeyState);
    showCompletion();
    return;
  }
  if (interruptionActive) {
    if (gesturesOn) {
      gesturesOn = false;
      needsGestureRelease = true;
      cancelMapMotion();
      resetGestureState();
    }
    blockedGesture = null;
  } else {
    gesturesOn = !journeyState || journeyState.started;
  }
  if (state.message) showCueOnce(state);
  if (state.journey) {
    renderJourney?.(journeyState);
    showOpeningTask();
    highlightTaskTarget();
  }
  showCompletion();
}

function showCueOnce({ id, message }) {
  if (id === lastDisplayedCue) return;
  lastDisplayedCue = id;
  try {
    const key = 'campus-cue:' + studyId;
    if (sessionStorage.getItem(key) === id) return;
    sessionStorage.setItem(key, id);
  } catch {}
  showError(message);
}

function describeAction(event, target) {
  const goal = activeGoal();
  if (!target && ['pan', 'zoom in', 'zoom out'].includes(event)) {
    const landmark = goal?.target || (event === 'pan' && journeyState && !journeyState.automatic ? 'library-cafe' : undefined);
    if (landmark && targetInView(landmark, event === 'pan' && Boolean(goal))) target = landmark;
  }
  return { target, zoom: layer.dataset.zoom };
}

function mapInputAllowed() {
  return gesturesOn && !actionPending && $('error-screen').hidden;
}

function applyMapAction(event, detail, target, commit, startView) {
  if (!mapInputAllowed()) {
    if (startView) restoreView(startView);
    return;
  }
  const action = describeAction(event, target);
  if (!journeyState?.automatic || !matchesJourneyAction(activeGoal(), { event, ...action })) {
    commit?.();
    sendLog(event, detail, 'gesture', target);
    return;
  }
  actionPending = true;
  experiment.attemptAction({ ...action, step: journeyState.step, event, detail }, (accepted) => {
    if (accepted) commit?.();
    else if (startView) restoreView(startView);
  }).catch((error) => console.error(error.message)).finally(() => { actionPending = false; });
}

function sendLog(event, detail = '', category = 'gesture', target) {
  let action;
  if (category === 'gesture') {
    const described = describeAction(event, target);
    if (journeyState?.started && journeyState.step <= journeyState.total) action = { step: journeyState.step, ...described };
    if (practiceTasks && matchesJourneyAction(activeGoal(), { event, ...described })) {
      practiceStep++;
      renderJourney({ started: true, step: practiceStep });
      highlightTaskTarget();
    }
  }
  experiment?.log(event, detail, category, action);
}

function showError(message) {
  if ($('scenario-dialog').open) $('scenario-dialog').close();
  $('error-message').textContent = message;
  $('error-screen').hidden = false;
  $('error-sound').hidden = true;
  errorShownAt = performance.now();
  sendLog('public message shown', message, 'error');
  playPublicCue();
}

async function playPublicCue() {
  if (!pcCue) return;
  const cue = lastDisplayedCue;
  try {
    await pcCue.play();
    if (cue === lastDisplayedCue) $('error-sound').hidden = true;
    sendLog('public sound playback started', '', 'diagnostic');
  } catch (error) {
    if (cue === lastDisplayedCue && !$('error-screen').hidden) $('error-sound').hidden = false;
    sendLog('public sound blocked', error.name || 'Playback failed', 'diagnostic');
  }
}
function closeError(how) {
  if ($('error-screen').hidden) return;
  $('error-screen').hidden = true;
  $('palm-progress').style.width = '0';
  sendLog('public message closed', `with ${how}, shown for ${((performance.now() - errorShownAt) / 1000).toFixed(1)} s`, 'error');
  showCompletion();
}
$('error-ok').onclick = () => closeError('OK button');
$('error-sound').onclick = playPublicCue;

function showCompletion() {
  if (!completionPending || interruptionActive || !$('error-screen').hidden) return;
  completionPending = false;
  if ($('scenario-dialog').open) $('scenario-dialog').close();
  $('complete-dialog').showModal();
}

// ===================== Hand gestures (MediaPipe) =====================
const video = $('camera');
let recognizer;
let startingCamera = false;
let frame;

function cameraError(message) {
  cancelAnimationFrame(frame);
  video.srcObject?.getTracks().forEach((track) => track.stop());
  video.srcObject = null;
  resetGestureState();
  $('status').textContent = 'Camera off';
  $('start-screen').hidden = false;
  $('pause-screen').hidden = true;
  $('error-screen').hidden = true;
  s.paused = false;
  s.bothUpSince = 0;
  s.bothUpDone = false;
  $('start-error').textContent = message;
  $('start-btn').disabled = experimentEnded;
  $('start-btn').textContent = 'Try again';
}

$('start-btn').onclick = async () => {
  pcCue?.prime();
  $('start-btn').disabled = true;
  $('start-btn').textContent = 'Loading…';
  $('start-error').textContent = '';
  sendLog('camera start requested', '', 'study');
  startingCamera = true;
  try {
    recognizer?.close();
    recognizer = undefined;
    const files = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
    const options = (delegate) => ({ baseOptions: { modelAssetPath: MODEL_URL, delegate }, runningMode: 'VIDEO', numHands: 2 });
    recognizer = await GestureRecognizer.createFromOptions(files, options('GPU'))
      .catch(() => GestureRecognizer.createFromOptions(files, options('CPU'))); // some PCs have no usable GPU
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
    await video.play();
    if (experimentEnded) return cameraError('This experiment has ended.');
    lastVideoTime = -1;
    $('start-screen').hidden = true;
    $('status').textContent = 'Camera on';
    sendLog('camera started', '', 'study');
    frame = requestAnimationFrame(loop);
  } catch (e) {
    if (experimentEnded) return cameraError('This experiment has ended.');
    sendLog('camera startup failed', e.message, 'diagnostic');
    cameraError(`Could not start the camera: ${e.message}`);
  } finally {
    startingCamera = false;
  }
};

// Gesture state
const s = { gesture: 'None', since: 0, cursor: null, pinching: false, panFrom: null, panStart: null, panDistance: 0, zoomFrom: null, zoomStart: null, victoryDone: false,
  paused: false, bothUpSince: 0, bothUpDone: false };
let lastVideoTime = -1;

function loop() {
  const now = performance.now();
  if (video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    try {
      const result = recognizer.recognizeForVideo(video, now);
      if (gesturesOn && !actionPending) handleHands(result, now);
      else if (interruptionActive) logBlockedGesture(result, now);
    } catch (error) {
      console.error(error);
      sendLog('gesture tracking stopped', error.message, 'diagnostic');
      cameraError('Gesture tracking stopped. Start the camera again to continue.');
      return;
    }
  }
  frame = requestAnimationFrame(loop);
}

function logBlockedGesture(result, now) {
  const hand = result.landmarks?.[0];
  const gesture = result.gestures?.[0]?.[0];
  let attempt;
  if (hand) {
    if (gesture?.score > 0.55 && ['Closed_Fist', 'Victory', 'Open_Palm'].includes(gesture.categoryName)) {
      attempt = gesture.categoryName;
    } else if (isLShape(hand)) attempt = 'L shape';
    else if (distance(hand[4], hand[8]) / distance(hand[0], hand[9]) < PINCH_START) attempt = 'pinch';
  }
  needsGestureRelease = Boolean(attempt && attempt !== 'Open_Palm');
  if (attempt && attempt !== blockedGesture && now - blockedAt >= 250) {
    sendLog('gesture attempt during interruption', attempt);
    blockedAt = now;
    blockedGesture = attempt;
  }
  if (!attempt) blockedGesture = null;
}

function handleHands(result, now) {
  const hands = result.landmarks || [];
  const names = (result.gestures || []).map((g) => (g[0] && g[0].score > 0.55 ? g[0].categoryName : 'None'));

  // Pause: hold both hands up (open palms, fingers above the wrist)
  const handUp = (i) => names[i] === 'Open_Palm' && hands[i][12].y < hands[i][0].y;
  const bothUp = hands.length === 2 && handUp(0) && handUp(1);
  if (bothUp) {
    if (!s.bothUpSince) s.bothUpSince = now;
    const progress = Math.min(1, (now - s.bothUpSince) / HOLD_PAUSE_MS);
    $('pause-progress').style.width = s.paused ? `${progress * 100}%` : '0';
    if (progress >= 1 && !s.bothUpDone) {
      s.bothUpDone = true;
      s.paused = !s.paused;
      $('pause-screen').hidden = !s.paused;
      sendLog(s.paused ? 'pause' : 'resume', 'both hands up');
    }
  } else {
    s.bothUpSince = 0;
    s.bothUpDone = false;
    $('pause-progress').style.width = '0';
  }
  if (!hands.length) needsGestureRelease = false;
  if (s.paused || bothUp || !hands.length) { resetGestureState(); return; }

  oneHand(hands[0], names[0], now);
}

function toScreen(point) {
  const r = viewport.getBoundingClientRect();
  const clamp = (v) => Math.min(1, Math.max(0, (v - CAMERA_MARGIN) / (1 - 2 * CAMERA_MARGIN)));
  return { x: r.left + clamp(1 - point.x) * r.width, y: r.top + clamp(point.y) * r.height }; // mirrored
}
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function oneHand(hand, gesture, now) {
  // Cursor follows the index fingertip
  const tip = toScreen(hand[8]);
  s.cursor = s.cursor ? { x: s.cursor.x + (tip.x - s.cursor.x) * SMOOTHING, y: s.cursor.y + (tip.y - s.cursor.y) * SMOOTHING } : tip;
  cursorEl.hidden = false;
  cursorEl.style.left = `${s.cursor.x}px`;
  cursorEl.style.top = `${s.cursor.y}px`;

  if (isLShape(hand)) gesture = 'L_Shape'; // our own gesture, MediaPipe has no "L"
  if (gesture !== s.gesture) {
    s.gesture = gesture;
    s.since = now;
    s.victoryDone = false;
  }
  const heldFor = now - s.since;

  // Pinch = click (select a place or press a button)
  const pinch = distance(hand[4], hand[8]) / distance(hand[0], hand[9]);
  if (needsGestureRelease && pinch > PINCH_END && !['Closed_Fist', 'L_Shape', 'Victory'].includes(gesture)) {
    needsGestureRelease = false;
  }
  if (gesture !== 'Closed_Fist') endPan();
  if (gesture !== 'L_Shape') endZoom();
  if (actionPending || drag || wheelStart) return;
  if (!needsGestureRelease && !s.pinching && pinch < PINCH_START && gesture !== 'Closed_Fist') {
    s.pinching = true;
    const el = document.elementFromPoint(s.cursor.x, s.cursor.y);
    const button = el && el.closest && el.closest('button');
    if (button) { sendLog('pinch button', button.textContent.trim() || button.getAttribute('aria-label')); button.click(); }
    else if ($('error-screen').hidden && el?.closest('#viewport')) {
      const id = placeAt(s.cursor.x, s.cursor.y);
      if (id) selectPlace(id, 'pinch');
      else sendLog('pinch empty space');
    }
  } else if (s.pinching && pinch > PINCH_END) s.pinching = false;
  cursorEl.classList.toggle('pinch', s.pinching);

  // While the error message is up, only the open hand (or pinching OK) works
  if (!$('error-screen').hidden) {
    const progress = gesture === 'Open_Palm' ? Math.min(1, heldFor / HOLD_PALM_MS) : 0;
    $('palm-progress').style.width = `${progress * 100}%`;
    if (progress >= 1) closeError('open hand');
    return;
  }

  if (needsGestureRelease || actionPending) return;
  setHover(placeAt(s.cursor.x, s.cursor.y));

  // Fist = grab and pan
  const palm = toScreen(hand[9]);
  if (gesture === 'Closed_Fist') {
    if (s.panFrom) {
      const dx = (palm.x - s.panFrom.x) * 1.6, dy = (palm.y - s.panFrom.y) * 1.6;
      panBy(dx, dy);
      s.panDistance += Math.hypot(dx, dy);
    } else {
      s.panStart = { ...view };
    }
    s.panFrom = palm;
  }
  cursorEl.classList.toggle('fist', gesture === 'Closed_Fist');

  // L shape (thumb and index out) moved up = zoom in, moved down = zoom out
  if (gesture === 'L_Shape' && heldFor > HOLD_ZOOM_MS) {
    if (s.zoomFrom === null) { s.zoomFrom = palm.y; s.zoomStart = { ...view }; }
    const r = viewport.getBoundingClientRect();
    zoomAt(Math.exp((s.zoomFrom - palm.y) * ZOOM_SPEED), r.left + r.width / 2, r.top + r.height / 2);
    s.zoomFrom = palm.y;
  }
  cursorEl.classList.toggle('zoom', gesture === 'L_Shape');

  // Victory = close the info card, or reset the view if no card is open
  if (gesture === 'Victory' && heldFor > HOLD_VICTORY_MS && !s.victoryDone) {
    s.victoryDone = true;
    if (!requestCloseInfo('victory sign')) { resetView(); sendLog('reset view', 'victory sign'); }
  }
}

// L shape: index finger and thumb stretched out at an angle, the other three fingers curled.
function isLShape(hand) {
  const size = distance(hand[0], hand[9]);
  const fromWrist = (i) => distance(hand[0], hand[i]);
  const indexOut = fromWrist(8) > fromWrist(6) * 1.15;
  const othersCurled = [[12, 10], [16, 14], [20, 18]].every(([tip, joint]) => fromWrist(tip) < fromWrist(joint) * 1.05);
  const thumbOut = distance(hand[4], hand[5]) / size > 0.5;
  // angle between thumb (2->4) and index finger (5->8)
  const a = { x: hand[4].x - hand[2].x, y: hand[4].y - hand[2].y };
  const b = { x: hand[8].x - hand[5].x, y: hand[8].y - hand[5].y };
  const angle = Math.acos((a.x * b.x + a.y * b.y) / (Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y) || 1)) * 180 / Math.PI;
  return indexOut && othersCurled && thumbOut && angle > 45;
}

function activeGoal() {
  return journeyState?.started ? journeyState.goal : practiceTasks?.[practiceStep - 1];
}

let highlightedTarget;

function highlightTaskTarget() {
  if (highlightedTarget) placeEl(highlightedTarget)?.classList.remove('task-target');
  highlightedTarget = activeGoal()?.target;
  if (highlightedTarget) placeEl(highlightedTarget)?.classList.add('task-target');
}

function targetInView(id, centered) {
  const place = places.get(id);
  if (!place) return false;
  const { width, height } = viewport.getBoundingClientRect();
  const x = view.x + (place.x + (place.w || 0) / 2) * view.scale;
  const y = view.y + (place.y + (place.h || 0) / 2) * view.scale;
  const margin = centered ? .2 : 0;
  return x >= width * margin && x <= width * (1 - margin) && y >= height * margin && y <= height * (1 - margin);
}

function endPan() {
  const { panStart, panDistance } = s;
  s.panFrom = null;
  s.panStart = null;
  s.panDistance = 0;
  if (panStart && panDistance > 20) {
    applyMapAction('pan', `moved ${Math.round(panDistance)} px`, undefined, undefined, panStart);
  }
}
function endZoom() {
  const start = s.zoomStart;
  s.zoomFrom = null;
  s.zoomStart = null;
  if (start && Math.abs(view.scale - start.scale) > 0.01) {
    applyMapAction(view.scale > start.scale ? 'zoom in' : 'zoom out',
      `${start.scale.toFixed(2)}x to ${view.scale.toFixed(2)}x`, undefined, undefined, start);
  }
}

function cancelMapMotion() {
  const start = drag?.start || wheelStart || s.panStart || s.zoomStart;
  if (start) restoreView(start);
  drag = wheelStart = s.panStart = s.zoomStart = null;
  clearTimeout(wheelTimer);
}

function resetGestureState() {
  endPan(); endZoom();
  s.cursor = null; s.pinching = false; s.gesture = 'None';
  cursorEl.hidden = true;
  setHover(null);
}

let currentScenario;
let currentJourney;

function showOpeningTask() {
  if (!journeyState || !currentJourney) return;
  const { started, step, total } = journeyState;
  const task = started && currentJourney.steps[step - 1];
  $('study-scenario').textContent = task ? `${currentJourney.title}\n\nTask ${step} of ${total}\n${task}` : currentJourney.title;
}

function showScenario(scenario, guidance, previewTasks) {
  if (currentScenario === scenario) return;
  currentScenario = scenario;
  completionPending = false;
  const journey = currentJourney = parseJourney(scenario);
  journeyState ??= guidance;
  practiceTasks = previewTasks;
  practiceStep = 1;
  $('study-scenario').textContent = scenario;
  showOpeningTask();
  $('scenario-text').textContent = journeyState ? '' : scenario;
  $('study-scenario').hidden = $('scenario-button').hidden = false;
  const openAll = () => {
    $('scenario-dialog').showModal();
    sendLog('scenario reviewed', '', 'study');
  };
  $('scenario-button').textContent = journey ? 'Journey' : 'Scenario';
  $('scenario-button').onclick = journey ? () => { $('journey-panel').hidden = !$('journey-panel').hidden; } : openAll;
  $('journey-all').onclick = openAll;
  $('journey-all').hidden = Boolean(journeyState || previewTasks);
  $('journey-panel').hidden = !journey;
  if (!journey) return;
  renderJourney = showJourneyPanel(journey, {
    canAdvance: () => gesturesOn && !experimentEnded && $('error-screen').hidden,
    log: (event, detail) => sendLog(event, detail, 'study'),
    storageKey: !journeyState && studyId && 'campus-journey:' + studyId,
    automatic: Boolean(previewTasks || journeyState?.automatic),
    waiting: Boolean(journeyState),
    progress: journeyState && !journeyState.automatic && ((direction, step) => experiment.progress(direction, step)),
    onComplete() { completionPending = true; showCompletion(); },
  });
  if (journeyState) renderJourney(journeyState);
  highlightTaskTarget();
}

async function previewJourney() {
  const journeys = await loadJourneys();
  const picker = $('preview-journey');
  picker.replaceChildren(...journeys.map(({ title, id }) => new Option(title, id)));
  picker.value = journeys.some(({ id }) => id === previewId) ? previewId : journeys[0].id;
  picker.onchange = () => {
    const journey = journeys.find(({ id }) => id === picker.value);
    const url = new URL(location.href);
    url.searchParams.set('journey', journey.id);
    history.replaceState(null, '', url);
    closeInfo();
    resetView();
    showScenario(formatJourney(journey), null, journey.tasks);
  };
  const initial = journeys.find(({ id }) => id === picker.value);
  showScenario(formatJourney(initial), null, initial.tasks);
  picker.hidden = false;
  $('start-screen').hidden = true;
  $('status').textContent = 'Mouse preview';
  $('legend').textContent = 'Drag to pan, scroll to zoom, and click a place to inspect it. Tasks advance as you complete them.';
  for (const [id, factor] of [['preview-zoom-out', 1 / 1.35], ['preview-zoom-in', 1.35]]) {
    $(id).hidden = false;
    $(id).onclick = () => {
      const rect = viewport.getBoundingClientRect();
      const previous = view.scale;
      zoomAt(factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (view.scale !== previous) sendLog(factor > 1 ? 'zoom in' : 'zoom out');
    };
  }
}

if (studyId) {
  $('start-btn').disabled = true;
  experiment = connectExperiment(studyId, {
    onScenario(scenario, guidance) {
      showScenario(scenario, guidance);
      if (!startingCamera && !experimentEnded && !video.srcObject) $('start-btn').disabled = false;
    },
    onState: updateExperiment,
    onUnavailable(message) {
      if ($('start-screen').hidden) return;
      $('start-error').textContent = message;
    },
  });
}

drawMap().then(() => { if (previewId) return previewJourney(); }).catch(() => {
  $('start-error').textContent = 'Could not load the campus map. Reload this page to try again.';
});
