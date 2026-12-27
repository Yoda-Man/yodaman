## 1. Agent
- [x] 1.1 `LocalModel.js`; agent, Ask, spec drafts and search summary use it; `ctx ask` removed and guarded
- [x] 1.2 One pipeline search per task; explicit context window; prompt budget
- [x] 1.3 Workspace-bound tool calls, `readFile` ranges, multi-line tool calls, named-plugin hint, no repeated failing call
- [x] 1.4 Every approved change refreshes the workspace

## 2. Safety
- [x] 2.1 Approval fails closed on plugin permissions; patches written exactly; only offered tools callable; built-in names reserved
- [x] 2.2 `ws`, `cross-spawn` and `hono` advisories patched; `audit:prod` at moderate

## 3. Tests
- [x] 3.1 Regression test per fault, failing on the old code
- [x] 3.2 `test:agent` gate; coverage floor raised; gates do not re-index workspaces

## 4. Docs
- [x] 4.1 Docs corrected; checks for routes, error codes, environment variables, links
