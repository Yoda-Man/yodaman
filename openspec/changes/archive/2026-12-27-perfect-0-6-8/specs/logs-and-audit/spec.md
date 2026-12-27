## MODIFIED Requirements

### Requirement: Audit storage
The audit log SHALL be stored in the `audit_logs` table of `yodaman.db` (columns `id`, `timestamp`, `entry`). When SQLite is not available, or a SQLite write fails, it SHALL append to `audit-log.jsonl` and rewrite `audit-log.json` in the data folder. The list in memory SHALL be capped at 500 entries, and only the newest 500 SHALL be loaded.

#### Scenario: Load at start
- **WHEN** the runtime starts with SQLite available
- **THEN** entries are loaded from `audit_logs` in timestamp order
- **AND** without SQLite they come from the last 500 lines of `audit-log.jsonl`, else from `audit-log.json`

## ADDED Requirements

### Requirement: Audit entries hold no file contents
Before an entry is stored, parameters named `content`, `oldText` or `newText` SHALL be redacted, and results SHALL be reduced to sizes: long strings, `content`, `stdout` and `stderr` to their length, and lists to `[<n> results]`, at any depth.

#### Scenario: Approved patch
- **WHEN** an approved `applyPatch` is recorded
- **THEN** the entry names the file and holds neither the old nor the new text

### Requirement: A failed clear is reported
When the audit log cannot be cleared, `DELETE /api/audit` SHALL answer 500 with `code` `audit_clear_failed`, and MUST NOT report success.

#### Scenario: Database locked
- **WHEN** the delete fails
- **THEN** the answer is 500 `The audit log could not be cleared: <reason>`
