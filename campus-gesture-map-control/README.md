# Gesture Campus Map

An interactive campus map that you control with hand gestures through a webcam. A researcher can trigger an error from a separate control page, and everything that happens can be logged per participant and exported to Excel or PDF.

## Requirements

- [Node.js](https://nodejs.org) 18 or newer
- A webcam
- Chrome or Edge

Nothing else needs to be installed. The hand-tracking library and model are included, so the app works without internet.

## Start the app

1. Unzip the folder.
2. Open a terminal in the folder and start the server:

   ```bash
   node server.js
   ```

3. Open the pages in Chrome or Edge:

| Page | Address | Used by |
|---|---|---|
| Map | http://localhost:3000/ | Participant, on the large display |
| Control page | http://localhost:3000/control.html | Researcher, to trigger errors |
| Log page | http://localhost:3000/log.html | Researcher, to record and export logs |

On the map, click **Start** and allow camera access. The camera image is never shown on screen or saved.

To open the control or log page on a different computer on the same network, replace `localhost` with the IP address of the computer running the server, for example `http://192.168.1.20:3000/control.html`.

To stop the server, press `Ctrl + C` in the terminal.

## Gestures

The same pictures are shown in the legend on the map.

| Gesture | What it does |
|---|---|
| Point with your index finger | Moves the cursor |
| Pinch thumb and index together | Selects the building or icon under the cursor, or presses a button |
| Make a fist and move your hand | Pans the map |
| Make an L shape (thumb and index out) and move your hand up or down | Up zooms in, down zooms out |
| Hold a victory sign | Closes the info card, or resets the view if no card is open |
| Hold an open hand (1 second) | Closes the error message |
| Hold both hands up (1 second) | Pauses the map; do it again to resume |

Selecting a building opens a card with its description, facilities, opening hours (today is highlighted) and, for the cafeteria and dining hall, today's menu.

The mouse also works for testing: drag to pan, scroll to zoom, click to select.

## Triggering an error

On the control page, enter how many seconds the gestures should stop working, then press one of the three buttons:

| Button | What the participant experiences |
|---|---|
| **No message** | Gestures stop working for the set time, then work again. Nothing is shown. |
| **Public error message** | Gestures stop working for the set time. When they work again, an error message appears on the map. |
| **Smartwatch notification** | Gestures stop working for the set time. When they work again, the smartwatch notification is sent. |

While the error is running, the control page shows a countdown.

The error message text is set in `server.js` (`ERROR_MESSAGE`).

## Smartwatch

The smartwatch notification is left for you to connect. Put your code in the `sendSmartwatchNotification(message)` function in `smartwatch.js`. It is called at the moment the gestures start working again, with the error message as `message`. Until you fill it in, it only prints the message in the server window.

## Logging

1. On the log page, type a participant ID (for example `P01`) and press **Start logging**.
2. Run the session. New events appear in the table as they happen.
3. Press **Stop logging** when the participant is done. Starting the next participant also stops the previous one.

Nothing is recorded while logging is stopped.

Each row has the time, the seconds since logging started, the type (gesture or error), the event and a detail:

- **Gestures:** select (which place, pinch or mouse), pan, zoom in, zoom out, close card, reset view, pause, resume
- **Errors:** error started (which cue, how many seconds), gestures back on, public message shown, public message closed (how, and how long it was shown), smartwatch notified

To export, choose a participant in the **Show log** list, then:

- **Download Excel** saves an `.xlsx` file.
- **Save as PDF** opens the print window. Choose "Save as PDF" as the printer.

All logs are kept in `logs/sessions.json`, so they are still there after restarting the server.

## Adjusting the gestures

The settings are at the top of `public/map.js`:

| Setting | What it changes |
|---|---|
| `ZOOM_SPEED` | How fast the L-shape zoom is (lower is slower) |
| `PINCH_START`, `PINCH_END` | How close thumb and index must be to count as a pinch |
| `HOLD_VICTORY_MS`, `HOLD_PALM_MS`, `HOLD_PAUSE_MS` | How long the victory sign, open hand and both-hands-up must be held |
| `SMOOTHING` | How smoothly the cursor follows the hand (higher is faster but shakier) |
| `CAMERA_MARGIN` | How much hand movement covers the whole screen |

## Changing the map

All map content is in `public/campus.json`: districts, roads, buildings (position, description, facilities, opening hours, menus) and icons such as bus stops, tram stations and cafés. Edit it in any text editor and reload the map page.

## Files

| File | Purpose |
|---|---|
| `server.js` | Serves the pages, runs the error timer and keeps the logs |
| `smartwatch.js` | Empty smartwatch function for you to fill in |
| `xlsx.js` | Creates the Excel export |
| `public/index.html`, `map.js`, `map.css` | The map and the gesture control |
| `public/hands.js` | Draws the hand pictures in the legend |
| `public/control.html` | The control page |
| `public/log.html` | The log page |
| `public/campus.json` | The map content |
| `public/mediapipe/`, `public/models/` | MediaPipe hand tracking library and model (Apache 2.0 licence) |

## Troubleshooting

- **The camera does not start:** allow camera access in the browser's address bar, and close other apps that use the webcam (Teams, Zoom).
- **"Port 3000 is already in use":** another copy of the server is still running. Close it, or start on another port: in Command Prompt `set PORT=3001` then `node server.js`; in PowerShell `$env:PORT=3001; node server.js`.
- **The control or log page doesn't load from another computer:** check both computers are on the same network, and allow Node.js through the Windows firewall when asked.
- **"node is not recognized":** install Node.js from nodejs.org, then open a new terminal.
