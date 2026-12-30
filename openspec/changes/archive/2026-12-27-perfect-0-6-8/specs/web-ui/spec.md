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

### Requirement: System Dashboard
The Dashboard tab SHALL load `GET /api/status`, falling back to fields built from `GET /api/health` when status fails, plus `GET /api/desktop/diagnostics` and `GET /api/projects`. It SHALL show storage, AI engine, Context Expert, indexing, up to six workspaces, the ctx config editor, data file locations, the health table and runtime counters.

#### Scenario: Status unavailable
- **WHEN** only `/api/status` fails
- **THEN** the fields health cannot give, such as the database size, show `—`

#### Scenario: No data at all
- **WHEN** both `/api/status` and `/api/health` fail
- **THEN** the tab shows `FAILED TO RETRIEVE SYSTEM DATA`

#### Scenario: Small Ollama context window
- **WHEN** `/api/health` reports `contextWindow.small` and `contextWindow.managed`
- **THEN** the AI Engine card shows `Prompts are trimmed to fit, which costs answer quality.` and a `Set 32,768 & restart Ollama` button
- **AND** after a confirm dialog it sends `POST /api/ollama/context` with `{ tokens }` (the `recommended` value, default 32768) and shows `Applied <tokens> and restarted Ollama.` or the error

#### Scenario: Pair Mobile and Diagnostics
- **WHEN** the user clicks `Pair Mobile`
- **THEN** the UI sends `POST /api/pairing` with `{ runtimeUrl: window.location.origin }` and shows the returned `link` under `Mobile Pairing Link`
- **AND** `Diagnostics` calls `GET /api/diagnostics/run` and shows its `text` under `Diagnostics report` with a `Dismiss` button

#### Scenario: Edit a ctx setting
- **WHEN** `GET /api/ctx/config` answers `ok: true` and the user edits a value and presses Enter
- **THEN** the UI sends `POST /api/ctx/config` with `{ key, value }` and shows the new value only if the answer has `ok: true`
- **AND** the editable keys are grouped as Model, Embedding, Search, Observability and Evaluation

### Requirement: API client
`src/api/api.js` SHALL send every request to `VITE_YODAMAN_API_BASE` (default `/api`) with a timeout of `VITE_YODAMAN_FETCH_TIMEOUT_MS` (default 30000 ms) unless a call sets `timeoutMs`. A non-2xx response MUST reject with the JSON `error` field, else the body text, else `Request failed with HTTP <status>`, carrying `status` and `payload`.

#### Scenario: Timeout
- **WHEN** a request does not answer within its timeout
- **THEN** it is aborted and rejects with `Request timed out after <timeoutMs>ms`

#### Scenario: Runtime not running
- **WHEN** `fetch` throws a `TypeError` because nothing is listening
- **THEN** the call rejects with `YodaMan runtime is not available. Start the desktop app or run "yodaman" from Terminal, then try again.`

#### Scenario: Long calls
- **WHEN** the UI calls `repairSetup()`, `gitAction()`, `setOllamaContext()`, `runDiagnostics()` or `uploadTempFile()`
- **THEN** `POST /api/setup/repair` and `POST /api/git/{commit,push,pull,branch}` use an 11 minute timeout, `POST /api/ollama/context` and `GET /api/diagnostics/run` use 3 minutes, and `POST /api/upload/temp` uses 60000 ms

#### Scenario: Agent tasks have no timeout
- **WHEN** the UI starts a task with `agentTask()`
- **THEN** the request has no timeout, because the stream stays open until the task ends

#### Scenario: Client error reports never throw
- **WHEN** `reportClientError({ message, stack, userAction, component, severity, context })` is called
- **THEN** it posts to `/api/logs/client-error` with `severity` defaulting to `medium`
- **AND** any failure resolves to `null` instead of rejecting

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
