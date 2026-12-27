# YodaMan Development Guide

This document covers the architecture, coding patterns, testing approach, and contribution workflow for developers extending or contributing to YodaMan.

## System Architecture

YodaMan follows a **Clean Architecture** pattern. Its three main backend layers are below; the services and Stardust layers are covered in [Architecture](../architecture/architecture.md).

```
Frontend (React + Vite)
    ↓ HTTP / SSE
Interface Layer (REST Controller)
    ↓
Core Layer (AgentReasoningEngine, QueueService)
    ↓
Infrastructure Layer (ToolBox, ContextEngine, GraphifyService, Logger)
```

### Interface Layer — `backend/interfaces/RestController.js`

The REST controller mounts every HTTP endpoint under `/api`; route groups also live in `backend/interfaces/routes/` (editor, git, graphify, stardust) and in the search and upload routers in `backend/services/`. Key route groups:

| Prefix | Purpose |
|--------|---------|
| `GET/POST /api/projects` | Workspace management |
| `POST /api/ask` | Questions about a registered workspace, through the search pipeline with Graphify context |
| `POST /api/agent/task` | SSE-streamed agent tasks |
| `GET/POST/DELETE /api/plugins` | Plugin lifecycle (list, upload, delete) |
| `POST /api/plugins/:name/enable\|disable` | Plugin toggle |
| `GET /api/settings`, `PUT /api/settings` | Developer settings |
| `GET/POST /api/git/*` | Git history, timeline, heatmap, context, branch, commit, pull, push |
| `POST /api/reindex` | Trigger workspace reindexing |

### Core Layer — `backend/core/`

- **AgentReasoningEngine.js**: Orchestrates the autonomous agent loop. Loads tools from ToolBox, manages conversation state, streams SSE events, pauses every tool call that can change something at the approval gate.
- **QueueService.js**: Manages background indexing jobs. Wraps Context Expert `ctx index` subprocess.

### Infrastructure Layer — `backend/infrastructure/`

| Module | Purpose |
|--------|---------|
| **ToolBox.js** | Built-in tools (readFile, writeFile, search, exec) + plugin loader + permission validation |
| **ContextEngine.js** | Wraps the `ctx` CLI: ask, list, and other commands such as search through `execute`/`executeJson` |
| **GraphifyService.js** | Builds/queries knowledge graphs via `graphify` CLI |
| **Logger.js** | Structured JSON logging to memory buffer + file |
| **AuditLog.js** | Audit trail for tool calls and agent actions |
| **SessionStore.js** | Chat session persistence (`sessions.json` in the data folder) |
| **TaskStore.js** | Agent task state persistence |
| **SettingsProvider.js** | Centralized settings from config.json |
| **PluginAPI.js** | Lifecycle API for legacy plugins (onLoad/onEnable) |

## Plugin System

### Where Plugins Live

- Bundled plugins are in the install's `plugins/` folder. They cannot be deleted.
- Plugins you add are in `plugins/` in the YodaMan data folder, so an upgrade keeps them. The data folder is `~/Library/Application Support/YodaMan` on macOS, `%APPDATA%\YodaMan` on Windows and `~/.config/YodaMan` on Linux. `YODAMAN_DATA_DIR` moves it.

`yodaman create-plugin <name>` writes a starter plugin into the data folder. You can also upload a `.js` or `.zip` file in the Plugins window. Uploads are off until you allow them in Settings, and an uploaded plugin must declare its `permissions`. YodaMan loads the `.js` files directly inside each folder and refuses a plugin that takes the name of a built-in tool or of a plugin already loaded.

### Plugin Format

Plugins export an object with `name`, `description`, `permissions`, `parameters`, and `async execute()`:

```javascript
module.exports = {
  name: 'my-plugin',
  description: 'What this tool does. 💡 Chat usage: "Run my-plugin"',
  permissions: ['read'],
  parameters: {
    workspacePath: { type: 'string', required: true }
  },
  async execute(params = {}) {
    // Plugin logic here
    return { result: 'done' };
  }
};
```

### Legacy Plugin Support

Plugins using the older `onLoad`/`onEnable` lifecycle format are automatically wrapped with a compatibility layer (`PluginAPI.js`) that provides:
- `api.fetch()` — HTTP client
- `api.log.info/warn/error` — logging
- `api.ui.registerPluginCard/openModal/registerShortcut`
- `api.worker.run/terminateAll`
- `api.config.get`

### Permission Allowlist

| Permission | Description |
|------------|-------------|
| `read` | Read files |
| `write` | Write files |
| `command` | Execute shell commands |
| `network` | Reach other hosts with `api.fetch` |
| `search` | Semantic search |
| `unrestricted` | Full system access (needs `allowUnrestrictedPlugins`) |

Also allowed, used by Holocron VR: `graphify:read`, `agent:invoke`, `audit:write`, `task:create`, `desktop:openFile`, `storage:indexeddb`, `webxr`, `speech`, `git:read`, `upload:temp`, `filesystem:read-selected`. Any other permission is rejected at load. A plugin with no `permissions` array is treated as `unrestricted`.

A plugin runs without asking only when every permission it declares is in `SAFE_PERMISSIONS` (`shared/toolCapabilities.js`): `read`, `search`, `graphify:read`, `git:read`, `filesystem:read-selected`, `desktop:openFile`, `storage:indexeddb`, `upload:temp`, `speech` and `webxr`. Any other permission, `network` included, makes its calls pause for approval.

### Pre-Installed Plugins

| Plugin | Description | File |
|--------|-------------|------|
| CodeTrooper | Count lines of code, files, languages | `plugins/CodeTrooper.js` |
| Droid-Sweep | Find unused files | `plugins/Droid-Sweep.js` |
| Grand Inquisitor | Scan dependencies | `plugins/Grand-Inquisitor.js` |
| Lightsaber | Git hotspot analysis | `plugins/lightsaber.js` |
| Graphify | Knowledge-graph build and query | `plugins/graphify.js` |

These five are default plugins: they cannot be deleted or disabled through the API. Holocron VR (`plugins/main.js`) is bundled too: it can be disabled but not deleted.

## Frontend

The React frontend lives in `src/` and is built with Vite.

### Key Components

| Component | File | Purpose |
|-----------|------|---------|
| AgentChatTab | `src/components/AgentChatTab.jsx` | Chat + agent task interface |
| PluginsWindow | `src/components/PluginsWindow.jsx` | Plugin management UI |
| SettingsModal | `src/components/SettingsModal.jsx` | Workspace + developer settings |
| Dashboard | `src/components/Dashboard.jsx` | System status overview |
| GraphStudio | `src/components/GraphStudio.jsx` | Graphify visualization |

### API Client

The frontend API client is at `src/api/api.js`. It provides methods for all backend endpoints with automatic error handling and timeout management. Key methods:

```javascript
api.ask(question, projectId, mode)
api.agentTask(task, projectId, onStep, context)
api.uploadPlugin(file)
api.getProjects()
api.getSessions(projectId)
```

## Testing

Tests use Jest and live in `tests/`. Test suites mirror the backend structure:

```
tests/
├── architecture/   # Module boundaries, dead-module check, and guard tests that
│                   # fail on a whole class of defect (API errors without a
│                   # code, unregistered workspace paths, git and Graphify
│                   # option injection, version references, and more)
├── core/           # AgentReasoningEngine, QueueService, SearchPipeline
├── infrastructure/ # ToolBox, Graphify, Logger, AuditLog, docs accuracy, etc.
├── interfaces/     # RestController, MCP server, CLI, security boundary
├── services/       # GitService, SearchRouter, FileUpload
├── shared/         # ToolCapabilities (the approval rule)
├── stardust/       # SpecBaseline, SpecDrift, StardustLive
├── plugins/        # CodeTrooper, Droid-Sweep, lightsaber, Holocron
├── components/     # AgentChatTab, PluginsWindow, GraphStudio, Dashboard
├── ui/             # Real React components, mounted and clicked on jsdom
├── frontend/       # FileUploader, Holocron, displayed version
├── electron/       # Desktop render and startup smoke tests
├── scripts/        # setup.sh and the health watchdog
├── website/        # Downloads page
├── helpers/        # Shared test helpers
└── fixtures/       # Test fixtures
```

### Running tests

```bash
npm test                    # All tests
npx jest tests/core/        # Core layer tests
npx jest tests/plugins/     # Plugin tests
```

### Writing tests

Tests should import modules directly from `backend/`. `ToolBox` exports a ready instance:

```javascript
describe('ToolBox', () => {
  test('validates plugin permissions', () => {
    const tb = require('../../backend/infrastructure/ToolBox');
    expect(() => tb.validatePlugin({ name: 'test' })).toThrow('execute');
  });
});
```

For an interface test, mount the real component with `tests/helpers/ui.js`. `serve` answers its requests from a table and records them, and `mount` renders it. Start the file with the jsdom environment, as the suites in `tests/ui/` do:

```javascript
/** @jest-environment ./tests/helpers/jsdomEnvironment.js */
const { serve, mount } = require('../helpers/ui');

test('asks the runtime for the plugins', async () => {
  const calls = serve({ 'GET /api/plugins': [] });
  const view = mount('components/PluginsWindow');
  await view.findAllByText(/plugin/i);
  expect(calls.to('GET /api/plugins')).not.toHaveLength(0);
});
```

### Release gates — testing the product, not just the code

Jest tests the code. They mock the model, ctx and Ollama, so they prove the code
would behave correctly *if* the pieces around it did. That is not the same as the
product working, and the difference is not academic: 0.4.5 shipped with the agent
unable to call a single tool while 492 tests passed, because every gate inspected
artifacts and none drove the product.

Six gates close that (plus `npm run release:smoke`). Most need the full local stack and are slower than the
unit suite, so they run before a release rather than on every save.

| Command | What it proves |
|---------|----------------|
| `npm run test:tools` | Context Expert, Graphify, OpenSpec and Ollama are installed **and start**, and the real Graphify builds a graph of a sample project. Every other suite mocks these tools, so 0.6.4 shipped from a machine whose Graphify could not start (its Python had been removed) while every gate passed. |
| `npm run test:journeys` | Search returns the documented four-signal blend and is genuinely graph-ranked; every workspace reports state and a remediation. Fast — no agent loop. |
| `npm run test:plugins` | Every chat-invokable plugin is reachable through the agent, using the exact phrase the chat dropdown inserts. |
| `npm run test:approval` | A proposed write pauses for a decision and the file is untouched both while pending and after a rejection. This is the product's central safety claim. |
| `npm run test:agent` | The real local model answers known-answer questions about this repository correctly. Needs this repository indexed. |
| `npm run test:packaged` | The `server.js` **inside the zip users download** starts and answers `/api/health`. It skips when `website/downloads/` holds no build for this platform. A test of the source is not a test of the artifact — 0.4.7 shipped a desktop app that could not start because `shared/` was missing from the package while every other gate passed. |

Run the whole chain of 13 steps:

```bash
npm run release:verify   # version check, build, lint, tests with coverage, both audits, the tools check, release smoke, then the other five gates
```

The gates read these variables, all optional:

| Variable | Default | What it does |
| --- | --- | --- |
| `YODAMAN_SMOKE_PORT` | `3097` (approval, journeys), `3098` (plugins) | Port the gate starts its own runtime on. |
| `YODAMAN_SMOKE_URL` | the gate's own runtime | Points the gate at a runtime that is already running. |
| `YODAMAN_SMOKE_PROJECT` | the folder above the repository | Workspace the plugin gate uses. It must be registered. |
| `YODAMAN_SMOKE_TASK_TIMEOUT` | `180000` (approval), `300000` (plugins) | Milliseconds one agent task may take. |
| `YODAMAN_PACKAGED_SMOKE_PORT` | `3097` | Port for the packaged runtime. |
| `YODAMAN_SCREENSHOT_WORKSPACE` | `yodaman` | Workspace `npm run screenshots` shows. |

**Order matters after a version bump.** `Downloads.test.js` and
`DisplayedVersion.test.js` assert on build output, so a bump must be followed by a
build before `release:verify` is meaningful:

```bash
npm run version:bump -- <next>                              # moves every version reference, not just package.json
(cd extensions/vscode-yodaman && npm run package)           # the dist scripts copy the VSIX but do not build it
npm run desktop:dist:all                                    # regenerates dist/ and website/downloads/
npm run release:verify
```

The journey, plugin and approval gates print `SKIP` and exit 0 where Ollama is
unavailable, so a CI runner without a model does not fail on an environment it
cannot provide. `test:tools` and `test:agent` never skip: they fail. **A skip is not a
pass** — run them where the stack is live before shipping.

### Error handling standard

`tests/infrastructure/ErrorHandling.test.js` requires every `catch` block to do
one of: log it, rethrow it, use the bound error, or carry a comment explaining
why there is nothing to handle.

The comment requirement is not box-ticking. A malformed `config.json` used to
revert every setting to its default and empty the watched directory list in
silence — a user opened YodaMan to find their projects gone with nothing anywhere
saying why. Both catches looked unremarkable. Writing the comment forces the
question "is silence actually correct here?", which is the question nobody asked.

## Environment Variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `YODAMAN_PORT` | `3090` | Runtime port |
| `YODAMAN_HOST` | `127.0.0.1` | Bind address |
| `YODAMAN_REQUIRE_PAIRING_TOKEN` | `true` | Require token for remote clients |
| `YODAMAN_GRAPHIFY_BIN` | auto-detected | Graphify CLI binary |
| `YODAMAN_GRAPHIFY_TIMEOUT_MS` | `300000` | Graphify timeout |
| `YODAMAN_GRAPHIFY_FULL_EXTRACT` | `false` | Enable full semantic extraction |
| `YODAMAN_ALLOW_PLUGIN_UPLOADS` | `false` | Allow plugin uploads (`.js` or `.zip`) |
| `YODAMAN_ALLOW_UNRESTRICTED_PLUGINS` | `false` | Allow plugins with unrestricted permissions |
| `YODAMAN_ALLOW_AGENT_COMMANDS` | `false` | Allow agent to execute shell commands |

The four security switches (pairing token, plugin uploads, unrestricted plugins, agent commands) can also be changed in Settings, which saves them in `config.json`. An environment variable overrides the saved value. The others are read from the environment only. The full list is in [Configuration](configuration.md).

## Dependencies

`npm audit` must stay clean, development tools included. When a tool pins an old package with a known advisory, `overrides` in `package.json` moves that package to a fixed version. Remove an override once the tool asks for a fixed version itself.

## Building for Distribution

```bash
npm run build               # Build frontend
npm run desktop:dist        # Build the desktop app for this platform, with render and packaged smoke tests
npm run desktop:dist:all    # Build macOS (arm64) + Linux (x64)
npm run website:downloads   # Tidy website/downloads/, add the VSIX and Holocron VR (both dist scripts run this; package the VSIX first)
```

### VS Code Extension

```bash
cd extensions/vscode-yodaman
npm run package             # Create .vsix file
```

## Contribution Workflow

1. Fork the repository
2. Work on `dev`, never `main` (see `CONTRIBUTING.md`)
3. Start an OpenSpec change: `openspec-propose` in Claude Code, or a folder under
   `openspec/changes/` by hand. `openspec/specs/` describes what the code does
   today, and `openspec/config.yaml` holds the project rules
4. Make changes from the change's `tasks.md`, with tests. A fix needs a
   regression test that fails without it, and a guard test in
   `tests/architecture/` when the bug is one of a class
5. Run `npm test` (and `npm run release:verify` before a release), then
   `openspec-verify-change` and `openspec-archive-change`, which merges the change's spec deltas
   into `openspec/specs/`
6. Submit a pull request

### Code Style

- CommonJS (`require`/`module.exports`) in `backend/`, `shared/` and `server.js`; ES modules in `src/` and `bin/yodaman-mcp.mjs`. A `shared/` module that `src/` imports must be an ES module, because Vite's dev server cannot read `module.exports`; the backend still `require()`s it (Node 24 loads ES modules through `require`)
- 4-space indentation in most files; match the file you are editing
- Async/await for asynchronous code
- JSDoc comments for public API methods
- Error objects with `status` and `code` properties for API handlers
