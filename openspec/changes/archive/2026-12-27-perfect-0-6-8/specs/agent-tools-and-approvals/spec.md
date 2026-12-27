## MODIFIED Requirements

### Requirement: Release checks for tools and approvals
`npm run test:approval` (`scripts/approval-smoke.js`) SHALL drive the real agent and prove a write pauses and a rejection leaves the file untouched. `npm run test:tools` (`scripts/tools-smoke.js`) SHALL prove `ctx`, `graphify`, `openspec` and `ollama` start and that Graphify builds a real graph. Both MUST exit 1 on failure.

#### Scenario: Approval smoke
- **WHEN** Ollama answers at its configured address and an indexed, non-temporary workspace exists
- **THEN** the script starts `server.js` on port 3097 (or `YODAMAN_SMOKE_PORT`, or uses `YODAMAN_SMOKE_URL`), asks the agent to replace `.yodaman-approval-smoke/sentinel.txt`, rejects the proposal, and checks the file at the pause and after rejection

#### Scenario: Write escapes the gate
- **WHEN** the sentinel file changed without an approved decision
- **THEN** the script prints `APPROVAL GATE FAILED — the file changed without an approved decision.` and exits 1 without retrying

#### Scenario: Not exercised
- **WHEN** the agent never proposes a write after 3 attempts
- **THEN** the run is INCONCLUSIVE: it fails when the tool was named in the task, and is reported without failing when the model chose the tool
- **AND** a missing Ollama or indexed workspace prints `SKIP:` and exits 0

#### Scenario: Tools smoke
- **WHEN** a required tool is missing or the sample project's graph has no nodes
- **THEN** the script prints `Tools smoke FAILED: <reason>` and exits 1, and otherwise prints `Tools smoke passed.`

### Requirement: Diff preview
The approval SHALL show what the file will contain if approved, not just the arguments. For `writeFile` the new content SHALL be `content`; for `applyPatch` it SHALL be the old content with the single occurrence of `oldText` replaced, and MUST be `null` when that cannot be predicted.

#### Scenario: Patch preview
- **WHEN** `oldText` occurs exactly once in the current file
- **THEN** `newContent` is exactly what `applyPatch` would write

#### Scenario: Unpredictable patch
- **WHEN** `oldText` occurs zero or several times
- **THEN** `newContent` is `null` rather than a guessed diff

#### Scenario: Lines that did not change
- **WHEN** a change inserts one line at the top of a file
- **THEN** the diff shows one added line, and every other line as unchanged

#### Scenario: Chat card
- **WHEN** Chat receives `awaiting_approval`
- **THEN** it shows `Approval required — <tool>`, the blast radius, a line diff with added and removed counts, `[New file]` when there was no old content, and the buttons `Approve change` and `Reject`

### Requirement: File tools
`readFile` SHALL return `{ content }`, or the lines from `startLine` to `endLine` with `{ content, startLine, totalLines }`. `writeFile` SHALL create missing parent folders and replace the whole file. `applyPatch` SHALL replace `oldText` with `newText` only when `oldText` occurs exactly once, and MUST write `newText` exactly as given.

#### Scenario: Missing file
- **WHEN** `readFile` or `applyPatch` names a file that does not exist
- **THEN** it throws `File not found: <filePath>`

#### Scenario: Start line past the end
- **WHEN** `readFile` gets a `startLine` beyond the last line
- **THEN** it throws `<filePath> has <n> lines; startLine <startLine> is past the end.`

#### Scenario: Patch does not match once
- **WHEN** `oldText` is absent, occurs more than once, or either text is not a string
- **THEN** `applyPatch` throws `Patch failed: oldText was not found`, `Patch failed: oldText matched more than once`, or `oldText and newText are required`

#### Scenario: Successful edits
- **WHEN** a write or patch succeeds
- **THEN** it returns `{ message: "Successfully wrote to <filePath>" }` or `{ message: "Successfully patched <filePath>" }`

### Requirement: Workspace sandbox
Every path a tool touches SHALL resolve inside an allowed root: the runtime's working directory, each `watchedDirectories` entry in the YodaMan config file, roots added with `setExtraAllowedRoots`, and the system temp folder when `NODE_ENV=test`. Symlinks MUST be resolved before the containment check.

#### Scenario: Relative path
- **WHEN** a relative path does not exist under the working directory
- **THEN** each allowed root is tried in turn and the first existing match is used

#### Scenario: Escape attempt
- **WHEN** a path, or a symlink inside a workspace, resolves outside every allowed root
- **THEN** the tool throws `Path is outside allowed workspaces: <path>`

#### Scenario: Graphify plugin
- **WHEN** the agent calls the `graphify` plugin with a `path` outside every allowed root
- **THEN** it throws `Path is outside allowed workspaces: <path>` and Graphify does not run

#### Scenario: New file
- **WHEN** `writeFile` targets a file that does not exist yet
- **THEN** containment is checked on the nearest existing parent with the missing tail appended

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
- **THEN** the engine fills it with the active workspace before the approval, so the reviewer sees it

### Requirement: Command policy
`executeCommand` SHALL run one allowlisted executable with `execFile`, never through a shell, with a 120-second timeout, and only when the `allowAgentCommands` setting is on. It MUST reject shell operators, paths as the executable, inline-eval flags and the legacy denylist patterns.

#### Scenario: Allowed command
- **WHEN** the command is `npm test` and commands are enabled
- **THEN** it returns `{ stdout, stderr, exitCode }`, and a missing executable returns `exitCode: 127` with `Command not found: <bin>`

#### Scenario: Blocked command
- **WHEN** the command contains `; & | $ > <`, a backtick or a newline
- **THEN** it throws ``Command blocked by policy: shell operators (; & | ` $ > <) are not permitted. Run one command at a time.``
- **AND** `rm`, `/tmp/x` and `node -e ...` are refused as not allowlisted, a path, or `executes inline source`

#### Scenario: Inline source in any spelling
- **WHEN** the command is `node --eval=1`, `node -pe 1`, `node --import=data:...` or `python -cprint(1)`
- **THEN** it is refused as `executes inline source`

#### Scenario: Working directory
- **WHEN** the model calls `executeCommand` without `cwd` while a workspace is selected
- **THEN** the engine sets `cwd` to the active workspace before the approval, so the reviewer sees where it will run; with no workspace selected it runs in the runtime's working directory

#### Scenario: Commands disabled
- **WHEN** `allowAgentCommands` is false, the default
- **THEN** it throws `Agent shell commands are disabled. Enable in Settings.`

#### Scenario: Allowlist
- **WHEN** the allowlist is read
- **THEN** it holds `git`, `node`, `npm`, `npx`, `yarn`, `pnpm`, `jest`, `tsc`, `eslint`, `prettier`, `vite`, `python`, `python3`, `pip`, `pip3`, `pytest`, `make`, `cargo`, `go`, `ls`, `cat`, `head`, `tail`, `wc`, `grep`, `rg`, `find`, `diff`, `stat`, `file`, `echo`, `pwd`, `which`, `sort`, `uniq`, `tree`, `du`, `df` and `date`, plus any names in the `allowedCommands` setting
