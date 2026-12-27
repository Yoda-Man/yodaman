# Configuration

YodaMan reads persistent workspace configuration from `config.json` and runtime settings from environment variables. `config.json` lives in the user's data folder (`~/Library/Application Support/YodaMan` on macOS, `%APPDATA%\YodaMan` on Windows, `~/.config/YodaMan` on Linux), outside the install, so upgrades keep it; the Dashboard shows its path under **Your Data**. `YODAMAN_DATA_DIR` moves the folder and `YODAMAN_CONFIG_PATH` points at a single file. Releases ship `config.example.json` as a starting point.

## `config.json`

```json
{
  "watchedDirectories": [
    "/Users/username/projects/my-app"
  ],
  "removedDirectories": [],
  "settings": {
    "requirePairingToken": true,
    "allowAgentCommands": false
  }
}
```

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `watchedDirectories` | `string[]` | `[]` | Absolute workspace paths that YodaMan should watch, index, and expose to chat, search, and agent tasks. |
| `removedDirectories` | `string[]` | `[]` | Deleted workspace paths that should not be re-added from stale Context Expert project metadata. |
| `settings` | object | see below | Security and editor settings. Settings writes this block; missing keys take the defaults below. |

Use absolute paths. The API validates submitted paths and normalizes them before storing or queueing work.

### `settings`

Settings can be changed in the app, or through `PUT /api/settings`, only from this computer: a device holding a pairing token cannot change them. `allowedCommands` has no control in the app; use the API, `config.json` or its environment variable. Each setting can also be overridden by an environment variable named after it (`allowPluginUploads` → `YODAMAN_ALLOW_PLUGIN_UPLOADS`). An environment value wins over `config.json`; `true`/`false` become booleans and `allowedCommands` takes a comma-separated list.

| Key | Default | Description |
| --- | --- | --- |
| `requirePairingToken` | `true` | Non-local clients must send `X-YodaMan-Token` from the pairing flow. |
| `allowUnrestrictedPlugins` | `false` | Allows plugins that declare unrestricted permissions. Keep disabled for normal use. |
| `allowPluginUploads` | `false` | Enables plugin uploads. Keep disabled except during trusted local support sessions. |
| `allowAgentCommands` | `false` | Enables agent shell command execution. Keep disabled except during trusted local support sessions. |
| `allowSelfHealInstall` | `false` | (`YODAMAN_ALLOW_SELF_HEAL_INSTALL`) Lets **Repair** on the Dashboard run the npm and pip installs for Context Expert, Graphify and OpenSpec (never Ollama, never sudo), from this computer only. |
| `allowedCommands` | `[]` | (`YODAMAN_ALLOWED_COMMANDS`, comma-separated) Extra executable names the agent may run, on top of the built-in allowlist. Bare names only. |
| `editorCommand` | `""` | How files open from search results and chat links. Empty or `system` uses the OS default app for the file type; an app bundle path opens that app; anything else is a command template such as `idea --line {line} {file}`. |

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `YODAMAN_PORT` | `3090` | Express runtime port. |
| `YODAMAN_HOST` | `127.0.0.1` | Address the runtime binds. Set `0.0.0.0` only to let paired mobile or LAN clients reach it. |
| `YODAMAN_DATA_DIR` | per-OS data folder | Moves the data folder: `config.json`, `yodaman.db`, `sessions.json`, `plugins.json`, and `plugins/` with the plugins you add. |
| `YODAMAN_CONFIG_PATH` | `<data folder>/config.json` | Points at a single config file. |
| `YODAMAN_DB_PATH` | `<data folder>/yodaman.db` | Points at a single database file. |
| `YODAMAN_LOG_TO_FILE` | `true` (off under Jest) | Writes `runtime.log`. |
| `YODAMAN_LOG_DIR` | `~/.yodaman/logs` | Folder for `runtime.log`. |
| `YODAMAN_LOG_MAX_BYTES` / `YODAMAN_LOG_MAX_FILES` | `5242880` / `3` | Log rotation size and number of rotated files kept. |
| `YODAMAN_UPLOAD_ROOT` | `<os tmpdir>/yodaman-agent-uploads` | Where files attached to agent tasks are stored. |
| `YODAMAN_CTX_ASK_TIMEOUT_MS` | `120000` | How long `POST /api/ask` waits for the local model before it answers from the search results alone. |
| `YODAMAN_AGENT_PROMPT_CHARS` | sized to the served context window | Sets the agent's prompt budget in characters instead (at most 120,000). |
| `YODAMAN_WATCH_DEBOUNCE_MS` | `1500` | Debounce window for filesystem watcher reindex queueing. |
| `YODAMAN_GRAPHIFY_BIN` | auto-detected | Graphify executable path. Without it YodaMan searches `PATH` and the user Python bin directories, then falls back to `graphify`. Set it when `graphifyy` is installed somewhere else. |
| `YODAMAN_GRAPHIFY_TIMEOUT_MS` | `300000` | Timeout for Graphify build, query, explain, and path subprocesses. |
| `YODAMAN_GRAPHIFY_RUNNING_STALE_MS` | twice the timeout + 60000 | Age after which a build still marked running is treated as stale. |
| `YODAMAN_GRAPHIFY_VIZ_NODE_LIMIT` | `25000` | Default Graphify HTML visualization node limit passed as `GRAPHIFY_VIZ_NODE_LIMIT`. Lower it for slower machines or raise it when large mind maps are acceptable. |
| `YODAMAN_GRAPHIFY_FULL_EXTRACT` | `false` | When `true`, use Graphify full semantic extraction through Ollama instead of the no-LLM update path. |
| `YODAMAN_GRAPHIFY_OLLAMA_MODEL` | `qwen3:5b` | Local Ollama model passed to Graphify when full extraction is enabled. |
| `VITE_YODAMAN_API_BASE` | `/api` | Frontend API base path. Use this when the UI talks through a proxy or alternate host. |
| `VITE_YODAMAN_FETCH_TIMEOUT_MS` | `30000` | Browser fetch timeout in milliseconds. |
| `YODAMAN_URL` | `http://127.0.0.1:$YODAMAN_PORT` | Where the `yodaman-mcp` server looks for the runtime. Set it only if the runtime is not on the default port. |
| `YODAMAN_MCP_TIMEOUT` | `120000` | Milliseconds before an MCP tool call gives up. Semantic search on a very large workspace can take tens of seconds. |
| `OLLAMA_HOST` | `127.0.0.1:11434` | Ollama's own variable. Every model call and every Ollama health and context-window check uses the server it names, read as the `ollama` CLI reads it (scheme optional, port `11434` when none is given). |

### Ollama's context window

`OLLAMA_CONTEXT_LENGTH` is Ollama's own variable. YodaMan reads it too, and asks
Ollama for that window on every request. It uses the first of these it finds:

1. The value set on Ollama's Homebrew service, when Ollama runs as one on macOS
   (`~/Library/LaunchAgents/homebrew.mxcl.ollama.plist`).
2. `OLLAMA_CONTEXT_LENGTH` in the environment YodaMan starts in.
3. 8192 tokens.

YodaMan sizes the agent's prompt to fit the window, so a bigger one keeps more of
your code in each answer. See [Choosing a model](../../README.md#choosing-a-model)
for which value to use, and what it costs in VRAM.

To set it when Ollama is not a Homebrew service, start YodaMan with it:

```bash
OLLAMA_CONTEXT_LENGTH=32768 yodaman
```

When Ollama is a Homebrew service on macOS, set it on the service. This writes the
value and restarts Ollama, and puts the old file back if the restart fails.
Allowed values are 8192, 16384, 32768, 65536 and 131072:

```bash
curl -X POST http://127.0.0.1:3090/api/ollama/context \
  -H 'Content-Type: application/json' -d '{"tokens": 32768}'
```

Check the window in use with `yodaman doctor`. The Dashboard's AI Engine card shows
it too. It turns amber when the window is below 8192, and for a Homebrew service it
then has a button that sets 32,768 for you.

## Security notes

- Pairing tokens are temporary in-memory credentials for mobile and LAN clients.
- Local requests are allowed when pairing enforcement is enabled so the desktop/web UI can continue to operate.
- Graphify unlocks the graph, impact analysis, and the coverage finding. The
  runtime starts without it; those features report what is missing instead.
- Graphify is local-only in YodaMan. Cloud model provider keys are stripped from Graphify subprocesses, and full extraction forces `--backend ollama`.
- Plugin permissions are visible through `GET /api/policy`; review them before enabling third-party plugins.

## CLI health checks

Run a local Graphify health summary from the project root or installed package:

```bash
yodaman doctor --graph
```

The command reads the runtime's own `config.json` (not one in the current directory), checks each workspace's `graphify-out/graph.json`, reports active graph count, persisted freshness, orphaned nodes, and the most dependency-heavy source file.
