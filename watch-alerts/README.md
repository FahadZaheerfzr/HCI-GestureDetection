# Watch Alerts

A standalone Wear OS app for live notifications over WebSocket. The watch receives alerts on Wi-Fi and posts system notifications with your choice of sound and vibration.

## Install

Requires Wear OS 3 or later. Open this directory in Android Studio and run the `app` configuration on a paired watch or Wear OS emulator. For a command-line build, install Android SDK Platform 36 and use JDK 17 or newer.

```sh
./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

For a physical watch, use [Wear OS wireless debugging](https://developer.android.com/training/wearables/get-started/debugging).

## Run the laptop sender

Start the local demo server with Node.js. Then open [the sender page](http://127.0.0.1:8788/) on the laptop.

```sh
npm --prefix demo-server ci
npm --prefix demo-server start
```

With the APK installed and the watch connected through ADB, run this from the project directory in a separate Mac Terminal. Set `WATCH_SERIAL` to the watch entry from `adb devices`. Use the laptop's address on the watch's Wi-Fi network for `WATCH_DEMO_URL`.

```sh
export WATCH_DEMO_URL="ws://$(ipconfig getifaddr en0):8788/ws"
node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const token = readFileSync("demo-server/.watch-token", "utf8").trim();
  process.stdout.write(JSON.stringify({ url: process.env.WATCH_DEMO_URL, token }));
' | adb -s "$WATCH_SERIAL" shell -T "run-as com.webhookwatch.app sh -c 'umask 077; mkdir -p files && cat > files/watch-server.json.tmp && mv files/watch-server.json.tmp files/watch-server.json'"

adb -s "$WATCH_SERIAL" shell am force-stop com.webhookwatch.app
adb -s "$WATCH_SERIAL" shell am start -n com.webhookwatch.app/.MainActivity
```

Watch Alerts connects automatically when opened with the server configuration. Allow notifications on the watch if prompted. The sender page shows **Watch connected** when the socket is ready. Enter an error message and click **Send to watch**. **Disconnect** on the watch closes the socket and pauses alerts until you reopen Watch Alerts from the app launcher. While connected and open on the watch, the app keeps its screen awake for the demo.

For another server, provision its WebSocket URL and bearer token in the same private configuration file. Use `wss://` for a hosted server and `ws://` for trusted private IPv4 addresses. The watch sends the token in the `Authorization` header and accepts JSON text messages containing `message` and an optional `title`. When the server includes a string `id`, the watch replies with the same `id` and a `type` of `posted` or `blocked`.

## Connect to a watch-hosted listener

1. Connect the watch and sender to the same trusted Wi-Fi network. Open **Watch Alerts**, tap **Connect device**, and allow notifications. On an existing installation with a token, use **Start listening** and open **Device connection** for your WebSocket address.
2. Scan the watch’s QR code with the sending device, or scroll down and open the pairing address manually. Enter the six-digit code from the watch and select **Connect device**. The code expires after two minutes or five incorrect attempts. Use **Get new code** on the watch to try again.
3. Save the WebSocket URL and access token in the sender. The token has no expiry and stays valid across listener and watch restarts. The watch keeps one active sender token. Completing a new pairing or choosing **Disconnect device** revokes the previous token.

### Pair programmatically

Send the watch's code as a JSON string to `POST /pair` so any leading zeroes are preserved.

```sh
curl --fail-with-body 'http://192.168.1.50:8787/pair' \
  -H 'Content-Type: application/json' \
  --data '{"code":"123456"}'
```

The response contains `webSocketPath` and `token`. Use the same host and port as the pairing request with the `ws://` scheme, for example `ws://192.168.1.50:8787/ws`. Save the token when you receive it. A consumed code can be used once. Get a new code on the watch if the response is lost.

### Send live notifications

1. Open a WebSocket connection to the URL returned during pairing.
2. Within ten seconds of connecting, send the token as the first JSON text message, for example `{"token":"YOUR_TOKEN"}`.
3. Wait for `{"type":"ready"}`, then send one JSON text message per alert. The watch acknowledges each posted notification with `{"type":"posted"}`. Keep the connection open for subsequent alerts.

For example, with Node.js 22 or later, save the following as a sender script. Set the `WATCH_WS_URL` and `WATCH_TOKEN` environment variables before running it.

```js
const socket = new WebSocket(process.env.WATCH_WS_URL);

socket.addEventListener("open", () => {
  socket.send(JSON.stringify({token: process.env.WATCH_TOKEN}));
});

socket.addEventListener("message", ({data}) => {
  const reply = JSON.parse(data);
  if (reply.type === "ready") {
    socket.send(JSON.stringify({
      title: "Doorbell",
      message: "Someone is at the front door."
    }));
  } else {
    console.log(reply);
  }
});
```

`message` is required and can contain up to 1,000 characters. `title` is optional, defaults to “Watch alert”, and can contain up to 80 characters. JSON messages are limited to 8 KiB. Invalid alerts and disabled watch notifications return a JSON error. Invalid or revoked tokens close the connection with code `1008`. Reconnect and authenticate again with the same token after a network interruption.

Use **Settings → Alerts** to change sound and vibration or send a local test alert. When Watch Alerts is open and the watch is awake, incoming alerts and successful tests open a full-screen peach alert. The watch stays awake while the alert is visible. **Dismiss** returns to the previous screen. Settings shows whether a test was sent or blocked. The watch posts a system notification for each alert. On a Galaxy Watch, return to the watch face and swipe right to find it. The app plays a tone when **Sound** is on and uses two pulses when **Vibration** is on. On the full-screen alert, the tone uses the watch’s system volume and the pulses follow its touch vibration setting. Background alerts follow the watch’s notification settings. The watch’s sound mode and Do Not Disturb also affect the feedback.

The listener holds a Wi-Fi connection while it is on. Start listening again after a reboot or force-stop. If the IP address changes, open **Device connection** while listening to see the current WebSocket URL. The pairing page and WebSocket use plain HTTP and `ws://` on a trusted local network.

## Test on a Wear OS emulator

With the listener running, forward its port through ADB.

```sh
adb forward tcp:8787 tcp:8787
```

Open `http://127.0.0.1:8787/pair` on your computer and use the code shown in the emulator. The sender connects to `ws://127.0.0.1:8787/ws`. If the watch uses a different port, substitute that port in the forwarding command.

Run `./gradlew testDebugUnitTest lintDebug` to check the WebSocket listener and Android project.
