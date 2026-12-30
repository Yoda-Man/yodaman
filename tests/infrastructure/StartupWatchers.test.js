const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pathWithBrokenCtx = require('../helpers/brokenCtx');

/**
 * Registered workspaces are watched even when ctx is unavailable at startup.
 *
 * server.js used to start the file watchers only after `ctx list` succeeded,
 * so with ctx missing or broken no workspace was watched at all: edits went
 * unnoticed until a restart with ctx working. A stand-in `ctx` that always
 * fails is put first on PATH, and the runtime must still watch the workspace.
 */
describe('Startup watchers', () => {
    let root;

    beforeAll(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-startup-watch-'));
        fs.mkdirSync(path.join(root, 'workspace'));
        fs.mkdirSync(path.join(root, 'data'));
        fs.writeFileSync(path.join(root, 'data', 'config.json'), JSON.stringify({
            watchedDirectories: [path.join(root, 'workspace')],
            removedDirectories: []
        }));
    });

    afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

    /** Start the runtime with this `ctx`, and return what it logged until it was up. */
    async function startWith(ctxPath, enough = 'startup_health_summary', { port = '0', whileUp } = {}) {
        const child = spawn(process.execPath, [path.resolve(__dirname, '../../server.js')], {
            env: {
                ...process.env,
                PATH: ctxPath,
                YODAMAN_PORT: String(port),
                YODAMAN_DATA_DIR: path.join(root, 'data'),
                YODAMAN_CONFIG_PATH: path.join(root, 'data', 'config.json'),
                YODAMAN_LOG_TO_FILE: 'false'
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });

        let output = '';
        const finished = new Promise((resolve) => {
            const check = (d) => {
                output += d.toString();
                if (output.includes(enough)) resolve();
            };
            child.stdout.on('data', check);
            child.stderr.on('data', check);
            setTimeout(resolve, 45000);
        });
        await finished;
        try { await whileUp?.(); } finally { child.kill('SIGTERM'); }
        return output;
    }

    test('a registered workspace is watched although ctx list fails', async () => {
        const output = await startWith(pathWithBrokenCtx(root));

        // Inputs were real: ctx was the failing stand-in, and the sync did fail.
        expect(output).toContain('startup_sync_failed');
        expect(output).toMatch(/"message":"watcher_initialized".*workspace/);
    }, 60000);

    test('a project ctx already knows is adopted without indexing it again', async () => {
        const known = path.join(root, 'known');
        fs.mkdirSync(path.join(known, 'graphify-out'), { recursive: true });
        fs.writeFileSync(path.join(known, 'graphify-out', 'graph.json'), '{"nodes":[],"links":[]}');
        const bin = path.join(root, 'listing-ctx');
        const calls = path.join(root, 'ctx-calls');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'ctx'), `#!/bin/sh\necho "$1" >> "${calls}"\n[ "$1" = list ] && echo '{"projects":[{"name":"known","path":"${known}"}]}'\nexit 0\n`, { mode: 0o755 });

        const output = await startWith(`${bin}${path.delimiter}${process.env.PATH}`);

        expect(output).toContain('config_synced_from_ctx');          // it was adopted
        expect(fs.readFileSync(calls, 'utf8')).toMatch(/^list$/m);   // through this ctx
        expect(fs.readFileSync(calls, 'utf8')).not.toMatch(/^index$/m);
        expect(output).not.toContain('index_queue_added');
    }, 60000);

    test('malformed JSON is the caller\'s 400 with a request id, not a server crash', async () => {
        const port = await new Promise((resolve) => {
            const probe = require('net').createServer().listen(0, '127.0.0.1', () => {
                const free = probe.address().port;
                probe.close(() => resolve(free));
            });
        });
        let response, body;
        const output = await startWith(pathWithBrokenCtx(root), undefined, {
            port,
            whileUp: async () => {
                response = await fetch(`http://127.0.0.1:${port}/api/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
                body = await response.json();
            }
        });
        expect(response.status).toBe(400);
        expect(body).toMatchObject({ code: 'invalid_request', requestId: response.headers.get('x-request-id') });
        expect(output).not.toContain('http_unhandled_error');
    }, 60000);

    test('a deleted or temporary folder that ctx still lists is not added as a workspace', async () => {
        const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-approval-'));
        const bin = path.join(root, 'stale-ctx');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'ctx'), `#!/bin/sh\n[ "$1" = list ] && echo '{"projects":[{"name":"gone","path":"${path.join(root, 'gone')}"},{"name":"t","path":"${temp}"}]}'\nexit 0\n`, { mode: 0o755 });
        try {
            const output = await startWith(`${bin}${path.delimiter}${process.env.PATH}`);
            expect(output).toContain('startup_sync_completed');
            const { watchedDirectories } = JSON.parse(fs.readFileSync(path.join(root, 'data', 'config.json'), 'utf8'));
            expect(watchedDirectories).not.toContain(path.join(root, 'gone'));
            expect(watchedDirectories).not.toContain(temp);
            expect(output).not.toContain('startup_graphify_build_failed');
        } finally {
            fs.rmSync(temp, { recursive: true, force: true });
        }
    }, 60000);
});
