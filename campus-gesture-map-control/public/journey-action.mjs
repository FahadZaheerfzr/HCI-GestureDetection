const zoomLevels = ['campus', 'street', 'close'];

export function matchesJourneyAction(goal, { event, target, zoom }) {
  if (!goal || goal.event !== event || (goal.target && goal.target !== target)) return false;
  if (!goal.zoom) return true;
  const actual = zoomLevels.indexOf(zoom);
  const required = zoomLevels.indexOf(goal.zoom);
  return actual >= 0 && (event === 'zoom in' ? actual >= required : actual <= required);
}
