## MODIFIED Requirements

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
