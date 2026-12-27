## Why
At startup YodaMan adopted every project Context Expert already knew and indexed each one again with `--force`, though ctx had just listed them as indexed. A first start could keep the computer busy for many minutes. Release gates and tests that start a runtime hit it too: it was why the suite took up to 270 seconds and timed out at random.

## What Changes
- Adopted projects are not indexed again. Only a missing graph is built, one project at a time.
- Tests that start a runtime without needing search use a `ctx` that fails.
- Jest allows 30 seconds a test; `/health` unit tests no longer start the real `ctx`.

## Capabilities
### New Capabilities
None.
### Modified Capabilities
- `workspace-registration`

## Impact
`server.js`, `tests/helpers/brokenCtx.js`, tests that start the runtime.
