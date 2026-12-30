# YodaMan Runtime Event Protocol

## Transport

Agent tasks stream events with Server-Sent Events from:

```http
POST /api/agent/task
```

The request body is:

```json
{
  "task": "Implement a login form",
  "projectId": "/absolute/project/path",
  "fileIds": ["optional-upload-id"]
}
```

`task` is required (up to 20,000 characters). `projectId` is optional. `fileIds` is optional: up to 20 ids returned by `POST /api/upload/temp`, attached to the task before it starts.

Each event is emitted as a JSON object in an SSE `data:` frame, and every event carries the task's `taskId`.

## Event Types

The protocol's event names are defined in `shared/protocol.schema.json` (`TASK_EVENT_TYPES`): `task_started`, `tool_start`, `tool_end`, `awaiting_approval`, `task_cancelled`, `final_answer`, `response_truncated`, `upload_error`, and `error`. `upload_error` and `response_truncated` are described at the end of this section.

### `task_started`

Emitted immediately after the runtime accepts a task.

```json
{
  "type": "task_started",
  "taskId": "abc123",
  "projectId": "/absolute/project/path"
}
```

### `tool_start`

Emitted before a tool runs, and after its approval when it needs one. Calls the runtime routes itself, without the model choosing a tool, also carry `"routed": "direct"`. A plain search routed this way has the tool name `search`.

```json
{
  "type": "tool_start",
  "taskId": "abc123",
  "tool": "searchCode",
  "params": {
    "query": "auth service"
  }
}
```

### `tool_end`

Emitted after a tool completes. When the agent runs several read-only tools together, one that fails has `{ "error": "..." }` as its `result`. A rejected approval produces a `tool_end` whose `result` is `{ "error": "User rejected this change." }`, and the task continues.

```json
{
  "type": "tool_end",
  "taskId": "abc123",
  "tool": "searchCode",
  "result": {}
}
```

### `awaiting_approval`

Emitted when the agent wants to run any tool that is not on the read-only list in `shared/toolCapabilities.js` (file writes, patches, commands, OpenSpec changes, and plugins that declare a mutating permission), and needs human approval.

```json
{
  "type": "awaiting_approval",
  "taskId": "abc123",
  "tool": "writeFile",
  "params": {
    "filePath": "/absolute/path/file.js",
    "oldContent": "previous file content",
    "newContent": "proposed file content"
  },
  "impact": {},
  "specImpact": {}
}
```

For a tool that touches no file, `params.filePath` is `null` and `params.arguments` carries the tool's sanitised parameters. An `executeCommand` call without a `cwd` gets the task's workspace as its `cwd` before this event, so the arguments show where it will run. When the result of an edit cannot be predicted, `params.newContent` is `null`; show that instead of a diff. `impact` is the change's blast radius (dependents, tests, risk), and `specImpact` lists the OpenSpec specs that mention the file, when OpenSpec is available.

Clients should show a diff and then call:

```http
POST /api/agent/approve
```

With:

```json
{
  "taskId": "abc123",
  "approved": true
}
```

Only the JSON boolean `true` approves. Any other value, including `"true"`, rejects.

### `final_answer`

Emitted when the agent finishes.

```json
{
  "type": "final_answer",
  "taskId": "abc123",
  "answer": "Done."
}
```

### `task_cancelled`

Emitted when a task is cancelled. The stream then ends without a `final_answer`.

```json
{
  "type": "task_cancelled",
  "taskId": "abc123",
  "message": "Task cancelled."
}
```

### `error`

Emitted when a task fails, and also when one tool call fails or cannot be parsed. In the second case the task goes on, and more events and a `final_answer` follow. After a failure that ends the task, the stream closes without a `final_answer`.

```json
{
  "type": "error",
  "taskId": "abc123",
  "message": "Something went wrong."
}
```

### `upload_error` and `response_truncated`

`upload_error` (`taskId`, `fileId`, `message`) is sent before `task_started` when a `fileIds` entry cannot be attached; the task still runs without that file. `response_truncated` (`taskId`, `iteration`, `message`) is sent when the local model stopped before finishing a reply. What it wrote is kept, and `message` says why it stopped.

## Cancellation

Clients can request cancellation with:

```http
POST /api/agent/cancel
```

Body:

```json
{
  "taskId": "abc123"
}
```

The task's status becomes `cancelling`, a pending approval is released (the task then ends with `task_cancelled`, not a rejection), and the reasoning loop stops at the next cancellation check.

## Task State APIs

External clients can inspect recent persisted agent state with:

```http
GET /api/agent/tasks
```

The recorded events of one task, each with a `timestamp`, are available with:

```http
GET /api/agent/tasks/:taskId/events
```

`task_started` and `upload_error` are sent on the stream only and are not recorded.

Mobile and secondary clients can inspect pending approvals with:

```http
GET /api/agent/pending-approvals
```

Task state is stored in the `tasks` table of `yodaman.db` (SQLite, in the user's data folder). If SQLite cannot be opened, the runtime falls back to `task-history.json` plus the append-only `task-history.jsonl` in the same data folder. The store keeps the 100 most recent tasks. Each task keeps its last 200 events. While tasks run, each task update drops the oldest task from the list that `GET /api/agent/tasks` returns until at most 50 remain. Either way, recent timelines can be replayed after a runtime restart. A task that was still running or waiting for approval when the runtime stopped is loaded as `cancelled`, with the error `Interrupted by a runtime restart.`, since nothing can resume it.

Shared protocol constants are generated by `npm run generate:protocol` from `shared/protocol.schema.json` into `shared/yodamanProtocol.js`, with TypeScript declarations in `shared/yodamanProtocol.d.ts`.
