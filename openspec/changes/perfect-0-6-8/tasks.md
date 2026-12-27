## 1. Plugins
- [x] 1.1 Load, upload, scaffold and delete in the data folder; bundled plugins read-only; names in backticks
- [x] 1.2 Tests, including `require` of backend modules and `node --test` of the scaffold

## 2. Interface
- [x] 2.1 Nothing crosses a workspace switch
- [x] 2.2 `tests/ui/` clicks through the real components; coverage measures `src/` and `shared/`

## 3. Accuracy
- [x] 3.0 Stardust archive, task clearing, approval details, Ask, error shapes, with tests
- [x] 3.1 Drift, startup adoption, graph preview and watcher fixes, with tests

## 4. Desktop and dead weight
- [x] 4.1 Startup page reads health through the main process, with a test that starts the real shell
- [x] 4.2 Unused packages, files and functions removed, with a guard test
- [x] 4.3 Holocron VR and Lightsaber at 0.6.8

## 5. Release
- [x] 5.1 Development tools patched; one test run in the gate
- [x] 5.2 Docs checked against the code
- [x] 5.4 Every requirement read against the code by independent reviewers; each mismatch fixed with a test, or the spec corrected
- [x] 5.5 Packages are built in `website/downloads/`, tested from the zip users get, with a test for the clean-up
- [ ] 5.3 `release:verify` exits 0 on the built packages
