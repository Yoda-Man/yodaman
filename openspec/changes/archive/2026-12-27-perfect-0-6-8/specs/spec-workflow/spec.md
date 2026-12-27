## MODIFIED Requirements

### Requirement: Stardust UI
The Stardust view SHALL show the selected workspace's change board, drift, compose, trust, trace, diagnostics, commands and impact tabs, seed the board over REST, and keep it live over the WebSocket. Its Draft Specs button MUST hand the work to Chat so every write passes the approval gate.

#### Scenario: Live connection
- **WHEN** the view opens for a workspace
- **THEN** it loads `GET /api/stardust/board`, opens `/api/stardust/live`, and reconnects 3 seconds after the socket closes

#### Scenario: Validate from the board
- **WHEN** the user validates a change
- **THEN** `POST /api/stardust/run` runs `validate`, which stores the result for the board, and the view also sends it with `PUT /api/stardust/validation/<name>` as `ok` or `error`

#### Scenario: Archive asks first
- **WHEN** the user archives a change
- **THEN** the view asks `Archive "<name>"? Its spec changes will be merged into the main specs.` and does nothing unless confirmed

#### Scenario: Draft Specs
- **WHEN** the user presses Draft Specs on the Commands tab
- **THEN** the view dispatches `yodaman:ask-agent` with `{ prompt: "Draft baseline specs", send: true }`

#### Scenario: Another workspace
- **WHEN** the user selects another workspace
- **THEN** every board, form and result of the previous one is cleared, and the open tab stays open

#### Scenario: Diagnostics actions
- **WHEN** diagnostics show the CLI missing or the workspace uninitialized
- **THEN** the tab offers Install Now, which runs `install`, or Initialize Project, which runs `init` with `tools: "all"`

### Requirement: Diagnose
`GET /api/stardust/diagnose?projectRoot=<path>` SHALL report whether the CLI is installed and whether the workspace has OpenSpec. The workspace SHALL count as initialized when `openspec/config.yaml`, `openspec/specs/` or `openspec/changes/` exists, checked in that order.

#### Scenario: Report fields
- **WHEN** the route is called
- **THEN** it returns `{ installed, version, projectRootFound, projectMdPath, binary, errors, _debug }`, where `version` is the trimmed output of `openspec --version` (15-second timeout) and `projectMdPath` is the first path found

#### Scenario: No version output
- **WHEN** `openspec --version` fails and prints nothing
- **THEN** `installed` is false and `errors` contains `Version check returned no output (exit code: <code>). Raw stderr: "<first 200 chars>"`

#### Scenario: No projectRoot
- **WHEN** `projectRoot` is omitted
- **THEN** the runtime's working directory is checked

### Requirement: Stardust Brief
For every model-loop agent task with a workspace, the system SHALL build a brief from Graphify, OpenSpec and drift, scoped to the files the task names. A missing tool MUST degrade to one explanatory line and never fail the task.

#### Scenario: Brief content
- **WHEN** a graph and specs exist
- **THEN** the brief states the graph's file and edge counts (with `GRAPH IS STALE` when stale), the 5 busiest modules, the spec count and the first 8 ids, drift counts, up to 5 undocumented hubs, and the `God Nodes` and `Surprising Connections` sections of `GRAPH_REPORT.md` within 1600 characters

#### Scenario: Files named in the task
- **WHEN** the task mentions `ToolBox.js` and the graph holds `backend/infrastructure/ToolBox.js`
- **THEN** up to 6 such files are listed with risk, dependents within 2 hops, covering tests or `NO covering tests`, and the specs that describe them

#### Scenario: No graph
- **WHEN** no graph exists
- **THEN** the brief says `Graphify: no knowledge graph for this workspace yet.` and tells the model not to guess at dependencies

### Requirement: Run an OpenSpec action
`POST /api/stardust/run` SHALL accept `{ action, changeId, description, projectRoot, specs, tools }` and run `diagnose`, `validate`, `archive`, `list`, `init`, `install` or `propose`. It SHALL answer `{ success, stdout, stderr, exitCode }`, except `diagnose`, which answers `{ diagnostics }`.

#### Scenario: Missing fields
- **WHEN** `action` is missing, or `validate`, `archive` or `propose` has no `changeId`, or `init` has no `projectRoot`
- **THEN** the server answers 400 with `Missing required field: action` (`action_required`), `validate requires changeId`, `archive requires changeId` or `propose requires changeId` (`change_id_required`), or `init requires projectRoot` (`project_root_required`)

#### Scenario: Unknown action
- **WHEN** `action` is not one of the seven
- **THEN** the server answers 400 `unknown_action` with `Unknown stardust action: <action>`

#### Scenario: Validate stores its result
- **WHEN** `validate` finishes
- **THEN** its result is stored for that workspace and change as `ok` when it succeeded and `error` otherwise

#### Scenario: Install is gated
- **WHEN** `action` is `install`
- **THEN** it answers 403 `self_heal_install_disabled` unless the `allowSelfHealInstall` setting is on, and 403 `repair_local_only` with `Installs can only be started from this computer` for a non-local request
- **AND** otherwise it runs `npm install -g @fission-ai/openspec`, stopped after 120 seconds, and clears the cached binary

#### Scenario: Init defaults
- **WHEN** `init` has no `tools`
- **THEN** it runs with `--tools all`

### Requirement: Propose a change
The `propose` action SHALL create `openspec/changes/<changeId>/` with `proposal.md`, `design.md` and `tasks.md`, and MUST NOT overwrite any of them that already exist. A change name containing `/`, `\` or `..` MUST be rejected with 400 `invalid_change_name`.

#### Scenario: New change
- **WHEN** `propose` runs for `add-auth`
- **THEN** `proposal.md` holds `# add-auth` and the description or `Proposed change.`, `design.md` holds Approach, Tradeoffs and Affected modules headings, and `tasks.md` holds three unchecked tasks
- **AND** `stdout` is `Change "add-auth" proposed. Created: proposal.md, design.md, tasks.md.`

#### Scenario: Existing change
- **WHEN** all three files already exist
- **THEN** nothing is written and `stdout` is `Change "add-auth" already exists (proposal.md, design.md, tasks.md). Use validate to check it.`

#### Scenario: Unsafe name
- **WHEN** `changeId` is `../x`
- **THEN** the server answers 400 `invalid_change_name`

### Requirement: Architecture drift
`GET /api/stardust/drift?projectRoot=<path>&minDependents=<n>` SHALL compare the specs with the knowledge graph. It SHALL report stale references, which are source paths a spec cites that are in neither the graph nor the workspace, and undocumented modules, which have at least `minDependents` dependents (default 2) and are cited by no spec. Prose files, tests and minified libraries MUST NOT count as modules.

#### Scenario: Report fields
- **WHEN** a graph exists
- **THEN** the response has `available: true`, `covered`, `openSpecInitialized`, `specCount`, `graphFileCount`, `documentedFiles`, `staleReferences`, `staleCount`, up to 20 `undocumented`, `undocumentedCount`, `inSync` and a `summary` text

#### Scenario: Citation by name
- **WHEN** a spec cites `SpecDrift.js` and the graph holds `backend/stardust/SpecDrift.js`
- **THEN** the file counts as documented, not stale
- **AND** `package.json`, `README.md`, `CHANGELOG.md`, `LICENSE.md`, `node_modules/` paths and `.md`, `.txt`, `.yaml`, `.yml` and `.lock` files are never counted as references

#### Scenario: Not a stale reference
- **WHEN** a spec cites a file that exists but is not code (`website/index.html`), one newer than the graph (also when cited by bare name), build output (`dist/index.html`), a suffix (`.d.ts`), a version (`cursor/1.2`) or a runtime (`Node.js`)
- **THEN** it is not reported as stale

#### Scenario: No specs
- **WHEN** a graph exists but there are no specs
- **THEN** `covered` and `inSync` are false and the undocumented modules are still reported

#### Scenario: No graph
- **WHEN** no knowledge graph has been built
- **THEN** the report is `{ available: false, reason: "no knowledge graph has been built for this workspace yet" }` and the summary starts `Architecture drift unavailable`

### Requirement: OpenSpec CLI subprocess
Stardust SHALL run the official `openspec` CLI as a child process and never reimplement it. It SHALL use the `openspec` found on PATH and fall back to `npx --no openspec`, which never downloads a package, caching the choice. Each run SHALL resolve to `{ stdout, stderr, code, success }` and MUST never reject. Standard input SHALL always be closed, so a question nobody can answer fails at once.

#### Scenario: Timeout
- **WHEN** a command runs longer than its timeout, 60 seconds by default
- **THEN** it is sent SIGTERM, then SIGKILL 5 seconds later, and resolves with `success: false`, `code: null` and `[TIMEOUT] Command timed out after <ms>ms` appended to `stderr`

#### Scenario: Cannot start
- **WHEN** the process fails to start
- **THEN** it resolves with `success: false`, `code: null` and `[ERROR] <message>` appended to `stderr`, logging `openspec_spawn_failed` once

#### Scenario: Commands
- **WHEN** Stardust validates, archives, lists or initializes
- **THEN** it runs `openspec validate -- <name>`, `openspec archive --yes -- <name>` (the user has already confirmed, and a name is never read as an option), `openspec list --json` (plus `--specs` for specs), or `openspec init <root> --tools <tools> --force` with the workspace as working directory

#### Scenario: Archive a change with spec deltas
- **WHEN** a change with `ADDED Requirements` is archived
- **THEN** its deltas are merged into `openspec/specs/` and the change moves to `openspec/changes/archive/`
