## MODIFIED Requirements

### Requirement: Index refresh after writes
After a task ends, the engine SHALL re-queue the workspace for indexing and start a Graphify update for each workspace that a successful approved tool call changed. The QueueService SHALL index one workspace at a time, first in first out, ignoring duplicates.

#### Scenario: Accepted write
- **WHEN** a task's `writeFile`, `applyPatch`, `executeCommand` or any other approved call succeeds in a workspace
- **THEN** when the task ends, whether it completed, failed or was cancelled, the workspace is added to the queue and `graphify` builds with `update: true`, and a failure is logged without failing the task

#### Scenario: Indexing run
- **WHEN** the queue starts a workspace
- **THEN** it spawns `ctx index <dir> --name <unique name> --force --ignore <ignored directories>`, and on exit code 0 forgets cached projects and starts a Graphify update

#### Scenario: Folder gone
- **WHEN** a queued folder no longer exists
- **THEN** it is skipped with `index_skipped_workspace_missing` and the next item starts

### Requirement: Running tool calls
When every call in a step is read-only and there is more than one, the engine SHALL run them together and record results in call order. Otherwise it SHALL run only the first call, through the approval gate when the tool needs it, and tell the model which calls were not run.

#### Scenario: Parallel reads
- **WHEN** a step asks for `readFile` and `listFiles`
- **THEN** both `tool_start` events are emitted, both run at once, and a failed read becomes `{ "error": "<message>" }` without discarding the other result

#### Scenario: Call that needs approval in a batch
- **WHEN** a step asks for `writeFile` and `readFile`
- **THEN** only `writeFile` runs this step and the model is told `Not run: readFile. Re-request them next turn.`

#### Scenario: Tool throws
- **WHEN** a single tool call throws
- **THEN** the engine logs `agent_tool_failed`, emits an `error` event, adds `Error: <message>` to the transcript, and continues with the next step

### Requirement: Tool call parsing
The engine SHALL read every `TOOL_CALL {json}` line and every `<tool_call>json</tool_call>` block in a reply, in written order, and SHALL act on at most 5 per step. A block that cannot be parsed MUST be reported as an error, never dropped silently.

#### Scenario: Call over several lines
- **WHEN** the JSON after `TOOL_CALL` is spread over several lines, or prose follows it
- **THEN** the object up to its matching brace is the call

#### Scenario: Repairable JSON
- **WHEN** a call has a trailing comma, single quotes, a missing closing brace or a code fence
- **THEN** the engine repairs it and runs the call

#### Scenario: Malformed call
- **WHEN** a block still does not parse or has no string `name`
- **THEN** the engine emits `{ "type": "error", "message": "<reason>" }`, and tells the model `Error: <reason>`
- **AND** if no other call parsed, the next step runs, and on the last step the answer is `The model produced an unparseable tool call: <reason>`

#### Scenario: More than five calls
- **WHEN** a reply contains more than 5 valid calls
- **THEN** only the first 5 are considered and the model is told how many were not run

### Requirement: Cancel a task
`POST /api/agent/cancel` SHALL mark a task for cancellation. The engine MUST stop at the next safe point and emit `task_cancelled` with the message `Task cancelled.`.

#### Scenario: Cancel a running task
- **WHEN** a client posts `{ "taskId": "<id>" }`
- **THEN** the task's status becomes `cancelling` and the server returns `{ "message": "Cancellation requested", "taskId": "<id>" }`
- **AND** the loop checks before each step, after each model reply, and after the step budget runs out, then records status `cancelled` and returns `null`

#### Scenario: Cancel while waiting for approval
- **WHEN** the task is waiting at the approval gate
- **THEN** the pending decision resolves as not approved and the task ends as `cancelled` without running the tool

#### Scenario: Cancel a finished task
- **WHEN** the task has already completed, failed or been cancelled
- **THEN** its status does not change

#### Scenario: Missing task id
- **WHEN** the body has no `taskId`
- **THEN** the server answers 400 with `{ "error": "taskId is required", "code": "invalid_task_id" }`

### Requirement: Prompt budget
YodaMan SHALL ask Ollama for its context window in every call (`num_ctx`): the value in Homebrew's Ollama plist, else `OLLAMA_CONTEXT_LENGTH`, else 8192. The prompt budget SHALL be 60% of that window at 3.5 characters per token, clamped to 9000 to 120000 characters, with each tool result capped at 40% of that, clamped to 6000 to 48000. `YODAMAN_AGENT_PROMPT_CHARS` SHALL override it when set to a positive number.

#### Scenario: Unknown window
- **WHEN** neither is set
- **THEN** 8192 tokens are asked for and the budget is 17203 prompt characters and 6881 per entry

#### Scenario: Large window
- **WHEN** the window is 32768
- **THEN** the budget is 68812 prompt characters and 27524 per entry

#### Scenario: Override
- **WHEN** `YODAMAN_AGENT_PROMPT_CHARS=20000`
- **THEN** the budget is 20000 prompt characters and 8000 per entry, and any value above 120000 is capped at 120000

### Requirement: Task records
The engine SHALL record each task's id, task text, `projectId`, status, timestamps, pending approval, final answer, error and events. It SHALL persist every update through TaskStore, to the `tasks` table of the SQLite database (`node:sqlite`) or, when SQLite is unavailable, to `task-history.jsonl` and `task-history.json` in the data folder.

#### Scenario: List tasks
- **WHEN** a client calls `GET /api/agent/tasks`
- **THEN** the server returns every known task, newest `updatedAt` first

#### Scenario: Task events
- **WHEN** a client calls `GET /api/agent/tasks/<taskId>/events`
- **THEN** the server returns that task's events, each stamped with an ISO `timestamp`, or `[]` for an unknown id

#### Scenario: Limits
- **WHEN** tasks and events accumulate
- **THEN** the engine keeps the newest 200 events per task and at most 50 tasks in memory, dropping only finished ones, and TaskStore keeps the newest 250 events per task and 100 tasks
- **AND** with SQLite, the rows of tasks beyond the newest 100 are deleted from the `tasks` table, so it does not grow without limit

#### Scenario: Tasks reloaded after a restart
- **WHEN** the runtime starts and a stored task has a status other than `completed`, `error` or `cancelled`, or still has a pending approval
- **THEN** the engine loads it as `cancelled`, with `pendingApproval: null` and, unless it already had one, the error `Interrupted by a runtime restart.`, because its loop and approval resolver did not survive the restart
- **AND** `GET /api/agent/pending-approvals` does not list it

#### Scenario: Clear tasks
- **WHEN** a client calls `DELETE /api/agent/tasks`
- **THEN** finished tasks are removed from memory and the store, a task still running or waiting for approval is kept and can still be decided, and the server returns `{ "message": "Task history cleared" }`
