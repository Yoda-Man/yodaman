/**
 * Boot the runtime *as packaged* and prove it starts.
 *
 * 0.4.7 was built with every gate green and shipped a desktop app that could not
 * start at all: `Cannot find module '../../shared/pluginInvocation'`. The backend
 * had grown a dependency on shared/, and shared/ was not in electron-builder's
 * file list. Nothing caught it because every other gate — unit tests, plugin and
 * approval journeys, release smoke — runs `node server.js` from the source tree,
 * where shared/ obviously exists.
 *
 * A test of the source is not a test of the artifact. This boots the server.js
 * that is actually inside the zip users download, on its own port, and waits for
 * /api/health. Any file missing from the package shows up here as the module
 * resolution failure it is.
 *
 * Skips with a clear notice when no package has been built, so it can sit in the
 * release chain without failing a source-only checkout.
 */
// The runtime this starts logs here, not into the user's ~/.yodaman/logs/runtime.log.
process.env.YODAMAN_LOG_DIR = process.env.YODAMAN_LOG_DIR || require('path').join(require('os').tmpdir(), 'yodaman-smoke-logs');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const VERSION = require('../package.json').version;
const DOWNLOADS = path.resolve(__dirname, '..', 'website', 'downloads');
const PORT = Number(process.env.YODAMAN_PACKAGED_SMOKE_PORT || 3097);
const BOOT_TIMEOUT_MS = 60000;
// Your own edits during a run must not re-index your workspaces, or slow the model down.
const NO_REINDEX = { YODAMAN_WATCH_DEBOUNCE_MS: String(24 * 60 * 60 * 1000) };
const log = (msg) => process.stdout.write(`${msg}\n`);

/** The zip a user of this platform downloads. */
const ZIP = {
    darwin: `YodaMan-${VERSION}${process.arch === 'arm64' ? '-arm64' : ''}-mac.zip`,
    win32: `YodaMan-${VERSION}-win.zip`
}[process.platform] || `yodaman-${VERSION}.zip`;

/** Unpack the download into `dir` and return the server.js inside it. */
function unpack(zip, dir) {
    // bsdtar on macOS and Windows reads zips; GNU tar does not.
    const [command, args] = process.platform === 'linux' ? ['unzip', ['-q', zip, '-d', dir]] : ['tar', ['-xf', zip, '-C', dir]];
    execFileSync(command, args, { stdio: ['ignore', 'ignore', 'inherit'] });
    const resources = process.platform === 'darwin' ? ['YodaMan.app', 'Contents', 'Resources'] : ['resources'];
    return path.join(dir, ...resources, 'app', 'server.js');
}

async function reachable(url, timeoutMs = 2000) {
    try {
        return (await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })).ok;
    } catch (_err) {
        // Unreachable is the answer this asks for, not an error to report. The
        // caller decides what an absent runtime means — skip, wait, or fail.
        return false;
    }
}

async function main() {
    const zip = path.join(DOWNLOADS, ZIP);
    if (!fs.existsSync(zip)) {
        log(`SKIP: no website/downloads/${ZIP} — run a desktop build first.`);
        return true;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-packaged-app-'));
    try {
        log(`Booting the packaged runtime from ${ZIP}`);
        return await boot(unpack(zip, dir));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

async function boot(serverPath) {
    const appRoot = path.dirname(serverPath);

    // A fresh data folder: the packaged app boots as a first install would,
    // and never touches the data of the YodaMan you use.
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-packaged-smoke-'));
    const child = spawn(process.execPath, [serverPath], {
        cwd: appRoot,
        env: { ...process.env, YODAMAN_PORT: String(PORT), YODAMAN_DATA_DIR: dataDir, ...NO_REINDEX },
        stdio: ['ignore', 'pipe', 'pipe']
    });

    let output = '';
    child.stdout.on('data', (d) => { output += d.toString(); });
    child.stderr.on('data', (d) => { output += d.toString(); });

    const started = Date.now();
    let healthy = false;
    while (Date.now() - started < BOOT_TIMEOUT_MS) {
        if (child.exitCode !== null) break;
        if (await reachable(`http://127.0.0.1:${PORT}/api/health`, 2000)) { healthy = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    child.kill('SIGKILL');

    // 0.5.8 and earlier kept the database inside the bundle, where every
    // upgrade erased it. It must be created in the data folder instead.
    const inDataDir = fs.existsSync(path.join(dataDir, 'yodaman.db'));
    const inBundle = fs.existsSync(path.join(appRoot, 'yodaman.db'));
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (healthy && (!inDataDir || inBundle)) {
        log(`\nPACKAGED RUNTIME WROTE ITS DATABASE ${inBundle ? 'INSIDE THE BUNDLE' : 'NOWHERE'}: upgrades would erase it.\n`);
        return false;
    }

    if (healthy) {
        log('Packaged runtime started, answered /api/health, and kept its data outside the bundle.');
        return true;
    }

    log('\nPACKAGED RUNTIME FAILED TO START — this build is not shippable.\n');
    // A module resolution failure names the file that is missing from the
    // package, which is the whole diagnosis.
    const missing = /Cannot find module '([^']+)'/.exec(output);
    if (missing) {
        log(`  Missing from the package: ${missing[1]}`);
        log('  Add its directory to "files" in electron-builder.json.');
    }
    log(output.split('\n').slice(-25).join('\n'));
    return false;
}

main()
    .then((passed) => { process.exitCode = passed === false ? 1 : 0; })
    .catch((err) => {
        log(`Packaged smoke errored: ${err.message}`);
        process.exitCode = 1;
    });
