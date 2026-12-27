## MODIFIED Requirements

### Requirement: List workspaces
`GET /api/projects` SHALL return a JSON array that merges the projects `ctx list --json` reports with registered paths ctx has not indexed. Removed paths and YodaMan's own temp workspaces MUST be left out of the ctx part. If ctx cannot be listed, the route SHALL still answer 200 from the config alone.

#### Scenario: Indexed workspace
- **WHEN** ctx lists a project at `/w/app` with `fileCount` 10 and `chunkCount` 40
- **THEN** the entry is `{ name: "app", indexName: <ctx name>, path: "/w/app", id, files: 10, chunks: 40, indexed: true }`
- **AND** `files` and `chunks` fall back to ctx's `files` and `chunks` fields, then 0

#### Scenario: Registered but not indexed
- **WHEN** `/w/new` is in `watchedDirectories` but not in ctx's list
- **THEN** the array also holds `{ name: "new", path: "/w/new", id: "/w/new", files: 0, chunks: 0, indexed: false }`

#### Scenario: Unreadable config
- **WHEN** `config.json` cannot be parsed at startup
- **THEN** `config_unreadable_at_startup` is logged, the config health check fails, and ctx projects are not merged or saved over it

#### Scenario: ctx unavailable
- **WHEN** `ctx list` fails
- **THEN** the route logs `projects_list_ctx_failed` and returns one `indexed: false` entry per watched directory

#### Scenario: Temp workspace filtered
- **WHEN** a path is in the OS temp folder, at any depth, and a folder in it has one of YodaMan's own temp names, such as `yodaman-test-` or `yodaman-approval-`
- **THEN** it is never listed, and loading the config removes it from `watchedDirectories` and saves the file

### Requirement: File watching
The system SHALL watch every registered workspace with chokidar (depth 3, initial scan events ignored) and queue a reindex after changes settle. Ignored directories MUST NOT be watched. Each workspace SHALL have at most one watcher.

#### Scenario: Debounced reindex
- **WHEN** files change in a watched workspace
- **THEN** each change resets a per-workspace timer, and when it fires the workspace is queued for indexing
- **AND** the delay is `YODAMAN_WATCH_DEBOUNCE_MS`, default 1500 ms

#### Scenario: Ignored change
- **WHEN** an installer, archive, database, log or editor swap file (`IGNORED_FILE` in `shared/ignoredPaths.js`) changes, or a file changes under `node_modules/`, `graphify-out/` or any other ignored directory inside the workspace
- **THEN** it raises no event, and the watch root itself is never ignored

#### Scenario: Shutdown
- **WHEN** the server shuts down
- **THEN** the active `ctx index` process is killed, running ctx processes get SIGTERM, and all watchers and timers are closed

### Requirement: Startup sync
At startup the server SHALL watch each directory in `config.json` whether or not ctx works, then read `ctx list --json`, add and watch every ctx project not removed or already watched whose folder exists and is not a temporary one, and save the config when it changed. A failure MUST be logged as `startup_sync_failed` and not stop the server. An unreadable `config.json` MUST NOT be overwritten.

#### Scenario: New ctx project found
- **WHEN** ctx lists `/w/other`, which is neither watched nor removed
- **THEN** it is added and saved, `config_synced_from_ctx` is logged, and it is not indexed again
- **AND** a Graphify graph is built if it has none, one project at a time

#### Scenario: Deleted or temporary ctx project
- **WHEN** ctx lists a folder that no longer exists, or one under the system temp folder
- **THEN** it is not added, watched or built

#### Scenario: Counts for health
- **WHEN** the sync finishes
- **THEN** the health state records `projects` (watched count) and `indexed` (watched paths ctx lists) and sets `syncComplete` to true

#### Scenario: ctx unavailable
- **WHEN** `ctx list` fails at startup
- **THEN** `startup_sync_failed` is logged and every registered workspace is still watched

## ADDED Requirements

### Requirement: An unreadable config is never overwritten
While `config.json` exists but cannot be parsed, adding, moving and removing a workspace SHALL answer 500 with `code` `config_unreadable` and leave the file as it is.

#### Scenario: Add a workspace
- **WHEN** `config.json` holds a syntax error and a client posts to `/api/projects`
- **THEN** the answer is 500 `config_unreadable`, and the file is byte for byte the same
