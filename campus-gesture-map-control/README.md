# Gesture Campus Map

An interactive campus map that you control with hand gestures through a webcam. A researcher can trigger an error from a separate control page, and everything that happens can be logged per participant and exported to Excel or PDF.

## Requirements

- [Node.js](https://nodejs.org) 20 or newer
- A webcam
- Chrome or Edge

The hand-tracking library and model are included, so local hand tracking works without internet once the Node dependencies are installed.

## Start the app

1. Unzip the folder.
2. Open a terminal in the folder and start the server:

   ```bash
   npm ci
   npm start
   ```

3. Open the pages in Chrome or Edge:

| Page | Address | Used by |
|---|---|---|
| Control page | http://localhost:3000/control.html | Researcher, to trigger errors |
| Log page | http://localhost:3000/log.html | Researcher, to record and export logs |

On the controls page, create an experiment to get its participant map link. On the participant map, click **Start camera** and allow camera access. The camera image is never shown on screen or saved.

To open the control or log page on a different computer on the same network, replace `localhost` with the IP address of the computer running the server, for example `http://192.168.1.20:3000/control.html`.

To stop the server, press `Ctrl + C` in the terminal.

## Host on Vercel

Deploy this folder as one Vercel project. Open the private researcher link to access the controls and logs for 12 hours in that browser. Participants open their own experiment links without signing in.

To prepare a private link on your own machine, set `CAMPUS_OPERATOR_PASSWORD` in your shell using the value in your private deployment config and run:

```sh
node -e 'console.log("https://<production-host>/researcher-access.html#" + require("./researcher-access").accessToken(process.env.CAMPUS_OPERATOR_PASSWORD))'
```

Save that URL as a private bookmark. Anyone who has the link can open the researcher controls and logs. Changing the server secret revokes the link and its sessions.

The same deployment serves the watch WebSocket at `/api/watch`. Redis shares the active cue, participant sessions, and alert delivery across function instances. Local sessions remain in the local `logs` directory. [Vercel configuration for the watch](../watch-alerts/README.md#host-the-campus-app-and-watch-on-vercel)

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

## Journeys and map detail

Choose one of 15 eight-task templates in **Experiment controls**. Each journey visits landmarks in at least two campus sections. The map shows the current task at the top and advances when the participant performs the required action at the correct landmark or zoom level. The final task opens an **Experiment complete** pop-up. You can edit the copied wording while keeping the eight actions in order. A study link records progress in its event log. Older links using an unchanged template update when reopened if they have no completed tasks or errors. Use **Custom instructions** for manual navigation.

Open `/?journey=library-study` to review the library journey with mouse controls and no camera. Use the menu to switch journeys. Preview progress stays on the page.

Zoom from the campus overview to **Streets and stops** for stop labels and entrance markers. At **Close-up details**, Central Library shows an illustrated floor with readers, group tables and a printer. The Boathouse and Lakeside Café show kayak hire and the terrace. Select any detail to open its information card.

## Run an experiment

1. Open **Experiment controls** from the private researcher link. Choose a participant ID, a journey and an error condition. Set the interruption duration and click **Create experiment**.
2. Open that experiment's participant link on the study display. The journey starts and Task 1 appears. Have the participant click **Start camera** to enable gestures. Keep the researcher controls open on the operator's screen.
3. The server chooses one task from the beginning, middle, and end of the journey. Those tasks reject the first correct attempt, and one rejects the second correct attempt too, for four errors in total. The current task stays open and the participant must redo the action after the interruption. The Library Café pan is the task with two errors in the library journey.
4. Click **End experiment** when the participant finishes. Open **View and export event logs** and select that run.

Each condition starts a timed gesture interruption. The screen or watch message repeats the current task and asks the participant to try again. Refresh a participant page that was open during deployment to load the updated action handling. Runs that already progressed keep their original error schedule.

| Condition | Cue |
|---|---|
| **1 · No message** | The interruption is recorded and gestures resume silently. |
| **2 · Public screen** | A message appears on the participant display with a short tone. Use **Test PC sound** in the researcher controls on the study computer to check its speakers. If the browser blocks automatic playback, the alert offers **Play alert sound**. The log records playback and display outcomes. |
| **3 · Smartwatch** | The connected watch receives the message. It plays its short tone when Sound is enabled and the watch allows it. The log records delivery confirmation or failure. |

Each link has its own scenario, interruption and log. You can prepare multiple smartwatch runs. Conduct them one at a time using the corresponding participant link. For custom instructions, the researcher uses **Trigger error** instead of the scheduled cues.

## Event logs

Each entry includes its time, seconds since experiment creation, event type and details. Logs include the experiment lifecycle, map actions, detected attempts during an interruption, camera diagnostics, and cue outcomes. Select the run to **Download Excel** or **Save as PDF** through the browser print dialog. The export includes the participant ID, condition and scenario.

The participant browser keeps unsent events locally and retries after connectivity returns. If the browser closes with unsent events, reopen the same participant link from that browser to retry the upload. The app records interaction events from the gesture recognizer and map controls. The camera images stay on the participant's device.

## Smartwatch

For a local study, run the [Watch Alerts laptop sender](../watch-alerts/README.md#run-the-laptop-sender). For Vercel, configure the watch and server-side publisher credentials. [Hosted setup](../watch-alerts/README.md#host-the-campus-app-and-watch-on-vercel)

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
| `server.js` | Serves pages and APIs |
| `study.js`, `public/experiment.js` | Runs participant sessions and records events |
| `smartwatch.js` | Sends the study cue to Watch Alerts |
| `xlsx.js` | Creates the Excel export |
| `public/index.html`, `map.js`, `map.css` | The map and the gesture control |
| `public/hands.js` | Draws the hand pictures in the legend |
| `researcher/control.html` | The control page |
| `researcher/log.html` | The log page |
| `public/campus.json` | The map content |
| `public/mediapipe/`, `public/models/` | MediaPipe hand tracking library and model (Apache 2.0 licence) |

## Troubleshooting

- **The camera does not start:** allow camera access in the browser's address bar, and close other apps that use the webcam (Teams, Zoom).
- **"Port 3000 is already in use":** another copy of the server is still running. Close it, or start on another port: in Command Prompt `set PORT=3001` then `node server.js`; in PowerShell `$env:PORT=3001; node server.js`.
- **The control or log page doesn't load from another computer:** check both computers are on the same network, and allow Node.js through the Windows firewall when asked.
- **"node is not recognized":** install Node.js from nodejs.org, then open a new terminal.
