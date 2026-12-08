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

Without the configuration file, Home shows **Server setup required**. The local test alert is available from Settings.

## Host the campus app and watch on Vercel

Deploy `campus-gesture-map-control` as the root of a Vercel Node.js project with Fluid compute enabled. One deployment serves the public campus map, the researcher pages, and the watch relay.

Generate two different random tokens, one for the watch and one for the campus backend. Run the following twice and keep the output private:

```sh
node -e 'const {randomBytes,createHash}=require("node:crypto"); const token=randomBytes(32).toString("base64url"); console.log(token); console.log(createHash("sha256").update(token).digest("hex"))'
```

Set these Vercel environment variables before deploying:

| Variable | Value |
| --- | --- |
| `WATCH_TOKEN_SHA256` | Hex digest of the watch token |
| `WATCH_PUBLISH_TOKEN_SHA256` | Hex digest of the campus publisher token |
| `WATCH_PUBLISH_TOKEN` | Raw publisher token used by the campus backend |
| `WATCH_NOTIFY_URL` | HTTPS endpoint on this deployment, `https://<production-host>/api/watch` |
| `WATCH_REDIS_URL` | TLS Redis connection URL (`rediss://...`) for shared state. An integration-provided `REDIS_URL` also works. |
| `CAMPUS_OPERATOR_PASSWORD` | Server secret used to create the private researcher link and browser sessions |

Provision the watch with `wss://<production-host>/api/watch` and the raw **watch token** in its private `watch-server.json` using the ADB command above. Substitute the hosted URL and your private token source for the demo values.

Open the [private researcher link](../campus-gesture-map-control/README.md#host-on-vercel) and trigger **Smartwatch notification**. The relay forwards the error message and reports the watch’s acknowledgment. Alerts expire after five seconds.

## Connect to another alert server

Provision the server's WebSocket URL and bearer token in the same private configuration file. Use `wss://` for a hosted server and `ws://` for trusted private IPv4 addresses. The watch sends the token in the `Authorization` header when it connects.

The server sends a JSON text message for each alert:

```json
{"id":"alert-1","title":"Gesture error","message":"Try that gesture again."}
```

`message` is required and can contain up to 1,000 characters. `title` is optional, defaults to “Watch alert”, and can contain up to 80 characters. JSON messages are limited to 8 KiB. When the server includes a string `id`, the watch replies with the same `id` and a `type` of `posted` or `blocked`.

## Alert feedback

Use **Settings → Alerts** to change sound and vibration or send a local test alert. When Watch Alerts is open and the watch is awake, incoming alerts and successful tests open a full-screen peach alert. The watch stays awake while the alert is visible. **Dismiss** returns to the previous screen. Settings shows whether a test was sent or blocked. The watch posts a system notification for each alert. On a Galaxy Watch, return to the watch face and swipe right to find it. The app plays a tone when **Sound** is on and uses two pulses when **Vibration** is on. On the full-screen alert, the tone uses the watch’s system volume and the pulses follow its touch vibration setting. Background alerts follow the watch’s notification settings. The watch’s sound mode and Do Not Disturb also affect the feedback.

Run `./gradlew testDebugUnitTest lintDebug` to check alert parsing and the Android project.
