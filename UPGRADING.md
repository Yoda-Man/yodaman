# Upgrading and uninstalling

## Upgrading

Upgrade in place:

```bash
npm install -g yodaman@latest   # or, with Homebrew: brew upgrade yodaman
```

If you use the desktop app, download the new `.dmg`, `.AppImage` or Windows
installer and replace the old one. If you run from source, `git pull && npm install`.

Restart the runtime afterwards so the new version is the one serving requests.
Anything connected over MCP picks up the new server the next time it spawns it;
no client configuration changes across 0.5.x and 0.6.x.

### Coming from 0.6.7 or older to 0.6.8

**If you added a plugin, copy it before you upgrade.** Up to 0.6.7, plugins you
uploaded, created with `yodaman create-plugin` or dropped in by hand were kept in
the install's own `plugins` folder, which the upgrade replaces. From 0.6.8 they live
in `plugins/` in your data folder, and every later upgrade keeps them.

1. Copy your plugin files out of the old install's `plugins` folder. For the npm
   package that is `$(npm root -g)/yodaman/plugins`. Leave the bundled ones behind
   (they are listed in [plugins/README.md](plugins/README.md#bundled-plugins)).
2. Put them in the data folder's `plugins` folder, and create it if it is missing:
   `~/Library/Application Support/YodaMan/plugins` on macOS,
   `%APPDATA%\YodaMan\plugins` on Windows, `~/.config/YodaMan/plugins` on Linux,
   or `$YODAMAN_DATA_DIR/plugins`.
3. Upgrade, then start YodaMan.

You can also keep your plugin files anywhere and upload them again after the
upgrade. The desktop app carries its own copy of the runtime, so replace the app
itself with the 0.6.8 version too.

Bundled plugins can no longer be deleted, and a plugin you add cannot use a bundled
plugin's name.

### Coming from 0.6.6 to 0.6.7

Nothing needs doing by hand. What changes:

- **The list of disabled plugins moves to the data folder**, as `plugins.json`
  beside `config.json`. The first start copies it once from the old
  `config.json` in the install's `plugins` folder, so a plugin you disabled stays
  disabled through this and every later upgrade.
- **Scripts that call the API directly** may see different answers. Git
  commit, push, pull and new branch, every Stardust route, `/api/ask`,
  `/api/reindex` and `/api/readiness` refuse a folder you have not added
  (`404 workspace_not_registered`). Every error is JSON with a `code`, including
  ones that used to be plain text. `POST /api/agent/approve` approves only on
  the JSON value `true`. `DELETE /api/audit` works only from this computer.
- **A plugin that calls `api.fetch`** must declare the `network` permission
  (or `unrestricted`).

### Coming from 0.5.x to 0.6.x

Two things need doing once:

- **Node.js 24 or later** is required from 0.6.2 (`engines` says `>=24`).
- **Context Expert is now the `yodaman-ctx` package** (from 0.6.1), version
  1.3.4 or later. It keeps the `ctx` command and the `~/.ctx` index, so nothing
  is re-indexed. An older `ctx`, or the original `@contextexpert/cli`, is
  reported as missing; run `yodaman setup` (or Repair on the Dashboard) to
  install the current release.

### Where your settings and history live (0.5.9 and later)

`config.json` (settings and the workspace list) and `yodaman.db` (task
history and the audit log) used to sit inside the install folder, so every
upgrade of the desktop app or the npm package erased them. From 0.5.9 they
live in your per-user data folder:

| System | Folder |
| --- | --- |
| macOS | `~/Library/Application Support/YodaMan` |
| Windows | `%APPDATA%\YodaMan` |
| Linux | `$XDG_CONFIG_HOME/YodaMan` (usually `~/.config/YodaMan`) |

The Dashboard shows both paths under **Your Data**. Set `YODAMAN_DATA_DIR` to
use another folder.

The first time 0.5.9 starts, it copies both files from the install folder if
they are there and the data folder does not already have them. They are
copied, never moved, so an older version run again still finds its own. A
desktop app replaced by the upgrade has already lost its copy; running from
source or from a folder you kept, they come across.

### Do I need to re-index?

**No.** There is no index or graph schema version, and nothing about the on-disk
formats changed across 0.5.x and 0.6.x — your existing index stays valid.

One exception, worth doing once if it applies to you:

> **If you first indexed with 0.5.0 or earlier**, that version indexed YodaMan's
> own generated `.yodaman-doc-chunks` directory as if it were your documentation.
> The fix landed in 0.5.1. Existing entries are not removed retroactively, so a
> rebuild clears them out and slightly improves search results. Delete
> `.yodaman-doc-chunks/` and `graphify-out/` from the workspace and re-index.

### If something looks wrong after upgrading

Force a clean rebuild of a single workspace by deleting its generated
directories and re-indexing:

```bash
rm -rf .yodaman-doc-chunks graphify-out
```

`graphify-out` is regenerated; `.yodaman-doc-chunks` is not, since 0.5.8
no longer writes it. Neither contains anything you wrote — see the table below
for what is generated versus what is yours.

## Uninstalling

YodaMan is local-first, so removing it is a matter of deleting files. Nothing
was uploaded anywhere and there is no account to close.

### See exactly what would be removed

```bash
yodaman uninstall
```

That is a **dry run** — it lists every path it would delete and changes nothing.
Add `--yes` to actually remove them.

It never touches `openspec/` (your specs), your source code, or your Ollama
service config — the last is only ever offered for you to restore by hand,
because YodaMan's backup is the only copy of your original.

The manual route below does the same thing, if you would rather see it yourself.

### 1. Remove the program

```bash
npm uninstall -g yodaman   # or, with Homebrew: brew uninstall yodaman
```

For the desktop app, delete `YodaMan.app` (macOS) or the `.AppImage` (Linux),
or uninstall it from Windows Settings.

This also removes any state an older version left inside the install
directory: `config.json` and `yodaman.db` from before 0.5.9,
`sessions.json` from before 0.6.4, and the disabled-plugins `config.json` in
its `plugins` folder from before 0.6.7. Plugins you added before 0.6.8 are in that
`plugins` folder too, so copy out any you want to keep. From 0.6.4 every state file, chat sessions
included, lives in the data folder below; the first start copies an older
install's `sessions.json` across.

### 2. Remove state kept outside the install directory

| Location | What it is |
| --- | --- |
| Your data folder (see [above](#where-your-settings-and-history-live-059-and-later)): `config.json`, `yodaman.db`, `sessions.json`, `plugins.json` and the `plugins` folder, plus `audit-log.json`, `audit-log.jsonl`, `task-history.json` and `task-history.jsonl` if SQLite was ever unavailable | Your settings, workspace list, task history, audit log, chat history, disabled plugins and the plugins you added. `yodaman uninstall` lists each one that exists. |
| `~/.yodaman/logs` | Runtime logs. The whole `~/.yodaman` directory can go. |
| `<workspace>/.yodaman-doc-chunks/` | Generated document chunks, left by versions before 0.5.8. |
| `<workspace>/graphify-out/` | Graphify's knowledge graph and AST cache, one per indexed workspace. |

```bash
rm -rf ~/.yodaman
```

Then, in each workspace you indexed:

```bash
rm -rf .yodaman-doc-chunks graphify-out
```

If you set a custom `YODAMAN_LOG_DIR`, `YODAMAN_DATA_DIR`,
`YODAMAN_CONFIG_PATH` or `YODAMAN_DB_PATH`, remove those locations too.

### 3. macOS only — if you changed the Ollama context length from YodaMan

That setting edits Ollama's launchd service, and YodaMan keeps a backup of the
original next to it:

```
~/Library/LaunchAgents/homebrew.mxcl.ollama.plist.yodaman-backup
```

To restore Ollama to how it was before YodaMan touched it, move that backup back
over `homebrew.mxcl.ollama.plist` and restart the service. If you never changed
the context length from inside YodaMan, this file will not exist.

### 4. Disconnect it from your other agents

Remove the `yodaman` entry from any MCP client you configured.
`docs/guides/mcp.md` lists where each client keeps that file — for Claude Code:

```bash
claude mcp remove yodaman
```

### What is *not* YodaMan's to delete

**`openspec/`** in your workspace holds your specs. YodaMan writes there only when you
ask it to: Initialize Project, Propose, Archive, and drafts you approved. `yodaman
uninstall` never deletes it. Leave it alone unless you no longer want your specs.

Uninstalling leaves your source code alone. In a workspace, YodaMan writes on its own
only to the generated directories listed above. Everything else it changed there, you
asked for or approved.
