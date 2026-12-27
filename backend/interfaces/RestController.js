const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const execFileAsync = require('util').promisify(execFile);

// Infrastructure Layer
const contextEngine = require('../infrastructure/ContextEngine');
const localModel = require('../infrastructure/LocalModel');
const watcherService = require('../infrastructure/FileSystemWatcher');
const toolBox = require('../infrastructure/ToolBox');
const searchRouter = require('../services/searchRouter');
const searchPipeline = require('../core/SearchPipeline');
const fileUploadService = require('../services/fileUploadService');
const auditLog = require('../infrastructure/AuditLog');
const dataPaths = require('../infrastructure/DataPaths');
const pairingService = require('../infrastructure/PairingService');
const originPolicy = require('../infrastructure/OriginPolicy');
const logger = require('../infrastructure/Logger');
const {
    getConfigPath,
    validateIndexableDirectory,
    validateWorkspaceCandidate,
    resolveRegisteredProjectPath
} = require('./support/workspaces');
const graphifyService = require('../infrastructure/GraphifyService');
const dependencyChecker = require('../infrastructure/DependencyChecker');
const setupPlanner = require('../infrastructure/SetupPlanner');
const ollamaConfig = require('../infrastructure/OllamaConfig');
const dependencyDoctor = require('../infrastructure/DependencyDoctor');
const workspaceReadiness = require('../infrastructure/WorkspaceReadiness');
const mcpClients = require('../infrastructure/McpClients');

const multer = require('multer');

// Core Layer
const queueService = require('../core/QueueService');
const agentEngine = require('../core/AgentReasoningEngine');

const router = express.Router();
// Express 5 leaves req.body undefined when a request has no JSON body, so every
// `req.body.x` read threw and answered 500 instead of the route's own 400.
router.use((req, _res, next) => {
    req.body ??= {};
    next();
});
const BUNDLED_PLUGINS_DIR = path.resolve(__dirname, '../../plugins');
const DEFAULT_PLUGINS = new Set(['graphify', 'Grand-Inquisitor', 'CodeTrooper', 'Droid-Sweep', 'lightsaber']);

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        fs.mkdir(dataPaths.userPluginsDir(), { recursive: true }, (err) => cb(err, dataPaths.userPluginsDir()));
    },
    filename: (req, file, cb) => {
        try {
            cb(null, newPluginFilename(file.originalname));
        } catch (err) {
            cb(err);
        }
    }
});
const upload = multer({ storage });

// multer hands a refused file name to next(err), which reached the app's
// error handler as a 500. Answer it here with its own status and code.
function receivePluginUpload(req, res, next) {
    upload.single('plugin')(req, res, (err) => (
        err ? jsonError(res, err.status || 400, err.message, err.code || 'invalid_plugin') : next()
    ));
}


/**
 * RestController (Interface Layer)
 * 
 * Maps HTTP endpoints to business logic and infrastructure actions.
 */

let config = { watchedDirectories: [], removedDirectories: [] };

const { jsonError, validateString, validateProjectId, resolveUserPath, isLocalRequest } = require('./support/http');


function isPairingRequiredByDefault() {
    const settings = require('../infrastructure/SettingsProvider');
    return settings.get('requirePairingToken');
}

function arePluginUploadsEnabled() {
    const settings = require('../infrastructure/SettingsProvider');
    return settings.get('allowPluginUploads');
}

function safePluginFilename(originalName) {
    const filename = path.basename(validateString(originalName, 'plugin filename', { max: 200 }));
    if (filename !== originalName || filename.includes('..')) {
        throw Object.assign(new Error('Invalid plugin filename'), { status: 400, code: 'invalid_plugin' });
    }
    if (!/^[a-zA-Z0-9_-]+\.(js|zip)$/.test(filename)) {
        throw Object.assign(new Error('Plugin upload must be a .js or .zip file with a safe filename'), { status: 400, code: 'invalid_plugin' });
    }
    return filename;
}

/**
 * An upload may add a plugin, never replace one: an archive's main.js would
 * otherwise overwrite Holocron's, and a graphify.js a default plugin.
 */
function newPluginFilename(originalName) {
    const filename = safePluginFilename(originalName);
    if ([BUNDLED_PLUGINS_DIR, dataPaths.userPluginsDir()].some((dir) => fs.existsSync(path.join(dir, filename)))) {
        throw Object.assign(new Error(`A plugin file named ${filename} is already installed. Delete it first to replace it.`), { status: 409, code: 'plugin_exists' });
    }
    return filename;
}

/**
 * Recursively lists files under `dir`, skipping macOS archive noise
 * (`__MACOSX/`, dotfile directories, `._` resource forks).
 *
 * Unreadable entries are logged and skipped rather than silently aborting the
 * walk: an uploaded zip can legitimately contain something we cannot stat, and
 * the previous `catch {}` turned that into an empty result with no explanation.
 *
 * @param {string} dir - Directory to walk.
 * @param {(entryName: string) => boolean} [accept] - Filter applied to files only.
 * @returns {string[]} Absolute paths of matching files.
 */
// Depth cap and symlink refusal are both load-bearing, and this input is
// attacker-shaped: the directory being walked is an archive somebody uploaded.
//
// The walk previously used fs.statSync, which resolves a symlink to its target,
// so a link pointing at an ancestor reported isDirectory() === true and the
// recursion never terminated. The same mistake in GraphifyService pinned the
// whole runtime at 100% CPU for 17 hours — this walk is synchronous too, so a
// crafted zip would wedge the event loop exactly the same way, and here the
// cycle can be authored deliberately rather than arriving by accident.
const MAX_ARCHIVE_DEPTH = 12;

function walkArchiveFiles(dir, accept = () => true, depth = 0) {
    let found = [];
    let entries;

    if (depth > MAX_ARCHIVE_DEPTH) {
        logger.warn('plugin_archive_depth_exceeded', { dir, depth, max: MAX_ARCHIVE_DEPTH });
        return found;
    }

    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
        logger.warn('plugin_archive_walk_skipped', { dir, reason: err.message });
        return found;
    }

    for (const entry of entries) {
        if (entry.name.startsWith('._')) continue;

        const entryPath = path.join(dir, entry.name);

        // isSymbolicLink() comes off the dirent, so it describes the link
        // itself. Do not reintroduce statSync() here — that follows the link
        // and reports the target, which is the bug described above.
        if (entry.isSymbolicLink()) {
            logger.warn('plugin_archive_symlink_skipped', { path: entryPath });
            continue;
        }

        if (entry.isDirectory()) {
            if (entry.name.startsWith('__MACOSX') || entry.name.startsWith('.')) continue;
            found = found.concat(walkArchiveFiles(entryPath, accept, depth + 1));
        } else if (entry.isFile() && accept(entry.name)) {
            found.push(entryPath);
        }
    }

    return found;
}

function requirePluginUploadsEnabled(req, res, next) {
    if (!arePluginUploadsEnabled()) {
        return jsonError(res, 403, 'Plugin uploads are disabled. Set YODAMAN_ALLOW_PLUGIN_UPLOADS=true only for trusted local support sessions.', 'plugin_uploads_disabled');
    }
    return next();
}

// FIRST GATE — reject browser-initiated cross-site requests.
//
// This must run before everything else. The loopback check below trusts the TCP
// source address, which cannot tell the user's own UI apart from a malicious
// page the user happens to have open: both arrive from 127.0.0.1. Without this
// guard any website could call PUT /settings, enable allowAgentCommands, and
// reach shell execution. See backend/infrastructure/OriginPolicy.js.
router.use(originPolicy.crossSiteGuard);

// Records which MCP client a request came from, when one says so. Identity
// only — see McpClients for what this deliberately does not keep.
router.use(mcpClients.middleware);

// SECOND GATE — pairing token for non-local callers.
//
// Reaching this point means the request is either same-origin from a local UI or
// from a non-browser client. A local *process* is still trusted deliberately: it
// already runs with the user's privileges, so gating it would buy nothing. What
// is no longer trusted is a remote *page* that merely reaches us over loopback.
function pairingTokenGate(req, res, next) {
    if (req.path.startsWith('/pairing')) return next();
    if (!isPairingRequiredByDefault()) return next();
    if (isLocalRequest(req)) return next();

    const token = req.get('X-YodaMan-Token');
    if (!pairingService.validate(token)) {
        return jsonError(res, 401, 'Valid YodaMan pairing token is required', 'pairing_token_required');
    }

    return next();
}
router.use(pairingTokenGate);

router.use('/upload', fileUploadService.router);

/** Set while config.json exists but cannot be read: writing then would wipe it. */
let configError = null;

function loadConfig() {
    configError = null;
    config = { watchedDirectories: [], removedDirectories: [] };
    const configPath = getConfigPath();
    if (fs.existsSync(configPath)) {
        try {
            config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        } catch (err) {
            configError = err;
            logger.error('config_load_failed', err, { path: configPath });
            config = { watchedDirectories: [], removedDirectories: [] };
        }
    }
    config.watchedDirectories = Array.isArray(config.watchedDirectories) ? config.watchedDirectories : [];
    config.removedDirectories = Array.isArray(config.removedDirectories) ? config.removedDirectories : [];
    const originalWatchedCount = config.watchedDirectories.length;
    config.watchedDirectories = config.watchedDirectories.filter(dir => !isGeneratedTempWorkspace(dir));
    if (config.watchedDirectories.length !== originalWatchedCount && fs.existsSync(configPath)) {
        saveConfig();
    }
    return config;
}

loadConfig();

/** Answers the request and returns true when config.json must not be written. */
function refusedUnreadableConfig(res) {
    if (!configError) return false;
    jsonError(res, 500, `config.json could not be read, so nothing was changed: ${configError.message}`, 'config_unreadable');
    return true;
}

function saveConfig() {
    dataPaths.prepareDataDir();
    fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2));
}

function isGeneratedTempWorkspace(dirPath) {
    const resolved = path.resolve(String(dirPath || ''));
    const relativeToTmp = path.relative(os.tmpdir(), resolved);
    const insideTmp = relativeToTmp && !relativeToTmp.startsWith('..') && !path.isAbsolute(relativeToTmp);
    return insideTmp && /^yodaman-(graph-studio|graphify-service|graph-doctor|docs|audit-test|approval|test)-/.test(path.basename(resolved));
}

/**
 * Remove the Context Expert index registered for exactly this path.
 *
 * This used to try the folder name as a fallback, and folder names are not
 * unique: removing a Documents/yodaman workspace ran `ctx remove yodaman`, the
 * index of a different folder. A path ctx does not hold has nothing to remove.
 */
async function removeFromCtxIndex(dirPath) {
    const name = await contextEngine.projectName(dirPath, { exact: true });
    if (!name) return false;
    try {
        await contextEngine.execute(['remove', name]);
        contextEngine.forgetProjects();
        logger.info('ctx_project_removed', { path: dirPath, target: name });
        return true;
    } catch (err) {
        logger.warn('ctx_project_remove_failed', { path: dirPath, target: name, error: err.message });
        return false;
    }
}

/**
 * A registered workspace, by path or by folder name (as search accepts it).
 * Anything else is refused with 404 workspace_not_registered: /api/ask once
 * resolved any path and wrote graphify-out/ into whatever folder it named.
 */
function resolveProjectPath(projectId) {
    if (!projectId) return undefined;
    return resolveRegisteredProjectPath(searchPipeline.resolveProject(projectId));
}

function buildAskPrompt(question, graphInsights, hits) {
    const context = [];
    if (graphInsights) {
        context.push(
            'Use these Graphify knowledge graph insights when answering. Treat them as structural context from code, docs, and diagrams, and cite concrete files or entities when useful.',
            '',
            graphInsights,
            ''
        );
    }
    if (hits.length) {
        context.push(
            'The workspace search found these passages, best first (ranked by Graphify, tagged with the OpenSpec specs that cover them):',
            '',
            hits.map(formatSearchResult).join('\n\n'),
            ''
        );
    }
    return context.length ? [...context, 'User question:', question].join('\n') : question;
}

function sanitizeGraphReportForChat(report) {
    return String(report || '')
        .replace(/\n## Community Hubs \(Navigation\)[\s\S]*?(?=\n## |\s*$)/, '\n')
        .trim();
}

function formatSearchResult(result, index) {
    const filePath = result.metadata?.path || result.path || 'unknown file';
    const line = result.metadata?.line ? `:${result.metadata.line}` : '';
    const specs = result.specFlag?.covered ? ` (specs: ${result.specFlag.specs.join(', ')})` : '';
    const snippet = result.content || result.text || result.snippet || '';
    return `${index + 1}. ${filePath}${line}${specs}\n${snippet}`.trim();
}

function buildLocalAskFallbackAnswer({ question, hits, graphInsights, cause }) {
    const snippets = hits.map(formatSearchResult).join('\n\n');
    return [
        `The local model did not answer (${cause.message}). This is what the search found instead.`,
        '',
        graphInsights ? `Graph context:\n${graphInsights}` : 'Graph context: no graph context was available.',
        '',
        snippets ? `Matching code snippets:\n${snippets}` : 'Matching code snippets: no local search matches were found.',
        '',
        `Question: ${question}`
    ].join('\n');
}

// --- Project Management ---

router.get('/projects', async (req, res) => {
    loadConfig();
    try {
        const cliData = await contextEngine.executeJson(['list']);
        const cliProjects = cliData.projects.map(p => ({
            // The folder name, as everywhere else. ctx's own name is an index
            // key, made unique per folder (ContextEngine.indexNameFor), so it
            // can read "yodaman-bbc91a"; that is not what a person calls it.
            name: path.basename(p.path) || p.name,
            indexName: p.name,
            path: p.path,
            id: p.id || p.path,
            // ctx reports these as fileCount/chunkCount. Reading p.files and
            // p.chunks silently yielded 0 for every project, indexed or not, so
            // the endpoint advertised an empty index for a fully indexed
            // workspace. Both spellings are accepted in case ctx's shape moves.
            files: p.fileCount ?? p.files ?? 0,
            chunks: p.chunkCount ?? p.chunks ?? 0,
            indexed: true
        })).filter(p => !config.removedDirectories.includes(p.path) && !isGeneratedTempWorkspace(p.path));

        // Merge ctx projects with watched directories.
        // ctx is the source of truth; config.watchedDirectories may have
        // manually-added paths not yet indexed by ctx.
        const cliByPath = new Map(cliProjects.map(p => [p.path, p]));
        const result = [...cliProjects];

        // Add any watched directories not in ctx (pending / not yet indexed)
        for (const dir of config.watchedDirectories) {
            if (!cliByPath.has(dir)) {
                result.push({ name: path.basename(dir), path: dir, id: dir, files: 0, chunks: 0, indexed: false });
            }
        }

        res.json(result);
    } catch (err) {
        logger.warn('projects_list_ctx_failed', { requestId: req.id, error: err.message });
        res.json(config.watchedDirectories.map(d => ({ name: path.basename(d), path: d, id: d, files: 0, chunks: 0, indexed: false })));
    }
});

router.post('/projects', (req, res) => {
    let resolvedPath;
    try {
        resolvedPath = resolveUserPath(req.body?.path);
        validateWorkspaceCandidate(resolvedPath);
    } catch (err) {
        return jsonError(res, err.status || 400, err.message, err.code || 'invalid_path');
    }

    loadConfig();
    if (refusedUnreadableConfig(res)) return;
    if (!config.watchedDirectories.includes(resolvedPath)) {
        config.watchedDirectories.push(resolvedPath);
        config.removedDirectories = config.removedDirectories.filter(p => p !== resolvedPath);
        saveConfig();
        watcherService.setupWatcher(resolvedPath);
        queueService.addToQueue(resolvedPath);
        res.status(201).json({ message: 'Project added', path: resolvedPath });
    } else {
        res.status(200).json({ message: 'Already exists' });
    }
});

router.delete('/projects', async (req, res) => {
    let resolvedPath;
    try {
        resolvedPath = resolveUserPath(req.body?.path);
    } catch (err) {
        return jsonError(res, err.status || 400, err.message, 'invalid_path');
    }
    
    loadConfig();
    if (refusedUnreadableConfig(res)) return;
    const wasWatched = config.watchedDirectories.includes(resolvedPath);
    config.watchedDirectories = config.watchedDirectories.filter(p => p !== resolvedPath);
    if (!config.removedDirectories.includes(resolvedPath)) {
        config.removedDirectories.push(resolvedPath);
    }
    saveConfig();
    
    watcherService.removeWatcher(resolvedPath);
    const ctxRemoved = await removeFromCtxIndex(resolvedPath);
    logger.info('project_removed', { requestId: req.id, path: resolvedPath, wasWatched, ctxRemoved });
    res.json({ message: 'Project removed', path: resolvedPath, wasWatched, ctxRemoved });
});

router.put('/projects', (req, res) => {
    let resolvedPath;
    let nextResolvedPath;
    try {
        resolvedPath = resolveUserPath(req.body?.path);
        nextResolvedPath = resolveUserPath(req.body?.nextPath, 'nextPath');
        // The new path is registered by this call, so it must pass what POST /projects checks.
        if (nextResolvedPath !== resolvedPath) validateWorkspaceCandidate(nextResolvedPath);
    } catch (err) {
        return jsonError(res, err.status || 400, err.message, err.code || 'invalid_path');
    }

    loadConfig();
    if (refusedUnreadableConfig(res)) return;
    if (!config.watchedDirectories.includes(resolvedPath)) {
        return jsonError(res, 404, 'Project path is not being watched', 'project_not_found');
    }

    if (resolvedPath === nextResolvedPath) {
        return res.status(200).json({ message: 'Project path unchanged', path: resolvedPath });
    }

    if (config.watchedDirectories.includes(nextResolvedPath)) {
        return jsonError(res, 409, 'Target project path is already being watched', 'project_exists');
    }

    config.watchedDirectories = config.watchedDirectories.map(p => (
        p === resolvedPath ? nextResolvedPath : p
    ));
    config.removedDirectories = config.removedDirectories.filter(p => p !== nextResolvedPath);
    saveConfig();

    watcherService.removeWatcher(resolvedPath);
    removeFromCtxIndex(resolvedPath).catch(err => {
        logger.warn('ctx_project_remove_after_update_failed', { path: resolvedPath, error: err.message });
    });
    watcherService.setupWatcher(nextResolvedPath);
    queueService.addToQueue(nextResolvedPath);

    res.json({ message: 'Project path updated', path: nextResolvedPath, previousPath: resolvedPath });
});

const sessionStore = require('../infrastructure/SessionStore');

// --- AI & Intelligence ---

router.get('/sessions', (req, res) => {
    let projectId;
    try {
        projectId = validateString(req.query.projectId, 'projectId', { max: 4096 });
    } catch (err) {
        return jsonError(res, err.status || 400, err.message, 'invalid_project_id');
    }
    res.json(sessionStore.getMessages(projectId));
});

router.delete('/sessions', (req, res) => {
    let projectId;
    try {
        projectId = validateString(req.query.projectId, 'projectId', { max: 4096 });
    } catch (err) {
        return jsonError(res, err.status || 400, err.message, 'invalid_project_id');
    }
    sessionStore.clearSession(projectId);
    res.json({ message: 'Session cleared' });
});

router.post('/ask', async (req, res) => {
    let question;
    let projectId;
    let projectPath;
    try {
        question = validateString(req.body?.question, 'question', { max: 20000 });
        // Punctuation alone (`---`) is nothing to search for, and Graphify refuses it.
        if (!/[\p{L}\p{N}]/u.test(question)) {
            throw Object.assign(new Error('question must contain a letter or digit'), { status: 400, code: 'invalid_question' });
        }
        projectId = validateProjectId(req.body?.projectId);
        projectPath = resolveProjectPath(projectId);
    } catch (err) {
        return jsonError(res, err.status || 400, err.message, err.code || 'invalid_request');
    }

    if (projectId) {
        sessionStore.saveMessage(projectId, { role: 'user', content: question, timestamp: new Date() });
    }

    try {
        let graphInsights = '';
        if (projectPath) {
            const report = sanitizeGraphReportForChat(graphifyService.readReport(projectPath, { maxChars: 4000 }));
            const queryInsights = await graphifyService.query(question, projectPath).catch((err) => {
                logger.warn('ask_graph_failed', { requestId: req.id, projectPath, error: err.message });
                return '(Graphify could not answer.)';
            });
            graphInsights = [
                'Graph report summary:',
                report || '(No Graphify report generated yet.)',
                '',
                'Question-specific graph traversal:',
                queryInsights
            ].join('\n');
        }
        // The search pipeline, like every search: Context Expert retrieves,
        // Graphify ranks, OpenSpec tags. The same hits back the fallback answer.
        const hits = projectPath
            ? await searchPipeline.search({ query: question, project: projectPath, top: 5, requestId: req.id })
                .then((out) => out.results.slice(0, 5))
                .catch((err) => {
                    logger.warn('ask_search_failed', { requestId: req.id, projectPath, error: err.message });
                    return [];
                })
            : [];
        let answer;
        try {
            const timeoutMs = Number(process.env.YODAMAN_CTX_ASK_TIMEOUT_MS || 120000);
            const reply = await localModel.ask(buildAskPrompt(question, graphInsights, hits), { timeoutMs });
            answer = reply.partial ? `${reply.output.trim()}\n\n_This answer is incomplete: ${reply.error}._` : reply.output.trim();
            if (!answer) throw new Error('the local model returned no text');
        } catch (modelErr) {
            logger.warn('ask_model_fallback_started', {
                requestId: req.id,
                projectId,
                projectPath,
                error: modelErr.message,
                userAction: 'chat_ask',
                severity: 'medium'
            });
            answer = buildLocalAskFallbackAnswer({
                question,
                hits,
                graphInsights,
                cause: modelErr
            });
        }
        if (projectPath && answer) {
            graphifyService.saveResult(projectPath, {
                question,
                answer,
                type: 'query'
            }).catch(err => {
                logger.warn('graphify_save_answer_failed', {
                    requestId: req.id,
                    path: projectPath,
                    userAction: 'chat_ask',
                    severity: 'medium',
                    error: err.message
                });
            });
        }
        
        if (projectId) {
            sessionStore.saveMessage(projectId, { role: 'ai', content: answer, timestamp: new Date() });
        }
        
        res.json({ answer });
    } catch (err) {
        logger.error('ask_failed', err, {
            requestId: req.id,
            projectId,
            projectPath,
            userAction: 'chat_ask',
            severity: 'high'
        });
        res.status(500).json({ error: err.message, code: 'ask_failed', requestId: req.id });
    }
});

// Git routes — see routes/gitRoutes.js
router.use(require('./routes/gitRoutes'));

// Open a workspace file in the user's editor. See routes/editorRoutes.js.
router.use(require('./routes/editorRoutes'));
router.post('/agent/task', async (req, res) => {
    let task;
    let projectId;
    let fileIds;
    try {
        task = validateString(req.body?.task, 'task', { max: 20000 });
        projectId = validateProjectId(req.body?.projectId);
        // The agent's tools read and write inside this folder, so it must be one the user registered.
        resolveProjectPath(projectId);
        fileIds = Array.isArray(req.body?.fileIds)
            ? req.body.fileIds.filter(fileId => typeof fileId === 'string' && fileId.trim()).slice(0, 20)
            : [];
    } catch (err) {
        return jsonError(res, err.status || 400, err.message, err.code || 'invalid_request');
    }

    if (projectId) {
        sessionStore.saveMessage(projectId, { role: 'user', content: task, timestamp: new Date() });
    }

    const taskId = crypto.randomUUID();

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const sendEvent = (data) => {
        res.write(`data: ${JSON.stringify({ taskId, ...data })}\n\n`);
    };

    try {
        const uploadedFiles = [];
        for (const fileId of fileIds) {
            try {
                uploadedFiles.push(fileUploadService.attachTempFileToTask(taskId, fileId));
            } catch (err) {
                sendEvent({ type: 'upload_error', fileId, message: err.message });
            }
        }

        sendEvent({ type: 'task_started', projectId });

        const steps = [];
        const finalAnswer = await agentEngine.executeTask(task, taskId, (step) => {
            steps.push(step);
            sendEvent(step);
        }, { projectId, uploadedFiles });

        if (finalAnswer === null) {
            res.end();
            return;
        }
        
        if (projectId) {
            sessionStore.saveMessage(projectId, { 
                role: 'ai', 
                content: finalAnswer, 
                timestamp: new Date(), 
                isAgent: true,
                steps: steps
            });
        }

        sendEvent({ type: 'final_answer', answer: finalAnswer });
        res.end();
    } catch (err) {
        logger.error('agent_task_failed', err, { requestId: req.id, taskId, projectId });
        sendEvent({ type: 'error', message: err.message });
        res.end();
    }
});

router.post('/agent/approve', (req, res) => {
    const { taskId, approved } = req.body;
    if (!taskId) return jsonError(res, 400, 'taskId is required', 'invalid_task_id');
    
    agentEngine.signalApproval(taskId, approved);
    res.json({ message: 'Signal sent' });
});

router.post('/agent/cancel', (req, res) => {
    const { taskId } = req.body;
    if (!taskId) return jsonError(res, 400, 'taskId is required', 'invalid_task_id');

    agentEngine.cancelTask(taskId);
    res.json({ message: 'Cancellation requested', taskId });
});

router.get('/agent/tasks', (req, res) => {
    res.json(agentEngine.getTasks());
});

router.get('/agent/tasks/:taskId/events', (req, res) => {
    res.json(agentEngine.getTaskEvents(req.params.taskId));
});

router.get('/agent/pending-approvals', (req, res) => {
    res.json(agentEngine.getPendingApprovals());
});

// --- Plugin Management ---

router.get('/plugins', (req, res) => {
const plugins = Array.from(toolBox.plugins.values()).map(p => ({
        name: p.name,
        description: p.description,
        parameters: p.parameters,
        permissions: p.permissions,
        restricted: !p.permissions.includes('unrestricted'),
        // The Plugins page offers Delete only where it can succeed.
        isDefault: DEFAULT_PLUGINS.has(p.name),
        bundled: toolBox.isBundledPlugin(p._path)
    }));
    res.json(plugins);
});

// Their own route: GET /plugins lists what the agent can call.
router.get('/plugins/disabled', (req, res) => {
    res.json([...toolBox.disabledPlugins]);
});

router.post('/plugins', requirePluginUploadsEnabled, receivePluginUpload, (req, res) => {
    logger.info('plugin_upload_received', { filename: req.file?.originalname, size: req.file?.size, mime: req.file?.mimetype, tempPath: req.file?.path });
    if (!req.file) {
        logger.error('plugin_upload_no_file', new Error('No file in request'), { userAction: 'plugin_upload', severity: 'high' });
        return jsonError(res, 400, 'No file uploaded', 'no_file');
    }
    const startTime = Date.now();
    // What this upload put in place, so a failure removes it rather than
    // leaving a half-checked plugin to load, unrestricted, on the next start.
    let installedPath = null;
    let extractDir = null;

    try {
        let pluginFilename = req.file.originalname;
        let pluginPath = req.file.path;
        logger.info('plugin_upload_start', { filename: pluginFilename, path: pluginPath, size: req.file.size });

        // Extract zip files using system unzip (no npm dependency needed)
        if (pluginFilename.endsWith('.zip')) {
            logger.info('plugin_upload_extract_begin', { filename: pluginFilename, size: req.file?.size });
            const { execFileSync } = require('child_process');
            extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-extract-'));
            // argv form, not a shell string: paths reach unzip as literal
            // arguments, so quoting and metacharacters can never be reinterpreted.
            execFileSync('unzip', ['-o', pluginPath, '-d', extractDir], { stdio: 'pipe' });

            // Find the main .js file (prefer main.js, then any .js at root)
            const jsFiles = walkArchiveFiles(extractDir, (entry) => entry.endsWith('.js'));
            // Prefer main.js at root level
            const mainEntry = jsFiles.find(f => path.basename(f) === 'main.js') || jsFiles[0];
            if (!mainEntry) throw new Error('No .js plugin file found in the zip archive');

            // Installed under the archive's name: archives conventionally hold a
            // main.js, and plugins/main.js is Holocron's, so naming it after the
            // entry refused every such archive.
            const safeName = newPluginFilename(`${path.basename(pluginFilename, '.zip')}.js`);
            const targetPath = path.join(dataPaths.userPluginsDir(), safeName);
            fs.copyFileSync(mainEntry, targetPath, fs.constants.COPYFILE_EXCL);
            installedPath = targetPath;

            // Merge plugin.json fields into the plugin if present
            logger.info('plugin_merge_looking_for_json', { extractDir });
            const jsonFiles = walkArchiveFiles(extractDir).filter(f => path.basename(f) === 'plugin.json');
            logger.info('plugin_merge_json_found', { count: jsonFiles.length, files: jsonFiles });
            let mergedPermissions = null;
            for (const jf of jsonFiles) {
                try {
                    const meta = JSON.parse(fs.readFileSync(jf, 'utf8'));
                    if (Array.isArray(meta.permissions)) mergedPermissions = meta.permissions;
                } catch (e) { logger.warn('plugin_json_parse_failed', { file: jf, error: e.message }); }
            }
            // Apply merged permissions by appending to the plugin source
            if (mergedPermissions) {
                let content = fs.readFileSync(targetPath, 'utf8');
                const permStr = JSON.stringify(mergedPermissions);
                // Inject permissions after name field
                content = content.replace(/name:\s*(['"`])[^'"`]+\1/, `$&,permissions:${permStr}`);
                fs.writeFileSync(targetPath, content, 'utf8');
                logger.info('plugin_merge_permissions', { permissions: mergedPermissions });
            }

            // Cleanup
            fs.rmSync(extractDir, { recursive: true, force: true });
            extractDir = null;
            fs.unlinkSync(pluginPath);
            pluginFilename = safeName;
            pluginPath = targetPath;
        }

        const validatedName = safePluginFilename(pluginFilename);
        if (!pluginFilename.endsWith('.zip')) {
            // Only re-validate path if we didn't already extract
            pluginPath = path.join(dataPaths.userPluginsDir(), validatedName);
        }

        logger.info('plugin_upload_require', { pluginPath });
        const plugin = toolBox.requirePlugin(pluginPath);
        logger.info('plugin_upload_validate', { name: plugin.name, file: pluginFilename });
        toolBox.validatePlugin(plugin, { requireExplicitPermissions: true });
        // A new file must not take over an installed plugin's name either.
        if (toolBox.plugins.has(plugin.name) || toolBox.disabledPlugins.has(plugin.name)) {
            throw Object.assign(new Error(`A plugin named ${plugin.name} is already installed. Delete it first to replace it.`), { status: 409, code: 'plugin_exists' });
        }
        logger.info('plugin_upload_loading', { name: pluginFilename });
        toolBox.loadPlugins();
        const elapsed = Date.now() - startTime;
        logger.info('plugin_upload_success', { name: validatedName || pluginFilename, file: pluginFilename, durationMs: elapsed });
        res.json({ message: 'Plugin uploaded and loaded', name: validatedName || pluginFilename });
    } catch (err) {
        if (req.file?.path && fs.existsSync(req.file.path)) {
            fs.unlinkSync(req.file.path);
        }
        if (installedPath && fs.existsSync(installedPath)) fs.unlinkSync(installedPath);
        if (extractDir) fs.rmSync(extractDir, { recursive: true, force: true });
        logger.error('plugin_upload_failed', err, { filename: req.file?.originalname, step: 'extract/validate', userAction: 'plugin_upload', severity: 'high' });
        jsonError(res, err.status || 400, err.message, err.code || 'invalid_plugin');
    }
});

router.delete('/plugins/:name', (req, res) => {
    const { name } = req.params;
    if (DEFAULT_PLUGINS.has(name)) {
        return jsonError(res, 403, `${name} is a default plugin and cannot be removed`, 'mandatory_plugin');
    }

    // A disabled plugin is not loaded, so its file is found the way ToolBox
    // matches files to the disabled list: by the name in the source.
    const file = toolBox.plugins.get(name)?._path
        || (toolBox.disabledPlugins.has(name) && pluginFileNamed(name));
    if (!file) return jsonError(res, 404, 'Plugin not found', 'plugin_not_found');

    // Its file is part of the install: an upgrade brings it back, and deleting
    // it breaks a signed app's signature.
    if (toolBox.isBundledPlugin(file)) {
        return jsonError(res, 403, `${name} comes with YodaMan and cannot be removed, only disabled`, 'mandatory_plugin');
    }

    fs.rmSync(file, { force: true });
    toolBox.plugins.delete(name);
    if (toolBox.disabledPlugins.delete(name)) toolBox.saveDisabledConfig();
    res.json({ message: 'Plugin deleted' });
});

function pluginFileNamed(name) {
    return [BUNDLED_PLUGINS_DIR, dataPaths.userPluginsDir()].filter((dir) => fs.existsSync(dir))
        .flatMap((dir) => fs.readdirSync(dir).map((file) => path.join(dir, file)))
        .find((file) => file.endsWith('.js') && !file.endsWith('.test.js')
        && toolBox.pluginNameIn(fs.readFileSync(file, 'utf8')) === name);
}

// --- Plugin Enable/Disable ---

router.get('/plugins/:name/status', (req, res) => {
    const { name } = req.params;
    const plugin = toolBox.plugins.get(name);
    const isDisabled = toolBox.disabledPlugins.has(name);
    res.json({
        name,
        loaded: !!plugin,
        enabled: !isDisabled,
        disabled: isDisabled
    });
});

router.post('/plugins/:name/open', async (req, res) => {
    const { name } = req.params;
    const plugin = toolBox.plugins.get(name);
    if (!plugin || toolBox.disabledPlugins.has(name)) {
        return jsonError(res, 404, 'Plugin not found or disabled', 'plugin_not_found');
    }

    try {
        logger.info('plugin_open_requested', {
            plugin: name,
            project: req.body?.project,
            diagnostics: req.body?.diagnostics,
            userAction: 'open_plugin'
        });
        const result = await plugin.execute({ _action: 'open', project: req.body?.project });
        if (!result?.opened) {
            const error = new Error('Plugin completed without opening a viewer. The installed plugin does not implement the open action.');
            logger.error('plugin_open_not_confirmed', error, {
                plugin: name,
                project: req.body?.project,
                diagnostics: req.body?.diagnostics,
                result,
                userAction: 'open_plugin',
                severity: 'high'
            });
            return res.status(501).json({ error: error.message, code: 'plugin_open_not_implemented', result });
        }
        logger.info('plugin_open_confirmed', { plugin: name, project: req.body?.project, diagnostics: req.body?.diagnostics });
        res.json({ ok: true, name, project: req.body?.project, result });
    } catch (err) {
        logger.error('plugin_open_failed', err, {
            plugin: name,
            project: req.body?.project,
            userAction: 'open_plugin',
            severity: 'high'
        });
        res.status(500).json({ error: err.message, code: 'plugin_open_failed' });
    }
});

router.post('/plugins/:name/enable', (req, res) => {
    const { name } = req.params;
    if (!toolBox.plugins.has(name) && !toolBox.disabledPlugins.has(name)) {
        return jsonError(res, 404, 'Plugin not found', 'plugin_not_found');
    }
    toolBox.enablePlugin(name);
    res.json({ message: `Plugin ${name} enabled`, name, enabled: true });
});

router.post('/plugins/:name/disable', (req, res) => {
    const { name } = req.params;
    if (DEFAULT_PLUGINS.has(name)) {
        return jsonError(res, 403, `${name} is a default plugin and cannot be disabled`, 'mandatory_plugin');
    }
    if (!toolBox.plugins.has(name) && !toolBox.disabledPlugins.has(name)) {
        return jsonError(res, 404, 'Plugin not found', 'plugin_not_found');
    }
    toolBox.disablePlugin(name);
    res.json({ message: `Plugin ${name} disabled`, name, disabled: true });
});


router.use('/search', searchRouter);

// --- System Status ---

router.get('/status', async (req, res) => {
    try {
        const data = await contextEngine.executeJson(['status']);
        res.json({
            version: data.version || 'ctx',
            nodeVersion: data.nodeVersion || process.version,
            platform: data.platform || process.platform,
            database: data.database || { sizeFormatted: '—', path: '—' },
            totalChunks: typeof data.totalChunks === 'number' ? data.totalChunks : 0,
            projects: data.projects || 0,
            embedding: data.embedding || { provider: '—', model: '—' },
            llm: data.llm || { model: 'n/a', provider: 'none' },
            ok: true
        });
    } catch (err) {
        // ctx CLI may not be available — return degraded status
        res.json({
            version: 'ctx-unavailable',
            nodeVersion: process.version,
            platform: process.platform,
            database: { sizeFormatted: '—', path: '—' },
            totalChunks: 0,
            projects: 0,
            embedding: { provider: '—', model: '—' },
            llm: { model: 'Not Available', provider: 'none' },
            ok: false,
            error: err.message,
            hint: `Context Expert is not working. Use Repair on the Dashboard, or run: ${dependencyChecker.SERVICES.ctx.installUrl}`
        });
    }
});

router.get('/policy', (req, res) => {
    res.json(toolBox.getPolicy());
});

router.get('/audit', (req, res) => {
    const { limit = 100 } = req.query;
    res.json(auditLog.list(limit));
});

router.get('/logs', (req, res) => {
    const {
        limit = 200,
        level,
        severity,
        query,
        userAction,
        message,
        since,
        until
    } = req.query;
    res.json({
        logs: logger.list(limit, {
            level,
            severity,
            query,
            userAction,
            message,
            since,
            until
        }),
        queue: queueService.getStatus()
    });
});

// The log is the trail of what a paired device did, so only this computer may erase it.
function clearLocalOnly(what, code) {
    return (req, res, next) => (isLocalRequest(req) ? next() : jsonError(res, 403, `${what} can only be cleared from this computer`, code));
}
const logsLocalOnly = clearLocalOnly('Logs', 'logs_local_only');
const auditLocalOnly = clearLocalOnly('The audit log', 'audit_local_only');

router.delete('/logs', logsLocalOnly, (req, res) => {
    try {
        logger.clearFiles();
    } catch (err) {
        // Say so rather than empty the window while the files stay on disk.
        return jsonError(res, 500, `Could not delete the log files: ${err.message}`, 'logs_clear_failed');
    }
    logger.clear();
    logger.info('logs_cleared', { requestId: req.id });
    res.json({ message: 'Logs cleared' });
});

router.post('/logs/client-error', (req, res) => {
    let message;
    let userAction;
    let component;
    let severity;
    try {
        message = validateString(req.body?.message, 'message', { max: 4000 });
        userAction = validateString(req.body?.userAction, 'userAction', { required: false, max: 100 }) || 'client';
        component = validateString(req.body?.component, 'component', { required: false, max: 100 });
        severity = validateString(req.body?.severity, 'severity', { required: false, max: 20 }) || 'medium';
    } catch (err) {
        return jsonError(res, err.status || 400, err.message, 'invalid_request');
    }

    const error = new Error(message);
    if (typeof req.body?.stack === 'string') {
        error.stack = req.body.stack.slice(0, 12000);
    }

    logger.error('client_error', error, {
        requestId: req.id,
        userAction,
        component,
        severity,
        context: typeof req.body?.context === 'object' && req.body.context ? req.body.context : undefined
    });
    res.json({ ok: true });
});

router.get('/desktop/diagnostics', (req, res) => {
    // Before startup registers its health state, report dependencies as unknown, not a 500.
    const healthState = req.app?.get('healthState') || {};
    res.json({
        runtime: {
            pid: process.pid,
            uptimeSeconds: Math.round(process.uptime()),
            nodeVersion: process.version,
            platform: process.platform,
            cwd: process.cwd(),
            memory: process.memoryUsage()
        },
        host: {
            hostname: os.hostname(),
            release: os.release(),
            arch: os.arch()
        },
        tasks: {
            total: agentEngine.getTasks().length,
            pendingApprovals: agentEngine.getPendingApprovals().length
        },
        // Where the user's settings, workspaces and history are kept.
        data: dataPaths.describeDataFiles(),
        plugins: toolBox.getPolicy().plugins,
        dependencies: {
            ollama: healthState.ollama || null,
            ctx: healthState.ctx || null,
            graphify: healthState.graphify || null,
            openspec: healthState.openspec || null,
        }
    });
});

router.use(require('./routes/graphifyRoutes'));

// Pairing is exempt from the token gate above, so it must be limited to this
// computer itself: otherwise any device on the LAN could mint its own token.
function pairingLocalOnly(req, res, next) {
    return isLocalRequest(req) ? next() : jsonError(res, 403, 'Pairing can only be managed from this computer', 'pairing_local_only');
}

// Settings decide what a paired device may do (the token requirement itself,
// agent commands, uploads), and the model settings restart or reconfigure local
// services, so a pairing token must not be enough to change them.
function configLocalOnly(req, res, next) {
    return isLocalRequest(req) ? next() : jsonError(res, 403, 'Settings can only be changed from this computer', 'settings_local_only');
}
router.use('/pairing', pairingLocalOnly);

router.post('/pairing', (req, res) => {
    const host = req.get('host');
    const protocol = req.protocol || 'http';
    const baseUrl = req.body?.runtimeUrl || (host ? `${protocol}://${host}` : undefined);
    res.status(201).json(pairingService.createPairing(baseUrl));
});

router.get('/pairing', (req, res) => {
    res.json(pairingService.list());
});

router.post('/pairing/revoke', (req, res) => {
    const { token } = req.body;
    if (!token) return jsonError(res, 400, 'token is required', 'invalid_token');
    res.json({ revoked: pairingService.revoke(token) });
});

router.get('/check', async (req, res) => {
    let dirPath;
    try {
        dirPath = resolveUserPath(req.query.path);
    } catch (err) {
        return jsonError(res, err.status || 400, err.message, 'invalid_path');
    }

    try {
        // ctx check expects a project name, not a path. Resolve from the project list.
        const cliData = await contextEngine.executeJson(['list']);
        const project = cliData.projects.find(p => p.path === dirPath);

        if (!project) {
            // Not a ctx-managed project — check if directory exists at least
            const fs = require('fs');
            if (fs.existsSync(dirPath)) {
                return res.json({ status: 'healthy', name: dirPath.split('/').pop(), path: dirPath, ctxManaged: false });
            }
            return res.status(404).json({ error: 'Path not found', code: 'path_missing', status: 'missing' });
        }

        const data = await contextEngine.executeJson(['check', project.name]);
        res.json({ ...data, name: project.name, path: dirPath });
    } catch (err) {
        // Fallback: return basic health based on directory existence
        const fs = require('fs');
        if (fs.existsSync(dirPath)) {
            return res.json({ status: 'healthy', path: dirPath, ctxManaged: true, note: err.message });
        }
        res.status(500).json({ status: 'error', error: err.message, code: 'check_failed' });
    }
});

router.post('/reindex', (req, res) => {
    let dirPath;
    try {
        dirPath = resolveRegisteredProjectPath(req.body?.path);
        validateIndexableDirectory(dirPath);
    } catch (err) {
        logger.warn('reindex_rejected', { requestId: req.id, path: dirPath, error: err.message, code: err.code || 'invalid_path' });
        return jsonError(res, err.status || 400, err.message, err.code || 'invalid_path');
    }
    logger.info('reindex_requested', { requestId: req.id, path: dirPath });
    queueService.addToQueue(dirPath);
    res.json({ message: 'Indexing and Graphify graph update queued' });
});

router.delete('/agent/tasks', (req, res) => {
    agentEngine.clearTasks();
    res.json({ message: 'Task history cleared' });
});

// The audit trail records what a paired device did, so it is cleared from this computer only, like the logs.
router.delete('/audit', auditLocalOnly, (req, res) => {
    try {
        auditLog.clear();
    } catch (err) {
        logger.error('auditlog_clear_failed', err, { requestId: req.id });
        return jsonError(res, 500, `The audit log could not be cleared: ${err.message}`, 'audit_clear_failed');
    }
    res.json({ message: 'Audit logs cleared' });
});

// --- Settings API ---

router.get('/settings', (req, res) => {
    const settings = require('../infrastructure/SettingsProvider');
    res.json(settings.getAll());
});

router.put('/settings', configLocalOnly, (req, res) => {
    const settings = require('../infrastructure/SettingsProvider');
    const booleanKeys = [
        'allowPluginUploads',
        'allowUnrestrictedPlugins',
        'allowAgentCommands',
        'requirePairingToken',
        'allowSelfHealInstall'
    ];
    const updates = {};
    for (const key of booleanKeys) {
        if (req.body[key] !== undefined) updates[key] = Boolean(req.body[key]);
    }
    // allowedCommands extends the agent's executable allowlist, so it is a list
    // of bare names — reject paths and anything with shell metacharacters.
    if (req.body.allowedCommands !== undefined) {
        if (!Array.isArray(req.body.allowedCommands)) {
            return jsonError(res, 400, 'allowedCommands must be an array of executable names', 'invalid_settings');
        }
        const invalid = req.body.allowedCommands.filter(
            (entry) => typeof entry !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(entry)
        );
        if (invalid.length) {
            return jsonError(res, 400, `Invalid executable names: ${invalid.join(', ')}`, 'invalid_settings');
        }
        updates.allowedCommands = req.body.allowedCommands;
    }
    // The editor setting names a program the runtime will start, so it can only
    // be changed from this computer, and only to something that can launch.
    if (req.body.editorCommand !== undefined) {
        if (!isLocalRequest(req)) {
            return jsonError(res, 403, 'The editor can only be changed from this computer', 'editor_local_only');
        }
        const problem = require('../infrastructure/EditorLauncher').validateSetting(req.body.editorCommand);
        if (problem) return jsonError(res, 400, problem, 'invalid_settings');
        updates.editorCommand = req.body.editorCommand === 'system' ? '' : String(req.body.editorCommand || '').trim();
    }
    if (Object.keys(updates).length === 0) return jsonError(res, 400, 'No valid settings provided', 'invalid_settings');
    try {
        settings.save(updates);
    } catch (err) {
        // Say so: answering 200 here told the user a change was kept that was not.
        return jsonError(res, 500, `Settings could not be saved: ${err.message}`, 'settings_save_failed');
    }
    // Reload ToolBox to pick up permission changes
    const toolBox = require('../infrastructure/ToolBox');
    toolBox.loadPluginPermissions();
    res.json(settings.getAll());
});

// ─────────────────────────────────────────────────────────────────────────
//  REPAIR — the Dashboard's one-click `yodaman setup`
// ─────────────────────────────────────────────────────────────────────────

/** What is missing, and what Repair would install (nothing runs here). */
router.get('/setup/plan', async (req, res) => {
    try {
        res.json(setupPlanner.buildSetupPlan({ checks: await dependencyChecker.checkAll() }));
    } catch (err) {
        jsonError(res, 500, err.message, 'setup_plan_failed');
    }
});

/**
 * Install what is missing, the way `yodaman setup` does: only the user-space
 * packages (ctx, Graphify, OpenSpec) by their fixed commands, never a system
 * service and never sudo, then check again.
 *
 * Installing software is a privileged action, so it is off until
 * `allowSelfHealInstall` is turned on in Settings, only from this computer,
 * and one at a time. The commands come from DependencyChecker.SERVICES, never
 * from the request, and run without a shell. This replaced
 * POST /api/health/install, which once piped a downloaded script into sh.
 */
async function repair(app) {
    const plan = setupPlanner.buildSetupPlan({ checks: await dependencyChecker.checkAll() });
    const { failed, stillMissing, after } = await setupPlanner.runSetupPlan(plan, {
        // SetupPlanner only passes single commands (no pipes, `or`, sudo), so
        // splitting on spaces gives the argv; nothing goes through a shell.
        run: (command) => {
            const [bin, ...args] = command.split(/\s+/);
            return execFileAsync(bin, args, { timeout: 10 * 60 * 1000 });
        },
        checkAll: () => {
            dependencyChecker.resetCtxModelCache?.();
            return dependencyChecker.checkAll();
        }
    });
    // So the Dashboard's health shows the repair without a restart.
    const healthState = app?.get('healthState');
    if (healthState) for (const step of plan.automatic) healthState[step.name] = dependencyChecker.healthEntry(after[step.name]);
    logger.info('setup_repair_finished', { installed: plan.automatic.map((s) => s.name), failed: failed.map((f) => f.name), stillMissing });
    return { installed: plan.automatic, manual: plan.manual, failed, stillMissing };
}

let repairing = null;
router.post('/setup/repair', async (req, res) => {
    const settings = require('../infrastructure/SettingsProvider');
    if (!settings.get('allowSelfHealInstall')) {
        return jsonError(res, 403, 'Repair is turned off. Turn on "Repair can install missing tools" in Settings, or run the command yourself.', 'self_heal_install_disabled');
    }
    if (!isLocalRequest(req)) return jsonError(res, 403, 'Repairs can only be started from this computer', 'repair_local_only');
    if (repairing) return jsonError(res, 409, 'A repair is already running', 'repair_running');
    repairing = repair(req.app).finally(() => { repairing = null; });
    try {
        res.json(await repairing);
    } catch (err) {
        logger.error('setup_repair_failed', err);
        jsonError(res, 500, err.message, 'setup_repair_failed');
    }
});

router.loadConfig = loadConfig;
router.getConfigPath = getConfigPath;
router.isGeneratedTempWorkspace = isGeneratedTempWorkspace;

// ─────────────────────────────────────────────────────────────────────────
//  CTX CONFIG ENDPOINTS — wrapper around ctx config list/set
// ─────────────────────────────────────────────────────────────────────────

router.get('/ctx/config', async (req, res) => {
    try {
        const data = await contextEngine.executeJson(['config', 'list']);
        res.json({ ok: true, config: data });
    } catch (err) {
        res.json({ ok: false, error: err.message });
    }
});

router.post('/ctx/config', configLocalOnly, async (req, res) => {
    const { key, value } = req.body || {};
    if (!key || value === undefined) {
        return res.status(400).json({ ok: false, error: 'key and value are required', code: 'invalid_request' });
    }
    try {
        await contextEngine.execute(['config', 'set', key, String(value)]);
        res.json({ ok: true, key, value });
    } catch (err) {
        res.json({ ok: false, error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────
//  HEALTH & SELF-HEALING ENDPOINTS
// ─────────────────────────────────────────────────────────────────────────

// Last reported "<status>:<degraded keys>" signature, used to log health
// transitions once instead of on every poll.
let lastHealthSignature = null;

/**
 * GET /api/health — Full health report.
 *
 * Returns status of every dependency the runtime needs, plus `degraded` and
 * `pending` arrays naming the checks that need attention. The Electron
 * recovery page polls this on load to render the diagnostic dashboard.
 */
/**
 * Ollama context window — read, and change with a restart.
 *
 * These have their own endpoints rather than being reachable through the
 * agent's command tool: changing this writes a launchd plist and restarts a
 * service, and nothing a model decides should be able to reach that. The value
 * is checked against a fixed list, the plist is backed up first, and a failed
 * restart rolls the file back.
 */
router.get('/ollama/context', (req, res) => {
    try {
        return res.json(ollamaConfig.inspect());
    } catch (err) {
        return jsonError(res, 500, err.message, 'ollama_context_read_failed');
    }
});

router.post('/ollama/context', configLocalOnly, async (req, res) => {
    const tokens = Number(req.body?.tokens);
    try {
        const result = await ollamaConfig.setContextLength(tokens);
        logger.info('ollama_context_set', { tokens, requestId: req.id, userAction: 'set_ollama_context' });
        return res.json({ ok: true, ...result });
    } catch (err) {
        logger.error('ollama_context_set_failed', err, {
            requestId: req.id,
            tokens,
            userAction: 'set_ollama_context',
            severity: 'medium'
        });
        return jsonError(res, err.status || 500, err.message, 'ollama_context_set_failed');
    }
});

/** Re-run the dependency doctor on demand and return its report. */
/**
 * Agents that have read this workspace through MCP.
 *
 * Reports "last seen", never "connected": each client spawns its own stdio
 * process, so there is no connection to observe — only requests that arrived.
 */
router.get('/mcp/clients', (req, res) => {
    try {
        return res.json({ clients: mcpClients.list() });
    } catch (err) {
        logger.error('mcp_clients_failed', err, { requestId: req.id });
        return jsonError(res, 500, err.message, 'mcp_clients_failed');
    }
});

router.get('/diagnostics/run', async (req, res) => {
    try {
        const report = await dependencyDoctor.runDependencyDoctor();
        return res.json({
            ok: report.ok,
            report,
            text: dependencyDoctor.formatDependencyReport(report)
        });
    } catch (err) {
        logger.error('diagnostics_run_failed', err, { requestId: req.id, userAction: 'run_diagnostics' });
        return jsonError(res, 500, err.message, 'diagnostics_run_failed');
    }
});

router.get('/health', async (req, res) => {
    const healthState = req.app ? req.app.get('healthState') : null;
    const checks = healthState || {
        started: false,
        graphify: { ok: null, message: 'runtime not initialized' },
        ollama: { ok: null, message: 'runtime not initialized' },
        ctx: { ok: null, message: 'runtime not initialized' },
        openspec: { ok: null, message: 'runtime not initialized' },
        config: { ok: null, message: 'runtime not initialized' },
        projects: 0,
        indexed: 0,
        syncComplete: false
    };

    const ollamaRunning = await dependencyChecker.checkRunning('ollama')
        .catch(() => ({ running: null, reason: 'check failed' }));

    // Normalize each check to include a `version` field if not already set.
    // During startup, "not checked" means pending. Reporting it as a failure
    // makes the Electron diagnostics page show a false startup error.
    const enrich = (c) => {
        if (!c) return c;
        const ok = checks.started === false && c.ok === false && c.message === 'not checked'
            ? null
            : c.ok;
        return { ...c, ok, version: c.version || null };
    };

    const reportedChecks = {
        node: {
            ok: true,
            version: process.version,
            message: `${process.version} on ${process.platform} ${process.arch}`
        },
        runtime: {
            ok: true,
            version: null,
            message: `PID ${process.pid}, listening on port ${req.app?.get('port') || 3090}`
        },
        graphify: enrich(checks.graphify),
        ollama: enrich(checks.ollama),
        ctx: enrich(checks.ctx),
        openspec: enrich(checks.openspec),
        config: enrich(checks.config)
    };

    // The context window Ollama serves is a health fact, not a curiosity: when it
    // is far below the model's capability the agent's prompt is trimmed to fit
    // and answer quality drops with nothing on screen to explain it. Advisory,
    // so a probe failure never degrades the health report.
    let contextWindow;
    try {
        contextWindow = await dependencyChecker.detectOllamaContext();
    } catch (_err) {
        // Advisory on a health endpoint that must always answer. A probe failure
        // omits the field rather than degrading the whole health report.
        contextWindow = null;
    }

    // Report the state we actually observed. Previously this always said
    // "degraded" once startup finished, which hid genuine failures behind a
    // permanent warning and gave the diagnostics page nothing to act on.
    const degraded = Object.entries(reportedChecks)
        .filter(([, check]) => check && check.ok === false)
        .map(([name]) => name);
    const pending = Object.entries(reportedChecks)
        .filter(([, check]) => check && check.ok === null)
        .map(([name]) => name);

    const status = !checks.started
        ? 'starting'
        : degraded.length > 0 ? 'degraded' : 'ok';

    // The diagnostics page polls this endpoint on a timer, so only log when the
    // picture actually changes — otherwise the runtime log fills with repeats.
    const signature = `${status}:${degraded.join(',')}`;
    if (signature !== lastHealthSignature) {
        lastHealthSignature = signature;
        if (status === 'degraded') {
            logger.warn('health_report_degraded', { degraded, pending });
        } else {
            logger.info('health_report_changed', { status, pending });
        }
    }

    res.json({
        status,
        contextWindow,
        started: checks.started,
        uptimeSeconds: Math.round(process.uptime()),
        checks: reportedChecks,
        degraded,
        pending,
        services: { ollama: ollamaRunning },
        projects: { total: checks.projects, indexed: checks.indexed, synced: checks.syncComplete },
        // One trust verdict per workspace, so a client never has to reconcile
        // index staleness against graph build state itself.
        readiness: workspaceReadiness.forWorkspaces(loadConfig().watchedDirectories),
        memory: process.memoryUsage(),
        platform: { hostname: os.hostname(), release: os.release(), arch: os.arch() },
        tasks: {
            total: agentEngine.getTasks().length,
            pendingApprovals: agentEngine.getPendingApprovals().length
        },
        plugins: toolBox.getPolicy().plugins
    });
});

/**
 * GET /api/readiness — Can this workspace's answers be trusted right now?
 *
 * Query: ?projectId=<absolute path>  (omit for every watched workspace)
 *
 * Collapses Context Expert index state and the Graphify build state into one
 * verdict, so a client does not have to reconcile them itself.
 */
router.get('/readiness', (req, res) => {
    let projectPath;
    try {
        projectPath = resolveProjectPath(validateProjectId(req.query.projectId));
    } catch (err) {
        return jsonError(res, err.status || 400, err.message, err.code || 'invalid_project_id');
    }
    try {
        if (projectPath) {
            // A single named workspace is the dashboard's selected one, so it
            // is worth the ~160ms the coverage finding costs.
            return res.json(workspaceReadiness.forWorkspace(projectPath, { withCoverage: true }));
        }
        // Read now: a workspace added or removed since the last request counts.
        return res.json(workspaceReadiness.forWorkspaces(loadConfig().watchedDirectories));
    } catch (err) {
        logger.error('readiness_check_failed', err, { requestId: req.id });
        return jsonError(res, 500, err.message, 'readiness_failed');
    }
});

// Stardust routes — see routes/stardustRoutes.js
router.use(require('./routes/stardustRoutes'));

// Last: an unknown /api path is a JSON 404, not the web app's index.html.
router.use((req, res) => jsonError(res, 404, `No API route for ${req.method} ${req.baseUrl}${req.path}`, 'not_found'));

// Test-facing handles. These belong on the top-level router, not on any
// sub-router: tests/interfaces/RestController.test.js reaches for them.
router.isPairingRequiredByDefault = isPairingRequiredByDefault;
router.pairingTokenGate = pairingTokenGate;
router.pairingLocalOnly = pairingLocalOnly;
router.configLocalOnly = configLocalOnly;
router.logsLocalOnly = logsLocalOnly;
router.arePluginUploadsEnabled = arePluginUploadsEnabled;
router.safePluginFilename = safePluginFilename;
router.newPluginFilename = newPluginFilename;
router.isGeneratedTempWorkspace = isGeneratedTempWorkspace;

module.exports = router;
