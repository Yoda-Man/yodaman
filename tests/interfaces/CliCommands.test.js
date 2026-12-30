/**
 * The CLI's argument handling, tested by actually running the binary.
 *
 * THE BUG THIS EXISTS FOR:
 *
 * `bin/yodaman.js` handled exactly one command — `create-plugin`. Everything
 * else, including `--help`, `--version` and `-h`, fell through the whole file
 * and reached the `spawn('node', [serverPath])` at the bottom. A user typing
 * `yodaman --help` got a running server on port 3090 and no help text.
 *
 * It survived because nothing tested the CLI at all. The docs quietly worked
 * around it: SECURITY.md and the bug-report template ask for a version via
 * `npm list -g yodaman` rather than the obvious `yodaman --version`.
 *
 * WHY THIS ASSERTS ON MORE THAN THE OUTPUT:
 *
 * Checking that `--help` prints help would pass while the server ALSO started
 * behind it — which is precisely the failure. So the real assertions are that
 * the process exits by itself and prints no start banner.
 *
 * KILLING THE PROCESS GROUP, NOT THE PROCESS:
 *
 * `yodaman` with no arguments spawns `server.js` as a CHILD. The first version
 * of this file killed the CLI and left that grandchild running — a test that
 * leaked a live server onto port 3090 and then poisoned its own `--help`
 * assertion on the next run. Everything here is spawned detached and killed by
 * process group so nothing survives the suite.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const CLI = path.join(__dirname, '..', '..', 'bin', 'yodaman.js');
const RUNTIME_PORT = 3090;

// A throwaway data and log folder for every run, so no command here reads or
// writes the developer's own config, sessions, history or runtime.log.
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-cli-test-'));
const ISOLATED = { YODAMAN_DATA_DIR: path.join(SCRATCH, 'data'), YODAMAN_LOG_DIR: path.join(SCRATCH, 'logs') };
afterAll(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));

/** True if something is accepting connections on the port. */
function portIsOpen(port) {
    return new Promise((resolve) => {
        const socket = net.connect({ port, host: '127.0.0.1' });
        const done = (answer) => { socket.destroy(); resolve(answer); };
        socket.setTimeout(1500);
        socket.on('connect', () => done(true));
        socket.on('error', () => done(false));
        socket.on('timeout', () => done(false));
    });
}

/**
 * Run the CLI and resolve with what it did.
 *
 * Rejects nothing: "it never exited" is a RESULT here, not an error, because
 * that is the bug being tested for.
 *
 * @param {string[]} args
 * @param {object}   options
 * @param {number}   options.timeoutMs   Give up and kill the group after this.
 * @param {RegExp}   options.stopOnStdout Kill as soon as stdout matches, so a
 *                   test that only needs to see a banner does not have to wait
 *                   out the full timeout with a server running.
 */
function runCli(args, { timeoutMs = 15000, stopOnStdout = null, env = {} } = {}) {
    return new Promise((resolve) => {
        // detached:true puts the child in its own process group, so killing
        // -pid reaps anything it spawned. Without this, `server.js` outlives us.
        const child = spawn(process.execPath, [CLI, ...args], {
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: true,
            env: { ...process.env, NODE_ENV: 'test', YODAMAN_DATA_DIR: ISOLATED.YODAMAN_DATA_DIR, YODAMAN_LOG_DIR: ISOLATED.YODAMAN_LOG_DIR, ...env }
        });

        let stdout = '';
        let stderr = '';
        let settled = false;

        const killGroup = () => {
            try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {
                // Already gone, or never became a group leader. Fall back to
                // the direct kill; failing to kill something already dead is
                // not an error worth surfacing.
                try { child.kill('SIGKILL'); } catch (_e) { /* nothing left */ }
            }
        };

        const finish = (result) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            killGroup();
            // A moment for the group to actually die before the next test
            // asks whether the port is free.
            setTimeout(() => resolve(result), 250);
        };

        const timer = setTimeout(() => finish({ stdout, stderr, code: null, timedOut: true }), timeoutMs);

        child.stdout.on('data', (d) => {
            stdout += d;
            if (stopOnStdout && stopOnStdout.test(stdout)) {
                finish({ stdout, stderr, code: null, timedOut: false, stoppedEarly: true });
            }
        });
        child.stderr.on('data', (d) => { stderr += d; });
        child.on('exit', (code) => finish({ stdout, stderr, code, timedOut: false }));
    });
}

describe('yodaman --help', () => {
    let result;
    let portWasOpenBefore;
    let portOpenAfter;

    beforeAll(async () => {
        // Recorded first: a developer running `npm run dev` in another terminal
        // would otherwise make this fail for a reason that is not the bug.
        portWasOpenBefore = await portIsOpen(RUNTIME_PORT);
        result = await runCli(['--help']);
        portOpenAfter = await portIsOpen(RUNTIME_PORT);
    }, 40000);

    it('exits on its own', () => {
        // The original bug: it never exited, because it had started a server.
        expect(result.timedOut).toBe(false);
        expect(result.code).toBe(0);
    });

    it('does not print the runtime start banner', () => {
        // The banner appearing here means it fell through to the spawn again.
        // This is the assertion that survives on any machine.
        expect(result.stdout).not.toMatch(/Starting YodaMan/);
    });

    it('starts nothing listening on the runtime port', () => {
        if (portWasOpenBefore) {
            // Something was already serving before this test ran, so the port
            // says nothing about what --help did. Skipping is honest; asserting
            // either way here would be measuring the developer's terminal.
            return;
        }
        expect(portOpenAfter).toBe(false);
    });

    it('prints usage naming the real commands', () => {
        expect(result.stdout).toMatch(/yodaman setup/);
        expect(result.stdout).toMatch(/yodaman doctor/);
        expect(result.stdout).toMatch(/create-plugin/);
    });
});

describe('--help after a command', () => {
    // `yodaman setup --help` used to run setup, and `yodaman doctor --help` ran
    // the doctor: help was recognised only as the first argument.
    test.each([['setup', '--help'], ['doctor', '--help'], ['uninstall', '-h'], ['create-plugin', '--help']])(
        'yodaman %s %s prints help and runs nothing', async (...args) => {
            const result = await runCli(args);
            expect(result.timedOut).toBe(false);
            expect(result.code).toBe(0);
            expect(result.stdout).toMatch(/Options\s+--help/);
            expect(result.stdout).not.toMatch(/Checking what YodaMan needs|Would remove|Nothing generated|Created plugin|Starting YodaMan/);
        }, 40000);

    it('names the port the runtime will use', async () => {
        const result = await runCli(['--help'], { env: { YODAMAN_PORT: '3123' } });
        expect(result.stdout).toMatch(/Start the runtime \(http:\/\/localhost:3123\)/);
    }, 40000);
});

describe('yodaman create-plugin', () => {
    const bundledDir = path.join(__dirname, '..', '..', 'plugins');
    let dataDir;
    const create = (name) => runCli(['create-plugin', name], { env: { YODAMAN_DATA_DIR: dataDir } });
    beforeEach(() => { dataDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'yodaman-create-')); });
    afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

    test.each(['../escaped', '/tmp/abs', "it's", 'a.b', '1abc'])('refuses the name %p and writes nothing', async (name) => {
        const result = await create(name);
        expect(result.code).toBe(1);
        expect(result.stderr).toMatch(/Invalid plugin name/);
        expect(fs.readdirSync(dataDir)).toEqual([]);
    }, 40000);

    test.each(['readFile', 'holocron-vr'])('refuses %p, a name the loader would refuse', async (name) => {
        const result = await create(name);
        expect(result.code).toBe(1);
        expect(result.stderr).toMatch(/is taken/);
        expect(fs.existsSync(path.join(dataDir, 'plugins', `${name}.js`))).toBe(false);
    }, 40000);

    test('writes to the data folder, never the install, and its own test passes', async () => {
        const before = fs.readdirSync(bundledDir).sort();
        const readme = fs.readFileSync(path.join(bundledDir, 'README.md'), 'utf8');
        const result = await create('my-tool');
        expect(result.code).toBe(0);
        expect(fs.readdirSync(path.join(dataDir, 'plugins')).sort()).toEqual(['README.md', 'my-tool.js', 'my-tool.test.js']);
        expect(fs.readdirSync(bundledDir).sort()).toEqual(before);
        expect(fs.readFileSync(path.join(bundledDir, 'README.md'), 'utf8')).toBe(readme);
        // The command it tells the user to run.
        const testFile = path.join(dataDir, 'plugins', 'my-tool.test.js');
        expect(result.stdout).toContain(`node --test "${testFile}"`);
        const run = require('child_process').spawnSync(process.execPath, ['--test', testFile], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
        expect(run.stdout).toMatch(/pass 3/);
        expect(run.status).toBe(0);

        const again = await create('my-tool');
        expect(again.code).toBe(1);
        expect(again.stderr).toMatch(/already exists/);
    }, 40000);

    test('refuses the file name of a bundled plugin', async () => {
        const result = await create('graphify');
        expect(result.code).toBe(1);
        expect(result.stderr).toMatch(/already exists/);
    }, 40000);
});

describe('yodaman --version', () => {
    const { version } = require('../../package.json');

    it('prints the version from package.json and exits', async () => {
        const result = await runCli(['--version']);
        expect(result.timedOut).toBe(false);
        expect(result.code).toBe(0);
        expect(result.stdout.trim()).toBe(version);
    }, 40000);

    it('prints the version and NOTHING else', async () => {
        // The CLI used to require GraphifyDoctor and DependencyDoctor at the
        // top of the file, which pulls in the toolbox, the plugin registry and
        // the logger — all of which write to stdout as they initialise. The
        // version came out preceded by JSON log lines.
        //
        // It passed locally, where the logger was quiet, and failed in CI where
        // it was not. Asserting the exact output is what makes that difference
        // impossible to miss again: a flag that answers a question about the
        // CLI must not boot the product to answer it.
        const result = await runCli(['--version']);
        expect(result.stdout).toBe(`${version}\n`);
        expect(result.stdout).not.toMatch(/timestamp|toolbox_plugin_loaded|ctx_binary/);
    }, 40000);

    it('accepts -v as well', async () => {
        const result = await runCli(['-v']);
        expect(result.stdout.trim()).toBe(version);
    }, 40000);
});

describe('yodaman setup --dry-run', () => {
    it('reports without installing anything', async () => {
        const result = await runCli(['setup', '--dry-run'], { timeoutMs: 60000 });

        expect(result.timedOut).toBe(false);
        expect(result.stdout).toMatch(/Checking what YodaMan needs/);
        // Either everything is already present, or it says what it WOULD do.
        // Both are valid depending on the machine; neither installs.
        expect(result.stdout).toMatch(/already installed|Dry run|Will install/i);
        // The arrow prefix is only printed when a command is actually executed.
        expect(result.stdout).not.toMatch(/^→ npm install/m);
    }, 90000);
});

describe('yodaman uninstall', () => {
    const fs = require('fs');
    const osmod = require('os');

    it('is a dry run by default and deletes nothing', async () => {
        // The assertion that matters is not the wording — it is that a real
        // directory survives. Create one, run the command, confirm it is still
        // there. A test that only checked the output would pass while the
        // command happily deleted things.
        const sentinel = fs.mkdtempSync(path.join(osmod.tmpdir(), 'yodaman-uninstall-test-'));
        const generated = path.join(sentinel, 'graphify-out');
        fs.mkdirSync(generated);
        fs.writeFileSync(path.join(generated, 'graph.json'), '{}');

        try {
            const result = await runCli(['uninstall'], { timeoutMs: 30000 });

            expect(result.timedOut).toBe(false);
            expect(result.code).toBe(0);
            expect(result.stdout).toMatch(/Nothing was deleted|Nothing generated by YodaMan/);
            // Still there.
            expect(fs.existsSync(path.join(generated, 'graph.json'))).toBe(true);
        } finally {
            fs.rmSync(sentinel, { recursive: true, force: true });
        }
    }, 60000);

    it('never offers to delete the user\'s specs', async () => {
        const result = await runCli(['uninstall'], { timeoutMs: 30000 });

        // Only the "Would remove:" block. Splitting on "You will need" was
        // wrong: the "Kept — yours, not YodaMan's" section sits between them
        // and legitimately names openspec, so the slice included the very
        // section that proves the protection works and failed on it.
        const start = result.stdout.indexOf('Would remove:');
        const endMarkers = ['Kept —', 'Skipped:', 'You will need'];
        const ends = endMarkers.map((m) => result.stdout.indexOf(m)).filter((i) => i > start);
        const wouldRemove = start === -1
            ? ''
            : result.stdout.slice(start, ends.length ? Math.min(...ends) : undefined);

        expect(wouldRemove).not.toMatch(/openspec/);
        // And prove the slice was not empty, or this passes vacuously.
        expect(result.stdout).toMatch(/Would remove:|Nothing generated by YodaMan/);
    }, 60000);

    it('states that source code is untouched', async () => {
        const result = await runCli(['uninstall'], { timeoutMs: 30000 });
        expect(result.stdout).toMatch(/source code is never touched/i);
    }, 60000);
});

describe('yodaman uninstall and the data folder', () => {
    // Since 0.6.4 sessions.json and the audit/task JSON fallbacks live in the data
    // folder beside config.json, and `npm uninstall` keeps them, yet the plan
    // named only config.json and yodaman.db.
    const STATE = ['sessions.json', 'plugins.json', 'audit-log.json', 'audit-log.jsonl', 'task-history.json', 'task-history.jsonl'];
    let home;
    let data;
    let env;

    beforeEach(() => {
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-uninstall-home-'));
        data = path.join(home, 'data');
        fs.mkdirSync(data);
        // config.json first, with no workspaces, so nothing outside this folder
        // is in the plan (and no older install's config is copied in).
        for (const name of ['config.json', ...STATE]) fs.writeFileSync(path.join(data, name), name === 'config.json' ? '{"watchedDirectories":[]}' : '{}');
        fs.mkdirSync(path.join(data, 'Local Storage'));
        // HOME too: --yes also removes ~/.yodaman, and this must never be the real one.
        env = { HOME: home, USERPROFILE: home, YODAMAN_DATA_DIR: data, YODAMAN_CONFIG_PATH: '', YODAMAN_DB_PATH: '' };
    });
    afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

    it('lists every state file in the data folder', async () => {
        const result = await runCli(['uninstall'], { env, timeoutMs: 30000 });
        expect(result.code).toBe(0);
        for (const name of ['config.json', ...STATE]) expect(result.stdout).toContain(path.join(data, name));
        expect(result.stdout).not.toMatch(/its own state \(sessions\.json/);
        expect(STATE.every((name) => fs.existsSync(path.join(data, name)))).toBe(true);
    }, 60000);

    it('--yes removes them and keeps the rest of the folder', async () => {
        const result = await runCli(['uninstall', '--yes'], { env, timeoutMs: 30000 });
        expect(result.code).toBe(0);
        expect(STATE.filter((name) => fs.existsSync(path.join(data, name)))).toEqual([]);
        expect(fs.existsSync(path.join(data, 'Local Storage'))).toBe(true);
    }, 60000);
});

describe('bare `yodaman` still starts the runtime', () => {
    // Same honesty as the --help block above: if the developer already has the
    // runtime (or the desktop app) listening, the port says nothing about what
    // this test's child process did. Recorded before anything is spawned.
    let portWasOpenBefore;

    beforeAll(async () => {
        portWasOpenBefore = await portIsOpen(RUNTIME_PORT);
    }, 20000);

    it('takes the runtime path rather than printing help', async () => {
        // Documented behaviour: user_manual.md tells people to run `yodaman`
        // from Terminal when the runtime is unreachable. An early version of
        // the help handling matched `args.length === 0` and broke exactly this,
        // which is why the assertion is here rather than in a comment.
        //
        // stopOnStdout kills the group the instant the banner appears, so the
        // runtime exists for milliseconds and nothing is left behind.
        const result = await runCli([], {
            timeoutMs: 20000,
            stopOnStdout: /Starting YodaMan/
        });

        expect(result.stdout).toMatch(/Starting YodaMan/);
        expect(result.stdout).not.toMatch(/Options\s+--help/);
    }, 40000);

    it('leaves nothing running afterwards', async () => {
        // The fault in the first version of this file, now asserted.
        if (portWasOpenBefore) {
            // Something was serving on 3090 before this suite started, so an
            // open port now cannot be attributed to the child we killed.
            // Asserting either way here would report the developer's desktop
            // app as a leak — a red result that names the wrong thing is worse
            // than no result, because it trains people to ignore this file.
            return;
        }
        expect(await portIsOpen(RUNTIME_PORT)).toBe(false);
    }, 20000);
});
