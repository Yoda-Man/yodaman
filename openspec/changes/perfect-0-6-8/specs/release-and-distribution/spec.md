## MODIFIED Requirements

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
