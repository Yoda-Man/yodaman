## MODIFIED Requirements

### Requirement: Uninstall is a dry run by default
`yodaman uninstall` SHALL print the uninstall plan and delete nothing unless `--yes` or `-y` is given. The plan MUST be identical with and without the flag.

#### Scenario: Dry run
- **WHEN** the user runs `yodaman uninstall` and the plan has items to remove
- **THEN** it prints the plan and `Nothing was deleted. Re-run with --yes to remove the <n> item(s) above.` and exits 0

#### Scenario: Plan contents
- **WHEN** the plan is built
- **THEN** it lists `~/.yodaman`, the runtime config.json and yodaman.db, each state file of `DATA_FOLDER_STATE` in `shared/generatedPaths.js` that exists in the data folder (`sessions.json`, `plugins.json`, `audit-log.json`, `audit-log.jsonl`, `task-history.json`, `task-history.jsonl`), and each workspace's `.yodaman-doc-chunks` and `graphify-out`
- **AND** the `plugins` folder in the data folder is listed as `The plugins you added`
- **AND** the data folder itself and anything else in it is never listed
- **AND** the manual step `npm uninstall -g yodaman` says it removes the program itself, never the data files listed
- **AND** each workspace's `openspec` folder is listed as protected and never removed, and a workspace that is a filesystem root or too broad is skipped

#### Scenario: Confirmed removal
- **WHEN** the user runs `yodaman uninstall --yes`
- **THEN** each listed path is removed recursively, printed as `removed <path>`, then `<n> removed.`
- **AND** if any removal failed it prints `Could not remove:` with each path and reason and exits 1

### Requirement: Plugin scaffold
`yodaman create-plugin <name>` SHALL write `plugins/<name>.js` and `plugins/<name>.test.js` in `plugins/` in the data folder and append a `## <name>` section to `README.md` there. It MUST NOT write to the package's own folder, which upgrades replace. The test SHALL use only Node, so `node --test <file>` runs it. The scaffold MUST declare `permissions: ['read']` and an `execute` that throws `target is required` without `target`.

#### Scenario: Missing name
- **WHEN** the user runs `yodaman create-plugin`
- **THEN** it prints `Usage: yodaman create-plugin <plugin-name>` and exits 1

#### Scenario: Invalid name
- **WHEN** the name does not match `^[A-Za-z][A-Za-z0-9_-]{0,63}$`, for example `../x`
- **THEN** it prints `Invalid plugin name "<name>": use a letter, then letters, digits, - or _ (at most 64).`, writes nothing and exits 1

#### Scenario: Existing plugin
- **WHEN** `<name>.js` already exists there or among the bundled plugins
- **THEN** it prints `Plugin "<name>" already exists at <path>` and exits 1

#### Scenario: README already has the entry
- **WHEN** that README.md already contains `## <name>`
- **THEN** the README is left unchanged and the CLI says so

### Requirement: npm start launcher
`npm start` SHALL run `start.js`, which checks for `ctx`, Graphify and Ollama and then runs `npm run dev` (the runtime and the Vite dev server on port 5190). A missing dependency MUST stop it with exit code 1.

#### Scenario: Graphify lookup
- **WHEN** start.js looks for Graphify
- **THEN** it uses `YODAMAN_GRAPHIFY_BIN` if set, else the first `~/Library/Python/<version>/bin/graphify`, else `graphify` on PATH

#### Scenario: Graphify missing
- **WHEN** `<graphify> --help` fails
- **THEN** it prints `Install it with: python3 -m pip install --user graphifyy` (with `--break-system-packages` on macOS) and the `YODAMAN_GRAPHIFY_BIN` hint and exits 1
