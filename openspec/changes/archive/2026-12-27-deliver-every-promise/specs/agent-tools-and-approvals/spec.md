## MODIFIED Requirements

### Requirement: Tool dispatch
`callTool(name, parameters)` SHALL run a loaded plugin of that name first, after checking its permissions, then a tool the model is offered (`TOOL_SCHEMA`, plus `specInit`), and otherwise MUST throw `Tool not found: <name>`. Every call, successful or not, SHALL be recorded in the audit log.

#### Scenario: Successful call
- **WHEN** the agent calls `readFile`
- **THEN** an audit entry `{ type: "tool_call", tool: "readFile", status: "success", durationMs, parameters, resultSummary }` is recorded
- **AND** string `content`, `newContent` and `oldContent` are recorded as `[<n> chars]`, never as text

#### Scenario: Failed call
- **WHEN** a tool throws
- **THEN** an audit entry with `status: "error"` and the error message is recorded and the error is rethrown

#### Scenario: Unknown tool
- **WHEN** the agent calls a name that is neither a plugin nor a ToolBox method
- **THEN** the call throws `Tool not found: <name>`

### Requirement: Read-only tools and gated tools
A built-in tool SHALL run without asking only when it is on `READ_ONLY_TOOLS`; every other built-in name MUST require approval, so a new tool is gated until declared safe. A plugin with a non-empty permission list SHALL run without asking only when every permission is on `SAFE_PERMISSIONS`; any other permission MUST pause.

#### Scenario: Read-only list
- **WHEN** `requiresApproval` is asked about `readFile`, `listFiles`, `searchCode`, `searchCodeFilesystem`, `impactOf`, `graphifyQuery`, `graphifyExplain`, `graphifyPath`, `graphifyAffected`, `specDrift`, `specDraft` or `specValidate`
- **THEN** it returns false

#### Scenario: Gated built-ins
- **WHEN** it is asked about `writeFile`, `applyPatch`, `executeCommand`, `specPropose`, `specInit`, `specArchive` or any unlisted name
- **THEN** it returns true

#### Scenario: Plugins
- **WHEN** a plugin declares `write`, `unrestricted`, `command`, `audit:write`, `agent:invoke`, `task:create` or `filesystem:write`
- **THEN** its calls need approval, while a plugin declaring only `read` or `search` runs without asking, and one declaring `network` pauses
- **AND** permissions are compared by exact membership, never by substring

### Requirement: File tools
`readFile` SHALL return `{ content }`, or the lines from `startLine` to `endLine` with `{ content, startLine, totalLines }`. `writeFile` SHALL create missing parent folders and replace the whole file. `applyPatch` SHALL replace `oldText` with `newText` only when `oldText` occurs exactly once, and MUST write `newText` exactly as given.

#### Scenario: Missing file
- **WHEN** `readFile` or `applyPatch` names a file that does not exist
- **THEN** it throws `File not found: <filePath>`

#### Scenario: Patch does not match once
- **WHEN** `oldText` is absent, occurs more than once, or either text is not a string
- **THEN** `applyPatch` throws `Patch failed: oldText was not found`, `Patch failed: oldText matched more than once`, or `oldText and newText are required`

#### Scenario: Successful edits
- **WHEN** a write or patch succeeds
- **THEN** it returns `{ message: "Successfully wrote to <filePath>" }` or `{ message: "Successfully patched <filePath>" }`

### Requirement: Plugin permissions
A plugin's permissions SHALL be lower-cased, de-duplicated and checked against a closed allowlist on load and before every call. A plugin that declares no permissions MUST be treated as `unrestricted`, and an unrestricted plugin MUST NOT run unless the `allowUnrestrictedPlugins` setting is on.

#### Scenario: Name of a built-in
- **WHEN** a plugin is named after a built-in tool, such as `writeFile`
- **THEN** it is refused with `Plugin name writeFile is taken by a built-in tool`

#### Scenario: Unsupported permission
- **WHEN** a plugin declares a permission outside the allowlist
- **THEN** it is refused with `Plugin <name> declares unsupported permissions: <list>`

#### Scenario: Unrestricted plugin
- **WHEN** an unrestricted plugin is called while `allowUnrestrictedPlugins` is false
- **THEN** the call throws `Plugin <name> is unrestricted. Enable in Settings.`

#### Scenario: Workspace parameter filled in
- **WHEN** the model calls a plugin that declares `workspacePath`, `projectPath` or `projectRoot` and leaves it empty
- **THEN** the engine fills it with the active workspace after approval and before the call
