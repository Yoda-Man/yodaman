## MODIFIED Requirements

### Requirement: Ollama context window
`GET /api/ollama/context` SHALL report how Ollama is managed. `POST /api/ollama/context` MUST only be accepted from this computer, SHALL accept only `tokens` of 8192, 16384, 32768, 65536 or 131072, and SHALL only change the Homebrew plist `~/Library/LaunchAgents/homebrew.mxcl.ollama.plist`.

#### Scenario: Inspect
- **WHEN** `GET /api/ollama/context` is called
- **THEN** it returns `{ managed, manager, plistPath, configured, recommended: 32768, allowed }`, with `manager` `brew` or `unknown`
- **AND** `configured` comes from the plist, else from the runtime's `OLLAMA_CONTEXT_LENGTH`

#### Scenario: Value not allowed
- **WHEN** `tokens` is 4096
- **THEN** the answer is 400 code `ollama_context_set_failed`, `Context length must be one of: 8192, 16384, 32768, 65536, 131072`

#### Scenario: Not managed by Homebrew
- **WHEN** the plist does not exist
- **THEN** the answer is 409 with a message telling the user to start YodaMan with `OLLAMA_CONTEXT_LENGTH=<tokens>`

#### Scenario: Dashboard offers the fix only when it can apply it
- **WHEN** `/api/health` reports a small `contextWindow`
- **THEN** the Dashboard shows **Set 32,768 & restart Ollama** only when `contextWindow.managed` is true
- **AND** otherwise it says to set `OLLAMA_CONTEXT_LENGTH=32768` where Ollama runs, then restart it

#### Scenario: Apply and roll back
- **WHEN** a valid value is applied
- **THEN** the plist is backed up to `<plist>.yodaman-backup`, updated, checked with `plutil -lint`, and Ollama restarted with `brew services restart ollama`, answering `{ ok: true, applied, restarted: true, backupPath }`
- **AND** if the check or restart fails the original plist is written back and the answer is 500 `Could not apply the change, so it was rolled back: <reason>`
