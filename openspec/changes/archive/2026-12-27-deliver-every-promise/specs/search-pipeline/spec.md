## ADDED Requirements

### Requirement: No retrieval outside the pipeline
Model calls SHALL go through `backend/infrastructure/LocalModel.js`, which never retrieves. No code SHALL call `ctx ask`, because it retrieves by embedding the whole prompt and skips Graphify and OpenSpec.

#### Scenario: Guard
- **WHEN** a file spawns `ctx ask`, or calls Ollama's `/api/chat` or `/api/generate` outside `LocalModel.js`
- **THEN** `tests/architecture/SearchPipelineBoundary.test.js` fails

## MODIFIED Requirements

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

#### Scenario: Errors
- **WHEN** `question` is missing, empty or over 20000 characters
- **THEN** the response is 400 with `code` `invalid_request`
- **AND** a question with no letter or digit (such as `---`) gets 400 `question must contain a letter or digit` with `code` `invalid_question`
- **AND** a `projectId` that is not a registered workspace gets 404 `workspace_not_registered`, and nothing is written into that folder
- **AND** any other failure is 500 `{ error, code: "ask_failed", requestId }` and is logged as `ask_failed`
