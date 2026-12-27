## MODIFIED Requirements

### Requirement: Packaged build configuration
`electron-builder.json` SHALL build app id `africa.criticalpath.yodaman`, product `YodaMan`, with `asar: false`, output in `website/downloads/`, and `electron/main.js` as the packaged main. The bundle MUST include `electron`, `backend`, `shared`, `dist`, `plugins`, `public`, `node_modules`, `server.js`, `config.example.json` and `package.json`.

#### Scenario: Targets
- **WHEN** the desktop build runs
- **THEN** macOS builds `dmg`, `zip` and `dir` in category `public.app-category.developer-tools`, Windows builds `nsis`, `zip` and `dir`, and Linux builds `AppImage`, `zip` and `dir` in category `Development`

#### Scenario: macOS entitlements
- **WHEN** the macOS app is signed
- **THEN** `electron/entitlements.mac.plist` is used for the app and inherited by helpers, granting only `com.apple.security.cs.allow-jit` and `com.apple.security.cs.allow-unsigned-executable-memory`

### Requirement: Packaged runtime smoke
`npm run test:packaged` (`scripts/packaged-smoke.js`) SHALL boot the `server.js` inside the zip users download on port `YODAMAN_PACKAGED_SMOKE_PORT` (default 3097) with a fresh temporary data folder, and MUST fail unless `/api/health` answers within 60 seconds and `yodaman.db` is written to the data folder, not the bundle.

#### Scenario: No build
- **WHEN** `website/downloads/` holds no zip of this version for the host platform
- **THEN** it prints `SKIP: no website/downloads/<zip> — run a desktop build first.` and exits 0

#### Scenario: Missing file in the bundle
- **WHEN** the packaged runtime fails with `Cannot find module '<x>'`
- **THEN** it prints `Missing from the package: <x>`, the last 25 lines of output, and exits 1

#### Scenario: Database in the wrong place
- **WHEN** the runtime is healthy but `yodaman.db` is missing from the data folder or present in the bundle
- **THEN** the check exits 1

### Requirement: Retry, copy and dev tools
The diagnostics page SHALL offer **⟳ Try Again**, **📋 Copy Error** and **🔧 Dev Tools**. Try Again MUST kill any spawned runtime, start or reuse one again, load the runtime URL and resume notification polling.

#### Scenario: Retry failure
- **WHEN** Try Again cannot bring the runtime up
- **THEN** `retryRuntime` resolves `{ ok: false, error }`, the page shows `Restart failed: <error>` and the diagnostics screen says `The runtime is not running: <error>. Check the logs below, then press Try Again.`

#### Scenario: Failure from the menu or the tray
- **WHEN** Restart or the folder picker, chosen from the menu or the tray, fails
- **THEN** an error box titled `YodaMan restart failed` or `YodaMan folder picker failed` shows the reason

#### Scenario: Copy diagnostics
- **WHEN** the user clicks Copy Error
- **THEN** the clipboard receives `YodaMan Diagnostics`, the check table text and the runtime logs, and the toast reads `Diagnostics copied to clipboard`

### Requirement: Diagnostics screen
Until the runtime is healthy the window SHALL show a generated diagnostics page that lists seven checks in this order: Node.js, Graphify, Ollama, Context Expert (ctx), OpenSpec, Config, Runtime. The page SHALL poll `window.yodamanDesktop.health()` every 2 seconds and fill each row from `checks.node`, `graphify`, `ollama`, `ctx`, `openspec`, `config` and `runtime`.

#### Scenario: Health comes from the main process
- **WHEN** the page asks for health
- **THEN** the main process calls `GET /api/health`, because the page's own origin is `null`, which the runtime refuses

#### Scenario: Automatic hand-off
- **WHEN** a health poll returns every check with `ok: true` and `started` true
- **THEN** the page navigates to the runtime URL

#### Scenario: Checks finish one after another
- **WHEN** the first polls return checks that are still pending and a later poll returns every check ok
- **THEN** each poll updates every row, and the page still navigates to the runtime URL by itself

#### Scenario: Always a way through
- **WHEN** the user clicks **Continue →**
- **THEN** the page navigates to the runtime URL whatever the check results

#### Scenario: Status badge
- **WHEN** some check has `ok: false` and the health `status` is `degraded`
- **THEN** the badge reads `⚠ Running in degraded mode — some dependencies missing`
- **AND** when every check is ok it reads `✓ All systems OK`

#### Scenario: Version shown
- **WHEN** the page renders
- **THEN** the heading shows `v<version>` from package.json, or `vunknown` when it cannot be read

### Requirement: One-click dependency install
The diagnostics page SHALL show an Install button for a failed Ollama, ctx or OpenSpec row. The button MUST call `window.yodamanDesktop.installDependency(component)` for which the main process posts `POST /api/setup/repair` and reads back the clicked component's outcome.

#### Scenario: Component outcome
- **WHEN** Repair returns the component under `manual`
- **THEN** the result is `{ ok: false, component, message: "<reason>: <instruction>" }`
- **AND** a component under `failed` or `stillMissing` gives `ok: false` with the failure's error or `<component> is still missing after Repair`, otherwise `{ ok: true, message: "<component> installed" }`

#### Scenario: Error body
- **WHEN** the Repair request fails with a JSON body carrying `error`
- **THEN** the message is that `error` value, and a non-JSON body is shown as is

## ADDED Requirements

### Requirement: Desktop startup test
`tests/electron/DesktopStartup.test.js` SHALL start `electron/main.js` in Electron against a stand-in runtime that sends no cross-origin headers, and MUST fail unless the window opens the runtime URL by itself within 20 seconds.

#### Scenario: Startup page cannot read health
- **WHEN** the health check of the startup page is refused
- **THEN** the dashboard never opens and the test fails
