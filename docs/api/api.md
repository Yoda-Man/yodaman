# YodaMan API Reference

All API endpoints are prefixed with `/api`. Every response carries an
`X-Request-Id` header (a client may send its own), and runtime log entries for
the request include the same ID.

Other agents can reach the read paths without HTTP: `yodaman-mcp` exposes
search, graph queries, impact and spec drift over MCP's stdio transport,
proxying the routes below. See [MCP](../guides/mcp.md). Writes are deliberately
absent from that surface. They are available here, and an agent task's writes
wait for approval (see `POST /agent/task`).

## Access

- Browser requests from another site are rejected before any route runs
  (OriginPolicy, `403 cross_site_blocked`). Requests from this computer are
  trusted.
- When `requirePairingToken` is on (the default), a request from another
  machine must send a valid pairing token in `X-YodaMan-Token`, or it gets
  `401 { "error": "Valid YodaMan pairing token is required", "code": "pairing_token_required" }`. See
  [Pairing](#pairing).
- Some actions only work from this computer whatever the token: pairing,
  changing settings, Context Expert and Ollama configuration, opening files in
  the editor, the editor picker, clearing the logs or the audit log, Repair, and
  Stardust's `install` action.

Errors are JSON with an `error` message and a `code`
(`{ "error": "...", "code": "..." }`). An `/api` path that matches no route
answers `404` (`not_found`) as JSON, not the web app's page.

Routes that act on a workspace (git commit, push, pull and new branch, every
Stardust route, `/agent/task`, `/ask`, `/reindex`, `/readiness`,
`/editor/open`, `/editor/preview` and the Graphify routes)
accept only a registered workspace, one added with `POST /projects`. Any other
folder gets `404` (`workspace_not_registered`).

## Project Management

### `GET /projects`
Returns every indexed workspace from Context Expert, merged with watched
directories that are not indexed yet. Removed and generated temporary
workspaces are left out. If Context Expert cannot be reached, the watched
directories are returned with `indexed: false`.

**Response:**
```json
[
  {
    "name": "project-name",
    "indexName": "project-name-bbc91a",
    "path": "/absolute/path/to/project",
    "id": "/absolute/path/to/project",
    "files": 42,
    "chunks": 150,
    "indexed": true
  }
]
```

`name` is the folder name; `indexName` is Context Expert's index key. Watched
directories that are not indexed have no `indexName`.

### `POST /projects`
Adds a directory to the watched list, starts watching it, and queues it for
indexing.

**Body:** `{ "path": "/path/to/dir" }`
**Response:** `201 { "message": "Project added", "path": "/path/to/dir" }`, or
`200 { "message": "Already exists" }`. A folder that does not exist gets `404`
(`workspace_missing`), a file `400` (`workspace_not_directory`), and a generated
folder such as `node_modules` or `graphify-out` `400` (`workspace_generated`).

### `DELETE /projects`
Removes a directory from the watched list, stops watching it, and removes it
from the Context Expert index.

**Body:** `{ "path": "/path/to/dir" }`
**Response:** `{ "message": "Project removed", "path": "...", "wasWatched": true, "ctxRemoved": true }`

### `PUT /projects`
Moves a watched project to a new path. The old path is unwatched and removed
from the index; the new path is watched and queued for indexing. The new path
must pass the same checks as `POST /projects`.

**Body:** `{ "path": "/old/path", "nextPath": "/new/path" }`

**Response:**
```json
{
  "message": "Project path updated",
  "path": "/new/path",
  "previousPath": "/old/path"
}
```

Returns `404` (`project_not_found`) if `path` is not watched, and `409`
(`project_exists`) if `nextPath` already is. If the two paths are the same it
answers `{ "message": "Project path unchanged", "path": "..." }`.

## Intelligence & AI

### `POST /ask`
Answers a question about a workspace. `projectId` is a registered workspace's
path or folder name; any other folder gets `404` (`workspace_not_registered`).
For a workspace, YodaMan runs the question through the search pipeline (Context
Expert retrieves, Graphify ranks, OpenSpec tags) and adds the top five matches,
the Graphify report and a question-specific graph traversal to the prompt. A
workspace with no graph gets one built first. It then asks your local Ollama
model. If the model fails, or takes longer than `YODAMAN_CTX_ASK_TIMEOUT_MS`
(default 120000 ms), before it has written anything, the reply says so and returns
the graph context and those five matches instead. An answer that broke off part
way is returned and marked incomplete.
The question and answer are saved to the workspace's session and to its graph.
A question with no letter or digit returns `400` (`invalid_question`).

**Body:** `{ "question": "What does the auth service do?", "projectId": "/absolute/path/to/project" }`
**Response:** `{ "answer": "The auth service handles..." }`

### `POST /agent/task`
Starts an agent task. With a workspace, the prompt includes what the graph and
the specs say about the task and the best search matches for it. Progress streams back as
**Server-Sent Events**; every event carries the `taskId`.

**Body:** `{ "task": "Implement a login form", "projectId": "/path/to/project", "fileIds": ["abc123"] }`
(`fileIds`: up to 20 uploaded temp files, see [File Upload](#file-upload)).
A `projectId` that is not a registered workspace gets `404`
(`workspace_not_registered`) before any stream starts.

**Events:**
- `data: {"type": "task_started", "taskId": "abc123", "projectId": "/path/to/project"}`
- `data: {"type": "tool_start", "taskId": "abc123", "tool": "searchCode", "params": {...}}`
- `data: {"type": "tool_end", "taskId": "abc123", "tool": "searchCode", "result": {...}}`
- `data: {"type": "awaiting_approval", "taskId": "abc123", "tool": "writeFile", "params": {...}, "impact": {...}, "specImpact": {...}}`
- `data: {"type": "response_truncated", "taskId": "abc123", "iteration": 2, "message": "..."}`
- `data: {"type": "final_answer", "taskId": "abc123", "answer": "I have created the login form..."}`
- `data: {"type": "task_cancelled", "taskId": "abc123", "message": "Task cancelled."}`
- `data: {"type": "error", "taskId": "abc123", "message": "..."}`
- `data: {"type": "upload_error", "taskId": "abc123", "fileId": "abc123", "message": "..."}`

### `POST /agent/approve`
Approves or rejects a pending agent write. Only the JSON boolean `true`
approves; any other value, including the string `"true"`, rejects.

**Body:** `{ "taskId": "abc123", "approved": true }`
**Response:** `{ "message": "Signal sent" }`

### `POST /agent/cancel`
Requests cancellation of an active agent task.

**Body:** `{ "taskId": "abc123" }`
**Response:** `{ "message": "Cancellation requested", "taskId": "abc123" }`

### `GET /agent/tasks`
Returns recent agent tasks, newest first. Task history is stored in
`yodaman.db` in the YodaMan data folder (`task-history.json` and
`task-history.jsonl` in the same folder are used only if the database cannot be
opened). The store keeps only the newest 100 tasks. A task that was still running or
waiting for approval when the runtime stopped is loaded back as `cancelled`,
with the error "Interrupted by a runtime restart."

### `GET /agent/tasks/:taskId/events`
Returns the recorded events for one agent task, each with a `timestamp`. An
unknown task returns `[]`.

### `GET /agent/pending-approvals`
Returns writes waiting for a human decision:
`[{ "taskId", "task", "projectId", "createdAt", "updatedAt", "approval" }]`.

### `DELETE /agent/tasks`
Clears the history of finished agent tasks. A task still running, or waiting for an
approval, is kept.

**Response:** `{ "message": "Task history cleared" }`

## Search

Every search endpoint runs the search pipeline: Context Expert retrieves,
missing and generated files and duplicates are dropped, Graphify ranks, and
OpenSpec tags each result.

### `GET /search`
Code and documentation together.

**Query Params:** `query` (required), `project` (optional), `top` (default 15, max 50), `activeFile` (optional; lets graph proximity count in the ranking)

**Response:**
```json
{
  "results": [
    {
      "_source": "code",
      "graphSignal": { "...": "..." },
      "graphRank": 0.8123,
      "specFlag": { "covered": true, "specs": ["auth-spec", "api-design"] }
    },
    {
      "_source": "docs",
      "specFlag": { "covered": false }
    }
  ],
  "graphRanked": true,
  "weights": {
    "semantic": 0.50,
    "proximity": 0.20,
    "centrality": 0.15,
    "specCoverage": 0.15
  },
  "activeFile": "src/auth.js",
  "pillars": { "contextExpert": true, "graphify": true, "openspec": true },
  "dropped": { "generated": 0, "missing": 0, "duplicates": 1 }
}
```

Each result also keeps Context Expert's own fields for the hit. `graphSignal`
and `graphRank` are present only when Graphify ranked the results, and
`specFlag` only when the workspace has specs. `pillars` says which of the three
actually contributed. A `project` whose folder no longer exists returns `404`
(`workspace_missing`). A missing `query` returns
`400 { "error": "Query is required", "code": "query_required" }`.

### `GET /search/code` and `GET /search/docs`
The same, restricted to code or to documentation. Same query params; `top`
defaults to 10. The response adds `"mode": "code"` or `"mode": "doc"`.

### `GET /search/stream`
The Search view's search, as Server-Sent Events: the results as soon as they
exist, then the local model's summary of those results. Same query params as
`GET /search`.

**Events:** `results` (the `GET /search` response), `summary_start`
(`{ "model": "..." }`), `summary` (`{ "text": "..." }`, repeated),
`summary_error` (`{ "error": "..." }`), `search_error` (`{ "error", "code", "requestId" }`),
`done`. With no results there is no summary. After `search_error` the stream ends
without `done`. Closing the connection stops the model.

## Sessions

Session storage keeps chat and agent conversation history per project, the newest
200 messages of each, in `sessions.json` in the YodaMan data folder.

### `GET /sessions`
Returns all stored messages for a project.

**Query Params:** `projectId` (required)

**Response:**
```json
[
  { "role": "user", "content": "What does the auth service do?", "timestamp": "2026-01-15T10:30:00Z" },
  { "role": "ai", "content": "The auth service handles...", "timestamp": "2026-01-15T10:30:05Z" }
]
```

Agent answers also carry `"isAgent": true` and the task's `steps`.

### `DELETE /sessions`
Clears all stored messages for a project.

**Query Params:** `projectId` (required)

**Response:** `{ "message": "Session cleared" }`

## Git API

Git endpoints run `git` in the given workspace directory, without a shell.
The four writes (commit, push, pull, new branch) accept only a registered
workspace (`404` `workspace_not_registered` otherwise). Request values never
reach git as options: files are passed after `--`, and a branch name may not
start with `-`.

### `GET /git/context`
A compact status snapshot: current branch, ahead/behind counts, and the 8 most
recent commits. If git fails, it still answers `200` with `branch: "Unavailable"`
and an `error`.

**Query Params:** `path` (required — workspace directory)

**Response:**
```json
{
  "branch": "main",
  "ahead": 2,
  "behind": 0,
  "recentCommits": [
    { "hash": "a1b2c3d", "subject": "Add login form", "relativeTime": "2 hours ago" }
  ]
}
```

### `GET /git/history`
Commit history for a workspace, optionally for a single file inside it.

**Query Params:** `path` (required), `file` (optional), `limit` (default: 100, max: 500)

**Response:**
```json
{
  "commits": [
    { "hash": "<full hash>", "author": "Jane Doe", "date": "2026-01-15T10:30:00.000Z", "message": "Add login form", "filesChanged": 3 }
  ]
}
```

### `GET /git/heatmap`
Per-file change counts over the last 30 days, most-changed first.

**Query Params:** `path` (required)

**Response:**
```json
{
  "files": [
    { "filePath": "src/auth.js", "changeCount": 42, "lastChangeDate": "2026-01-15T10:30:00.000Z", "authorCount": 2 }
  ]
}
```

### `GET /git/timeline`
Commits and the files each touched, oldest first, for Holocron's time slider.
Limited to the workspace folder and to at most 3000 commits.

**Query Params:** `path` (required), `days` (default: 365, max: 3650)

**Response:**
```json
{
  "commits": [
    { "hash": "a1b2c3d4e5", "author": "Jane Doe", "date": "2026-01-15T10:30:00.000Z", "files": [{ "path": "src/auth.js", "status": "M" }] }
  ],
  "truncated": false
}
```

### `GET /git/branch`
Branch information for a workspace.

**Query Params:** `path` (required)

**Response:**
```json
{
  "currentBranch": "main",
  "branches": ["main", "feature/login"],
  "ahead": 0,
  "behind": 0,
  "latestCommit": { "hash": "<full hash>", "author": "Jane Doe", "date": "...", "message": "Add login form" }
}
```

### `GET /git/commit`
Details for one commit.

**Query Params:** `path` (required), `hash` (required — 7 to 40 hex characters)

**Response:**
```json
{
  "hash": "<full hash>",
  "author": "Jane Doe",
  "date": "2026-01-15T10:30:00.000Z",
  "message": "Add login form",
  "files": [
    { "filePath": "src/auth.js", "additions": 42, "deletions": 5 },
    { "filePath": "src/login.js", "additions": 120, "deletions": 0 }
  ]
}
```

`additions` and `deletions` are `null` for binary files.

### `POST /git/commit`
Stages files (all of them when `files` is omitted) and commits. `files`, when
given, must be a non-empty array of paths (`400` otherwise). With nothing to
commit, git's "nothing to commit" message comes back as the error; no empty
commit is made.

**Body:** `{ "path": "/path/to/workspace", "message": "feat: add login", "files": ["src/auth.js"] }`

**Response:**
```json
{
  "ok": true,
  "branch": "main",
  "hash": "a1b2c3d"
}
```

### `POST /git/push`
Runs `git push` for the current branch. Push and pull may take up to 10
minutes. Git is never allowed to prompt, so a remote that needs a password
fails at once.

**Body:** `{ "path": "/path/to/workspace" }`

**Response:**
```json
{
  "ok": true,
  "output": "Everything up-to-date"
}
```

### `POST /git/pull`
Runs `git pull --rebase`.

**Body:** `{ "path": "/path/to/workspace" }`

**Response:**
```json
{
  "ok": true,
  "output": "Already up to date."
}
```

### `POST /git/branch`
Creates and checks out a new branch.

**Body:** `{ "path": "/path/to/workspace", "branch": "feature/new-stuff" }`

**Response:**
```json
{
  "ok": true,
  "branch": "feature/new-stuff"
}
```

Git mutations report failures as `{ "ok": false, "error": "...", "code": "..." }`:
`500` with `git_commit_failed`, `git_push_failed`, `git_pull_failed` or
`git_branch_failed` when git itself fails, and the request's own `4xx` and code
(such as `400 invalid_request` or `404 workspace_not_registered`) when the
request is refused. The `GET` routes answer `400` with their own code (such as
`git_history_failed`) when a parameter is missing or invalid, except
`/git/context`, which uses `invalid_request`.

## Editor

### `POST /editor/open`
Opens a workspace file in the user's editor: the OS default for the file type,
or the editor set in Settings (`editorCommand`). From this computer only.

**Body:** `{ "workspace": "/registered/workspace", "path": "src/auth.js", "line": 42 }` (`line` optional)
**Response:** `{ "opened": true, "file": "/abs/path/src/auth.js", "line": 42, "editor": "...", "atLine": true }`

The workspace must be registered, and the file must be a real file inside it
(symlinks that lead outside are refused): `404` (`file_missing`), `403`
(`file_outside_workspace`), `400` (`not_a_file`) or `400` (`invalid_line`).

### `GET /editor/preview`
A read-only window of up to 40 lines of a workspace file, starting at `line`.
Same containment as `/editor/open`; text files of at most 1 MB only (`413` if
larger, `415` for binary files).

**Query Params:** `workspace`, `path`, `line` (default 1)
**Response:** `{ "file": "...", "startLine": 1, "totalLines": 120, "lines": ["..."] }`

### `GET /editor/options`
What the Settings editor picker offers. From this computer only.

**Response:** `{ "editorCommand": "", "systemDefault": "Visual Studio Code", "detected": [...], "placeholders": ["{file}", "{line}", "{column}"] }`

## Plugins API

Plugin management covers listing, uploading, deleting, opening, enabling, and
disabling plugins. Plugin uploads are off by default; turn them on with the
`allowPluginUploads` setting or `YODAMAN_ALLOW_PLUGIN_UPLOADS=true` (trusted
local sessions only). Default plugins (`graphify`, `Grand-Inquisitor`,
`CodeTrooper`, `Droid-Sweep`, `lightsaber`) cannot be deleted or disabled. The
other bundled plugin, `holocron-vr`, can be disabled but not deleted.

Bundled plugins are in the install's `plugins/` folder. Plugins you add, by upload,
with `yodaman create-plugin` or by hand, go in `plugins/` in the YodaMan data
folder, so upgrades keep them. They load after the bundled ones, and one that uses
the name of a plugin already loaded is not loaded.

### `GET /plugins`
Lists loaded plugins with name, description, parameters, and permissions.
`isDefault` is `true` for the default plugins, which cannot be deleted or
disabled. `bundled` is `true` for every plugin that ships with YodaMan, none of
which can be deleted. `restricted` is `false` for a plugin with the `unrestricted`
permission.

**Response:**
```json
[
  {
    "name": "Grand-Inquisitor",
    "description": "...",
    "parameters": { "...": "..." },
    "permissions": ["read"],
    "restricted": true,
    "isDefault": true,
    "bundled": true
  }
]
```

### `GET /plugins/disabled`
Names of the plugins that are switched off, as a JSON array of strings, for example
`["holocron-vr"]`. `GET /plugins` leaves these out.

### `POST /plugins`
Uploads a plugin file (`.js` or `.zip`) into `plugins/` in the YodaMan data
folder. A zip is extracted and its `main.js`
(or first `.js` file) installed as `<archive name>.js`; `permissions` from a
`plugin.json` inside the archive are added to the plugin. An uploaded plugin
must declare its permissions, and may not replace an installed plugin: a file
name already in either plugins folder, or a plugin name already loaded or disabled, gets
`409` (`plugin_exists`); delete the old one first. A file name that is not
letters, digits, `-` and `_` ending in `.js` or `.zip`, or a plugin that fails
validation, gets `400` (`invalid_plugin`), and the plugin is removed again.
Returns `403` (`plugin_uploads_disabled`) unless uploads are on, and `400`
(`no_file`) without a file.

**Body:** multipart/form-data with field `plugin` (the file).

**Response:**
```json
{
  "message": "Plugin uploaded and loaded",
  "name": "my-plugin.js"
}
```

### `DELETE /plugins/:name`
Removes a plugin from disk, whether it is enabled or disabled; a disabled
plugin also leaves the disabled list. Only plugins you added can be deleted: any
bundled plugin returns `403` (`mandatory_plugin`); unknown plugins `404` (`plugin_not_found`).

**Response:** `{ "message": "Plugin deleted" }`

### `GET /plugins/:name/status`
Returns whether a plugin is loaded, enabled, or disabled. An unknown name answers
`200` with `"loaded": false`.

**Response:**
```json
{
  "name": "Grand-Inquisitor",
  "loaded": true,
  "enabled": true,
  "disabled": false
}
```

### `POST /plugins/:name/open`
Runs the plugin's `open` action, which launches its viewer. Returns `404` if the
plugin is missing or disabled, `501` (`plugin_open_not_implemented`) if it
finished without reporting `opened: true`, and `500` (`plugin_open_failed`) if it
threw.

**Body:** `{ "project": "/path/to/workspace", "diagnostics": {...} }` (optional; `diagnostics` is only logged)

**Response:**
```json
{
  "ok": true,
  "name": "Grand-Inquisitor",
  "project": "/path/to/workspace",
  "result": { "opened": true, "url": "http://..." }
}
```

### `POST /plugins/:name/enable`
Re-enables a disabled plugin. Unknown plugins return `404` (`plugin_not_found`).

**Response:** `{ "message": "Plugin Grand-Inquisitor enabled", "name": "Grand-Inquisitor", "enabled": true }`

### `POST /plugins/:name/disable`
Disables a plugin without removing its file. Default plugins return `403`
(`mandatory_plugin`), unknown ones `404` (`plugin_not_found`).
The disabled list is kept in `plugins.json` in the YodaMan data folder, so it
survives upgrades.

**Response:** `{ "message": "Plugin my-plugin disabled", "name": "my-plugin", "disabled": true }`

## Graphify

Graphify builds the knowledge graph. The runtime **starts without it**: a missing
tool disables its features rather than stopping the process. Endpoints that run
Graphify then return an error. Every Graphify endpoint requires a registered
workspace path.

`query`, `explain`, `path`, `affected` and `tree` build a graph first when the
workspace has none; a stale graph is used as it is. A Graphify run stopped by its
time limit (`YODAMAN_GRAPHIFY_TIMEOUT_MS`) returns `500` (`graphify_timeout`). A
missing text parameter returns `400` with the route's own code, such as
`graphify_query_failed`.

### `GET /graphify/status`
Graph availability, artifact health, and the last build summary. `stale`
is `true` when there is no graph, or when a source file is newer than it.
`available` is `true` only when the Graphify program can actually start.
Large graphs can report `build.state: "partial"` when `graph.json` and the
report exist but HTML artifacts were skipped.

**Query Params:** `path`

### `POST /graphify/build`
Queues a graph build and returns at once with `202`. A build already running for
the workspace is returned instead of starting another.

**Body:** `{ "path": "/absolute/path/to/project" }`
**Response:** `{ "message": "Graphify build queued", "path": "...", "jobId": "...", "job": {...}, "build": {...} }`

### `GET /graphify/build/status`
The build job (`queued`, `running`, `succeeded`, `partial` or `failed`), the
last build summary, and the `GET /graphify/status` report as `graph`. Without
`jobId`, the latest job for the workspace (`null` if none); an unknown `jobId` gets
`404` (`graphify_build_job_missing`). The newest 50 jobs are kept in memory, so none
survive a restart.

**Query Params:** `path`, `jobId` (optional)
**Response:** `{ "path": "...", "job": {...}, "build": {...}, "graph": {...} }`

### `GET /graphify/artifact`
Serves a generated Graphify HTML artifact for a registered workspace, from its
`graphify-out/` directory only.

- `path`: absolute registered workspace path.
- `type`: `mindmap`, for `graph.html`.

### `GET /graphify/report`
The Graphify markdown report for a registered workspace, up to 120,000 characters
(`404` `graphify_report_missing` if none).

**Query Params:** `path`
**Response:** `{ "path": "...", "report": "# Graph report ...", "reportPath": "/path/to/project/graphify-out/graph_report.md" }`

### `POST /graphify/query`
Runs a natural-language graph traversal query.

**Body:** `{ "path": "/absolute/path/to/project", "query": "How does auth connect to sessions?" }`
**Response:** `{ "path": "...", "insights": "...", "graphPath": "..." }`

### `POST /graphify/explain`
Explains a node and its neighbouring graph context. A `node` starting with `-`
gets `400` (`graphify_invalid_argument`), as do `source` and `target` in
`/graphify/path`. A query's leading dashes are dropped.

**Body:** `{ "path": "/absolute/path/to/project", "node": "AuthService" }`
**Response:** `{ "path": "...", "node": "AuthService", "explanation": "...", "graphPath": "..." }`

### `POST /graphify/path`
Finds a graph path between two entities.

**Body:** `{ "path": "/absolute/path/to/project", "source": "LoginForm", "target": "SessionStore" }`
**Response:** `{ "path": "...", "source": "...", "target": "...", "graphPath": "...", "result": ... }`

### `POST /graphify/affected`
Impact analysis for a node, walking its graph edges in reverse.

**Body:** `{ "path": "/absolute/path/to/project", "node": "AuthService", "depth": 2, "relations": [] }` (`depth` defaults to 2; a whole number from 1 to 6, else `400` `graphify_invalid_argument`. `node` and relations must not start with `-`)
**Response:** `{ "path": "...", "node": "...", "depth": 2, "relations": [], "graphPath": "...", "impact": ... }`

### `GET /graphify/map`
A compact graph summary for architecture map views. It only reads, so a workspace
with no graph gets `500` (`graphify_map_failed`).

**Query Params:** `path`, `limit` (nodes; default: 80, max 10000), `rank` (`order`, the default, or `degree`, most connected first)
**Response:** `{ "graphPath": "...", "totalNodes": 1500, "totalLinks": 3200, "missingFileNodes": 0, "communities": {...}, "nodes": [...], "links": [...] }`

### `POST /graphify/tree`
Generates Graphify's collapsible tree artifact (`graphify-out/GRAPH_TREE.html`).

**Body:** `{ "path": "/absolute/path/to/project" }`
**Response:** `{ "output": "/absolute/path/to/project/graphify-out/GRAPH_TREE.html", "message": "..." }`

## Stardust API

Stardust is YodaMan's OpenSpec workspace. It runs the OpenSpec CLI for
validate, archive, list, init and diagnose, and compares intended architecture
(OpenSpec specs) with actual structure (the Graphify graph). Every Stardust
endpoint takes `projectRoot` (in the query, or in the body for `POST` and
`PUT`); when it is omitted, the runtime's working directory is used. Any other
folder must be a registered workspace (`404` `workspace_not_registered`).

### `GET /stardust/drift`
Diffs OpenSpec specs against the knowledge graph: spec references to files that
no longer exist, and load-bearing modules no spec describes.

**Query Params:** `projectRoot`, `minDependents` (default: 2)

**Response:**
```json
{
  "available": true,
  "covered": true,
  "openSpecInitialized": true,
  "specCount": 4,
  "graphFileCount": 200,
  "documentedFiles": 31,
  "staleReferences": [{ "spec": "auth", "reference": "src/old-auth.js" }],
  "staleCount": 1,
  "undocumented": [{ "file": "src/new-auth.js", "dependents": 6 }],
  "undocumentedCount": 1,
  "inSync": false,
  "summary": "..."
}
```

`undocumented` lists at most 20 files, most depended-on first. Without a graph
the response is `{ "available": false, "reason": "...", "summary": "..." }`. `covered` is `false`
when the workspace has no specs, and `inSync` is never `true` without specs.

### `GET /stardust/context`
Graph-grounded context for writing a change proposal: for each file the change
touches, its blast radius, covering tests, risk (`low`, `moderate` or `high`) and
up to five top dependents, plus the
workspace's ten most central files. Requires a built graph; otherwise
`{ "available": false, "reason": "...", "hint": "..." }`.

**Query Params:** `projectRoot`, `files` (comma-separated, max 25)

**Response:**
```json
{
  "available": true,
  "projectRoot": "/path/to/project",
  "graph": { "files": 200, "nodes": 1500, "links": 3200 },
  "architecturalHubs": ["src/app.js", "src/auth.js"],
  "targets": [
    {
      "file": "src/auth.js",
      "inGraph": true,
      "impactedCount": 12,
      "coveringTests": ["test/auth.test.js"],
      "risk": "moderate",
      "dependents": ["src/login.js", "src/session.js"],
      "summary": "..."
    }
  ]
}
```

### `GET /stardust/diagnose`
Checks the OpenSpec setup for the workspace.

**Query Params:** `projectRoot`
**Response:** `{ "installed": true, "version": "...", "projectRootFound": true, "projectMdPath": "...", "binary": "...", "errors": [], "_debug": {...} }`

### `POST /stardust/run`
Runs one Stardust action. Supported actions: `diagnose`, `validate` (needs
`changeId`), `archive` (needs `changeId`), `list` (optional `specs: true`),
`init` (needs `projectRoot`; optional `tools`, default `"all"`), `install`
(`npm install -g @fission-ai/openspec`, with Repair's gate: `403` unless
`allowSelfHealInstall` is on and the request comes from this computer), and
`propose` (needs `changeId`). An OpenSpec command is stopped after 60 seconds. A
command that fails still answers `200`, with `success: false`.

`propose` does not call the OpenSpec CLI. It creates
`openspec/changes/<changeId>/` with template `proposal.md` (holding
`description` when given), `design.md` and `tasks.md`. Existing files are not
overwritten, and the response says what was created and what already existed.
`changeId` may not contain path separators or `..` (`400`
`invalid_change_name`). A `validate` run stores its result for the change
board, as `PUT /stardust/validation/:name` does.

**Body:**
```json
{
  "action": "validate",
  "changeId": "add-login",
  "projectRoot": "/path/to/project"
}
```

**Response:**
```json
{
  "success": true,
  "stdout": "...",
  "stderr": "",
  "exitCode": 0
}
```

For `diagnose` the response carries only `diagnostics`, the
`GET /stardust/diagnose` result. `install` has no `exitCode`.

### `GET /stardust/board`
A change-board snapshot: the REST fallback for the `/api/stardust/live`
WebSocket, and what the UI shows before the socket connects.

**Query Params:** `projectRoot`

**Response:**
```json
{
  "changes": [
    {
      "name": "add-auth-middleware",
      "status": "proposed",
      "taskCompleted": 2,
      "taskTotal": 5,
      "validation": "ok",
      "mtimeMs": 1722672000000
    }
  ],
  "ready": true,
  "graphStatus": "current"
}
```

Changes are newest first. `status` is `applied` once every task in
`tasks.md` is checked, `validated` once the last validation passed, and
`proposed` otherwise. Archived changes (under `changes/archive/`) are not
listed. `validation` is the last result stored for that change in that
workspace (`ok`, `warn` or `error`), or `unknown`. `graphStatus` is `current`,
`stale` or `unavailable`.

### `GET /stardust/deltas/:name`
The spec deltas of a change, from the `## ADDED/MODIFIED/REMOVED/RENAMED
Requirements` sections of its files under `openspec/changes/<name>/specs/`.
A name that is not a single folder under `changes/` (it contains `/` or starts
with `.`) returns an empty `deltas` list.

**Query Params:** `projectRoot`

**Response:**
```json
{
  "change": "add-auth-middleware",
  "deltas": [
    {
      "op": "ADDED",
      "requirement": "Login endpoint",
      "body": "The system shall provide a POST /login endpoint.",
      "specId": "auth"
    }
  ]
}
```

### `PUT /stardust/validation/:name`
Stores the last validation result for a change so the change board can show it.
Results are kept per workspace, in memory until the runtime restarts. Any other
`status` gets `400` (`invalid_validation_status`).

**Body:** `{ "status": "ok" | "warn" | "error", "projectRoot": "/path/to/project" }`
**Response:** `{ "ok": true, "change": "add-login", "validation": "ok" }`

### `WS /api/stardust/live`
WebSocket for live change-board updates. Sends a `snapshot` (the
`GET /stardust/board` shape) on connect and after every change under
`openspec/`, and an `activity` message for each file event. Connect with
`?projectRoot=<path>` to watch a specific workspace. The upgrade passes the
same gates as the REST routes: a cross-site page is refused, and a caller that
is not this computer needs a valid `X-YodaMan-Token` when `requirePairingToken`
is on. A refused upgrade gets HTTP 401. A `projectRoot` that is not a
registered workspace gets an `error` message with its `code`, then the socket
closes with code `1008`.

**Message types:**
- `{ "type": "snapshot", "data": { "changes": [...], "ready": true, "graphStatus": "current" } }`
- `{ "type": "activity", "data": { "event": "modified", "path": "changes/add-login/tasks.md", "detail": "...", "timestamp": 1722672000000 } }`
  (`event` is `created`, `modified`, `removed`, `directory created` or `directory removed`)
- `{ "type": "error", "message": "..." }` (with a `code` when the workspace is refused)

### `GET /stardust/compose`
Everything the three tools know about one file: which OpenSpec specs mention it,
its Graphify metrics (dependents, centrality, blast radius, test coverage,
risk), and its nearest semantic neighbours from the search pipeline. Each part
reports its own `available` and `reason`, so one missing tool empties only its
part.

**Query Params:** `projectRoot`, `file` (required; repo-relative or absolute), `depth` (default: 2, clamped to 1 to 4), `limit` (dependents and test files listed; default: 5, max 200)

**Response (abridged):**
```json
{
  "file": "backend/interfaces/RestController.js",
  "projectRoot": "/path/to/project",
  "depth": 2,
  "available": true,
  "openspec": { "available": true, "mentionedIn": [...], "specCount": 3, "reason": null },
  "graphify": { "available": true, "inGraph": true, "dependents": 12, "centrality": 45, "blastRadius": 15, "nearestDependents": [...], "coveredByTests": true, "testCount": 2, "testFiles": [...], "risk": "moderate", "stale": false, "reason": null },
  "contextExpert": {
    "available": true,
    "graphRanked": true,
    "neighbours": [
      { "file": "backend/services/searchRouter.js", "score": 0.92, "signal": {...} }
    ],
    "reason": null
  }
}
```

### `GET /stardust/spec`
The current text of a published spec, for the SpecDiff view's "current" column.
The spec ID is confined to `openspec/specs/`.

**Query Params:** `projectRoot`, `spec` (spec ID, e.g. `auth` or `auth/session`)

The spec is read from OpenSpec's own layout, `openspec/specs/<id>/spec.md`, or
from a flat `openspec/specs/<id>.md`.

**Response:** `{ "available": true, "id": "auth", "path": "openspec/specs/auth/spec.md", "text": "..." }`, or
`{ "available": false, "id": "auth", "reason": "..." }` when OpenSpec is not set up or the spec does not exist yet.

### `GET /stardust/change-impact/:name`
Resolves every file a change's spec deltas cite against the knowledge graph:
per file, its dependents, centrality, blast radius, risk and test coverage,
riskiest first. Cited files the graph does not know are listed first, as `stale`.
Without a graph, `available` is `false` with a `reason`, and there are no `totals`.

**Query Params:** `projectRoot`
**Response:** `{ "change", "available", "deltaCount", "citedCount", "files": [...], "totals": { "inGraph", "stale", "blastRadius", "untested", "highestRisk" } }`

## Health, Readiness & Repair

### `GET /health`
A health report for every runtime dependency, polled by the Electron
diagnostics page.

Checks are `node`, `runtime`, `graphify`, `ollama`, `ctx`, `openspec`, and
`config`; each has `ok` (`true`, `false`, or `null` while still being checked),
`version`, and `message`. The top-level `status` is `starting`, `ok`, or
`degraded`; `degraded` and `pending` name the checks that failed or are still
pending. `contextWindow` is the context window Ollama serves (`null` if it could
not be read).

**Response:**
```json
{
  "status": "ok",
  "contextWindow": { "...": "..." },
  "started": true,
  "uptimeSeconds": 3600,
  "checks": {
    "node": { "ok": true, "version": "v24.11.0", "message": "v24.11.0 on darwin arm64" },
    "runtime": { "ok": true, "version": null, "message": "PID 12345, listening on port 3090" },
    "graphify": { "ok": true, "version": "...", "message": "..." },
    "ollama": { "ok": true, "version": "...", "message": "..." },
    "ctx": { "ok": true, "version": "1.3.4", "message": "..." },
    "openspec": { "ok": true, "version": "...", "message": "..." },
    "config": { "ok": true, "version": null, "message": "..." }
  },
  "degraded": [],
  "pending": [],
  "services": { "ollama": { "running": true } },
  "projects": { "total": 3, "indexed": 3, "synced": true },
  "readiness": { "overall": "ready", "trustworthy": true, "workspaces": [...] },
  "memory": { "rss": 123456789, "heapTotal": 98765432, "heapUsed": 54321098, "external": 1234567, "arrayBuffers": 12345 },
  "platform": { "hostname": "machine", "release": "25.0.0", "arch": "arm64" },
  "tasks": { "total": 3, "pendingApprovals": 1 },
  "plugins": [{ "name": "graphify", "permissions": [...], "restricted": true }]
}
```

### `GET /readiness`
One trust verdict per workspace, combining the Context Expert index state and
the Graphify graph state, so a client never has to reconcile them. Each layer is
`missing`, `unindexed`, `building`, `stale` or `ready`, and the workspace takes
the weakest.

**Query Params:** `projectId` (optional: a registered workspace's absolute
path or folder name; any other folder gets `404` `workspace_not_registered`)

Without `projectId`, every watched workspace:
```json
{ "overall": "ready", "trustworthy": true, "workspaces": [ { "path": "...", "state": "ready", "trustworthy": true, "layers": {...}, "action": null, "coverage": null } ] }
```

With `projectId`, that workspace alone, including `coverage` (spec count,
undocumented and stale counts, the top three undocumented hubs, and a `headline`)
once it is ready. `action` is then that headline:
```json
{
  "path": "/path/to/project",
  "state": "stale",
  "trustworthy": false,
  "layers": {
    "graph": { "state": "stale", "detail": "source has changed since the last graph build" },
    "index": { "state": "ready", "detail": "no pending index work" }
  },
  "action": "Run Sync Repository to refresh the graph before relying on answers.",
  "coverage": null
}
```

### `GET /setup/plan`
What is missing and what Repair would install. Nothing runs.

**Response:** `{ "satisfied": ["ollama"], "automatic": [{ "name": "ctx", "command": "npm install -g yodaman-ctx ..." }], "manual": [...], "ok": false }`

### `POST /setup/repair`
Installs what is missing, as `yodaman setup` does: only the user-space packages
(Context Expert, Graphify, OpenSpec), by fixed commands, without a shell or
sudo, then checks again. Returns `403` (`self_heal_install_disabled`) unless
`allowSelfHealInstall` is on in Settings, `403` (`repair_local_only`) from
another machine, and `409` (`repair_running`) while a repair is running.

**Response:** `{ "installed": [...], "manual": [...], "failed": [...], "stillMissing": [...] }`

### `GET /diagnostics/run`
Runs the dependency doctor now.

**Response:** `{ "ok": true, "report": {...}, "text": "..." }`

## System

### `GET /status`
Context Expert status: CLI version, database stats, embedding provider, and
model configuration.

**Response:**
```json
{
  "version": "1.3.4",
  "nodeVersion": "v24.11.0",
  "platform": "darwin",
  "database": { "sizeFormatted": "12.3 MB", "path": "/path/to/ctx/db" },
  "totalChunks": 15000,
  "projects": 3,
  "embedding": { "provider": "ollama", "model": "nomic-embed-text" },
  "llm": { "model": "llama3", "provider": "ollama" },
  "ok": true
}
```

When Context Expert is unavailable the response degrades instead of failing:
```json
{
  "version": "ctx-unavailable",
  "nodeVersion": "v24.11.0",
  "platform": "darwin",
  "database": { "sizeFormatted": "—", "path": "—" },
  "totalChunks": 0,
  "projects": 0,
  "embedding": { "provider": "—", "model": "—" },
  "llm": { "model": "Not Available", "provider": "none" },
  "ok": false,
  "error": "spawn ctx ENOENT",
  "hint": "Context Expert is not working. Use Repair on the Dashboard, or run: npm install -g yodaman-ctx --allow-scripts=better-sqlite3,protobufjs,sharp,tree-sitter,tree-sitter-javascript,tree-sitter-python,tree-sitter-typescript,tree-sitter-go,tree-sitter-rust,tree-sitter-java,tree-sitter-c-sharp,tree-sitter-c,tree-sitter-cpp,tree-sitter-php,tree-sitter-ruby,tree-sitter-powershell,onnxruntime-node"
}
```

### `GET /policy`
The agent's safety policy: allowed workspace roots, allowed executables, blocked
command patterns, the audit log setting, and each plugin's permissions.

**Response:** `{ "allowedRoots": [...], "allowedExecutables": [...], "blockedCommandPatterns": [...], "auditLog": { "enabled": true, "maxEntries": 500 }, "plugins": [...] }`

### `GET /audit`
Recent tool audit log entries, newest first.

**Query Params:** `limit` (default: 100)
**Response:** `[{ "id", "timestamp", "type": "tool_call", "tool", "status", "durationMs", "parameters", "resultSummary" }]`
(`status` is `success` or `error`; an error entry has `error` instead of `resultSummary`)

The audit log is stored in `yodaman.db` in the YodaMan data folder
(`audit-log.json` and `audit-log.jsonl` in the same folder are used only if the
database cannot be opened).

### `DELETE /audit`
Clears the audit log. Only this computer may clear it
(`403 audit_local_only` otherwise), so a paired device cannot erase the record
of what it did.

**Response:** `{ "message": "Audit logs cleared" }`

### `GET /desktop/diagnostics`
Runtime diagnostics for the desktop app: process info and memory, host, task
counts, where the data files are kept, plugins, and dependency health.

**Response:** `{ "runtime": {...}, "host": {...}, "tasks": {...}, "data": { "dataDir": "...", "config": {...}, "database": {...} }, "plugins": [...], "dependencies": { "ollama", "ctx", "graphify", "openspec" } }`

### `GET /logs`
Recent structured runtime logs, newest first, plus index queue state:
`{ "logs": [...], "queue": { "isProcessing": false, "queue": [], "active": null } }`.
The runtime keeps the last 500 entries in memory for this.

Optional query filters:

- `limit`: Maximum entries to return (default 200).
- `level`: `error`, `warn`, or `info`.
- `severity`: `critical`, `high`, `medium`, or `low`.
- `query`: Case-insensitive search across message, metadata, and stack traces.
- `userAction`: Source workflow such as `code_search`, `agent_tool_call`, `chat_ask`, or `startup`.
- `message`: Exact log message key.
- `since` / `until`: ISO timestamps for time-window filtering.

### `DELETE /logs`
Deletes `runtime.log` and its rotated copies, and empties the in-memory list
that `GET /logs` returns. Only this computer may clear the logs
(`403 logs_local_only` otherwise), so a paired device cannot erase the record
of what it did. The first entry afterwards is `logs_cleared`.

**Response:** `{ "message": "Logs cleared" }`, or `500 logs_clear_failed` if a
file could not be deleted (the logs are then left as they were).

### `POST /logs/client-error`
Records a frontend failure in the same log stream, for UI errors that would
otherwise only reach the browser console.

Body fields:

- `message` (required): Error message.
- `stack`: Client stack trace.
- `userAction`: Workflow such as `code_search`, `chat_ask`, or `agent_task` (default `client`).
- `component`: UI component or client surface.
- `severity`: `critical`, `high`, `medium`, or `low` (default `medium`).
- `context`: Small object with query, project, mode, or other reproduction context.

**Response:** `{ "ok": true }`

### `GET /check`
Checks a workspace path with Context Expert (`ctx check`). A path Context
Expert does not manage is reported `healthy` with `ctxManaged: false` if it
exists, and `404` (`path_missing`) if it does not. If Context Expert fails, an
existing path is reported `healthy` with the failure in `note`.

**Query Params:** `path` (required)

### `POST /reindex`
Queues a registered workspace for re-indexing and a graph update (`404` if the
workspace is not registered).

**Body:** `{ "path": "/path/to/workspace" }`
**Response:** `{ "message": "Indexing and Graphify graph update queued" }`

## Settings & Configuration

### `GET /settings`
Returns all runtime settings. The defaults:

```json
{
  "allowPluginUploads": false,
  "allowUnrestrictedPlugins": false,
  "allowAgentCommands": false,
  "requirePairingToken": true,
  "allowSelfHealInstall": false,
  "allowedCommands": [],
  "editorCommand": ""
}
```

### `PUT /settings`
Updates one or more settings, from this computer only (`403
settings_local_only` otherwise). Accepted keys: `allowPluginUploads`,
`allowUnrestrictedPlugins`, `allowAgentCommands`, `requirePairingToken`,
`allowSelfHealInstall` (coerced to boolean), `allowedCommands` (bare executable
names only), and `editorCommand` (`"system"` or `""` means the OS default). An
invalid value, or a body with none of these keys, gets `400` (`invalid_settings`).
If `config.json` cannot be written, it answers `500` (`settings_save_failed`)
and the change is not applied.

**Body:** `{ "allowPluginUploads": true, "requirePairingToken": true }`

**Response:** (same shape as `GET /settings`, with the new values)

### `GET /ctx/config`
Lists Context Expert's configuration (`ctx config list`). If it fails, the answer
is `200 { "ok": false, "error": "..." }`.

**Response:**
```json
{
  "ok": true,
  "config": { "...": "..." }
}
```

### `POST /ctx/config`
Sets one Context Expert configuration key (`ctx config set`). From this
computer only.

**Body:** `{ "key": "default_model", "value": "llama3" }`

**Response:**
```json
{
  "ok": true,
  "key": "default_model",
  "value": "llama3"
}
```

A failed `ctx` command answers `200 { "ok": false, "error": "..." }`. A missing
`key` or `value` gets `400` (`invalid_request`).

### `GET /ollama/context`
The context window Ollama is configured to serve. `configured` is `null` when
nothing is set; YodaMan then asks for 8192. `managed` is `true` when Homebrew runs
Ollama; otherwise `manager` is `"unknown"` and `plistPath` is `null`.

**Response:** `{ "managed": true, "manager": "brew", "plistPath": "...", "configured": 8192, "recommended": 32768, "allowed": [8192, 16384, 32768, 65536, 131072] }`

### `POST /ollama/context`
Sets Ollama's context window and restarts Ollama. From this computer only, and
only when Ollama is managed by Homebrew (otherwise `409`, with the environment
variable to set yourself). The value must be one of `allowed` (`400` otherwise);
the service file is backed up first, and put back if the restart fails (`500`).
These failures have the code `ollama_context_set_failed`.

**Body:** `{ "tokens": 32768 }`
**Response:** `{ "ok": true, "applied": 32768, "restarted": true, "backupPath": "..." }`

### `GET /mcp/clients`
Agents that have read this runtime through MCP, most recent first. Reports when
each was last seen, not whether it is connected. Kept in memory, at most 20.

**Response:** `{ "clients": [{ "label": "...", "calls": 12, "firstSeen": "...", "lastSeen": "..." }] }`

## Pairing

Pairing tokens let another device (the mobile app) call the runtime. Tokens are
kept in memory, last 24 hours, and are lost when the runtime restarts. Pairing
routes answer only requests from this computer (`403 pairing_local_only`
otherwise), so a device on the network cannot mint its own token.

### `POST /pairing`
Creates a pairing token and link.

**Body:** `{ "runtimeUrl": "http://192.168.1.20:3090" }` (optional; defaults to the request's host). A loopback URL (`localhost`, `127.0.0.1`) is replaced by this machine's LAN address on the same port, since on a phone it would mean the phone.
**Response:** `201 { "runtimeUrl": "...", "token": "...", "expiresAt": "...", "link": "yodaman://pair?url=...&token=...", "deepLink": "..." }`

### `GET /pairing`
Lists active tokens' `createdAt` and `expiresAt` (not the tokens themselves).

### `POST /pairing/revoke`
Revokes a pairing token.

**Body:** `{ "token": "..." }`
**Response:** `{ "revoked": true }` (`false` if no such token)

## File Upload

Routes under `/api/upload` store files for agent tasks. Allowed extensions:
`.dart`, `.js`, `.ts`, `.json`, `.yaml`, `.md`, `.log`, `.txt`. Maximum file
size: 5 MB (`413` if larger). Unattached temp files expire after 60 minutes.

### `POST /upload/temp`
Uploads one file to temporary storage. Returns a `fileId` for attaching it to an
agent task.

**Body:** multipart/form-data with field `file`.

**Response (`201`):**
```json
{
  "fileId": "abc123-uuid",
  "filename": "auth.js",
  "size": 2048,
  "type": "application/javascript",
  "taskId": null
}
```

### `POST /upload/attach`
Moves a temporary file into a task's storage.

**Body:** `{ "taskId": "agent-task-123", "fileId": "abc123-uuid" }`

**Response:**
```json
{
  "fileId": "abc123-uuid",
  "filename": "auth.js",
  "size": 2048,
  "type": "application/javascript",
  "taskId": "agent-task-123"
}
```

### `DELETE /upload/temp/:fileId`
Deletes a temporary file.

**Response:** `{ "deleted": true }` (`false` if there is no such file)

### `GET /upload/task/:taskId/files`
Lists the files attached to a task.

**Response:**
```json
{
  "files": [
    {
      "fileId": "abc123-uuid",
      "filename": "auth.js",
      "size": 2048,
      "type": "application/javascript",
      "taskId": "agent-task-123"
    }
  ]
}
```

Uploaded files can also be attached when starting a task, through the `fileIds`
array of `POST /agent/task`.

## Error codes

Every `code` the API can send, with its HTTP status. `error` beside it says what
happened in words. `tests/infrastructure/DocumentationAccuracy.test.js` fails
when a code is missing here.

| Code | Status |
| --- | --- |
| `action_required` | 400 |
| `ask_failed` | 500 |
| `audit_clear_failed` | 500 |
| `audit_local_only` | 403 |
| `change_id_required` | 400 |
| `check_failed` | 500 |
| `config_unreadable` | 500 |
| `cross_site_blocked` | 403 |
| `diagnostics_run_failed` | 500 |
| `editor_launch_failed` | 500 |
| `editor_local_only` | 403 |
| `file_missing` | 404 |
| `file_outside_workspace` | 403 |
| `file_required` | 400 |
| `file_too_large` | 413 |
| `git_branch_failed` | 400 or 500 |
| `git_commit_failed` | 400 or 500 |
| `git_heatmap_failed` | 400 or 500 |
| `git_history_failed` | 400 or 500 |
| `git_pull_failed` | 500 |
| `git_push_failed` | 500 |
| `git_timeline_failed` | 400 or 500 |
| `graphify_affected_failed` | 400 or 500 |
| `graphify_artifact_failed` | 400 or 500 |
| `graphify_artifact_missing` | 404 |
| `graphify_build_failed` | 400 or 500 |
| `graphify_build_job_missing` | 404 |
| `graphify_build_status_failed` | 400 or 500 |
| `graphify_explain_failed` | 400 or 500 |
| `graphify_invalid_argument` | 400 |
| `graphify_map_failed` | 400 or 500 |
| `graphify_path_failed` | 400 or 500 |
| `graphify_query_failed` | 400 or 500 |
| `graphify_report_failed` | 400 or 500 |
| `graphify_report_missing` | 404 |
| `graphify_timeout` | 500 |
| `graphify_tree_failed` | 400 or 500 |
| `http_unhandled_error` | 500 |
| `invalid_change_name` | 400 |
| `invalid_graphify_artifact` | 400 |
| `invalid_line` | 400 |
| `invalid_path` | 400 |
| `invalid_plugin` | 400 |
| `invalid_project_id` | 400 |
| `invalid_project_root` | 400 |
| `invalid_question` | 400 |
| `invalid_request` | 400 |
| `invalid_settings` | 400 |
| `invalid_task_id` | 400 |
| `invalid_token` | 400 |
| `invalid_validation_status` | 400 |
| `logs_clear_failed` | 500 |
| `logs_local_only` | 403 |
| `mandatory_plugin` | 403 |
| `mcp_clients_failed` | 500 |
| `no_file` | 400 |
| `not_a_file` | 400 |
| `not_found` | 404 |
| `ollama_context_read_failed` | 500 |
| `ollama_context_set_failed` | 400, 409 or 500 |
| `pairing_local_only` | 403 |
| `pairing_token_required` | 401 |
| `path_missing` | 404 |
| `plugin_exists` | 409 |
| `plugin_not_found` | 404 |
| `plugin_open_failed` | 500 |
| `plugin_open_not_implemented` | 501 |
| `plugin_uploads_disabled` | 403 |
| `preview_binary` | 415 |
| `preview_too_large` | 413 |
| `project_exists` | 409 |
| `project_not_found` | 404 |
| `project_root_required` | 400 |
| `query_required` | 400 |
| `readiness_failed` | 500 |
| `repair_local_only` | 403 |
| `repair_running` | 409 |
| `search_failed` | 500 |
| `self_heal_install_disabled` | 403 |
| `settings_local_only` | 403 |
| `settings_save_failed` | 500 |
| `setup_plan_failed` | 500 |
| `setup_repair_failed` | 500 |
| `spec_drift_failed` | 500 |
| `spec_outside_specs` | 400 |
| `spec_required` | 400 |
| `stardust_board_failed` | 500 |
| `stardust_change_impact_failed` | 500 |
| `stardust_compose_failed` | 500 |
| `stardust_context_failed` | 500 |
| `stardust_deltas_failed` | 500 |
| `stardust_diagnose_failed` | 500 |
| `stardust_run_failed` | 500 |
| `stardust_spec_read_failed` | 500 |
| `stardust_validation_failed` | 500 |
| `temp_file_not_found` | 404 |
| `unknown_action` | 400 |
| `unsupported_file_type` | 400 |
| `upload_failed` | 400 |
| `workspace_generated` | 400 |
| `workspace_missing` | 404 |
| `workspace_not_directory` | 400 |
| `workspace_not_registered` | 404 |
