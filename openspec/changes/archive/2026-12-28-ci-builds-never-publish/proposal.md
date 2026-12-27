## Why
On GitHub, electron-builder tries to publish what it packages. The workflow gives it no token, so the Windows and Linux builds stopped with `GitHub Personal Access Token is not set` and no installer was kept. The website's Windows link points at that workflow.

## What Changes
- The release workflow packages with `--publish never` and only stores the files.

## Impact
- Specs: `release-and-distribution`
- Files: `.github/workflows/release.yml`, `tests/infrastructure/CiWorkflow.test.js`
- No shipped file changes.
