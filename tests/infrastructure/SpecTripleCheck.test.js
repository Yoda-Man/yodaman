/** Faults found by reading every requirement against the code (0.6.8). */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '../..');
let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-triple-')); });
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

test('OpenSpec that cannot start is not reported as installed', async () => {
    const wrapper = require('../../backend/stardust/StardustWrapper');
    jest.spyOn(wrapper, '_resolveBinary').mockResolvedValue(path.join(dir, 'no-such-openspec'));
    const { installed, version, errors } = await wrapper.diagnose(dir);
    expect({ installed, version: version || null }).toEqual({ installed: false, version: null });
    expect(errors.length).toBeGreaterThan(0);
});

test('without OpenSpec, npx may use a project copy but never download one', async () => {
    const wrapper = require('../../backend/stardust/StardustWrapper');
    jest.spyOn(wrapper, '_resolveBinary').mockResolvedValue('npx');
    expect(await wrapper._buildArgs(['list'])).toEqual(['--no', 'openspec', 'list']);
});

test('a file newer than the graph, cited by name from a subfolder, is not stale', () => {
    const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
    write('openspec/specs/a/spec.md', '`NewFile.js` does it, and `GoneFile.js` did.');
    write('src/NewFile.js', '');
    write('graphify-out/graph.json', JSON.stringify({ nodes: [{ id: 'o', source_file: 'src/old.js' }], links: [] }));
    const drift = require('../../backend/stardust/SpecDrift').detectDrift(dir);
    expect(drift.staleReferences.map((entry) => entry.reference)).toEqual(['GoneFile.js']);
});

test('uploads a restart left behind are removed after an hour, newer ones are kept', () => {
    const before = process.env.YODAMAN_UPLOAD_ROOT;
    process.env.YODAMAN_UPLOAD_ROOT = dir;
    try {
        fs.mkdirSync(path.join(dir, 'temp'));
        for (const name of ['old', 'new']) fs.writeFileSync(path.join(dir, 'temp', name), 'x');
        fs.utimesSync(path.join(dir, 'temp', 'old'), new Date(Date.now() - 2 * 3600e3), new Date(Date.now() - 2 * 3600e3));
        require('../../backend/services/fileUploadService').cleanupExpiredTempFiles();
        expect(fs.readdirSync(path.join(dir, 'temp'))).toEqual(['new']);
    } finally {
        if (before === undefined) delete process.env.YODAMAN_UPLOAD_ROOT; else process.env.YODAMAN_UPLOAD_ROOT = before;
    }
});

(process.platform === 'win32' ? test.skip : test)('the vendored-library audit fails when npm gives no answer', () => {
    fs.writeFileSync(path.join(dir, 'npm'), '#!/bin/sh\necho \'{"message":"offline","error":{}}\'\nexit 1\n', { mode: 0o755 });
    const run = spawnSync(process.execPath, [path.join(root, 'scripts/audit-vendored.js')], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    expect({ status: run.status, clean: /clean/.test(run.stdout) }).toEqual({ status: 1, clean: false });
    expect(run.stderr).toContain('offline');
});

test('the desktop log keeps the last 40 lines, not the last 40 chunks', () => {
    const source = /const runtimeLogBuffer = \[\];/.test(fs.readFileSync(path.join(root, 'electron/main.js'), 'utf8'))
        && /function rememberRuntimeLog\(text\) \{[\s\S]*?\n\}/.exec(fs.readFileSync(path.join(root, 'electron/main.js'), 'utf8'))[0];
    const { remember, buffer } = new Function(`const runtimeLogBuffer = []; ${source}; return { remember: rememberRuntimeLog, buffer: runtimeLogBuffer };`)();
    expect(remember('one\n\n two \n')).toEqual(['one', 'two']);
    remember(Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n'));
    expect([buffer.length, buffer[0], buffer.at(-1)]).toEqual([40, 'line 10', 'line 49']);
});

test('the phone app scopes requests by path and shows why an impact is missing', () => {
    const app = fs.readFileSync(path.join(root, 'apps/mobile/App.js'), 'utf8');
    expect(app).not.toMatch(/\.id \|\| \w+(\[0\])?\.path/);
    expect(app).toContain("impact?.reason || 'unavailable'");
});
