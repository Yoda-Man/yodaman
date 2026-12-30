## MODIFIED Requirements

### Requirement: OpenSpec tagging
Stage 3 SHALL read every `.md` file under the workspace's `openspec/specs/` and mark each hit with the specs whose text cites its file. Tagging MUST be advisory: a workspace without specs keeps its hits untagged.

#### Scenario: Covered hit
- **WHEN** a spec cites `backend/core/SearchPipeline.js` and a hit's path equals it or ends with `/` followed by it, or the other way round
- **THEN** the hit gets `specFlag: { covered: true, specs: [<spec ids>] }` with at most 3 ids, each the spec's path relative to `openspec/specs/`

#### Scenario: Uncovered hit
- **WHEN** specs exist but none cites the hit's file
- **THEN** the hit gets `specFlag: { covered: false }`

#### Scenario: No specs
- **WHEN** the workspace has no `openspec/specs/` or no spec files
- **THEN** hits get no `specFlag` and `pillars.openspec` is false

### Requirement: Search summary uses the local model only
The summary SHALL be written by the Ollama model ctx is configured with, read once from `ctx status --json`, and MUST use only the pipeline's hits. If ctx's `llm.provider` is not `ollama` or names no model, the summary SHALL fail with `Context Expert is not set up with a local Ollama model (found <provider or none>).`

#### Scenario: Prompt
- **WHEN** a summary is requested
- **THEN** the system posts to `/api/chat` at `OllamaConfig.ollamaUrl()` (which honours `OLLAMA_HOST`) with `stream: true`, `think: false` and `temperature` 0.2
- **AND** the prompt holds the query and at most 8 hits as `[n] <path>:<line>`, their spec ids when covered, and up to 700 characters of text each

#### Scenario: Cache
- **WHEN** the same model and prompt were summarised to completion before
- **THEN** the stored text is returned without calling the model, and at most 50 summaries are kept, oldest dropped first

#### Scenario: Model error
- **WHEN** Ollama answers a non-OK status or streams an `error`
- **THEN** the summary fails with `Local model <model> answered <status>: <body>` or that error, and a cut-off summary is never cached

### Requirement: Invoking the ctx CLI
All ctx calls SHALL spawn the binary found by `dependencyChecker.which('ctx')`, looked up on every call, else `ctx`. Calls with `--json` MUST be parsed from the first line starting with `{` or `[` to the last `}` or `]`. Running ctx processes SHALL be stopped with SIGTERM on shutdown.

#### Scenario: JSON flag before free text
- **WHEN** `executeJson(['search', '-p', 'x', '--', '-q'])` is called
- **THEN** ctx is spawned with `search -p x --json -- -q`, so ctx never reads `--json` as query text

#### Scenario: Exit codes
- **WHEN** ctx exits 0, or exits non-zero with `--json` in its arguments and some stdout
- **THEN** the call resolves with `{ output, code }`
- **AND** otherwise it rejects with stderr, or `CLI command failed with code <code>`, carrying `exitCode`

#### Scenario: Timeout and spawn failure
- **WHEN** a `timeoutMs` is given and passes
- **THEN** the process gets SIGTERM and the call rejects with `<binary> command timed out after <ms>ms`
- **AND** a spawn error rejects with `Failed to start <binary>: <message>`; calls without `timeoutMs` have no timeout

#### Scenario: Bad JSON
- **WHEN** `--json` output holds no JSON block
- **THEN** `ctx_json_parse_failed` is logged and the call rejects with `Failed to parse CLI JSON: No valid JSON block found in CLI output`

### Requirement: Ask route
`POST /api/ask` with `{ question, projectId? }` SHALL take `projectId` only as a registered workspace, by path or folder name, add the workspace's Graphify context and search pipeline hits to the prompt, and ask the local model through `LocalModel.ask` with a timeout of `YODAMAN_CTX_ASK_TIMEOUT_MS` (default 120000 ms) and return `{ answer }`. When the model fails, the answer MUST be built from the same hits.

#### Scenario: Graph context
- **WHEN** `projectId` names a workspace
- **THEN** the prompt holds the Graphify report (up to 4000 characters, without its `## Community Hubs (Navigation)` section) and `graphify query` output for the question
- **AND** it holds the search pipeline's top 5 hits, ranked by Graphify and tagged with their OpenSpec specs
- **AND** the question and answer are saved to the session and to `graphify-out/memory` with `graphify save-result`

#### Scenario: Fallback
- **WHEN** the local model fails or times out
- **THEN** `ask_model_fallback_started` is logged and the answer starts `The local model did not answer (<error>). This is what the search found instead.`, followed by the graph context and numbered pipeline hits

#### Scenario: Graphify fails
- **WHEN** `graphify query` fails or times out
- **THEN** `ask_graph_failed` is logged and the question is still answered from the search hits

#### Scenario: Model stops part way
- **WHEN** the model fails after it has written part of the answer
- **THEN** the answer is that part, followed by `_This answer is incomplete: <error>._`

#### Scenario: Errors
- **WHEN** `question` is missing, empty or over 20000 characters
- **THEN** the response is 400 with `code` `invalid_request`
- **AND** a question with no letter or digit (such as `---`) gets 400 `question must contain a letter or digit` with `code` `invalid_question`
- **AND** a `projectId` that is not a registered workspace gets 404 `workspace_not_registered`, and nothing is written into that folder
- **AND** any other failure is 500 `{ error, code: "ask_failed", requestId }` and is logged as `ask_failed`

## ADDED Requirements

### Requirement: Citations alone are not an answer
`hasSubstantiveAnswer` SHALL tell a real answer from output that holds only citations or nothing. YodaMan reads ctx through `--json`, so it does not clean ctx's prose.

#### Scenario: Citations only
- **WHEN** it reads output that is only a `Sources:` block of `[n] path (score)` lines
- **THEN** it returns false

## REMOVED Requirements

### Requirement: CLI output cleanup
**Reason**: nothing calls the cleaning functions; ctx is read as JSON.
**Migration**: none.
