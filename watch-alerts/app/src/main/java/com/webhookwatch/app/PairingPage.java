package com.webhookwatch.app;

final class PairingPage {
    private PairingPage() {}

    static final String HTML = """
            <!doctype html>
            <html lang="en">
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <title>Connect to Watch Alerts</title>
            <style>
              * { box-sizing: border-box }
              body { margin: 0; min-height: 100vh; display: grid; place-items: center;
                     padding: 24px; background: #0b0f12; color: #f1f7f5;
                     font: 16px/1.5 system-ui, sans-serif }
              main { width: min(100%, 440px); padding: clamp(20px, 6vw, 36px);
                     border-radius: 24px; border: 1px solid #394b4f; background: #1b262a }
              h1 { font-size: 1.65rem; line-height: 1.15; margin: 0 0 12px }
              p { color: #b6c8c3 }
              label { display: block; margin-top: 16px; font-weight: 600 }
              input, button { width: 100%; padding: 12px; border-radius: 10px; font: inherit }
              input { margin-top: 5px; background: #0b0f12; color: #f1f7f5; border: 1px solid #6b817d }
              input:focus-visible, button:focus-visible { outline: 2px solid #9af2c7; outline-offset: 3px }
              #code { letter-spacing: .2em; font-variant-numeric: tabular-nums }
              button { margin-top: 14px; cursor: pointer; border: 0;
                       background: #9af2c7; color: #0c261c; font-weight: 700 }
              button:disabled { opacity: .6; cursor: wait }
              #error { color: #ffb6aa; margin-bottom: 0 }
              code { overflow-wrap: anywhere }
            </style>
            <main>
              <h1>Connect to Watch Alerts</h1>
              <form method="post" action="/pair">
                <label for="code">Code shown on your watch</label>
                <input id="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6"
                       autocomplete="off" required>
                <button>Connect device</button>
                <p id="error" role="alert" hidden></p>
              </form>
              <section id="connected" hidden>
                <p id="success" role="status"></p>
                <label for="socket">WebSocket URL</label>
                <input readonly id="socket">
                <label for="token">Access token</label>
                <input readonly id="token">
                <p>Save the address and token in your sender. Open the WebSocket and send <code>{"token":"YOUR_TOKEN"}</code> as the first message.</p>
              </section>
            </main>
            <script>
              const form = document.querySelector('form');
              const code = document.querySelector('#code');
              const error = document.querySelector('#error');
              const button = form.querySelector('button');
              form.addEventListener('submit', async (event) => {
                event.preventDefault();
                button.disabled = true;
                error.hidden = true;
                try {
                  const response = await fetch('/pair', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({code: code.value})
                  });
                  if (!response.ok) {
                    error.textContent = await response.text();
                    error.hidden = false;
                    code.select();
                    return;
                  }
                  const result = await response.json();
                  const url = new URL(result.webSocketPath, location.href);
                  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
                  document.querySelector('#socket').value = url.href;
                  document.querySelector('#token').value = result.token;
                  code.value = '';
                  form.hidden = true;
                  document.querySelector('#connected').hidden = false;
                  document.querySelector('#success').textContent = 'Device connected. This token has no expiry.';
                  document.querySelector('#socket').focus();
                } catch {
                  error.textContent = 'Could not reach the watch. Check Wi-Fi and try again.';
                  error.hidden = false;
                } finally {
                  button.disabled = false;
                }
              });
            </script>
            </html>
            """;
}
