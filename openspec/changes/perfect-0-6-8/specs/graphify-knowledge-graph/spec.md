## MODIFIED Requirements

### Requirement: Graph map preview
`GET /api/graphify/map?path=<workspace>&limit=<n>&rank=<order|degree>` SHALL return a bounded, read-only view of the graph. It MUST NOT build or write anything, and MUST leave out nodes whose source file no longer exists or is minified (`*.min.js`, `.mjs`, `.cjs` or `.css`), and their links.

#### Scenario: Shape
- **WHEN** the map is requested
- **THEN** the response is `{ graphPath, totalNodes, totalLinks, missingFileNodes, communities, nodes, links }`
- **AND** nodes have `id`, `label`, `community`, `fileType`, `sourceFile` and `sourceLocation`, and links have `source`, `target`, `relation`, `confidence`, `sourceFile` and `sourceLocation`

#### Scenario: Limits
- **WHEN** `limit` is omitted or not a positive number
- **THEN** 80 nodes are used, any limit is capped at 10000, and links are capped at twice the limit (six times with `rank=degree`)
- **AND** `rank=degree` picks the most connected nodes first with ties in file order, and any other value uses file order

#### Scenario: No graph
- **WHEN** `graph.json` does not exist
- **THEN** the response is 500 `Graphify graph not found: <graphPath>` with `code` `graphify_map_failed`

### Requirement: Graph status and freshness
`status(path)` SHALL report `available` (true only when the resolved binary is a file that can start; a bare `graphify` counts only when it is found on PATH), `binary`, `graphPath`, `reportPath`, `graphExists`, `reportExists`, `graphUpdatedAt`, `reportUpdatedAt`, `artifacts` and the reconciled `build`. `freshness(path)` SHALL add `latestSourceUpdatedAt` and `stale`, which is true when no graph exists or, when sources are scanned, a source file is newer than `graph.json`.

#### Scenario: Source scan
- **WHEN** sources are scanned
- **THEN** the walk skips ignored directories and symlinks, stops at depth 12, and its result is cached per workspace for 10 seconds

#### Scenario: No Graphify installed
- **WHEN** `YODAMAN_GRAPHIFY_BIN` names a file that does not exist, or the lookup falls back to a bare `graphify` that is not on PATH
- **THEN** `status(path).available` is `false`

#### Scenario: Status route
- **WHEN** a client calls `GET /api/graphify/status?path=<workspace>`
- **THEN** the response is `freshness(path)`, so Graph Studio's `Graph stale` label shows when the source is newer than the graph
