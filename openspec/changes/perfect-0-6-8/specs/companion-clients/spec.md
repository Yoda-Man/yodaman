## MODIFIED Requirements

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
The app SHALL show six tabs: `Connect`, `Ask`, `Stardust`, `Impact`, `Tasks` and `Approvals`. Stardust and Impact SHALL only read; the only write SHALL be approving or rejecting a proposal after an alert confirmation.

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
