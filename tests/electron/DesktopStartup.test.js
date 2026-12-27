/**
 * The desktop shell itself, started as a user starts it. The render probe loads
 * the dashboard directly, so it could not see that the startup page never left:
 * its health check was refused as a cross-site request, and every user had to
 * press Continue.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const hasDisplay = process.platform !== 'linux' || Boolean(process.env.DISPLAY);

(hasDisplay ? test : test.skip)('the startup page opens the dashboard by itself once everything is ready', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-startup-'));
    const ok = { ok: true };
    const pending = { ok: null, message: 'not checked' };
    let polls = 0;
    let opened;
    const dashboard = new Promise((resolve) => { opened = resolve; });
    // Like the real runtime: no CORS header for the startup page's "null" origin.
    const runtime = http.createServer((req, res) => {
        if (req.url === '/') { opened(true); return res.end('<title>dashboard</title>'); }
        res.setHeader('Content-Type', 'application/json');
        if (req.url !== '/api/health') return res.end('{}');
        // Like a real first start: the first answers come before every check is done.
        const ready = ++polls > 2;
        const check = ready ? ok : pending;
        return res.end(JSON.stringify({
            status: ready ? 'ok' : 'starting', started: ready,
            checks: { node: ok, graphify: ok, ollama: check, ctx: check, openspec: check, config: check, runtime: ok }
        }));
    });
    await new Promise((resolve) => runtime.listen(0, '127.0.0.1', resolve));

    const shell = spawn(require('electron'), [`--user-data-dir=${workDir}`, path.resolve(__dirname, '../../electron/main.js')], {
        env: { ...process.env, YODAMAN_PORT: String(runtime.address().port) }, stdio: 'ignore'
    });
    const exited = new Promise((resolve) => shell.once('exit', resolve));
    let timer;
    try {
        const late = new Promise((resolve) => { timer = setTimeout(() => resolve(false), 20000); });
        expect(await Promise.race([dashboard, late])).toBe(true);
    } finally {
        clearTimeout(timer);
        shell.kill('SIGKILL');
        await exited;
        runtime.closeAllConnections();
        await new Promise((resolve) => runtime.close(resolve));
        fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5 });
    }
}, 40000);
