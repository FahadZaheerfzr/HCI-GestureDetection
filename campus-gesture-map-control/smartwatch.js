async function sendSmartwatchNotification(message) {
  const url = new URL(process.env.WATCH_NOTIFY_URL || 'http://127.0.0.1:8788/alerts');
  const local = url.protocol === 'http:' && url.hostname === '127.0.0.1';
  const token = process.env.WATCH_PUBLISH_TOKEN;
  if (!local && (url.protocol !== 'https:' || !token)) {
    throw new Error('Configure an HTTPS relay URL and a watch publisher token.');
  }

  const headers = { 'Content-Type': 'application/json' };
  if (local) headers.Origin = url.origin;
  if (process.env.WATCH_NOTIFY_URL && token) headers.Authorization = `Bearer ${token}`;

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message }),
      redirect: 'error',
      signal: AbortSignal.timeout(9000),
    });
  } catch {
    throw new Error('Could not reach the watch relay.');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.posted !== true) {
    throw new Error(result?.error || `Watch relay did not confirm delivery (HTTP ${response.status}).`);
  }
}

module.exports = { sendSmartwatchNotification };
