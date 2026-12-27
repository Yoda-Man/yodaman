## Why
A review of the agent harness, the tests and the docs against YodaMan's own principles (2026-12-27) reproduced these broken promises:

- "Every agent turn uses all three tools." It did not. Each agent step called `ctx ask`, which retrieves by embedding the whole prompt. The tool instructions drowned the question: two unrelated questions retrieved the same three files, neither of them right. Graphify ranking and OpenSpec tagging were skipped.
- "Approvals show what will be written." `applyPatch` used `String.replace`, so `$&` or `$$` in new code was rewritten.
- "Everything that changes something pauses." A plugin with only the `network` permission ran without asking.
- "Accepted changes refresh the workspace." Only `writeFile` did, while the prompt tells the model to prefer `applyPatch`.
- On a default install the agent saw about 750 characters of any file and had no way to read the rest.
- `POST /api/ask` gave the local model 12 seconds, then fell back to raw snippets.

## What Changes
- One local model client, `backend/infrastructure/LocalModel.js`, talks to the user's Ollama. The agent, Ask, spec drafting and the search summary use it. None of them calls `ctx ask`. Retrieval happens once per task, through `SearchPipeline`.
- YodaMan sets the context window per request (`OLLAMA_CONTEXT_LENGTH`, else 8192), so the prompt budget is the window really served.
- `readFile` takes `startLine` and `endLine`; a clipped file says which line to continue from.
- Tool calls resolve against the active workspace: a missing `project` is filled in and relative paths belong to it.
- Plugin approval fails closed: only permissions listed as read-only skip it.
- The model can call only the tools it is offered, and a plugin cannot take a built-in tool's name.
- Tool calls spread over several lines, or followed by prose, are parsed.
- Every approved change refreshes the workspace once at the end of the task.
- An agent quality gate, `npm run test:agent`, asks the real model questions with known answers. It joins `release:verify`.
- Coverage thresholds are raised to what the suite really covers. Docs gain checks for routes, error codes, environment variables and links.

## Capabilities
### New Capabilities
None.
### Modified Capabilities
- `agent-chat`, `agent-tools-and-approvals`, `search-pipeline`, `spec-workflow`, `release-and-distribution`

## Impact
`backend/core/AgentReasoningEngine.js`, `ConversationBuffer.js`, `promptBudget.js`, `SearchSummary.js`, `backend/infrastructure/ToolBox.js`, `ContextEngine.js`, `OllamaConfig.js`, `DependencyChecker.js`, `RestController.js`, `SpecBaseline.js`, `shared/toolCapabilities.js`, tests, docs. No new dependency and no ctx release needed.
