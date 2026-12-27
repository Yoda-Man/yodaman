## MODIFIED Requirements

### Requirement: Middleware order
The app SHALL apply, in order: security headers, CORS for loopback origins only, the request id, the request logger, the JSON body parser, static files from `dist/` when that folder exists, the API router at `/api`, the error handler, and the single-page fallback `GET /*splat`. The API router SHALL treat a request with no JSON body as an empty body `{}`, and MUST end with a JSON 404 so no `/api` path reaches the fallback.

#### Scenario: Security headers
- **WHEN** any response is sent, including an error from the JSON body parser
- **THEN** it carries `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`
- **AND** `Content-Security-Policy: default-src 'self'; img-src 'self' data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' http://localhost:* http://127.0.0.1:*`

#### Scenario: Static UI
- **WHEN** `dist/` exists at startup
- **THEN** its files are served and `serving_production_frontend` is logged

### Requirement: Error shapes
Route errors SHALL be JSON `{ error, code }` from `jsonError`. An error that reaches the app error handler with a 4xx status, such as malformed JSON, SHALL answer that status with code `invalid_request`; any other SHALL answer 500 `{ error, requestId, code: "http_unhandled_error" }` and be logged as `http_unhandled_error` with severity `critical`.

#### Scenario: Validation helpers
- **WHEN** `validateString` gets a missing or blank value for `path`
- **THEN** it throws status 400 with `path must be a non-empty string`
- **AND** a value over its limit gives `<name> must be <max> characters or fewer`, and `resolveUserPath` rejects a null byte with `<name> cannot contain null bytes`

#### Scenario: Unhandled error
- **WHEN** a handler throws
- **THEN** the response includes the request's `requestId`, matching its `X-Request-Id` header

#### Scenario: Malformed JSON
- **WHEN** `POST /api/ask` is sent with the body `{bad`
- **THEN** the answer is 400 `{ error, requestId, code: "invalid_request" }`, and a body over the limit is 413

#### Scenario: No JSON body
- **WHEN** `PUT /api/settings`, `POST /api/pairing/revoke` or `POST /api/agent/approve` is sent with no body
- **THEN** the answer is the route's own 400 with a `code` (`invalid_settings`, `invalid_token`, `invalid_task_id`), not a 500

### Requirement: Development start
`npm start` (`node start.js`) SHALL check that `ctx --version`, Graphify `--help` and `ollama --version` succeed, then run `npm run dev`, which runs the server and the Vite client together. A failed check SHALL exit 1.

#### Scenario: Graphify outside PATH
- **WHEN** `YODAMAN_GRAPHIFY_BIN` is set
- **THEN** that file is used; otherwise `~/Library/Python/*/bin/graphify`, else `graphify`
- **AND** on failure the script prints `Install it with: python3 -m pip install --user graphifyy` (with `--break-system-packages` on macOS)
