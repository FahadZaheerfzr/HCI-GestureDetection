// Campus map with MediaPipe hand gesture control.
import { FilesetResolver, GestureRecognizer } from '/mediapipe/vision_bundle.mjs';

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
const viewport = $('viewport');
const layer = $('map-layer');
const cursorEl = $('cursor');
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ===================== Map drawing =====================
let campus;
const places = new Map(); // id -> building or icon
const view = { scale: 1, x: 0, y: 0 };

async function drawMap() {
  campus = await (await fetch('campus.json')).json();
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
  layer.appendChild(svg);
  resetView();
}

// ===================== Moving the map =====================
function applyView() { layer.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`; }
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
  sendLog('select', `${places.get(id).name} (${how})`);
  if (selectedId) placeEl(selectedId)?.classList.remove('selected');
  selectedId = id;
  placeEl(id)?.classList.add('selected');
  showInfo(places.get(id));
}
function closeInfo() {
  if ($('info-card').hidden) return false;
  $('info-card').hidden = true;
  if (selectedId) placeEl(selectedId)?.classList.remove('selected');
  selectedId = null;
  return true;
}
$('info-close').onclick = () => { if (closeInfo()) sendLog('close card', 'close button'); };

function showInfo(p) {
  const today = DAYS[new Date().getDay()];
  const todayRow = today === 'Saturday' ? 'Sat' : today === 'Sunday' ? 'Sun' : 'Mon–Fri';
  $('info-name').textContent = p.name;
  $('info-sub').textContent = p.district ? `${p.district} · code ${p.code}` : { bus: 'Bus stop', tram: 'Tram station', cafe: 'Café' }[p.kind] || '';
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
viewport.onpointerdown = (e) => { drag = { x: e.clientX, y: e.clientY, moved: 0 }; };
viewport.onpointermove = (e) => {
  if (!drag) return;
  drag.moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
  panBy(e.clientX - drag.x, e.clientY - drag.y);
  drag.x = e.clientX; drag.y = e.clientY;
};
viewport.onpointerup = (e) => {
  if (drag && drag.moved < 6) { const id = placeAt(e.clientX, e.clientY); if (id) selectPlace(id, 'mouse'); }
  drag = null;
};
viewport.onwheel = (e) => { e.preventDefault(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY); };

// ===================== Errors from the control page =====================
let gesturesOn = true;
let errorShownAt = 0;

// Messages from the server (it reconnects by itself if the server restarts)
new EventSource('/events').onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.type === 'gestures_off') {
    // The error: the camera stops recognising gestures until the server says otherwise.
    gesturesOn = false;
    resetGestureState();
  }
  if (msg.type === 'gestures_on') {
    gesturesOn = true;
    if (msg.cue === 'public') showError(msg.message);
  }
};

// Sends an event to the log (only recorded while logging is started on the log page).
function sendLog(event, detail = '', category = 'gesture') {
  fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category, event, detail }) }).catch(() => {});
}

function showError(message) {
  $('error-message').textContent = message;
  $('error-screen').hidden = false;
  errorShownAt = performance.now();
  sendLog('public message shown', message, 'error');
}
function closeError(how) {
  if ($('error-screen').hidden) return;
  $('error-screen').hidden = true;
  $('palm-progress').style.width = '0';
  sendLog('public message closed', `with ${how}, shown for ${((performance.now() - errorShownAt) / 1000).toFixed(1)} s`, 'error');
}
$('error-ok').onclick = () => closeError('OK button');

// ===================== Hand gestures (MediaPipe) =====================
const video = $('camera');
let recognizer;

$('start-btn').onclick = async () => {
  $('start-btn').disabled = true;
  $('start-btn').textContent = 'Loading…';
  try {
    const files = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
    const options = (delegate) => ({ baseOptions: { modelAssetPath: MODEL_URL, delegate }, runningMode: 'VIDEO', numHands: 2 });
    recognizer = await GestureRecognizer.createFromOptions(files, options('GPU'))
      .catch(() => GestureRecognizer.createFromOptions(files, options('CPU'))); // some PCs have no usable GPU
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
    await video.play();
    $('start-screen').hidden = true;
    $('status').textContent = 'Camera on';
    requestAnimationFrame(loop);
  } catch (e) {
    $('start-error').textContent = `Could not start the camera: ${e.message}`;
    $('start-btn').disabled = false;
    $('start-btn').textContent = 'Try again';
  }
};

// Gesture state
const s = { gesture: 'None', since: 0, cursor: null, pinching: false, panFrom: null, panDistance: 0, zoomFrom: null, zoomStartScale: 1, victoryDone: false,
  paused: false, bothUpSince: 0, bothUpDone: false };
let lastVideoTime = -1;

function loop() {
  const now = performance.now();
  if (gesturesOn && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    handleHands(recognizer.recognizeForVideo(video, now), now);
  }
  requestAnimationFrame(loop);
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
  if (gesture !== s.gesture) { s.gesture = gesture; s.since = now; s.victoryDone = false; }
  const heldFor = now - s.since;

  // Pinch = click (select a place or press a button)
  const pinch = distance(hand[4], hand[8]) / distance(hand[0], hand[9]);
  if (!s.pinching && pinch < PINCH_START && gesture !== 'Closed_Fist') {
    s.pinching = true;
    const el = document.elementFromPoint(s.cursor.x, s.cursor.y);
    const button = el && el.closest && el.closest('button');
    if (button) { sendLog('pinch button', button.textContent.trim() || button.getAttribute('aria-label')); button.click(); }
    else if ($('error-screen').hidden) { const id = placeAt(s.cursor.x, s.cursor.y); if (id) selectPlace(id, 'pinch'); }
  } else if (s.pinching && pinch > PINCH_END) s.pinching = false;
  cursorEl.classList.toggle('pinch', s.pinching);

  // While the error message is up, only the open hand (or pinching OK) works
  if (!$('error-screen').hidden) {
    const progress = gesture === 'Open_Palm' ? Math.min(1, heldFor / HOLD_PALM_MS) : 0;
    $('palm-progress').style.width = `${progress * 100}%`;
    if (progress >= 1) closeError('open hand');
    return;
  }

  setHover(placeAt(s.cursor.x, s.cursor.y));

  // Fist = grab and pan
  const palm = toScreen(hand[9]);
  if (gesture === 'Closed_Fist') {
    if (s.panFrom) {
      const dx = (palm.x - s.panFrom.x) * 1.6, dy = (palm.y - s.panFrom.y) * 1.6;
      panBy(dx, dy);
      s.panDistance += Math.hypot(dx, dy);
    }
    s.panFrom = palm;
  } else endPan();
  cursorEl.classList.toggle('fist', gesture === 'Closed_Fist');

  // L shape (thumb and index out) moved up = zoom in, moved down = zoom out
  if (gesture === 'L_Shape' && heldFor > HOLD_ZOOM_MS) {
    if (s.zoomFrom === null) { s.zoomFrom = palm.y; s.zoomStartScale = view.scale; }
    const r = viewport.getBoundingClientRect();
    zoomAt(Math.exp((s.zoomFrom - palm.y) * ZOOM_SPEED), r.left + r.width / 2, r.top + r.height / 2);
    s.zoomFrom = palm.y;
  } else endZoom();
  cursorEl.classList.toggle('zoom', gesture === 'L_Shape');

  // Victory = close the info card, or reset the view if no card is open
  if (gesture === 'Victory' && heldFor > HOLD_VICTORY_MS && !s.victoryDone) {
    s.victoryDone = true;
    if (closeInfo()) sendLog('close card', 'victory sign');
    else { resetView(); sendLog('reset view', 'victory sign'); }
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

function endPan() {
  if (s.panFrom && s.panDistance > 20) sendLog('pan', `moved ${Math.round(s.panDistance)} px`);
  s.panFrom = null;
  s.panDistance = 0;
}
function endZoom() {
  if (s.zoomFrom !== null && Math.abs(view.scale - s.zoomStartScale) > 0.01) {
    sendLog(view.scale > s.zoomStartScale ? 'zoom in' : 'zoom out', `${s.zoomStartScale.toFixed(2)}x to ${view.scale.toFixed(2)}x`);
  }
  s.zoomFrom = null;
}

function resetGestureState() {
  endPan(); endZoom();
  s.cursor = null; s.pinching = false; s.gesture = 'None';
  cursorEl.hidden = true;
  setHover(null);
}

drawMap();
