## ADDED Requirements

### Requirement: Usable at the smallest window
At the desktop app's minimum window of 960 by 640 or larger, every tab and header button SHALL be visible without overlapping, and the page MUST NOT scroll sideways.

#### Scenario: Smallest window
- **WHEN** the window is 960 pixels wide
- **THEN** all five tabs, Logs and Settings are visible, and the chat header's buttons wrap onto more lines

### Requirement: One workspace at a time
Everything the UI shows SHALL belong to the selected workspace. After a switch, a late answer for the previous workspace MUST be dropped, and its chat MUST NOT be shown or saved under the new one.

#### Scenario: Switch to a workspace with no history
- **WHEN** the user leaves a workspace with a chat for one that has none
- **THEN** the chat is empty, and nothing from the first is written to the second's saved messages

#### Scenario: Slow answer
- **WHEN** a board, graph, drift, trace or history request for the previous workspace finishes after the switch
- **THEN** its result and its error are not shown

## MODIFIED Requirements

### Requirement: Build, dev server and serving
Vite SHALL serve the UI in development on port 5190 and proxy `/api` to `http://localhost:<YODAMAN_PORT, default 3090>` with `changeOrigin` and WebSocket proxying on. The build SHALL inject `__APP_VERSION__` from `package.json`, warn only for chunks over 700 kB, and write `dist/`, which `server.js` serves for every unmatched GET path.

#### Scenario: Development proxy
- **WHEN** a developer runs `npm run client` and the UI requests `/api/health`
- **THEN** Vite on port 5190 forwards it to the runtime on `YODAMAN_PORT`, default 3090
- **AND** `/api/stardust/live` is proxied as a WebSocket because `ws: true` is set

#### Scenario: Production serving
- **WHEN** the runtime receives a GET for a path no API route matches
- **THEN** `server.js` answers with `dist/index.html` through the `/*splat` catch-all
- **AND** if `dist/index.html` does not exist it answers 404 with the text `Frontend not built. Run npm run build.`

#### Scenario: Version in the build
- **WHEN** the UI is built
- **THEN** `__APP_VERSION__` equals the `version` field of `package.json`, which the status bar shows as `v<version>`
