## MODIFIED Requirements

### Requirement: Architecture drift
`GET /api/stardust/drift?projectRoot=<path>&minDependents=<n>` SHALL compare the specs with the knowledge graph. It SHALL report stale references, which are source paths a spec cites that are in neither the graph nor the workspace, and undocumented modules, which have at least `minDependents` dependents (default 2) and are cited by no spec. Prose files, tests and minified libraries MUST NOT count as modules.

#### Scenario: Report fields
- **WHEN** a graph exists
- **THEN** the response has `available: true`, `covered`, `openSpecInitialized`, `specCount`, `graphFileCount`, `documentedFiles`, `staleReferences`, `staleCount`, up to 20 `undocumented`, `undocumentedCount`, `inSync` and a `summary` text

#### Scenario: Citation by name
- **WHEN** a spec cites `SpecDrift.js` and the graph holds `backend/stardust/SpecDrift.js`
- **THEN** the file counts as documented, not stale
- **AND** `package.json`, `README.md`, `CHANGELOG.md`, `LICENSE.md`, `node_modules/` paths and `.md`, `.txt`, `.yaml`, `.yml` and `.lock` files are never counted as references

#### Scenario: Not a stale reference
- **WHEN** a spec cites a file that exists but is not code (`website/index.html`), one newer than the graph, build output (`dist/index.html`), a suffix (`.d.ts`), a version (`cursor/1.2`) or a runtime (`Node.js`)
- **THEN** it is not reported as stale

#### Scenario: No specs
- **WHEN** a graph exists but there are no specs
- **THEN** `covered` and `inSync` are false and the undocumented modules are still reported

#### Scenario: No graph
- **WHEN** no knowledge graph has been built
- **THEN** the report is `{ available: false, reason: "no knowledge graph has been built for this workspace yet" }` and the summary starts `Architecture drift unavailable`

### Requirement: OpenSpec CLI subprocess
Stardust SHALL run the official `openspec` CLI as a child process and never reimplement it. It SHALL use the `openspec` found on PATH and fall back to `npx openspec`, caching the choice. Each run SHALL resolve to `{ stdout, stderr, code, success }` and MUST never reject. Standard input SHALL always be closed, so a question nobody can answer fails at once.

#### Scenario: Timeout
- **WHEN** a command runs longer than its timeout, 60 seconds by default
- **THEN** it is sent SIGTERM, then SIGKILL 5 seconds later, and resolves with `success: false`, `code: null` and `[TIMEOUT] Command timed out after <ms>ms` appended to `stderr`

#### Scenario: Cannot start
- **WHEN** the process fails to start
- **THEN** it resolves with `success: false`, `code: null` and `[ERROR] <message>` appended to `stderr`, logging `openspec_spawn_failed` once

#### Scenario: Commands
- **WHEN** Stardust validates, archives, lists or initializes
- **THEN** it runs `openspec validate -- <name>`, `openspec archive --yes -- <name>` (the user has already confirmed, and a name is never read as an option), `openspec list --json` (plus `--specs` for specs), or `openspec init <root> --tools <tools> --force` with the workspace as working directory

#### Scenario: Archive a change with spec deltas
- **WHEN** a change with `ADDED Requirements` is archived
- **THEN** its deltas are merged into `openspec/specs/` and the change moves to `openspec/changes/archive/`
