## MODIFIED Requirements

### Requirement: Startup sync
At startup the server SHALL watch each directory in `config.json` whether or not ctx works, then read `ctx list --json`, add and watch every ctx project not removed or already watched, and save the config when it changed. A failure MUST be logged as `startup_sync_failed` and not stop the server. An unreadable `config.json` MUST NOT be overwritten.

#### Scenario: New ctx project found
- **WHEN** ctx lists `/w/other`, which is neither watched nor removed
- **THEN** it is added and saved, `config_synced_from_ctx` is logged, and it is not indexed again
- **AND** a Graphify graph is built if it has none, one project at a time

#### Scenario: Counts for health
- **WHEN** the sync finishes
- **THEN** the health state records `projects` (watched count) and `indexed` (watched paths ctx lists) and sets `syncComplete` to true

#### Scenario: ctx unavailable
- **WHEN** `ctx list` fails at startup
- **THEN** `startup_sync_failed` is logged and every registered workspace is still watched
