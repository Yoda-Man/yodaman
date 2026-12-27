## MODIFIED Requirements

### Requirement: Plugin smoke gate
`npm run test:plugins` (`scripts/plugin-smoke.js`) SHALL post each chat-invokable plugin's phrase to `POST /api/agent/task` and MUST fail if the stream contains `response_truncated` or no `"type":"tool_start"` event. It SHALL skip with exit 0 when Ollama is unreachable at its configured address.

#### Scenario: Own runtime
- **WHEN** nothing answers on `YODAMAN_SMOKE_URL` (default `http://127.0.0.1:<YODAMAN_SMOKE_PORT or 3098>`)
- **THEN** it starts `server.js` on that port, waits up to 45 seconds for `/api/health`, and stops it afterwards

#### Scenario: Workspace under test
- **WHEN** `YODAMAN_SMOKE_PROJECT` (default: the folder that holds the YodaMan repository) is not a registered workspace
- **THEN** the gate fails with `<path> is not a registered YodaMan workspace. Register it, or set YODAMAN_SMOKE_PROJECT to one that is.`

#### Scenario: Non-chat plugin skipped
- **WHEN** a plugin has no `Chat usage:` and a capability label, like holocron-vr
- **THEN** it is reported as skipped, not failed

#### Scenario: Timeout retried once
- **WHEN** a task times out after `YODAMAN_SMOKE_TASK_TIMEOUT` ms (default 300000)
- **THEN** it is retried once, and if the runtime has gone away the run aborts

### Requirement: Plugin discovery
At startup, and on every reload, the ToolBox SHALL `require()` each `.js` file directly inside the install's `plugins/`, then each one directly inside `plugins/` in the data folder (not subfolders), skipping files ending in `.test.js`, loading each afresh so an edited copy takes effect. A plugin MUST NOT take the name of one already loaded from another file. A file that fails to load MUST be logged as `toolbox_plugin_load_failed` and skipped without stopping the others.

#### Scenario: Scaffold test file ignored
- **WHEN** `<name>.test.js` sits beside `<name>.js` in a plugins folder
- **THEN** only `<name>.js` is loaded as a plugin

#### Scenario: Requiring from a user plugin
- **WHEN** a plugin in the data folder calls `require`
- **THEN** the module is looked up from the plugin's own folder first, then from the install's `plugins/`, so `../backend/...` and the app's packages work

#### Scenario: Name of a bundled plugin
- **WHEN** a file in the data folder exports `name: 'graphify'`
- **THEN** it is refused with `Plugin name graphify is taken by <path>` in the log, and the bundled plugin stays

#### Scenario: Disabled plugin not loaded
- **WHEN** the first `name:` in a file's source, in single quotes, double quotes or backticks, is in the disabled list
- **THEN** the file is not required and `toolbox_plugin_skipped_disabled` is logged

### Requirement: Plugin contract
A plugin SHALL export an object with a string `name` and an async `execute(parameters)`; `description` and `parameters` are optional and shown to the model. A plugin with no `execute` but an `onLoad` or `onEnable` function SHALL be wrapped as a lifecycle plugin. Anything else MUST be rejected.

#### Scenario: Rejections
- **WHEN** a plugin is validated
- **THEN** a non-object fails with `Plugin must export an object`, a missing name with `Plugin name is required`, and a missing execute with `Plugin <name> must export an execute function`

#### Scenario: Lifecycle wrapper
- **WHEN** a lifecycle plugin is executed
- **THEN** a `PluginAPI` for the plugin's own folder is passed to `onLoad`, then to `onEnable`, `onDisable` or `onUnload` when `_action` is `enable`, `disable` or `unload`
- **AND** the result is `{ legacy: true, name, message: "Legacy plugin loaded with full API" }`

### Requirement: Permissions
Permissions SHALL be trimmed, lowercased and de-duplicated. A missing or empty list MUST be treated as `["unrestricted"]`. Each permission MUST be on the allowlist, and an `unrestricted` plugin SHALL run only when the `allowUnrestrictedPlugins` setting is on.

#### Scenario: Allowlist
- **WHEN** a plugin declares a permission outside `read`, `write`, `command`, `network`, `search`, `unrestricted`, `graphify:read`, `agent:invoke`, `audit:write`, `task:create`, `desktop:openfile`, `storage:indexeddb`, `webxr`, `speech`, `git:read`, `upload:temp`, `filesystem:read-selected`
- **THEN** it fails with `Plugin <name> declares unsupported permissions: <list>`

#### Scenario: Unrestricted blocked
- **WHEN** an unrestricted plugin is executed with `allowUnrestrictedPlugins` off
- **THEN** the call fails with `Plugin <name> is unrestricted. Enable in Settings.`

#### Scenario: Approval from declared permissions
- **WHEN** the agent calls a plugin that declares `write`, `network`, `unrestricted`, `command`, `audit:write`, `agent:invoke` or `task:create`
- **THEN** the call pauses for approval, and a plugin whose permissions are all read-only does not

### Requirement: List plugins
`GET /api/plugins` SHALL return a JSON array of the loaded plugins, each `{ name, description, parameters, permissions, restricted, isDefault, bundled }`, where `restricted` is true unless permissions include `unrestricted` and `isDefault` is true for the five default plugins, and `bundled` is true for every plugin that ships with YodaMan. Disabled plugins MUST NOT appear.

#### Scenario: Bundled list
- **WHEN** a fresh install calls `GET /api/plugins`
- **THEN** the array holds `CodeTrooper`, `Droid-Sweep`, `Grand-Inquisitor`, `graphify`, `lightsaber` and `holocron-vr`
- **AND** `bundled` is true for all, and `isDefault` for all but `holocron-vr`

### Requirement: Upload a plugin
`POST /api/plugins` SHALL accept one multipart file in field `plugin`, a `.js` or `.zip` whose name matches `^[a-zA-Z0-9_-]+\.(js|zip)$`. It MUST be refused with 403 unless the `allowPluginUploads` setting (env `YODAMAN_ALLOW_PLUGIN_UPLOADS`) is on, and an upload MUST NOT replace an existing plugin file or take an installed plugin's name.

#### Scenario: Uploads off
- **WHEN** uploads are disabled
- **THEN** the answer is 403 `{ error: "Plugin uploads are disabled. Set YODAMAN_ALLOW_PLUGIN_UPLOADS=true only for trusted local support sessions.", code: "plugin_uploads_disabled" }`

#### Scenario: Accepted upload
- **WHEN** a valid plugin with a `permissions` array is uploaded
- **THEN** it is validated with explicit permissions required, the plugins are reloaded, and the answer is `{ message: "Plugin uploaded and loaded", name: "<file>" }`

#### Scenario: Rejected upload
- **WHEN** the plugin fails validation, for example with no permissions array (`Plugin <name> must declare a permissions array`)
- **THEN** the uploaded and extracted files are removed and the answer is 400 `{ error, code: "invalid_plugin" }`
- **AND** a request with no file gets 400 `{ error: "No file uploaded", code: "no_file" }`

#### Scenario: Where it goes
- **WHEN** an upload is accepted
- **THEN** its file is in `plugins/` in the data folder, so upgrades keep it, and nothing is written to the install folder

#### Scenario: Refused file name
- **WHEN** the file name does not match, as a `.js` or a `.zip`
- **THEN** the answer is 400 code `invalid_plugin`

#### Scenario: Name taken
- **WHEN** the upload is named `graphify.js`, or its plugin is named like an installed or disabled one
- **THEN** the answer is 409 code `plugin_exists` and nothing is installed

#### Scenario: Zip archive
- **WHEN** a `.zip` is uploaded
- **THEN** it is extracted with `unzip`, `main.js` is used if present or else the first `.js`, installed as `<archive name>.js` (never over Holocron's `plugins/main.js`), skipping symlinks, `__MACOSX`, dot folders, `._` files and anything deeper than 12 levels
- **AND** a `permissions` array from a `plugin.json` in the archive is written into the plugin source, and an archive with no `.js` fails with `No .js plugin file found in the zip archive`

### Requirement: Delete a plugin
`DELETE /api/plugins/:name` SHALL delete a loaded or disabled plugin's file from `plugins/` in the data folder, drop it from the loaded set and from the disabled list. A bundled plugin MUST NOT be deletable: its file is part of the app, and removing it breaks a signed bundle.

#### Scenario: Default plugin
- **WHEN** a client deletes `graphify`
- **THEN** the answer is 403 `{ error: "graphify is a default plugin and cannot be removed", code: "mandatory_plugin" }`

#### Scenario: Bundled plugin that is not a default
- **WHEN** a client deletes `holocron-vr`, loaded or disabled
- **THEN** the answer is 403 `{ error: "holocron-vr comes with YodaMan and cannot be removed, only disabled", code: "mandatory_plugin" }`

#### Scenario: Deleted
- **WHEN** a client deletes a loaded or disabled plugin the user added
- **THEN** its file is removed and the answer is `{ message: "Plugin deleted" }`

#### Scenario: Unknown
- **WHEN** the name is neither loaded nor disabled
- **THEN** the answer is 404 `{ error: "Plugin not found", code: "plugin_not_found" }`

### Requirement: Plugins page
The Plugins page SHALL list the loaded plugins as cards with their permissions and parameter names, offer **Install Plugin** for a `.js` or `.zip`, a refresh button, a delete button on every card that is not `bundled`, a Disable button on every card that is not `isDefault`, an Enable button for each disabled plugin, and a **Docs** view that renders the authoring guide in place with a way back.

#### Scenario: Upload feedback
- **WHEN** an upload fails
- **THEN** the page shows `Upload failed: <error>` for 3 seconds

#### Scenario: Delete confirm
- **WHEN** the user clicks a card's delete button
- **THEN** the page asks `Are you sure you want to remove the '<name>' plugin?` before calling `DELETE /api/plugins/:name`

### Requirement: Enable and disable
`POST /api/plugins/:name/disable` SHALL add the name to the disabled list, call `onDisable` when it is a lifecycle plugin that has one, unload it and save `plugins.json` in the data folder as `{ "disabled": [...] }`. `POST /api/plugins/:name/enable` SHALL remove it from that list, save, and reload plugins. The defaults MUST NOT be disabled. `GET /api/plugins/disabled` SHALL return the disabled names as a JSON array.

#### Scenario: Disable
- **WHEN** a client disables `holocron-vr`
- **THEN** the answer is `{ message: "Plugin holocron-vr disabled", name, disabled: true }` and the name is written to `plugins.json`

#### Scenario: Default refused
- **WHEN** a client disables `lightsaber`
- **THEN** the answer is 403 with `lightsaber is a default plugin and cannot be disabled` and code `mandatory_plugin`

#### Scenario: Enable
- **WHEN** a client enables a disabled plugin
- **THEN** the answer is `{ message: "Plugin <name> enabled", name, enabled: true }`
- **AND** a name that is neither loaded nor disabled gets 404 `Plugin not found` with code `plugin_not_found`

#### Scenario: Failing onDisable hook
- **WHEN** a plugin's `onDisable` throws
- **THEN** the failure is logged, and the plugin is still unloaded and disabled

#### Scenario: Disabled list survives restart
- **WHEN** the runtime starts and `plugins.json` holds `disabled`
- **THEN** those plugins are not loaded
