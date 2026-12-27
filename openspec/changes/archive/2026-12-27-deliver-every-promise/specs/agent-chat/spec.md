## ADDED Requirements

### Requirement: Tool calls belong to the active workspace
Before a tool call is approved or run, the engine SHALL point it at the task's workspace: a missing or relative `project` becomes the workspace, a relative `filePath` or `directoryPath` is resolved inside it, and `executeCommand` runs in it.

#### Scenario: Relative path
- **WHEN** the model asks for `readFile` with `filePath: "package.json"` in workspace `/ws`
- **THEN** `/ws/package.json` is read, never a file of the same name in the runtime's own folder

#### Scenario: Reviewer sees the real target
- **WHEN** a call needs approval
- **THEN** the card shows the resolved path or folder

### Requirement: A task that names a tool
When a task is `Run <plugin> …`, the prompt SHALL give the model that plugin's call and the values its required parameters accept. A call that failed or was rejected MUST NOT be made again with the same parameters in the same task.

#### Scenario: Named plugin
- **WHEN** the task is `Run lightsaber on this workspace`
- **THEN** the task in the prompt is followed by `(lightsaber is one of your tools. Call it with TOOL_CALL, required parameters: action: analyze | …, workspacePath: string.)`

#### Scenario: Same failing call
- **WHEN** the model repeats a call that failed or that the user rejected
- **THEN** it is not run and no approval is asked; `agent_repeat_call_skipped` is logged and the model is told why it did not work

## MODIFIED Requirements

### Requirement: Local model loop
The engine SHALL reason with the local model only, through `LocalModel.ask`, which calls `/api/chat` on the user's Ollama with the model Context Expert is configured with. A step MUST NOT retrieve by itself: `ctx ask` is never called. A task SHALL run at most 10 steps (`maxIterations`).

#### Scenario: Plain answer
- **WHEN** a model reply contains no tool call
- **THEN** that reply is the final answer and the task is recorded as `completed`

#### Scenario: Truncated reply
- **WHEN** the model stops before finishing, at its context limit or because the connection was lost
- **THEN** the engine emits `{ "type": "response_truncated", "iteration": <n>, "message": "<reason>" }`
- **AND** if that reply is final, a note is appended saying the answer is incomplete because the local model stopped before finishing

#### Scenario: Citations only
- **WHEN** a reply has no substantive text, only a list of sources, or nothing
- **THEN** the engine adds a note asking for one prose answer or one `TOOL_CALL` line and tries the next step
- **AND** if that happens on the last step, the answer says the local model returned no answer on any attempt

#### Scenario: Workspace folder missing
- **WHEN** `projectId` is an absolute path that no longer exists
- **THEN** the task completes at once with an answer saying the workspace folder was not found and to edit or remove its path in Settings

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
- **THEN** the engine emits `{ "type": "error", "message": "<reason>" }`, records status `error`, and tells the model `Error: <reason>`
- **AND** if no other call parsed, the next step runs, and on the last step the answer is `The model produced an unparseable tool call: <reason>`

#### Scenario: More than five calls
- **WHEN** a reply contains more than 5 valid calls
- **THEN** only the first 5 are considered and the model is told how many were not run

### Requirement: Prompt construction
For the model loop the engine SHALL send a system prompt with the tool list and the default coding skill, the active workspace's absolute path, any attached files, the Stardust Brief, the passages the search pipeline finds for the task, and the task. A model under 14B parameters with a window under 16384 tokens SHALL get the compact prompt.

#### Scenario: Full prompt
- **WHEN** the model is 14B or larger, unknown, or has a window of 16384 tokens or more
- **THEN** the system prompt lists every tool with typed parameters, tells the model to call tools as a literal `TOOL_CALL {...}` line, never native function calling, and appends `DefaultCodingSkill`

#### Scenario: Compact prompt
- **WHEN** `ctx config get default_model` names a model under 14B (for example `qwen3.5:9b`) and the window is under 16384 tokens
- **THEN** the compact system prompt and the one-line tool list are used, and the space saved goes to files and results

#### Scenario: Passages for the task
- **WHEN** a task with a workspace starts the model loop
- **THEN** `SearchPipeline.search` runs once with the task text (first 1000 characters) and `top: 6`, and the hits, best first with their specs, fill at most 25% of the prompt budget
- **AND** if the search fails, `agent_retrieval_failed` is logged and the task goes on

#### Scenario: Brief fails
- **WHEN** building the Stardust Brief throws
- **THEN** the engine logs `stardust_brief_failed` and runs the task without it

### Requirement: Prompt budget
YodaMan SHALL ask Ollama for its context window in every call (`num_ctx`): `OLLAMA_CONTEXT_LENGTH`, else 8192. The prompt budget SHALL be 60% of that window at 3.5 characters per token, clamped to 9000 to 120000 characters, with each tool result capped at 40% of that, clamped to 6000 to 48000. `YODAMAN_AGENT_PROMPT_CHARS` SHALL override it when set to a positive number.

#### Scenario: Unknown window
- **WHEN** `OLLAMA_CONTEXT_LENGTH` is unset
- **THEN** 8192 tokens are asked for and the budget is 17203 prompt characters and 6881 per entry

#### Scenario: Large window
- **WHEN** `OLLAMA_CONTEXT_LENGTH=32768`
- **THEN** the budget is 68812 prompt characters and 27524 per entry

#### Scenario: Override
- **WHEN** `YODAMAN_AGENT_PROMPT_CHARS=20000`
- **THEN** the budget is 20000 prompt characters and 8000 per entry, and any value above 120000 is capped at 120000

### Requirement: Bounded transcript
Because a model call keeps nothing between steps, the engine SHALL resend the transcript each step through a ConversationBuffer that keeps the task and the newest turns verbatim, clips large entries as they arrive, and collapses older turns into one-line digests to stay within the budget.

#### Scenario: Large tool result
- **WHEN** a tool result is longer than the per-entry cap
- **THEN** it is cut and ends with `… [<n> more characters omitted from the transcript]`

#### Scenario: Long file
- **WHEN** a `readFile` result is longer than the per-entry cap
- **THEN** it is shown as plain text, cut at the end of a line, and ends with `… [lines <a>-<b> of <total> shown. Call readFile with startLine <b+1> for more]`

#### Scenario: Older steps collapse
- **WHEN** the history exceeds the budget
- **THEN** the oldest turns move into a list headed `--- Earlier steps in this task (<n>, summarized to stay within context) ---`, each as a line that names the file or the files found, such as `readFile(src/a.js) → ok`, while at least the newest 2 turns stay verbatim

#### Scenario: Fixed parts over budget
- **WHEN** the system prompt and brief alone exceed the budget
- **THEN** the history still gets at least 1500 characters and the engine logs `agent_prompt_over_budget` with a hint

### Requirement: Index refresh after writes
After a task ends, the engine SHALL re-queue the workspace for indexing and start a Graphify update for each workspace that a successful approved tool call changed. The QueueService SHALL index one workspace at a time, first in first out, ignoring duplicates.

#### Scenario: Accepted write
- **WHEN** a task's `writeFile`, `applyPatch`, `executeCommand` or any other approved call succeeds in a workspace
- **THEN** when the task ends, the workspace is added to the queue and `graphify` builds with `update: true`, and a failure is logged without failing the task

#### Scenario: Indexing run
- **WHEN** the queue starts a workspace
- **THEN** it spawns `ctx index <dir> --name <unique name> --force --ignore <ignored directories>`, and on exit code 0 forgets cached projects and starts a Graphify update

#### Scenario: Folder gone
- **WHEN** a queued folder no longer exists
- **THEN** it is skipped with `index_skipped_workspace_missing` and the next item starts
