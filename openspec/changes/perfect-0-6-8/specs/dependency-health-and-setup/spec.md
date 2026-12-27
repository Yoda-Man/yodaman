## MODIFIED Requirements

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
- **WHEN** the Ollama context probe fails
- **THEN** `contextWindow` is `null` and the rest of the report is unchanged
- **AND** otherwise it is `{ declared, configured, effective, small, advice }`, where `configured` comes from `OLLAMA_CONTEXT_LENGTH` in the Homebrew Ollama plist, else in the runtime's environment, `effective` is that or 8192 when unset (YodaMan names the window in every call), and `small` is true below 8192
- **AND** the probe is cached for 5 minutes per model and configured value, so a change made with `POST /api/ollama/context` is reported by the next `/api/health`

#### Scenario: Logging transitions only
- **WHEN** the page polls and the status and degraded list have not changed
- **THEN** nothing is logged; a change logs `health_report_degraded` (warn) or `health_report_changed` (info)
