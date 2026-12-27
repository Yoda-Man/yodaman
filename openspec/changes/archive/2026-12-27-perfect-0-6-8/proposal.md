## Why
0.6.8 must ship with no known defect. A second review, this time also using the real app, found these.

- Plugins the user added were saved inside the app and lost on every upgrade.
- Disabling Holocron VR did not survive a restart: its name is written in backticks, which was not recognised.
- Deleting a bundled plugin removed a file from the signed app.
- One workspace's chat, board or graph could appear in another, and the chat was then saved there.
- Drift called files that exist, build output and the word "Node.js" stale references. All 35 it reported for this repository were wrong.
- Startup added workspaces for deleted and temporary folders that Context Expert still listed.
- The graph preview listed one-letter names from minified libraries.
- Copying an installer or archive into a workspace indexed it again.
- Coverage counted neither `src/` nor `shared/`, and the interface had no test that clicked anything.
- Stardust Archive never finished for a change with spec deltas: the CLI asked a question nobody could answer.
- Clearing the task history while an approval was pending left that task waiting for ever.
- VS Code and the phone asked for approval of a command without showing the command.
- A Graphify failure failed the whole of Ask, and malformed JSON was reported as a crash.
- The advice for a small context window did nothing, and the app had no way to disable a plugin.
- Development tools had known advisories.
- The desktop app never opened by itself: the runtime refused the startup page's health check, so every user had to press Continue.
- Unused packages, files and functions had piled up.
- Reading all 17 specs against the code found more: an unreadable `config.json` was overwritten by the next change, `node --eval=1` passed the inline-code check, audit entries held patch text, a failed audit clear said it had worked, `npx` could download an unrelated package called `openspec`, and Git history was wrong for a workspace inside a larger repository.

## What Changes
- User plugins live in the data folder; bundled ones are read-only.
- Each fault above is fixed and has a test that fails without the fix.
- Interface tests mount the real components, and the interface has its own coverage floor.
- `npm audit` is clean for development tools too, and is a CI and release check.
- `release:verify` runs the suite once, not twice.
- Packages are built straight into `website/downloads/`; the `release/` folder is gone.
- The startup page asks the main process for the runtime's health.
- `autoprefixer`, `postcss` and `nodemon` are gone, with every file and function nothing used. All bundled plugins are at 0.6.8.

## Impact
Plugins added to 0.6.7 or older must be copied to the new folder once, before upgrading (`UPGRADING.md`).
