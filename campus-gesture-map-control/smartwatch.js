// Smartwatch notification: fill this in with your own integration.
// It is called by server.js when a "smartwatch" error ends and gestures work again.
// `message` is the error text, e.g. "Gesture not recognised. Please try again."

async function sendSmartwatchNotification(message) {
  // TODO: send `message` to the participant's smartwatch (e.g. Pushover, ntfy, your own app).
  console.log('[smartwatch] not set up yet. Would send:', message);
}

module.exports = { sendSmartwatchNotification };
