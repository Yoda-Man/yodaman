## MODIFIED Requirements

### Requirement: Journey smoke
`npm run test:journeys` SHALL check search ranking and workspace readiness over HTTP against a runtime it starts from the working tree on port 3097 (`YODAMAN_SMOKE_PORT`), or against `YODAMAN_SMOKE_URL` when set. It SHALL exit 1 on a failed check and exit 0 with a SKIP when there is no runtime and no Ollama.

#### Scenario: No local stack
- **WHEN** nothing answers `<runtime>/api/health` and Ollama's `/api/tags` (at `OllamaConfig.ollamaUrl()`, which honours `OLLAMA_HOST`) is unreachable
- **THEN** it prints `SKIP: no runtime and no Ollama — these journeys need the local stack.` and exits 0

#### Scenario: Starting a runtime
- **WHEN** no runtime answers but Ollama does
- **THEN** it spawns `server.js` with `YODAMAN_PORT` set to the smoke port, a fresh temp `YODAMAN_DATA_DIR` holding a copy of the user's config.json, and logs to `YODAMAN_LOG_DIR` (default `<tmpdir>/yodaman-smoke-logs`)
- **AND** the runtime's sessions, task history and audit log go to that temp folder, which is removed when the run ends
- **AND** the plugin and approval gates (`plugin-smoke.js`, `approval-smoke.js`) start their runtime the same way, and every script or test that spawns `server.js` sets `YODAMAN_DATA_DIR` (`tests/architecture/SmokeRuntimesUseTempData.test.js`)
- **AND** if `/api/health` is not healthy within 45 seconds it kills the child, removes the temp folder and fails with `Journey smoke errored: Runtime did not become healthy in time.`
- **AND** a runtime it did not start is reported with `WARNING: reusing a runtime already on <url> that this gate did not start.`

#### Scenario: Search ranking
- **WHEN** up to four indexed workspaces with files are searched via `GET /api/search?query=<term>&project=<path>` for terms taken from connected graph files
- **THEN** the check fails if `weights` lacks any of `semantic`, `proximity`, `centrality`, `specCoverage`, if they do not sum to 1 within 0.001, or if `graphRanked` is false in every workspace tried
- **AND** it skips when no workspace is indexed or no workspace has a usable graph

#### Scenario: Readiness
- **WHEN** `GET /api/readiness` returns workspaces
- **THEN** the check fails if any lacks `state`, `layers.graph` or `layers.index`, or if a workspace whose `state` is not `ready` has no `action`
- **AND** on success it prints `All journey checks passed.`

### Requirement: Vendored library audit
`scripts/audit-vendored.js` SHALL audit the packages recorded in `public/vendor/MANIFEST.json`, because they ship to users but are dev dependencies that `audit:prod` skips. It SHALL exit 1 when one has an `npm audit` advisory at or above `VENDOR_AUDIT_LEVEL` (default `moderate`).

#### Scenario: Unknown level
- **WHEN** `VENDOR_AUDIT_LEVEL` is not one of `info`, `low`, `moderate`, `high`, `critical`
- **THEN** it prints `Unknown VENDOR_AUDIT_LEVEL "<value>". Use one of: info, low, moderate, high, critical.` and exits 1 before auditing

#### Scenario: No manifest
- **WHEN** `public/vendor/MANIFEST.json` does not exist
- **THEN** it prints `No public/vendor/MANIFEST.json. Run "npm run vendor:sync" first.` and exits 1

#### Scenario: Clean
- **WHEN** no vendored package has an advisory at or above the threshold
- **THEN** it prints `  vendored  <file> @ <version>` for each versioned asset and `Vendored libraries clean at "moderate" and above.`

#### Scenario: Advisory found
- **WHEN** a vendored package such as `vis-network` has a moderate or higher advisory
- **THEN** it prints `Vendored libraries ship to users and have advisories:`, then `  <name>: <severity> (affected <range>)` and `Upgrade the package, then run "npm run vendor:sync".`
- **AND** it exits 1, and also exits 1 with `Could not parse npm audit output.` when the audit JSON is unreadable or npm answers without a `vulnerabilities` report

### Requirement: Release gate chain
`npm run release:verify` SHALL run thirteen npm scripts in this order, joined with `&&`, and SHALL stop with a non-zero exit at the first one that fails: `version:check`, `build`, `lint`, `test:coverage`, `audit:prod`, `audit:vendored`, `test:tools`, `release:smoke`, `test:journeys`, `test:plugins`, `test:approval`, `test:agent`, `test:packaged`. `test:coverage` runs the whole suite, so `test` is not run as well.

#### Scenario: Every step passes
- **WHEN** the maintainer runs `npm run release:verify` and each step exits 0
- **THEN** the chain exits 0, which is the only state in which a release may ship
- **AND** `.github/PULL_REQUEST_TEMPLATE.md` asks for the same: `npm run release:verify` must exit 0

#### Scenario: What each step runs
- **WHEN** the chain runs
- **THEN** `version:check` is `node scripts/bump-version.js --check`, `build` is `npm run vendor:sync && vite build` and `lint` is `eslint . --max-warnings 0`
- **AND** `test:coverage` is `jest --coverage --coverageReporters=text-summary`, `audit:prod` is `npm audit --omit=dev --audit-level=moderate` and `audit:vendored` is `node scripts/audit-vendored.js`
- **AND** `test:tools`, `release:smoke`, `test:journeys`, `test:plugins`, `test:approval`, `test:agent` and `test:packaged` run `scripts/tools-smoke.js`, `release-smoke.js`, `journey-smoke.js`, `plugin-smoke.js`, `approval-smoke.js`, `agent-eval.js` and `packaged-smoke.js`

#### Scenario: Coverage floor
- **WHEN** `test:coverage` runs
- **THEN** Jest fails the step if global coverage of `backend/**/*.js` and `shared/**/*.js` falls below 75% statements, 65% branches, 72% functions or 78% lines, or coverage of the interface in `src/` falls below its own floor in `package.json`

#### Scenario: Agent answers are wrong
- **WHEN** the real local model, asked the known-answer questions in `scripts/agent-eval.js` about this repository, gets any wrong
- **THEN** `test:agent` prints what it answered and exits 1; it also fails, never skips, when this repository is not indexed

#### Scenario: Lint warnings fail the gate
- **WHEN** ESLint reports even one warning
- **THEN** `lint` exits non-zero because of `--max-warnings 0`, and the chain stops

## ADDED Requirements

### Requirement: No unused packages
Every package in `dependencies` and `devDependencies` SHALL be named by a script in `package.json` or by a tracked source, test or config file. `@testing-library/dom`, which `@testing-library/react` needs beside it, is the one exception. `tests/architecture/NoUnusedPackages.test.js` MUST fail otherwise.

#### Scenario: Package nobody uses
- **WHEN** a package is installed that no script or file names
- **THEN** the test fails and prints its name
