# YodaMan Plugin API Reference

A plugin is a CommonJS `.js` file. At start-up the runtime loads every `.js` file
directly in two folders, and offers each valid one to the agent as a tool
(`backend/infrastructure/ToolBox.js`). Subfolders and `*.test.js` files are skipped.

1. This folder, inside the install. It holds the bundled plugins, and an upgrade
   replaces it.
2. `plugins/` in your YodaMan data folder. It holds the plugins you add, and
   upgrades keep it.

| System | Your plugins folder |
| --- | --- |
| macOS | `~/Library/Application Support/YodaMan/plugins` |
| Windows | `%APPDATA%\YodaMan\plugins` |
| Linux | `~/.config/YodaMan/plugins` |
| Any, with `YODAMAN_DATA_DIR` set | `$YODAMAN_DATA_DIR/plugins` |

A plugin in either folder can use `require('../backend/...')` and YodaMan's own npm
packages.

## The contract

| Export | Required | Notes |
| --- | --- | --- |
| `name` | yes | A string. The tool name the agent calls. |
| `execute(parameters)` | yes | An async function returning the result. A file that exports `onLoad` or `onEnable` instead is wrapped as a legacy plugin. |
| `permissions` | for uploads | An array of strings. A plugin with no permissions, or an empty list, is treated as `unrestricted`, which does not run unless **Unrestricted Plugins** is on in Settings. |
| `description`, `parameters` | no | Shown to the model in the tool list. |

Permissions must come from this list, or the plugin is rejected: `read`,
`write`, `command`, `network`, `search`, `unrestricted`, `graphify:read`,
`agent:invoke`, `audit:write`, `task:create`, `desktop:openFile`,
`storage:indexeddb`, `webxr`, `speech`, `git:read`, `upload:temp`,
`filesystem:read-selected`.

A plugin that declares `write`, `network`, `unrestricted`, `command`,
`audit:write`, `agent:invoke` or `task:create` pauses for your approval every time
the agent calls it (`SAFE_PERMISSIONS` in `shared/toolCapabilities.js`). A plugin
cannot take the name of a built-in tool or of a plugin that is already loaded.
Bundled plugins load first, so theirs are always taken.

Permissions are declarative. A plugin runs inside the runtime with full Node.js
access, so a permission says what the plugin intends and drives the approval
gate; it is not a sandbox. Install only plugins you trust. The plugin API
enforces one permission itself: `api.fetch` to another host works only for a
plugin that declares `network` or `unrestricted`. A path such as
`/api/graphify/status` calls the local YodaMan runtime and needs no permission.

## Adding a plugin

`yodaman create-plugin <name>` writes `<name>.js`, a test beside it, and an entry
to fill in in a `README.md`, all in your plugins folder. Run the test with the
`node --test "<file>"` command it prints. The name must start with a letter and hold
only letters, digits, `-` and `_`, at most 64 characters.

To add a plugin by hand, put its `.js` file in your plugins folder. Restart YodaMan
to load a plugin added either way.

Uploading a plugin from the app is off by default. Turn on **Plugin Uploads** in
Settings, or set `YODAMAN_ALLOW_PLUGIN_UPLOADS=true`. An upload is a `.js` file
or a `.zip`; from a zip, `main.js` is used if present, otherwise the first `.js`
file, and it is installed in your plugins folder as `<archive name>.js`. It loads at
once. A `permissions` array in a
`plugin.json` inside the zip is applied. Uploads must declare `permissions`. An
upload may not replace an installed plugin, by file name or by plugin name;
delete the old one first.

To delete a plugin you added, use its remove button on the Plugins page or
`DELETE /api/plugins/<name>`. To switch one off or on, use its **Disable** or **Enable**
button on the Plugins page, or `POST /api/plugins/<name>/disable` and `/enable`. Disabling keeps the
file. The list of disabled plugins is kept in
`plugins.json` in the YodaMan data folder, so it survives upgrades. A disabled
plugin is not shown on the Plugins page, but the API can still delete it.

## Bundled plugins

None of these can be deleted. The first five cannot be disabled either.

| Plugin | File | Permissions |
| --- | --- | --- |
| `graphify` | `plugins/graphify.js` | `read`, `search` |
| `Grand-Inquisitor` | `plugins/Grand-Inquisitor.js` | `read` |
| `CodeTrooper` | `plugins/CodeTrooper.js` | `read` |
| `Droid-Sweep` | `plugins/Droid-Sweep.js` | `read` |
| `lightsaber` | `plugins/lightsaber.js` | `read`, `search` |
| `holocron-vr` | `plugins/main.js` (manifest `plugins/plugin.json`) | see `plugin.json` |
