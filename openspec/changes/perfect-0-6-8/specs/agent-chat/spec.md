## MODIFIED Requirements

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
- **THEN** the engine keeps the newest 200 events per task and at most 50 tasks in memory, and TaskStore keeps the newest 250 events per task and 100 tasks
- **AND** with SQLite, the rows of tasks beyond the newest 100 are deleted from the `tasks` table, so it does not grow without limit

#### Scenario: Tasks reloaded after a restart
- **WHEN** the runtime starts and a stored task has a status other than `completed`, `error` or `cancelled`, or still has a pending approval
- **THEN** the engine loads it as `cancelled`, with `pendingApproval: null` and, unless it already had one, the error `Interrupted by a runtime restart.`, because its loop and approval resolver did not survive the restart
- **AND** `GET /api/agent/pending-approvals` does not list it

#### Scenario: Clear tasks
- **WHEN** a client calls `DELETE /api/agent/tasks`
- **THEN** finished tasks are removed from memory and the store, a task still running or waiting for approval is kept and can still be decided, and the server returns `{ "message": "Task history cleared" }`
