## MODIFIED Requirements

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
