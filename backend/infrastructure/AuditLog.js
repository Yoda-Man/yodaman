const fs = require('fs');
const { db, useSqlite } = require('./Database');
const { dataFile } = require('./DataPaths');
const logger = require('./Logger');

const AUDIT_FILE = dataFile('audit-log.json');
const AUDIT_JSONL_FILE = dataFile('audit-log.jsonl');
const MAX_ENTRIES = 500;

class AuditLog {
    constructor() {
        this.entries = [];
        this.load();
    }

    load() {
        if (useSqlite && db) {
            try {
                const stmt = db.prepare(`SELECT entry FROM audit_logs ORDER BY timestamp DESC LIMIT ${MAX_ENTRIES}`);
                const rows = stmt.all();
                this.entries = rows.map((row) => JSON.parse(row.entry)).reverse();
                return;
            } catch (err) {
                logger.error('auditlog_sqlite_load_failed', err);
                this.entries = [];
            }
        }

        if (fs.existsSync(AUDIT_JSONL_FILE)) {
            try {
                this.entries = fs.readFileSync(AUDIT_JSONL_FILE, 'utf8')
                    .split('\n')
                    .filter(Boolean)
                    .map((line) => JSON.parse(line))
                    .slice(-MAX_ENTRIES);
                return;
            } catch (err) {
                logger.error('auditlog_jsonl_load_failed', err);
                this.entries = [];
            }
        }

        if (!fs.existsSync(AUDIT_FILE)) return;

        try {
            this.entries = JSON.parse(fs.readFileSync(AUDIT_FILE, 'utf8'));
        } catch (err) {
            logger.error('auditlog_load_failed', err);
            this.entries = [];
        }
    }

    save() {
        fs.writeFileSync(AUDIT_FILE, JSON.stringify(this.entries.slice(-MAX_ENTRIES), null, 2));
    }

    append(item) {
        fs.appendFileSync(AUDIT_JSONL_FILE, `${JSON.stringify(item)}\n`);
    }

    record(entry) {
        const item = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
            timestamp: new Date().toISOString(),
            ...entry
        };

        this.entries.push(item);
        if (this.entries.length > MAX_ENTRIES) {
            this.entries = this.entries.slice(-MAX_ENTRIES);
        }

        if (useSqlite && db) {
            try {
                const stmt = db.prepare('INSERT INTO audit_logs (id, timestamp, entry) VALUES (?, ?, ?)');
                stmt.run(item.id, item.timestamp, JSON.stringify(item));
                return item;
            } catch (err) {
                logger.error('auditlog_sqlite_record_failed', err);
            }
        }

        this.append(item);
        this.save();
        return item;
    }

    list(limit = 100) {
        return this.entries.slice(-Number(limit || 100)).reverse();
    }

    /** Throws when the stored log cannot be cleared, so nobody is told it was. */
    clear() {
        if (useSqlite && db) {
            db.exec('DELETE FROM audit_logs');
            this.entries = [];
        } else {
            fs.writeFileSync(AUDIT_JSONL_FILE, '');
            this.entries = [];
            this.save();
        }
    }
}

module.exports = new AuditLog();
