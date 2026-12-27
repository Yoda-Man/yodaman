## MODIFIED Requirements

### Requirement: Desktop distribution builds
`npm run desktop:dist` SHALL run `build`, `test:render`, `electron-builder --config electron-builder.json`, `test:packaged` and `website:downloads` in order. `desktop:dist:all` SHALL build macOS arm64, run `test:packaged`, then build Linux x64, then run `website:downloads`. Output SHALL go to `website/downloads/`.

#### Scenario: Render smoke first
- **WHEN** either dist script runs
- **THEN** `test:render` runs `jest tests/electron/DesktopRenderSmoke.test.js tests/electron/GraphRenderSmoke.test.js` before any packaging

#### Scenario: Builder config
- **WHEN** electron-builder runs
- **THEN** it uses app id `africa.criticalpath.yodaman`, product name `YodaMan`, `asar: false`, `main` set to `electron/main.js`, and packs `electron`, `backend`, `shared`, `dist`, `plugins`, `public`, `server.js`, `config.example.json`, `package.json` and `node_modules`
- **AND** targets are `dmg`, `zip`, `dir` on macOS, `nsis`, `zip`, `dir` on Windows and `AppImage`, `zip`, `dir` on Linux

#### Scenario: CI release builds
- **WHEN** a `v*` tag is pushed or `.github/workflows/release.yml` is run by hand
- **THEN** each platform is built on its native runner with Node 24 and `CSC_IDENTITY_AUTO_DISCOVERY: false`
- **AND** electron-builder runs with `--publish never`, so the files are only stored as workflow artifacts
- **AND** the Windows job fails with `Installer is only <n> MB — the payload was not embedded. Refusing to publish.` when the `.exe` is under 50 MB
