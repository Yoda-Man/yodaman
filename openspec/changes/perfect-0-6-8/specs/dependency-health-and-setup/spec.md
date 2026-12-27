## MODIFIED Requirements

### Requirement: GET /api/status and GET /api/check
`GET /api/status` SHALL report Context Expert from `ctx status --json` and SHALL answer 200 with `ok: false` instead of failing when ctx does not work. `GET /api/check?path=` SHALL report one folder's index health.

#### Scenario: ctx unavailable
- **WHEN** `ctx status` fails
- **THEN** the response has `version: "ctx-unavailable"`, `ok: false`, `error` and `hint: "Context Expert is not working. Use Repair on the Dashboard, or run: <ctx install command>"`

#### Scenario: Folder not indexed by ctx
- **WHEN** `path` is an existing folder that `ctx list` does not know
- **THEN** the response is `{ status: "healthy", name, path, ctxManaged: false }`
- **AND** a path that does not exist returns 404 `{ error: "Path not found", code: "path_missing", status: "missing" }`, and a missing `path` returns 400 with code `invalid_path`, and any other failure is 500 with code `check_failed`

#### Scenario: Indexed folder
- **WHEN** the path matches a ctx project
- **THEN** the response is the output of `ctx check <name> --json` plus `name` and `path`

### Requirement: GET /api/health
`GET /api/health` SHALL always answer 200 with `status`, `contextWindow`, `started`, `uptimeSeconds`, `checks`, `degraded`, `pending`, `services`, `projects`, `readiness`, `memory`, `platform`, `tasks` and `plugins`. `status` SHALL be `starting` before startup ends, `degraded` when any check has `ok: false`, and `ok` otherwise.

#### Scenario: Checks reported
- **WHEN** the health report is built
- **THEN** `checks` holds `node`, `runtime`, `graphify`, `ollama`, `ctx`, `openspec` and `config`, each with a `version` field (null when unknown)
- **AND** `runtime.message` is `PID <pid>, listening on port <port>` using the port the app serves

#### Scenario: Pending during startup
- **WHEN** startup has not finished and a check is still `not checked`
- **THEN** that check reports `ok: null` and its name is in `pending`, not `degraded`

#### Scenario: Context window advisory
- **WHEN** the Ollama context probe throws
- **THEN** `contextWindow` is `null` and the rest of the report is unchanged
- **AND** otherwise it is `{ declared, configured, effective, small, managed, advice }`, where `configured` comes from `OLLAMA_CONTEXT_LENGTH` in the Homebrew Ollama plist, else in the runtime's environment, `effective` is that or 8192 when unset (YodaMan names the window in every call), `declared` is null when Ollama cannot be reached, and `small` is true below 8192
- **AND** the probe is cached for 5 minutes per model and configured value, so a change made with `POST /api/ollama/context` is reported by the next `/api/health`

#### Scenario: Logging transitions only
- **WHEN** the page polls and the status and degraded list have not changed
- **THEN** nothing is logged; a change logs `health_report_degraded` (warn) or `health_report_changed` (info)
