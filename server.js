const express = require('express');
const http = require('http');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

// First, before anything reads config.json or opens yodaman.db: the user's
// data folder, with data from an older install copied in (see DataPaths).
const dataPaths = require('./backend/infrastructure/DataPaths');
const dataMigration = dataPaths.prepareDataDir();

// Initialize Infrastructure & Services
process.env.DOTENVX_QUIET = 'true';
const watcherService = require('./backend/infrastructure/FileSystemWatcher');
const queueService = require('./backend/core/QueueService');
const contextEngine = require('./backend/infrastructure/ContextEngine');
const apiRoutes = require('./backend/interfaces/RestController');
const logger = require('./backend/infrastructure/Logger');
const graphifyService = require('./backend/infrastructure/GraphifyService');
const dependencyChecker = require('./backend/infrastructure/DependencyChecker');
const stardustLive = require('./backend/stardust/StardustLive');
const originPolicy = require('./backend/infrastructure/OriginPolicy');
const settings = require('./backend/infrastructure/SettingsProvider');

// ─────────────────────────────────────────────────────────────────────────
//  HEALTH — shared state populated by initialize() and queried by
//  the /api/health endpoint. Every dependency check stores its status
//  here rather than crashing the process.
// ─────────────────────────────────────────────────────────────────────────
const healthState = {
    started: false,
    graphify: { ok: null, message: 'not checked' },
    ollama: { ok: null, message: 'not checked' },
    ctx: { ok: null, message: 'not checked' },
    openspec: { ok: null, message: 'not checked' },
    config: { ok: null, message: 'not checked' },
    projects: 0,
    indexed: 0,
    syncComplete: false
};

const app = express();
const PORT = Number(process.env.YODAMAN_PORT || 3090);
// Loopback by default. Binding 0.0.0.0 exposed the API to every device on the
// network; mobile pairing is the only reason to widen it, so that now has to be
// an explicit opt-in via YODAMAN_HOST=0.0.0.0.
const HOST = process.env.YODAMAN_HOST || '127.0.0.1';
const CONFIG_PATH = dataPaths.configPath();

// First, so refused requests (bad JSON, a body over the limit) carry them too.
// 'wasm-unsafe-eval' lets the page compile WebAssembly (Holocron's layout
// engine) and nothing else: JavaScript eval stays forbidden. Without it the
// engine failed with a CSP CompileError and Holocron fell back to its basic
// layout. tests/infrastructure/SecurityHeaders.test.js holds both halves.
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' http://localhost:* http://127.0.0.1:*"
    );
    next();
});

// Reflect loopback origins only. `cors()` sent Access-Control-Allow-Origin: *,
// which let any website read API responses. See OriginPolicy for the rationale.
app.use(cors({ origin: originPolicy.corsOrigin, credentials: true }));
app.use(logger.requestId);
app.use(logger.requestLogger);
app.use(express.json());
// --- Static File Serving ---
const DIST_PATH = path.join(__dirname, 'dist');
if (fs.existsSync(DIST_PATH)) {
    app.use(express.static(DIST_PATH));
    logger.info('serving_production_frontend');
}

// Expose health state for the RestController
app.set('healthState', healthState);
// Health reports the port actually served; it used to fall back to 3090 always.
app.set('port', PORT);

// --- API Routes ---
app.use('/api', apiRoutes);

app.use((err, req, res, _next) => {
    // Malformed JSON or a body over the limit is the caller's mistake, not a crash here.
    if (err.status >= 400 && err.status < 500) {
        logger.warn('http_request_rejected', { requestId: req.id, method: req.method, path: req.originalUrl, status: err.status, reason: err.message });
        return res.status(err.status).json({ error: err.message, requestId: req.id, code: 'invalid_request' });
    }
    logger.error('http_unhandled_error', err, {
        requestId: req.id,
        method: req.method,
        path: req.originalUrl,
        userAction: 'http_request',
        severity: 'critical'
    });
    res.status(500).json({ error: err.message, requestId: req.id, code: 'http_unhandled_error' });
});

// --- SPA Catch-all ---
// Unknown /api paths never get here: RestController ends with a JSON 404.
// Express 5 removed the bare '*' path. '/*splat' is the v5 spelling for
// "match everything", with `splat` naming the captured segments.
app.get('/*splat', (req, res) => {
    const indexPath = path.join(DIST_PATH, 'index.html');
    if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
    } else {
        res.status(404).send('Frontend not built. Run npm run build.');
    }
});

// ─────────────────────────────────────────────────────────────────────────
//  STARTUP SYNC — graceful degradation: every check is wrapped so a
//  single missing dependency never kills the process.
// ─────────────────────────────────────────────────────────────────────────
async function initialize() {
    logger.info('startup_sync_started');

    // 1. Graphify
    try {
        await graphifyService.assertAvailable();
        healthState.graphify = { ok: true, message: 'available' };
        logger.info('startup_dependency_ok', { dependency: 'graphify' });
    } catch (err) {
        healthState.graphify = { ok: false, message: err.message };
        logger.warn('startup_dependency_missing', { dependency: 'graphify', reason: err.message });
    }

    // 2. CLI dependencies — checked via DependencyChecker, which handles the
    //    Electron PATH gap. `includeRunning` is set for tools that expose a
    //    health endpoint, so the message reports reachability too.
    const CLI_DEPENDENCIES = [
        { name: 'ollama', label: 'Ollama', includeRunning: true },
        { name: 'ctx', label: 'ctx', includeRunning: false },
        { name: 'openspec', label: 'openspec', includeRunning: false }
    ];

    for (const dep of CLI_DEPENDENCIES) {
        try {
            const result = await dependencyChecker.check(dep.name);
            healthState[dep.name] = dependencyChecker.healthEntry(result, { includeRunning: dep.includeRunning });

            if (result.found) {
                logger.info('startup_dependency_ok', {
                    dependency: dep.name,
                    version: result.version || null,
                    path: result.path,
                    running: dep.includeRunning ? result.running : null
                });
            } else {
                // Missing dependencies degrade features but never stop startup —
                // warn (not error) so the runtime log distinguishes the two.
                logger.warn('startup_dependency_missing', {
                    dependency: dep.name,
                    reason: result.error,
                    installHint: result.installHint || result.installUrl || null
                });
            }
        } catch (err) {
            healthState[dep.name] = { ok: false, message: `${dep.label} check failed: ${err.message}` };
            logger.error('startup_dependency_check_failed', err, { dependency: dep.name });
        }
    }

    // 3. Config file, read once for the checks and the sync below.
    let config = { watchedDirectories: [], removedDirectories: [] };
    let configReadable = true;
    try {
        if (fs.existsSync(CONFIG_PATH)) config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
        healthState.config = { ok: true, message: `loaded (${config.watchedDirectories?.length || 0} dirs)` };
    } catch (err) {
        // Continuing with an empty config is survivable; doing it in silence is
        // not. Every watched directory disappears, so the user opens YodaMan to
        // find their projects gone and nothing anywhere saying why.
        configReadable = false;
        healthState.config = { ok: false, message: `config load failed: ${err.message}` };
        logger.error('config_unreadable_at_startup', err, {
            path: CONFIG_PATH,
            userAction: 'startup_sync',
            severity: 'high',
            hint: 'config.json could not be parsed, so no watched directories were loaded. '
                + 'Fix the JSON and restart, or copy config.example.json over it.'
        });
    }
    config.watchedDirectories = Array.isArray(config.watchedDirectories) ? config.watchedDirectories : [];
    config.removedDirectories = Array.isArray(config.removedDirectories) ? config.removedDirectories : [];

    // 4. Watch every registered workspace. This needs only config.json, so it
    //    runs before, and regardless of, the ctx sync: when ctx was missing at
    //    startup no workspace used to be watched at all.
    const watchedDirectories = config.watchedDirectories.filter(p => !apiRoutes.isGeneratedTempWorkspace(p));
    watchedDirectories.forEach(p => watcherService.setupWatcher(p));
    healthState.projects = watchedDirectories.length;

    // 5. Project sync (ctx index) — non-fatal
    try {
        const cliData = await contextEngine.executeJson(['list']);
        const cliPaths = cliData.projects.map(p => p.path);

        // Merge ctx projects into watched directories — ctx is the source of truth.
        // New ctx projects are auto-added and watched. Not
        // over an unreadable config.json: saving would replace the user's
        // workspaces with ctx's list.
        const newProjects = configReadable
            ? cliPaths.filter(p => !config.removedDirectories.includes(p) && !watchedDirectories.includes(p)
                // ctx remembers deleted and temporary folders; neither is a workspace.
                && fs.existsSync(p) && !apiRoutes.isGeneratedTempWorkspace(p))
            : [];
        watchedDirectories.push(...newProjects);
        newProjects.forEach(p => watcherService.setupWatcher(p));

        if (newProjects.length || watchedDirectories.length !== config.watchedDirectories.length) {
            fs.writeFileSync(CONFIG_PATH, JSON.stringify({ ...config, watchedDirectories }, null, 2));
            logger.info('config_synced_from_ctx', { projects: watchedDirectories.length, new: newProjects.length });
        }

        // ctx has indexed these already: indexing them again kept a first start
        // busy for minutes per project. Only a missing graph is built, one at a time.
        (async () => {
            for (const p of newProjects) {
                if (graphifyService.status(p).graphExists) continue;
                await graphifyService.build(p, { update: true }).catch(err =>
                    logger.error('startup_graphify_build_failed', err, { path: p }));
            }
        })();

        const activeCliPaths = new Set(cliPaths.filter(p => !config.removedDirectories.includes(p)));
        healthState.projects = watchedDirectories.length;
        healthState.indexed = watchedDirectories.filter(p => activeCliPaths.has(p)).length;
        healthState.syncComplete = true;

        logger.info('startup_sync_completed', {
            projects: healthState.projects,
            indexedMatches: healthState.indexed,
            ignoredCtxOnlyProjects: Math.max(cliPaths.length - healthState.indexed, 0)
        });
    } catch (err) {
        logger.error('startup_sync_failed', err);
    }

    healthState.started = true;

    // Single summary line so a support log shows the whole dependency picture
    // without having to correlate the individual startup entries above.
    const DEPENDENCY_KEYS = ['graphify', 'ollama', 'ctx', 'openspec', 'config'];
    const degraded = DEPENDENCY_KEYS.filter(key => healthState[key] && healthState[key].ok !== true);

    logger.info('startup_health_summary', {
        healthy: degraded.length === 0,
        degraded,
        versions: DEPENDENCY_KEYS.reduce((acc, key) => {
            acc[key] = (healthState[key] && healthState[key].version) || null;
            return acc;
        }, {}),
        projects: healthState.projects,
        indexed: healthState.indexed
    });
}

const server = http.createServer(app);
stardustLive.attachToServer(server);

server.listen(PORT, HOST, async () => {
    logger.info('runtime_started', { url: `http://localhost:${PORT}`, host: HOST });
    logger.info('data_dir_ready', { dataDir: dataPaths.dataDir(), config: CONFIG_PATH, database: dataPaths.databasePath(), copiedFromInstall: dataMigration.copied });
    for (const { file, error } of dataMigration.failed) {
        // The old copy is untouched, so nothing is lost, but this run starts without it.
        logger.error('data_migration_failed', new Error(error), { file, from: dataPaths.INSTALL_ROOT, to: dataPaths.dataDir(), severity: 'high' });
    }
    if (HOST !== '127.0.0.1' && HOST !== 'localhost') {
        logger.warn('runtime_bound_non_loopback', {
            host: HOST,
            detail: 'API is reachable from other devices on this network. Pairing tokens are the only control.'
        });
    }
    // Announce any security setting that differs from its secure default, so
    // drift shows up in runtime.log rather than waiting for the next audit.
    for (const item of settings.drift()) {
        logger.warn('security_setting_non_default', {
            setting: item.key,
            value: item.value,
            expected: item.expected,
            source: item.source,
            severity: 'medium'
        });
    }
    // Non-fatal: initialize() stores results in healthState, never exits.
    await initialize().catch(err => logger.error('startup_initialize_error', err));
});

// --- Graceful Shutdown ---
function gracefulShutdown() {
    logger.info('runtime_shutdown_started');
    queueService.killActive();
    contextEngine.stopAll();
    watcherService.closeAll();
    process.exit(0);
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);
process.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    logger.error('runtime_unhandled_rejection', err, {
        userAction: 'runtime',
        severity: 'critical'
    });
});
process.on('uncaughtException', (err) => {
    // A taken port is the one startup failure with an obvious cause and an
    // obvious fix, and it deserves to say so. Reported as a generic uncaught
    // exception it read as a crash — and to anyone launching the desktop app it
    // read as nothing at all, because the shell simply showed a black window
    // with no runtime behind it. Name it, and say what to do.
    if (err && err.code === 'EADDRINUSE') {
        const port = err.port || PORT;
        logger.error('runtime_port_in_use', err, {
            port,
            userAction: 'runtime',
            severity: 'critical',
            hint: `Port ${port} is already in use — another YodaMan runtime is probably running. `
                + `Find it with "lsof -nP -iTCP:${port} -sTCP:LISTEN" and stop it, or set YODAMAN_PORT to a free port.`
        });
        process.stderr.write(
            `\nYodaMan cannot start: port ${port} is already in use.\n`
            + `Another runtime is probably already running.\n\n`
            + `  lsof -nP -iTCP:${port} -sTCP:LISTEN   # find it\n`
            + `  YODAMAN_PORT=3091 yodaman             # or use another port\n\n`
        );
        process.exit(2);
    }

    logger.error('runtime_uncaught_exception', err, {
        userAction: 'runtime',
        severity: 'critical'
    });
    process.exit(1);
});
