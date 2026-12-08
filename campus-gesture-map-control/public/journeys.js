export async function loadJourneys() {
  const response = await fetch('/journeys.json');
  if (!response.ok) throw new Error('Could not load journeys.');
  return response.json();
}

export function formatJourney({ title, tasks }) {
  return title + '\n\n' + tasks.map(({ text }, index) => (index + 1) + '. ' + text).join('\n');
}

export function parseJourney(instructions) {
  const [title, ...lines] = instructions.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length || /^\d+\.\s/.test(title)) return null;
  const steps = [];
  for (const [index, line] of lines.entries()) {
    const start = (index + 1) + '. ';
    if (!line.startsWith(start) || !line.slice(start.length).trim()) return null;
    steps.push(line.slice(start.length).trim());
  }
  return { title, steps };
}

export function showJourneyPanel(journey, { canAdvance, log, storageKey, progress, onComplete, automatic = false, waiting = false }) {
  const $ = (id) => document.getElementById(id);
  const { title, steps } = journey;
  let index = 0;
  let started = !progress && !waiting;
  let busy = false;
  let completionReported = false;
  try {
    const saved = storageKey && sessionStorage.getItem(storageKey);
    if (saved !== null && saved !== undefined && /^\d+$/.test(saved)) index = Math.min(Number(saved), steps.length);
  } catch {}

  function render() {
    const done = index === steps.length;
    $('journey-title').textContent = title;
    $('journey-count').textContent = !started ? 'Opening journey' : done ? 'Journey complete' : 'Task ' + (index + 1) + ' of ' + steps.length;
    $('journey-step').textContent = !started ? '' : done ? 'You’ve reached the last task.' : steps[index];
    $('journey-back').hidden = automatic || !started;
    $('journey-back').disabled = index === 0 || busy;
    $('journey-next').hidden = automatic || !started || done;
    $('journey-next').disabled = busy;
    $('journey-next').textContent = index === steps.length - 1 ? 'Finish journey' : 'Next step';
    if (storageKey) {
      try { sessionStorage.setItem(storageKey, String(index)); } catch {}
    }
    if (started && done && !completionReported) {
      completionReported = true;
      onComplete?.();
    }
  }

  async function requestProgress(direction) {
    busy = true;
    $('journey-status').textContent = '';
    render();
    try { await progress(direction, index + 1); }
    catch { $('journey-status').textContent = 'Could not update the task. Try again.'; }
    finally { busy = false; render(); }
  }

  $('journey-back').onclick = () => {
    if (automatic || !started || busy || !canAdvance() || index === 0) return;
    if (progress) return requestProgress('back');
    index--;
    log('journey step revisited', String(index + 1));
    render();
  };
  $('journey-next').onclick = () => {
    if (automatic || !started || busy || !canAdvance() || index === steps.length) return;
    if (progress) return requestProgress('next');
    log('journey step completed', (index + 1) + '. ' + steps[index]);
    index++;
    if (index === steps.length) log('journey completed', title);
    render();
  };
  $('journey-panel').hidden = false;
  render();
  return (state) => {
    const next = Math.min(state.step - 1, steps.length);
    if (index !== next || started !== state.started) $('journey-panel').hidden = false;
    index = next;
    started = state.started;
    render();
  };
}
