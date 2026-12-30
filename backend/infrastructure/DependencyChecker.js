/**
 * DependencyChecker — Cross-platform tool locator and service health checker.
 *
 * Handles the Electron PATH gap by searching well-known install locations
 * on macOS, Windows, and Linux. Falls back to `which`/`where` system
 * commands when direct path searching fails.
 *
 * Tested:
 *   macOS (Apple Silicon + Intel), Linux (Debian/Ubuntu, Fedora, Arch),
 *   Windows 10/11, WSL2, Docker containers.
 *
 * Exports:
 *   locate(name)      → { found, path, version }
 *   check(name)       → { found, path, version, running, ok }
 *   checkRunning(name)→ { service, running, url, reason }
 *   checkAll()        → { ollama, ctx, graphify }
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, execFileSync } = require('child_process');
const ollamaConfig = require('./OllamaConfig');

// ─────────────────────────────────────────────────────────────────────────
//  PATH AUGMENTATION — ran once at module init so that `execFile` (used
//  for version checks) and `spawn` (used by ContextEngine) inherit a
//  PATH that includes NVM, Homebrew, pip --user, and other common tool
//  install directories. Without this, commands with `#!/usr/bin/env node`
//  shebangs (like ctx) fail inside Electron's minimal PATH.
// ─────────────────────────────────────────────────────────────────────────
(function augmentPath() {
    const candidates = [];

    // macOS & Linux: NVM
    const nvmRoot = path.join(os.homedir(), '.nvm', 'versions', 'node');
    if (fs.existsSync(nvmRoot)) {
        try {
            fs.readdirSync(nvmRoot)
                .sort()
                .reverse()
                .forEach(v => candidates.push(path.join(nvmRoot, v, 'bin')));
        } catch (_err) {
            // Best effort: nvm's directory may be unreadable or mid-install.
            // PATH augmentation is an optimisation, so skip this root and keep
            // the other candidates rather than failing the whole lookup.
        }
    }

    // macOS: Homebrew
    if (process.platform === 'darwin') {
        candidates.push('/opt/homebrew/bin', '/usr/local/bin');
    }

    // Linux: Linuxbrew, Snap, Flatpak
    if (process.platform === 'linux') {
        candidates.push(
            '/home/linuxbrew/.linuxbrew/bin',
            path.join(os.homedir(), '.linuxbrew/bin'),
            '/snap/bin',
            '/var/lib/flatpak/exports/bin',
            path.join(os.homedir(), '.local/share/flatpak/exports/bin')
        );
    }

    // All: pip --user, npm global
    candidates.push(
        path.join(os.homedir(), '.local', 'bin'),
        path.join(os.homedir(), 'bin')
    );

    // macOS: fnm (Fast Node Manager)
    if (process.platform === 'darwin' && fs.existsSync(path.join(os.homedir(), 'Library', 'Application Support', 'fnm'))) {
        const fnmNode = path.join(os.homedir(), 'Library', 'Application Support', 'fnm', 'node-versions');
        if (fs.existsSync(fnmNode)) {
            try {
                fs.readdirSync(fnmNode)
                    .sort()
                    .reverse()
                    .forEach(v => candidates.push(path.join(fnmNode, v, 'installation', 'bin')));
            } catch (_err) {
                // Same as the nvm branch above: an unreadable fnm root just
                // means one fewer PATH candidate, not a failure.
            }
        }
    }

    // Windows: fnm, Chocolatey, Scoop
    if (process.platform === 'win32') {
        candidates.push(
            path.join(os.homedir(), 'AppData', 'Local', 'fnm_multishell'),
            path.join(os.homedir(), 'scoop', 'shims'),
            'C:\\ProgramData\\chocolatey\\bin'
        );
    }

    // Append to PATH — only if the directory exists and isn't already there
    const current = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    const added = [];
    for (const c of candidates) {
        if (fs.existsSync(c) && !current.some(p => path.normalize(p) === path.normalize(c))) {
            added.push(c);
        }
    }

    if (added.length > 0) {
        process.env.PATH = [...current, ...added].join(path.delimiter);
        // Log once at init time so it's visible in runtime logs
        const logger = require('./Logger');
        logger.info('dependency_path_augmented', {
            added: added.length,
            sample: added.slice(0, 3).join(', '),
            total: current.length + added.length
        });
    }
})();

// =========================================================================
//  PLATFORM-SPECIFIC SEARCH PATHS
// =========================================================================
// We search these directories when system PATH doesn't contain the tool
// (common in Electron bundled apps where PATH is minimal).

/**
 * Installing Context Expert: YodaMan's maintained fork, `yodaman-ctx`
 * (github.com/Yoda-Man/ctx). The original @contextexpert/cli crashes on start
 * after a fresh install since OpenTelemetry api 1.10 (2026-10-20) and is no
 * longer updated. Same `ctx` command and ~/.ctx index, so nothing is re-indexed.
 *
 * --allow-scripts: npm 11.20+ skips dependency install scripts unless they are
 * approved, and these build ctx's native parts (SQLite, tree-sitter parsers,
 * ONNX runtime). Older npm ignores the flag and runs them anyway.
 */
const CTX_INSTALL = 'npm install -g yodaman-ctx '
    + '--allow-scripts=better-sqlite3,protobufjs,sharp,tree-sitter,tree-sitter-javascript,tree-sitter-python,tree-sitter-typescript,tree-sitter-go,tree-sitter-rust,tree-sitter-java,tree-sitter-c-sharp,tree-sitter-c,tree-sitter-cpp,tree-sitter-php,tree-sitter-ruby,tree-sitter-powershell,onnxruntime-node';

const PLATFORM_PATHS = {
    darwin: [
        '/opt/homebrew/bin',                    // Apple Silicon Homebrew

        '/usr/local/bin',                        // Intel Homebrew / POSIX
        '/usr/bin',                              // System
        '/Applications/Ollama.app/Contents/Resources/cli',  // Official Ollama .app
        `${os.homedir()}/.local/bin`,            // pip --user
        `${os.homedir()}/bin`,                   // User bin
        `${os.homedir()}/.nvm/versions/node/*/bin`,  // NVM global binaries
        `${os.homedir()}/Library/Python/*/bin`,  // Python pip --user (macOS)
    ],
    linux: [
        '/usr/local/bin',
        '/usr/bin',
        '/usr/local/sbin',
        '/snap/bin',                             // Snap packages
        `${os.homedir()}/.local/bin`,            // pip --user
        `${os.homedir()}/bin`,
        `${os.homedir()}/.nvm/versions/node/*/bin`, // NVM
        '/home/linuxbrew/.linuxbrew/bin',        // Linuxbrew (ARM Linux)
        `${os.homedir()}/.linuxbrew/bin`,         // Per-user Linuxbrew
        '/var/lib/flatpak/exports/bin',           // Flatpak system
        `${os.homedir()}/.local/share/flatpak/exports/bin`, // Flatpak user
    ],
    win32: [
        `${os.homedir()}\\AppData\\Local\\Ollama`,
        `${os.homedir()}\\AppData\\Local\\Programs\\Ollama`,
        'C:\\Program Files\\Ollama',
        'C:\\Program Files (x86)\\Ollama',
        `${os.homedir()}\\AppData\\Roaming\\npm`,   // npm global
        `${os.homedir()}\\AppData\\Local\\fnm_multishell`, // fnm (fast nvm)
        'C:\\Program Files\\nodejs',
        'C:\\Program Files\\Git\\usr\\bin',         // Git Bash tools
        `${os.env && os.env.ProgramData || 'C:\\ProgramData'}\\chocolatey\\bin`, // Chocolatey
        `${os.homedir()}\\scoop\\shims`,            // Scoop
        `${os.homedir()}\\scoop\\apps\\ollama\\current`,
    ],
};

// Expand wildcard paths like ~/Library/Python/*/bin into real directories
function expandGlob(pattern) {
    const starIndex = pattern.indexOf('*');
    if (starIndex === -1) {
        return fs.existsSync(pattern) ? [pattern] : [];
    }
    const base = pattern.substring(0, starIndex);
    const suffix = pattern.substring(starIndex + 1);
    if (!fs.existsSync(base)) return [];
    try {
        return fs.readdirSync(base)
            .map(entry => path.join(base, entry, suffix))
            .filter(p => fs.existsSync(p));
    } catch {
        // A glob over an install path this machine does not have. Every platform
        // list contains paths for setups the user has not installed, so empty is
        // the expected answer rather than a fault.
        return [];
    }
}

// =========================================================================
//  AUGMENT SYSTEM PATH
// =========================================================================
// Electron does not inherit the user's full shell PATH. We proactively
// expand our known platform search paths and inject them into process.env.PATH
// so tools like `ctx` (which rely on `#!/usr/bin/env node`) can find `node`.
(function augmentSystemPath() {
    const platform = process.platform;
    const searchDirs = PLATFORM_PATHS[platform] || [];
    const currentPaths = new Set((process.env.PATH || '').split(path.delimiter).filter(Boolean));

    for (const dir of searchDirs) {
        if (dir.includes('*')) {
            const expanded = expandGlob(dir);
            for (const sub of expanded) {
                if (!currentPaths.has(sub)) {
                    currentPaths.add(sub);
                    process.env.PATH = `${sub}${path.delimiter}${process.env.PATH}`;
                }
            }
        } else {
            if (fs.existsSync(dir) && !currentPaths.has(dir)) {
                currentPaths.add(dir);
                process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
            }
        }
    }
})();

// =========================================================================
//  SERVICE DEFINITIONS
// =========================================================================

const SERVICES = {
    ollama: {
        executable: process.platform === 'win32' ? 'ollama.exe' : 'ollama',
        versionArgs: ['--version'],
        runningCheck: { get url() { return `${ollamaConfig.ollamaUrl()}/api/tags`; }, timeout: 2000 },
        installUrl: 'https://ollama.com',
        installHint: {
            darwin: 'brew install ollama  or  download from https://ollama.com/download',
            linux: 'curl -fsSL https://ollama.com/install.sh | sh',
            win32: 'winget install Ollama.Ollama  or  download from https://ollama.com/download',
        },
    },
    ctx: {
        executable: 'ctx',
        versionArgs: ['--version'],
        // Older yodaman-ctx releases lack the retrieval fixes YodaMan relies on;
        // below this, ctx is reported missing so setup and Repair install latest.
        // 1.3.4, not 1.3.3: the published 1.3.3 reports itself as 1.3.2.
        minVersion: '1.3.4',
        runningCheck: null,
        installUrl: CTX_INSTALL,
        installHint: { darwin: CTX_INSTALL, linux: CTX_INSTALL, win32: CTX_INSTALL },
    },
    graphify: {
        executable: 'graphify',
        versionArgs: ['--help'],
        // --help prints no version, so it only proves graphify starts; the label names it.
        versionLabel: 'installed',
        runningCheck: null,
        installUrl: 'pip install graphifyy',
        installHint: {
            // Homebrew's Python refuses plain --user installs (PEP 668); setup.sh falls back the same way.
            darwin: 'python3 -m pip install --user --break-system-packages graphifyy',
            linux: 'python3 -m pip install --user graphifyy',
            win32: 'py -m pip install graphifyy',
        },
    },
    openspec: {
        executable: 'openspec',
        versionArgs: ['--version'],
        runningCheck: null,
        installUrl: 'npm install -g @fission-ai/openspec@latest',
        installHint: {
            darwin: 'npm install -g @fission-ai/openspec@latest',
            linux: 'npm install -g @fission-ai/openspec@latest',
            win32: 'npm install -g @fission-ai/openspec@latest',
        },
    },
};

// =========================================================================
//  CORE HELPERS
// =========================================================================

/**
 * Check if a path is a real file (not a directory like Cellar/ollama).
 */
function isFile(p) {
    // Absent or unreadable both answer the yes/no question this asks.
    try { return fs.statSync(p).isFile(); } catch (_) { return false; }
}

/** The interpreter a script's #! line names, or null for anything else. */
function shebangInterpreter(file) {
    let head;
    try {
        const fd = fs.openSync(file, 'r');
        const buf = Buffer.alloc(256);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        head = buf.toString('utf8', 0, n);
    } catch (_) {
        // Unreadable here; spawning it will report the real problem.
        return null;
    }
    if (!head.startsWith('#!')) return null;
    return head.slice(2).split('\n')[0].trim().split(/\s+/)[0] || null;
}

/**
 * Present and able to start. A pip-installed launcher keeps the absolute path
 * of the Python that installed it, so when Homebrew replaces that Python the
 * file is still there but every spawn fails with ENOENT.
 */
function isRunnable(file) {
    if (!isFile(file)) return false;
    const interpreter = shebangInterpreter(file);
    return !interpreter || !path.isAbsolute(interpreter) || fs.existsSync(interpreter);
}

/**
 * Try to find an executable by name.
 *
 Strategy (in order):
 *   1. Check every directory in process.env.PATH
 *   2. Check well-known platform install locations
 *   3. On Unix: run `which <name>` as a last-resort fallback
 *   4. On Windows: run `where <name>` as a last-resort fallback
 */
function which(name) {
    // ── 1. System PATH (works in dev, may be minimal in Electron) ──
    const PATH = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    for (const dir of PATH) {
        try {
            const full = path.resolve(dir, name);
            if (isRunnable(full)) return full;
        } catch (_) { /* invalid path entry */ }
    }

    // ── 2. Platform-specific known locations ──
    const platform = process.platform;
    const searchDirs = PLATFORM_PATHS[platform] || [];
    for (const dir of searchDirs) {
        // Handle wildcard paths (~/Library/Python/*/bin, ~/.nvm/versions/node/*/bin etc.)
        if (dir.includes('*')) {
            const expanded = expandGlob(dir);
            for (const sub of expanded) {
                const full = path.join(sub, name);
                if (isRunnable(full)) return full;
            }
        } else {
            const full = path.join(dir, name);
            if (isRunnable(full)) return full;
        }
    }

    // ── 3. Unix: `which` command fallback ──
    if (platform === 'darwin' || platform === 'linux') {
        try {
            const result = execFileSync('which', [name], {
                encoding: 'utf8',
                timeout: 5000,
                stdio: ['ignore', 'pipe', 'ignore'],
            }).trim();
            if (result && isRunnable(result)) return result;
        } catch (_) { /* which not available or not found */ }
    }

    // ── 4. macOS: Homebrew query fallback ──
    if (platform === 'darwin') {
        try {
            const brewPrefix = execFileSync('brew', ['--prefix'], {
                encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
            }).trim();
            const brewBin = path.join(brewPrefix, 'bin', name);
            if (isRunnable(brewBin)) return brewBin;
        } catch (_) { /* brew not available */ }
    }

    // ── 5. Windows: `where` command fallback ──
    if (platform === 'win32') {
        try {
            const result = execFileSync('where', [name], {
                encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
            }).trim().split('\n')[0];
            if (result && isRunnable(result)) return result;
        } catch (_) { /* where not available or not found */ }
    }

    return null;
}

/**
 * Get the version string for an executable.
 *
 * Handles:
 *   - `ctx --version` output with tip lines before the version
 *   - Standard `tool --version` with "v1.2.3" or "1.2.3" formats
 *   - Commands that write tips/diagnostics to stdout before the version
 *
 * Strategy: find the last line that looks like a version number
 * (starts with a digit or "v" followed by a digit), then strip
 * any common "v" prefix or "version" label.
 *
 * Returns null on failure (non-critical — tool is still reported as found).
 */
function parseVersion(stdout) {
    const lines = String(stdout || '').trim().split('\n');
    // Walk lines from the end — the version is usually the last
    // substantive line (tools often print tips before the version).
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line) continue;
        // Match any version-like string: "1.2.3", "v1.2.3", "version is 1.2.3",
        // "ollama version is 0.30.8", "1.2.3-alpha", etc.
        const m = line.match(/v?(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)/);
        if (m) return m[1];
    }
    // Fallback: the last non-empty line as-is
    const last = lines.filter(l => l.trim()).pop();
    return last ? last.trim() : null;
}

/** True when version `a` is below `b`, comparing numeric parts; an unparseable `a` is not judged older. */
function isOlder(a, b) {
    const pa = String(a || '').split(/[.-]/).map(Number);
    const pb = String(b).split('.').map(Number);
    if (!/^\d/.test(String(a || ''))) return false;
    for (let i = 0; i < pb.length; i++) {
        const x = pa[i] || 0, y = pb[i] || 0;
        if (x !== y) return x < y;
    }
    return false;
}

/**
 * Run the tool's version command.
 *
 * @returns {Promise<{version: string|null, error: string|null}>} `error` when
 *   the tool is there but does not run. A broken install used to count as
 *   installed ("unknown version"), so a repair that left ctx crashing on start
 *   reported success.
 */
function getVersion(binPath, versionArgs) {
    return new Promise((resolve) => {
        execFile(binPath, versionArgs, { timeout: 10000 }, (err, stdout, stderr) => {
            // After a failure only a real number counts: "Error: broken install" is no version.
            const parsed = parseVersion(stdout);
            const version = err && !/^\d/.test(parsed || '') ? null : parsed;
            if (err && !version) {
                const interpreter = err.code === 'ENOENT' && isFile(binPath) && shebangInterpreter(binPath);
                if (interpreter) {
                    resolve({ version: null, error: `the interpreter on its first line, ${interpreter}, no longer exists; reinstall it` });
                    return;
                }
                const lines = String(stderr || err.message).split('\n').map(l => l.trim()).filter(Boolean);
                resolve({ version: null, error: lines.find(l => /error/i.test(l)) || lines[0] || 'exited with an error' });
                return;
            }
            resolve({ version, error: null });
        });
    });
}

/**
 * Check if a network service is running by hitting its HTTP endpoint.
 */
function isServiceRunning(url, timeout = 2000) {
    return new Promise((resolve) => {
        if (!url) { resolve(null); return; }
        const mod = url.startsWith('https') ? require('https') : require('http');
        const req = mod.get(url, { timeout }, (res) => {
            res.resume();
            resolve(res.statusCode < 500);
        });
        req.on('error', () => resolve(false));
        req.on('timeout', () => { req.destroy(); resolve(false); });
    });
}

// =========================================================================
//  PUBLIC API
// =========================================================================

/**
 * Locate a tool binary and determine its version.
 *
 * @param {string} name — 'ollama', 'ctx', or 'graphify'
 * @returns {Promise<{found: boolean, path: string|null, version: string|null, error: string|null, installUrl: string, installHint: string}>}
 */
async function locate(name) {
    const svc = SERVICES[name];
    if (!svc) {
        return {
            found: false, path: null, version: null,
            error: `Unknown dependency: "${name}"`,
            installUrl: '', installHint: '',
        };
    }

    const binPath = which(svc.executable);
    if (!binPath) {
        const hint = (svc.installHint && svc.installHint[process.platform]) || svc.installUrl;
        return {
            found: false, path: null, version: null,
            error: `${name} not found`,
            installUrl: svc.installUrl,
            installHint: hint,
        };
    }

    // Always run it, even when a label names the version: a graphify whose
    // Python was removed passed this check for weeks while every build failed.
    const run = await getVersion(binPath, svc.versionArgs);
    if (run.error) {
        // Present but broken counts as missing, so setup and Repair reinstall it.
        return {
            found: false, path: binPath, version: null,
            error: `${name} is installed at ${binPath} but fails to run: ${run.error}`,
            installUrl: svc.installUrl,
            installHint: (svc.installHint && svc.installHint[process.platform]) || svc.installUrl,
        };
    }
    const version = svc.versionLabel || run.version;
    if (svc.minVersion && isOlder(version, svc.minVersion)) {
        return {
            found: false, path: binPath, version,
            error: `${name} ${version} is installed at ${binPath} but YodaMan needs ${svc.minVersion} or newer`,
            installUrl: svc.installUrl,
            installHint: (svc.installHint && svc.installHint[process.platform]) || svc.installUrl,
        };
    }
    return {
        found: true, path: binPath, version,
        error: null,
        installUrl: svc.installUrl,
        installHint: null,
    };
}

/**
 * Check if a service (e.g. Ollama) is currently running.
 */
async function checkRunning(name) {
    const svc = SERVICES[name];
    if (!svc || !svc.runningCheck) {
        return { service: name, running: null, reason: 'no health endpoint' };
    }
    const running = await isServiceRunning(svc.runningCheck.url, svc.runningCheck.timeout);
    return {
        service: name,
        running,
        url: svc.runningCheck.url,
        reason: running ? 'responding' : 'not responding',
    };
}

/**
 * Full check: locate binary, get version, and (for services) check running.
 *
 * @returns {Promise<{name, found, path, version, running, ok, error, installUrl, installHint}>}
 *   `ok` = found AND (no running check OR running === true)
 */
async function check(name) {
    const install = await locate(name);
    const running = install.found ? await checkRunning(name) : { running: false, reason: 'not installed' };

    return {
        name,
        found: install.found,
        path: install.path,
        version: install.version,
        running: running.running,
        runningUrl: running.url,
        installUrl: install.installUrl,
        installHint: install.installHint,
        error: install.error,
        ok: install.found && (running.running !== false || running.running === null),
    };
}

/**
 * Check all known dependencies.
 */
async function checkAll() {
    const results = {};
    for (const name of Object.keys(SERVICES)) {
        results[name] = await check(name);
    }
    return results;
}

/** Detect which Ollama model Context Expert is configured to use. */
// The configured model is read on the hot path of every agent task, and each
// read spawned `ctx config get default_model` with a 5s timeout. That put a
// subprocess — and up to five seconds — in front of every task, for a value
// that changes about as often as the user edits their ctx config. Cache it,
// with a TTL short enough that a model change is picked up without a restart.
const CTX_MODEL_TTL_MS = 5 * 60 * 1000;
let ctxModelCache = { value: null, at: 0 };
// Concurrent tasks share one probe. Without this, N tasks starting together
// spawn N subprocesses and race to write the cache.
let ctxModelInFlight = null;

/** Drop the cached model. Exposed for tests and for config-change handlers. */
function resetCtxModelCache() {
    ctxModelCache = { value: null, at: 0 };
    ctxModelInFlight = null;
}

function detectCtxModel() {
    if (ctxModelCache.at && (Date.now() - ctxModelCache.at) < CTX_MODEL_TTL_MS) {
        return Promise.resolve(ctxModelCache.value);
    }
    if (ctxModelInFlight) return ctxModelInFlight;

    ctxModelInFlight = probeCtxModel()
        .then((model) => {
            ctxModelCache = { value: model, at: Date.now() };
            return model;
        })
        .finally(() => { ctxModelInFlight = null; });

    return ctxModelInFlight;
}

async function probeCtxModel() {
    try {
        const { execFile } = require('child_process');
        const output = await new Promise((resolve, reject) => {
            execFile('ctx', ['config', 'get', 'default_model'], { timeout: 5000, env: { ...process.env, DOTENVX_QUIET: 'true' } },
                (err, stdout) => err ? reject(err) : resolve(stdout));
        });
        const model = String(output).trim().split('\n').pop().trim();
        return model || null;
    } catch (_) {
        // ctx may be missing, unconfigured, or too old for this subcommand. Null
        // means "model unknown", and the caller treats that as "assume nothing"
        // rather than failing a task over a hint.
        return null;
    }
}

/**
 * What context window the agent actually gets, versus what the model can do.
 *
 * These are usually very far apart and nothing said so. qwen3.5:9b declares a
 * 262,144-token context; Ollama served it at 4,096, because OLLAMA_CONTEXT_LENGTH
 * defaults to "4k/32k/256k based on VRAM" and this machine got the smallest. The
 * agent's prompt plus ctx's retrieved chunks overflowed that, llama-server runs
 * --context-shift so it dropped from the front, and the model answered with its
 * tool instructions truncated away. Every symptom looked like a weak model.
 *
 * YodaMan cannot set this — Ollama is a separate service — so the honest move is
 * to measure it, say so, and adapt the prompt budget to what is really available.
 */
const SMALL_CONTEXT_THRESHOLD = 8192;

// Cached for the same reason the model probe is: it sits on the hot path of
// every agent task, it makes a network call, and the answer changes only when
// someone restarts Ollama with a different setting. Un-cached it also made the
// unit suite hit the network, which is how it started failing in a full run
// while passing in isolation.
const CONTEXT_TTL_MS = 5 * 60 * 1000;
// Keyed by model. A single cache returned qwen3.5:9b's declared window for
// whatever model was actually loaded, so anyone running something larger was
// told their own model's capability was 9B's.
const contextCache = new Map();
const contextInFlight = new Map();

function resetOllamaContextCache() {
    contextCache.clear();
    contextInFlight.clear();
}

function detectOllamaContext(model) {
    // Read every call (one small file): a changed setting, e.g. after
    // POST /api/ollama/context, must not wait out the cache.
    const { configured, managed } = ollamaConfig.inspect();
    const key = `${model || '@default'}\n${configured}\n${Boolean(managed)}`;
    const cached = contextCache.get(key);
    if (cached && (Date.now() - cached.at) < CONTEXT_TTL_MS) {
        return Promise.resolve(cached.value);
    }
    const pending = contextInFlight.get(key);
    if (pending) return pending;

    const probe = probeOllamaContext(model, configured, Boolean(managed))
        .then((result) => {
            contextCache.set(key, { value: result, at: Date.now() });
            return result;
        })
        .finally(() => { contextInFlight.delete(key); });

    contextInFlight.set(key, probe);
    return probe;
}

async function probeOllamaContext(model, configured, managed) {
    let declared = null;
    // The model the workspace is actually configured with. Falling back to a
    // literal meant `declared` described a model the user may not be running.
    let target = model;
    if (!target) {
        try {
            target = await detectCtxModel();
        } catch (_err) {
            // Detection is best-effort; the probe below still needs a name, and
            // the historical default is the safest guess.
            target = null;
        }
    }
    try {
        const response = await fetch(`${ollamaConfig.ollamaUrl()}/api/show`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: target || 'qwen3.5:9b' }),
            signal: AbortSignal.timeout(5000)
        });
        const payload = await response.json();
        const info = payload.model_info || {};
        const key = Object.keys(info).find((k) => k.endsWith('.context_length'));
        if (key) declared = Number(info[key]) || null;
    } catch (_err) {
        // Ollama unreachable or an older API — the caller reports it as unknown.
    }

    // YodaMan names the window in every request, so this is what is served.
    const effective = ollamaConfig.servedContextTokens({ configured });
    return {
        declared,
        configured,
        effective,
        // Only a Homebrew-run Ollama can be reconfigured from the Dashboard (POST /api/ollama/context).
        managed,
        small: effective === null || effective < SMALL_CONTEXT_THRESHOLD,
        advice: effective && effective >= SMALL_CONTEXT_THRESHOLD
            ? null
            : `YodaMan is asking Ollama for a small context window (${effective} tokens)`
              + `${declared ? `, while this model supports ${declared.toLocaleString()}` : ''}. `
              + 'The agent prompt is trimmed to fit, which costs answer quality. '
              + (managed ? 'Raise it from the Dashboard, which restarts Ollama.' : 'Start YodaMan with OLLAMA_CONTEXT_LENGTH=32768 to raise it.')
    };
}

/** Heuristic: models under ~14B params struggle with structured tool calls. */
function isWeakModel(model) {
    if (!model) return null;
    const match = String(model).match(/(\d+)b/i);
    if (!match) return null;
    return parseInt(match[1], 10) < 14;
}

/** A check result as /api/health reports it. Startup and the Dashboard's Repair both use this. */
function healthEntry(result, { includeRunning = false } = {}) {
    // Only a number gets a "v": Graphify's label is "installed", not "vinstalled".
    const version = !result.version ? 'unknown version' : /^\d/.test(result.version) ? `v${result.version}` : result.version;
    const running = includeRunning ? (result.running ? ' (running)' : ' (not running)') : '';
    return {
        ok: result.found,
        version: result.version || null,
        message: result.found ? `${version} at ${result.path}${running}` : result.error
    };
}

module.exports = {
    healthEntry, resetCtxModelCache, locate, check, checkAll, checkRunning, which, isRunnable, detectCtxModel, detectOllamaContext, resetOllamaContextCache,
    isWeakModel, isOlder, SERVICES, PLATFORM_PATHS };
