## MODIFIED Requirements

### Requirement: Mobile connect and pairing
The mobile app SHALL start with runtime URL `http://127.0.0.1:3090` and an empty pairing token, and SHALL accept a pasted `yodaman://pair` link to fill both. Connect SHALL load status, health, projects and readiness and select the first project.

#### Scenario: Pairing link
- **WHEN** the user pastes `yodaman://pair?url=...&token=...` into the Runtime URL field and taps `Use pairing link`
- **THEN** the URL and token fields are replaced with the link's `url` and `token`

#### Scenario: Bad pairing link
- **WHEN** the field does not start with `yodaman://pair`, or the link lacks `url` or `token`
- **THEN** an alert `Pairing link failed` shows `Paste a yodaman://pair link into the Runtime URL field first.` or `Pairing link is missing url or token.`

#### Scenario: Selected workspace
- **WHEN** the user selects a workspace
- **THEN** it is remembered by its path, and every request is scoped to that path

#### Scenario: Request failure
- **WHEN** any request fails
- **THEN** an alert shows the error
- **AND** only when the runtime gave no answer (the error has no HTTP `status`) does the header pill turn `Offline` and a `Runtime unavailable` notice tell the user to start the desktop app and check the URL and token; an answer such as an unregistered workspace leaves the connection shown as online

### Requirement: Client method surface
The client object SHALL expose methods for status, projects, ask, search, reindex, tasks, approvals, policy, audit, logs, Graphify, health, readiness, plugins and the read-only Stardust routes, each mapped to one HTTP call with fixed defaults.

#### Scenario: Workspace and query methods
- **WHEN** `addProject(p)`, `removeProject(p)` and `updateProjectPath(p, n)` are called
- **THEN** they send `POST`, `DELETE` and `PUT` to `/api/projects` with bodies `{path}` and `{path, nextPath}`
- **AND** `ask(q, id)` posts `{question, projectId}` to `/api/ask`, and `search(q, project, top)` sends `GET /api/search?query=...` adding `project` and `top` only when given

#### Scenario: Task and audit methods
- **WHEN** `approve(id, ok)`, `cancel(id)`, `taskEvents(id)`, `audit()`, `logs()`, `clearTasks()` and `clearAudit()` are called
- **THEN** they send `POST /api/agent/approve {taskId, approved}`, `POST /api/agent/cancel {taskId}`, `GET /api/agent/tasks/<encoded id>/events`, `GET /api/audit?limit=25`, `GET /api/logs?limit=200`, `DELETE /api/agent/tasks` and `DELETE /api/audit`

#### Scenario: Graphify methods
- **WHEN** the Graphify methods are called
- **THEN** `graphifyStatus`, `graphifyReport`, `graphifyBuildStatus`, `graphifyArtifact` and `graphifyMap` (default `limit` 80) use `GET /api/graphify/...` query strings
- **AND** `graphifyBuild`, `graphifyQuery`, `graphifyExplain`, `graphifyPath` and `graphifyAffected` (defaults `depth` 2, `relations` []) `POST` JSON to `/api/graphify/build`, `/query`, `/explain`, `/path` and `/affected`

### Requirement: Shared client factory
`shared/yodamanClient.js` SHALL export `API_PATHS`, `createYodaManClient(runtimeUrl, options)`, `describeApproval`, `readEventStream` and `requestJson`. Every request SHALL join the runtime URL, with one trailing slash removed, to an `/api/...` path and send `Content-Type: application/json`.

#### Scenario: Request with a pairing token
- **WHEN** a client is created with `createYodaManClient('http://192.168.1.20:3090/', { pairingToken: 'abc' })` and `status()` is called
- **THEN** it sends `GET http://192.168.1.20:3090/api/status` with headers `Content-Type: application/json` and `X-YodaMan-Token: abc`

#### Scenario: No token
- **WHEN** a client is created without `options.pairingToken`
- **THEN** no `X-YodaMan-Token` header is sent

#### Scenario: Published paths
- **WHEN** a consumer reads `API_PATHS`
- **THEN** it maps `status`, `diagnostics`, `pairing`, `projects`, `ask`, `search`, `reindex`, `approve`, `cancel`, `tasks`, `pendingApprovals`, `policy`, `audit`, `health`, `readiness`, `plugins` and the five `stardust*` keys to `/api/status`, `/api/desktop/diagnostics`, `/api/pairing`, `/api/projects`, `/api/ask`, `/api/search`, `/api/reindex`, `/api/agent/approve`, `/api/agent/cancel`, `/api/agent/tasks`, `/api/agent/pending-approvals`, `/api/policy`, `/api/audit`, `/api/health`, `/api/readiness`, `/api/plugins` and `/api/stardust/{board,drift,compose,context,diagnose}`

### Requirement: Extension ask, search and agent tasks
The extension SHALL scope ask, search, reindex and agent tasks to the first workspace folder path. Agent tasks SHALL stream events into the output channel and gate each `awaiting_approval` event on a modal Approve or Reject choice that shows what will happen: the diff for a file, else the tool and its arguments (`describeApproval` in `shared/yodamanClient.js`).

#### Scenario: Ask
- **WHEN** the user runs `YodaMan: Ask About Workspace` with the runtime online
- **THEN** it calls `ask(question, root)` and prints the answer, or the whole response as JSON when it has no `answer`; a failure prints `[error] <message>` and shows `YodaMan ask failed: <message>`

#### Scenario: Search opens a hit
- **WHEN** a search returns hits (an array, or `results` or `hits` in the payload)
- **THEN** a quick pick lists each file, read from `metadata.path`, `filePath`, `path` or `file` in that order, with `score <graphRank to 3 places>`, `spec` when `specFlag.covered`, and the hit's `_source`
- **AND** picking one opens the file, joining a relative path to the workspace folder; with no hits it shows `YodaMan: no matches for "<query>".`

#### Scenario: Write approval
- **WHEN** an `awaiting_approval` event arrives
- **THEN** the extension writes the proposal to its global storage `diffs` folder, opens `vscode.diff` titled `YodaMan proposal: <file>`, asks `Approve YodaMan <tool> on <filePath>?`, and posts `approve(taskId, choice === 'Approve')`

#### Scenario: Approval that names no file
- **WHEN** the event is for a command, plugin or spec tool
- **THEN** no diff opens, and the dialog asks `Approve YodaMan <tool>?` with one `<argument>: <value>` line for each argument

#### Scenario: Cancel with no task
- **WHEN** `YodaMan: Cancel Active Agent Task` runs with no active task
- **THEN** it shows `No active YodaMan task to cancel.`

### Requirement: Extension pillar commands
`extensions/vscode-yodaman/src/coreSurface.js` SHALL provide blast radius for the active file, the Stardust board, spec drift as Problems-panel diagnostics, runtime diagnostics, pending approvals and the plugin list, using the same client and availability check as `extension.js`.

#### Scenario: Blast radius
- **WHEN** `YodaMan: Blast Radius For This File` runs on a file picked in the explorer, else the one open in the editor
- **THEN** it calls `stardustCompose(root, relativePath, 2)` and prints dependents, blast radius, centrality, tests, the ids of the specs that mention the file, risk and note
- **AND** it shows a warning when the file has dependents but no covering test, otherwise an information message

#### Scenario: Drift diagnostics
- **WHEN** `YodaMan: Check Spec Drift` succeeds
- **THEN** it replaces the `yodaman-drift` collection with warnings `Spec "<spec>" cites "<reference>", which is not in the knowledge graph.` and information items `No OpenSpec spec describes this file, and <n> module(s) depend on it.`, sourced `YodaMan drift`
- **AND** stale-reference warnings are placed on the spec file, `<root>/openspec/specs/<spec id>` (the id is relative to `openspec/specs` and keeps its `.md`)

#### Scenario: Diagnostics without one subsystem
- **WHEN** `YodaMan: Runtime Diagnostics` runs and one of health, readiness or diagnose fails
- **THEN** the others still print, with `ctx`, `graphify`, `openspec` and `ollama` marked `ok`, `FAIL`, `...` or `?`, and a failed diagnose prints `openspec diagnose unavailable: <message>`

#### Scenario: Stardust command fails
- **WHEN** a blast radius, board or drift command gets an error, such as an unregistered workspace
- **THEN** it shows `YodaMan impact failed: <message>`, `YodaMan Stardust board failed: <message>` or `YodaMan drift failed: <message>`

#### Scenario: Approvals and plugins
- **WHEN** `YodaMan: Pending Approvals` or `YodaMan: List Plugins` finds nothing
- **THEN** it shows `YodaMan: no pending approvals.` or `YodaMan: no plugins loaded.`

#### Scenario: Approval decision
- **WHEN** the user picks a pending approval, reads its tool and arguments, and chooses `Approve` or `Reject`
- **THEN** it posts `approve(taskId, choice === 'Approve')` and shows `YodaMan: approved <title>.` or `YodaMan: rejected <title>.`

### Requirement: Mobile tabs
The app SHALL show six tabs: `Connect`, `Ask`, `Stardust`, `Impact`, `Tasks` and `Approvals`. Stardust and Impact SHALL only read; the only writes SHALL be approving or rejecting a proposal, after an alert confirmation, and cancelling a task.

#### Scenario: Ask and search
- **WHEN** the user asks or searches on the Ask tab
- **THEN** the request is scoped to the selected project, the answer text is shown, and up to 25 hits are listed by the path `shared/searchHits.js` `hitPath` reads, with a `spec` pill when `specFlag.covered`

#### Scenario: Impact depth
- **WHEN** the user picks a depth of 1 to 4 hops (default 2) and taps `Analyze`
- **THEN** the app calls `stardustCompose(project, file, depth)` and shows the JSON result cut to 4000 characters

#### Scenario: Approval gate
- **WHEN** the user taps `Approve` or `Reject` on a pending approval and confirms the `Approve?` or `Reject?` alert
- **THEN** the app posts the decision and reloads pending approvals
- **AND** each card shows the file, or the tool with its arguments when there is no file, and for a file `Dependents` from `approval.impact.impactedCount`, and `Test coverage` from `approval.impact.testCount`: `<n> covering test(s)`, `no covering test`, or the impact's `reason` when it is unavailable

#### Scenario: Drift list
- **WHEN** the Stardust tab loads drift
- **THEN** it lists each `staleReferences` entry (the cited file and the spec citing it) and each `undocumented` module with its dependent count
- **AND** with nothing to list it shows `Drift unavailable: <reason>` when the report is unavailable, otherwise `No drift reported. Load the board first.`
- **AND** a pull-to-refresh failure on the Stardust tab shows a `Stardust failed` alert instead of being ignored

#### Scenario: Cancel a task
- **WHEN** a listed task is `running`, `awaiting_approval` or `cancelling`
- **THEN** it shows a `Cancel` button that posts `cancel(taskId)` and reloads the task list
