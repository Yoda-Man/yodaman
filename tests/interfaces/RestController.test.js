const fs = require('fs');
const os = require('os');
const path = require('path');
const router = require('../../backend/interfaces/RestController');
const { findRouteHandler } = require('../helpers/routeHandler');
const agentEngine = require('../../backend/core/AgentReasoningEngine');
const auditLog = require('../../backend/infrastructure/AuditLog');
const contextEngine = require('../../backend/infrastructure/ContextEngine');
const graphifyService = require('../../backend/infrastructure/GraphifyService');
const watcherService = require('../../backend/infrastructure/FileSystemWatcher');
const logger = require('../../backend/infrastructure/Logger');
const gitService = require('../../backend/services/gitService');

describe('RestController Integration', () => {
    let testConfigDir;
    let previousConfigPath;

    beforeAll(() => {
        previousConfigPath = process.env.YODAMAN_CONFIG_PATH;
        testConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-rest-config-'));
        process.env.YODAMAN_CONFIG_PATH = path.join(testConfigDir, 'config.json');
        fs.writeFileSync(process.env.YODAMAN_CONFIG_PATH, JSON.stringify({
            watchedDirectories: [],
            removedDirectories: []
        }, null, 2));
        router.loadConfig();
        // Unit tests of the routes: never the real ctx or Ollama on this machine.
        const dependencyChecker = require('../../backend/infrastructure/DependencyChecker');
        jest.spyOn(dependencyChecker, 'detectOllamaContext').mockResolvedValue(null);
        jest.spyOn(dependencyChecker, 'checkRunning').mockResolvedValue(true);
    });

    afterAll(() => {
        if (previousConfigPath === undefined) {
            delete process.env.YODAMAN_CONFIG_PATH;
        } else {
            process.env.YODAMAN_CONFIG_PATH = previousConfigPath;
        }
        router.loadConfig();
        fs.rmSync(testConfigDir, { recursive: true, force: true });
    });

    function configPath() {
        return router.getConfigPath();
    }

    function routeHandler(method, routePath) {
        return findRouteHandler(router, method, routePath);
    }

    async function invoke(method, routePath, { body = {}, query = {}, params = {} } = {}) {
        const appSettings = new Map();
        const req = {
            body,
            query,
            params,
            id: 'test-request-id',
            get: jest.fn(),
            app: {
                get: jest.fn((key) => appSettings.get(key)),
                set: jest.fn((key, value) => appSettings.set(key, value))
            }
        };
        const res = {
            statusCode: 200,
            headers: {},
            setHeader: jest.fn(function setHeader(name, value) {
                this.headers[name] = value;
            }),
            removeHeader: jest.fn(function removeHeader(name) {
                delete this.headers[name];
            }),
            status: jest.fn(function status(code) {
                this.statusCode = code;
                return this;
            }),
            json: jest.fn(function json(payload) {
                this.payload = payload;
                return this;
            }),
            send: jest.fn(function send(payload) {
                this.payload = payload;
                return this;
            }),
            sendFile: jest.fn(function sendFile(filePath) {
                this.filePath = filePath;
                return this;
            })
        };

        await routeHandler(method, routePath)(req, res);
        return res;
    }

    async function invokeWithAppSettings(method, routePath, settings, options = {}) {
        const req = {
            body: options.body || {},
            query: options.query || {},
            params: options.params || {},
            id: 'test-request-id',
            get: jest.fn(),
            app: {
                get: jest.fn((key) => settings[key]),
                set: jest.fn()
            }
        };
        const res = {
            statusCode: 200,
            headers: {},
            setHeader: jest.fn(function setHeader(name, value) {
                this.headers[name] = value;
            }),
            removeHeader: jest.fn(function removeHeader(name) {
                delete this.headers[name];
            }),
            status: jest.fn(function status(code) {
                this.statusCode = code;
                return this;
            }),
            json: jest.fn(function json(payload) {
                this.payload = payload;
                return this;
            }),
            send: jest.fn(function send(payload) {
                this.payload = payload;
                return this;
            }),
            sendFile: jest.fn(function sendFile(filePath) {
                this.filePath = filePath;
                return this;
            })
        };

        await routeHandler(method, routePath)(req, res);
        return res;
    }

    test('an unreadable config.json is refused, not replaced by an empty one', async () => {
        const good = fs.readFileSync(configPath(), 'utf8');
        try {
            fs.writeFileSync(configPath(), '{ "settings": { "x": 1 }, broken');
            for (const [method, body] of [['post', { path: testConfigDir }], ['delete', { path: testConfigDir }], ['put', { path: testConfigDir, nextPath: testConfigDir }]]) {
                const res = await invoke(method, '/projects', { body });
                expect([res.statusCode, (res.body || res.payload)?.code]).toEqual([500, 'config_unreadable']);
            }
            expect(fs.readFileSync(configPath(), 'utf8')).toBe('{ "settings": { "x": 1 }, broken');
        } finally {
            fs.writeFileSync(configPath(), good);
            router.loadConfig();
        }
    });

    test('DELETE /agent/tasks should clear task history', async () => {
        agentEngine.recordTask('test-task-id', { task: 'test task', status: 'completed' });
        expect(agentEngine.getTasks().length).toBeGreaterThan(0);

        const response = await invoke('delete', '/agent/tasks');
        expect(response.statusCode).toBe(200);
        expect(response.payload.message).toBe('Task history cleared');
        expect(agentEngine.getTasks()).toHaveLength(0);
    });

    test('DELETE /audit should clear audit logs', async () => {
        auditLog.record({ type: 'test-audit' });
        expect(auditLog.list().length).toBeGreaterThan(0);

        // stack[0] is the this-computer-only guard, tested on its own below.
        const route = router.stack.find((l) => l.route?.path === '/audit' && l.route.methods.delete).route;
        const response = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(p) { this.payload = p; return this; } };
        await route.stack[1].handle({ id: 'req-audit' }, response);
        expect(response.statusCode).toBe(200);
        expect(response.payload.message).toBe('Audit logs cleared');
        expect(auditLog.list()).toHaveLength(0);
    });

    test('GET /logs returns filtered live diagnostic errors', async () => {
        logger.clear();
        logger.info('startup_completed', { userAction: 'startup' });
        logger.error('search_failed', new Error('ctx unavailable'), {
            userAction: 'code_search',
            severity: 'high'
        });

        const response = await invoke('get', '/logs', {
            query: {
                level: 'error',
                userAction: 'code_search',
                query: 'ctx unavailable',
                severity: 'high'
            }
        });

        expect(response.statusCode).toBe(200);
        expect(response.payload.logs).toHaveLength(1);
        expect(response.payload.logs[0]).toEqual(expect.objectContaining({
            level: 'error',
            message: 'search_failed',
            userAction: 'code_search'
        }));
    });

    test('DELETE /audit is refused off this computer, so a paired device cannot erase its own trail', () => {
        const route = router.stack.find((l) => l.route?.path === '/audit' && l.route.methods.delete).route;
        const res = { status(c) { this.statusCode = c; return this; }, json(p) { this.payload = p; return this; } };
        const next = jest.fn();
        route.stack[0].handle({ ip: '192.168.1.30' }, res, next);
        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.payload).toEqual({ error: 'The audit log can only be cleared from this computer', code: 'audit_local_only' });

        route.stack[0].handle({ ip: '127.0.0.1' }, res, next);
        expect(next).toHaveBeenCalled();
    });

    test('DELETE /logs clears the logs, only from this computer, and records that it did', async () => {
        const route = router.stack.find((l) => l.route?.path === '/logs' && l.route.methods.delete).route;
        expect(route.stack[0].handle).toBe(router.logsLocalOnly);

        const res = { status(c) { this.statusCode = c; return this; }, json(p) { this.payload = p; return this; } };
        const next = jest.fn();
        router.logsLocalOnly({ ip: '192.168.1.30' }, res, next);
        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.payload.code).toBe('logs_local_only');

        logger.clear();
        logger.error('search_failed', new Error('old failure'));
        const clearFiles = jest.spyOn(logger, 'clearFiles').mockImplementation(() => {});
        const cleared = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(p) { this.payload = p; return this; } };
        await route.stack[1].handle({ id: 'req-clear' }, cleared);

        expect(clearFiles).toHaveBeenCalled();
        expect(cleared.payload).toEqual({ message: 'Logs cleared' });
        expect(logger.list().map((e) => e.message)).toEqual(['logs_cleared']);

        clearFiles.mockImplementation(() => { throw new Error('EACCES'); });
        logger.error('search_failed', new Error('kept'));
        const failed = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(p) { this.payload = p; return this; } };
        await route.stack[1].handle({ id: 'req-fail' }, failed);
        expect(failed.statusCode).toBe(500);
        expect(failed.payload.code).toBe('logs_clear_failed');
        expect(logger.list().some((e) => e.message === 'search_failed')).toBe(true); // window not emptied
        clearFiles.mockRestore();
    });

    test('POST /logs/client-error transmits frontend failures to live logs', async () => {
        logger.clear();

        const response = await invoke('post', '/logs/client-error', {
            body: {
                message: 'Search failed in UI',
                stack: 'Error: Search failed in UI\n    at SearchWindow',
                userAction: 'code_search',
                component: 'SearchWindow',
                severity: 'high',
                context: { query: 'menu', project: 'Anchor' }
            }
        });

        expect(response.statusCode).toBe(200);
        expect(response.payload).toEqual({ ok: true });
        expect(logger.list(10, { message: 'client_error', userAction: 'code_search' })[0]).toEqual(expect.objectContaining({
            level: 'error',
            message: 'client_error',
            component: 'SearchWindow',
            severity: 'high',
            context: { query: 'menu', project: 'Anchor' },
            error: expect.objectContaining({
                message: 'Search failed in UI',
                stack: expect.stringContaining('SearchWindow')
            })
        }));
    });


    test('GET /health reports unchecked startup dependencies as pending, not failed', async () => {
        const response = await invokeWithAppSettings('get', '/health', {
            healthState: {
                started: false,
                graphify: { ok: false, message: 'not checked' },
                ollama: { ok: false, message: 'not checked' },
                ctx: { ok: false, message: 'not checked' },
                openspec: { ok: false, message: 'not checked' },
                config: { ok: false, message: 'not checked' },
                projects: 0,
                indexed: 0,
                syncComplete: false
            },
            port: 3090
        });

        expect(response.statusCode).toBe(200);
        expect(response.payload.status).toBe('starting');
        expect(response.payload.checks.runtime.ok).toBe(true);
        expect(response.payload.checks.graphify.ok).toBeNull();
        expect(response.payload.checks.ollama.ok).toBeNull();
        expect(response.payload.checks.ctx.ok).toBeNull();
        expect(response.payload.checks.openspec.ok).toBeNull();
        expect(response.payload.checks.config.ok).toBeNull();
        expect(response.payload.degraded).toEqual([]);
        expect(response.payload.pending).toEqual(
            expect.arrayContaining(['graphify', 'ollama', 'ctx', 'openspec', 'config'])
        );
    });

    test('GET /health preserves failed dependency checks after startup completes', async () => {
        const response = await invokeWithAppSettings('get', '/health', {
            healthState: {
                started: true,
                graphify: { ok: false, message: 'graphify not found' },
                ollama: { ok: false, message: 'ollama not found' },
                ctx: { ok: true, message: 'available' },
                openspec: { ok: true, message: 'v1.5.0 at /usr/local/bin/openspec' },
                config: { ok: true, message: 'loaded (0 dirs)' },
                projects: 0,
                indexed: 0,
                syncComplete: true
            },
            port: 3090
        });

        expect(response.statusCode).toBe(200);
        expect(response.payload.status).toBe('degraded');
        expect(response.payload.checks.graphify.ok).toBe(false);
        expect(response.payload.checks.ollama.ok).toBe(false);
        expect(response.payload.checks.ctx.ok).toBe(true);
        expect(response.payload.checks.openspec.ok).toBe(true);
        expect(response.payload.checks.config.ok).toBe(true);
        expect(response.payload.degraded).toEqual(['graphify', 'ollama']);
    });

    test('GET /health reports a missing openspec install as degraded', async () => {
        const response = await invokeWithAppSettings('get', '/health', {
            healthState: {
                started: true,
                graphify: { ok: true, message: 'available' },
                ollama: { ok: true, message: 'v0.30.8 (running)' },
                ctx: { ok: true, message: 'available' },
                openspec: { ok: false, message: 'openspec not found' },
                config: { ok: true, message: 'loaded (0 dirs)' },
                projects: 0,
                indexed: 0,
                syncComplete: true
            },
            port: 3090
        });

        expect(response.statusCode).toBe(200);
        expect(response.payload.status).toBe('degraded');
        expect(response.payload.degraded).toEqual(['openspec']);
        expect(response.payload.checks.openspec.ok).toBe(false);
    });

    test('GET /health reports ok once every dependency passes', async () => {
        const response = await invokeWithAppSettings('get', '/health', {
            healthState: {
                started: true,
                graphify: { ok: true, message: 'available' },
                ollama: { ok: true, message: 'v0.30.8 (running)' },
                ctx: { ok: true, message: 'v1.4.0' },
                openspec: { ok: true, message: 'v1.5.0' },
                config: { ok: true, message: 'loaded (1 dirs)' },
                projects: 1,
                indexed: 1,
                syncComplete: true
            },
            port: 3090
        });

        expect(response.statusCode).toBe(200);
        expect(response.payload.status).toBe('ok');
        expect(response.payload.degraded).toEqual([]);
        expect(response.payload.pending).toEqual([]);
    });

    test('GET /git endpoints expose local history, heatmap, branch, and commit diff', async () => {
        const originalHistory = gitService.getCommitHistory;
        const originalHeatmap = gitService.getHeatmapData;
        const originalBranch = gitService.getBranchInfo;
        const originalDiff = gitService.getCommitDiff;

        gitService.getCommitHistory = jest.fn(async () => [{ hash: 'abc123', filesChanged: 2 }]);
        gitService.getHeatmapData = jest.fn(async () => [{ filePath: 'src/App.jsx', changeCount: 4 }]);
        gitService.getBranchInfo = jest.fn(async () => ({ currentBranch: 'main', ahead: 0, behind: 0 }));
        gitService.getCommitDiff = jest.fn(async () => ({ hash: 'abc123', files: [{ filePath: 'src/App.jsx' }] }));

        try {
            const history = await invoke('get', '/git/history', {
                query: { path: '/workspace', file: 'src/App.jsx', limit: '25' }
            });
            expect(history.statusCode).toBe(200);
            expect(history.payload.commits[0].hash).toBe('abc123');
            expect(gitService.getCommitHistory).toHaveBeenCalledWith('/workspace', 'src/App.jsx', 25);

            const heatmap = await invoke('get', '/git/heatmap', {
                query: { path: '/workspace' }
            });
            expect(heatmap.payload.files[0].changeCount).toBe(4);

            const branch = await invoke('get', '/git/branch', {
                query: { path: '/workspace' }
            });
            expect(branch.payload.currentBranch).toBe('main');

            const commit = await invoke('get', '/git/commit', {
                query: { path: '/workspace', hash: 'abc123' }
            });
            expect(commit.payload.files[0].filePath).toBe('src/App.jsx');
            expect(gitService.getCommitDiff).toHaveBeenCalledWith('/workspace', 'abc123');
        } finally {
            gitService.getCommitHistory = originalHistory;
            gitService.getHeatmapData = originalHeatmap;
            gitService.getBranchInfo = originalBranch;
            gitService.getCommitDiff = originalDiff;
        }
    });

    test('POST /ask rejects malformed payloads before reaching ctx', async () => {
        const response = await invoke('post', '/ask', { body: { question: '' } });
        expect(response.statusCode).toBe(400);
        expect(response.payload).toEqual(expect.objectContaining({
            code: 'invalid_request'
        }));
    });

    test('POST /ask refuses a question with no letters or digits, before Graphify sees it', async () => {
        const query = jest.spyOn(graphifyService, 'query');
        try {
            for (const question of ['---', ' -- ? ']) {
                const response = await invoke('post', '/ask', { body: { question } });
                expect(response.statusCode).toBe(400);
                expect(response.payload).toEqual({ error: 'question must contain a letter or digit', code: 'invalid_question' });
            }
            expect(query).not.toHaveBeenCalled();
        } finally {
            query.mockRestore();
        }
    });

    test('POST /plugins/:name/open invokes a loaded plugin for the selected workspace', async () => {
        const toolBox = require('../../backend/infrastructure/ToolBox');
        const execute = jest.fn(async ({ _action, project }) => ({ opened: true, _action, project }));
        toolBox.plugins.set('holocron-vr', {
            name: 'holocron-vr',
            permissions: [],
            execute
        });

        try {
            const response = await invoke('post', '/plugins/:name/open', {
                params: { name: 'holocron-vr' },
                body: { project: '/workspace/yodaman' }
            });

            expect(response.statusCode).toBe(200);
            expect(execute).toHaveBeenCalledWith({
                _action: 'open',
                project: '/workspace/yodaman'
            });
            expect(response.payload).toEqual(expect.objectContaining({
                ok: true,
                project: '/workspace/yodaman'
            }));
        } finally {
            toolBox.plugins.delete('holocron-vr');
        }
    });

    test('POST /plugins/:name/open rejects an unavailable plugin', async () => {
        const response = await invoke('post', '/plugins/:name/open', {
            params: { name: 'missing-plugin' },
            body: { project: '/workspace/yodaman' }
        });

        expect(response.statusCode).toBe(404);
        expect(response.payload).toEqual(expect.objectContaining({
            code: 'plugin_not_found'
        }));
    });

    test('POST /ask returns a local fallback answer when the local model fails', async () => {
        const localModel = require('../../backend/infrastructure/LocalModel');
        const originalAsk = localModel.ask;
        const originalQuery = graphifyService.query;
        const originalReadReport = graphifyService.readReport;
        const originalSaveResult = graphifyService.saveResult;
        const originalSearch = require('../../backend/infrastructure/ToolBox').contextExpertSearch;
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-rest-chat-workspace-'));
        // The fallback searches through the pipeline, which only returns files
        // that exist; the hit has to be real.
        fs.writeFileSync(path.join(workspace, 'menu.js'), 'function publishMenu() {}\n');

        try {
            fs.writeFileSync(configPath(), JSON.stringify({
                watchedDirectories: [workspace],
                removedDirectories: []
            }, null, 2));
            router.loadConfig();
            localModel.ask = jest.fn(async () => { throw new Error('model unavailable'); });
            graphifyService.query = jest.fn(async () => 'Graph node: publishMenu connects menu routes.');
            graphifyService.readReport = jest.fn(() => [
                'Architecture summary mentions menu publishing.',
                '',
                '## Community Hubs (Navigation)',
                '- [[_COMMUNITY_Community 1|Community 1]]',
                '- [[_COMMUNITY_Community 2|Community 2]]',
                '',
                '## Top Nodes',
                '- MenuScreen()'
            ].join('\n'));
            graphifyService.saveResult = jest.fn(async () => ({ skipped: true }));
            require('../../backend/infrastructure/ToolBox').contextExpertSearch = jest.fn(async () => [
                {
                    content: 'function publishMenu() {}',
                    score: 0.9,
                    metadata: { path: path.join(workspace, 'menu.js') }
                }
            ]);

            const response = await invoke('post', '/ask', {
                body: {
                    question: 'menu',
                    projectId: workspace,
                }
            });

            expect(response.statusCode).toBe(200);
            // The model is given what the pipeline found; it does not retrieve.
            expect(localModel.ask).toHaveBeenCalledWith(expect.stringContaining('function publishMenu() {}'), { timeoutMs: 120000 });
            const graphFailure = graphifyService.query;
            graphifyService.query = jest.fn().mockRejectedValue(new Error('graphify timed out'));
            const without = await invoke('post', '/ask', { body: { question: 'menu', projectId: workspace } });
            expect(without.statusCode).toBe(200);   // a failed graph costs context, not the answer
            expect(without.payload.answer).toContain('publishMenu');
            graphifyService.query = graphFailure;
            expect(response.payload.answer).toContain('The local model did not answer (model unavailable)');
            expect(response.payload.answer).toContain('publishMenu');
            expect(response.payload.answer).toContain('Graph node');
            expect(response.payload.answer).toContain('Top Nodes');
            expect(response.payload.answer).not.toContain('Community Hubs');
            expect(response.payload.answer).not.toContain('_COMMUNITY_Community');
        } finally {
            localModel.ask = originalAsk;
            graphifyService.query = originalQuery;
            graphifyService.readReport = originalReadReport;
            graphifyService.saveResult = originalSaveResult;
            require('../../backend/infrastructure/ToolBox').contextExpertSearch = originalSearch;
            router.loadConfig();
            fs.rmSync(workspace, { recursive: true, force: true });
        }
    });

    test('GET /plugins/disabled names what is switched off', async () => {
        const { disabledPlugins } = require('../../backend/infrastructure/ToolBox');
        disabledPlugins.add('off-tool');
        try {
            expect((await invoke('get', '/plugins/disabled')).payload).toContain('off-tool');
        } finally {
            disabledPlugins.delete('off-tool');
        }
    });

    test('GET /sessions returns structured errors for missing project id', async () => {
        const response = await invoke('get', '/sessions');
        expect(response.statusCode).toBe(400);
        expect(response.payload).toEqual(expect.objectContaining({
            code: 'invalid_project_id'
        }));
    });

    test('POST /reindex rejects missing workspace paths with a useful error', async () => {
        const response = await invoke('post', '/reindex', {
            body: { path: '/definitely/not/a/yodaman/workspace' }
        });

        expect(response.statusCode).toBe(404);
        expect(response.payload).toEqual(expect.objectContaining({
            code: 'workspace_not_registered',
            error: expect.stringContaining('Workspace is not registered')
        }));
    });

    test('GET /projects does not promote ctx-only temp projects into saved workspaces', async () => {
        const originalExecuteJson = contextEngine.executeJson;
        const originalConfig = fs.existsSync(configPath()) ? fs.readFileSync(configPath(), 'utf8') : undefined;
        // Portable stand-in for a registered workspace — never a real home path,
        // which would leak the developer's username into the public repository.
        const anchorPath = path.join(os.tmpdir(), 'yodaman-registered-Anchor');
        const tempWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-graph-studio-'));

        try {
            fs.writeFileSync(configPath(), JSON.stringify({
                watchedDirectories: [anchorPath],
                removedDirectories: []
            }, null, 2));
            router.loadConfig();
            contextEngine.executeJson = jest.fn(async () => ({
                projects: [
                    { name: 'Anchor', path: anchorPath, id: anchorPath },
                    { name: path.basename(tempWorkspace), path: tempWorkspace, id: tempWorkspace }
                ]
            }));

            const response = await invoke('get', '/projects');
            const savedConfig = JSON.parse(fs.readFileSync(configPath(), 'utf8'));

            expect(response.statusCode).toBe(200);
            expect(response.payload.map(project => project.path)).toContain(anchorPath);
            expect(response.payload.map(project => project.path)).not.toContain(tempWorkspace);
            expect(savedConfig.watchedDirectories).toEqual([anchorPath]);
        } finally {
            contextEngine.executeJson = originalExecuteJson;
            if (originalConfig === undefined) {
                fs.rmSync(configPath(), { force: true });
            } else {
                fs.writeFileSync(configPath(), originalConfig);
            }
            router.loadConfig();
            fs.rmSync(tempWorkspace, { recursive: true, force: true });
        }
    });

    test('POST /projects refuses a folder that does not exist, or is generated output', async () => {
        // A generated folder registered as a workspace is watched like one:
        // seven .yodaman-doc-chunks "workspaces" exhausted the runtime's file
        // descriptors. A missing folder has nothing to index.
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-register-'));
        const chunks = path.join(root, '.yodaman-doc-chunks');
        fs.mkdirSync(chunks);
        const before = fs.readFileSync(configPath(), 'utf8');
        try {
            const generated = await invoke('post', '/projects', { body: { path: chunks } });
            expect(generated.statusCode).toBe(400);
            expect(generated.payload.code).toBe('workspace_generated');

            const missing = await invoke('post', '/projects', { body: { path: path.join(root, 'nope') } });
            expect(missing.statusCode).toBe(404);
            expect(missing.payload.code).toBe('workspace_missing');

            expect(fs.readFileSync(configPath(), 'utf8')).toBe(before);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('DELETE /projects removes only the index registered for that exact path', async () => {
        // It used to fall back to the folder name, so removing Documents/yodaman
        // ran `ctx remove yodaman`: the index of a different folder.
        const originalExecute = contextEngine.execute;
        const originalExecuteJson = contextEngine.executeJson;
        const removed = [];
        contextEngine.forgetProjects();
        contextEngine.executeJson = jest.fn(async () => ({
            projects: [{ name: 'yodaman', path: path.join(os.tmpdir(), 'elsewhere', 'yodaman') }]
        }));
        contextEngine.execute = jest.fn(async (args) => { removed.push(args); return { output: '', code: 0 }; });
        try {
            const target = path.join(os.tmpdir(), 'mine', 'yodaman');
            const response = await invoke('delete', '/projects', { body: { path: target } });
            expect(response.payload.ctxRemoved).toBe(false);
            expect(removed).toEqual([]);
        } finally {
            contextEngine.execute = originalExecute;
            contextEngine.executeJson = originalExecuteJson;
            contextEngine.forgetProjects();
        }
    });

    test('GET /projects names a workspace by its folder, not by its index key', async () => {
        // Index names are made unique per folder ("yodaman-bbc91a") so two
        // folders called yodaman can both be indexed. The UI showed that key
        // as the workspace name; it must show the folder.
        const originalExecuteJson = contextEngine.executeJson;
        const workspace = path.join(os.tmpdir(), 'somewhere', 'yodaman');
        contextEngine.executeJson = jest.fn(async () => ({
            projects: [{ name: 'yodaman-bbc91a', path: workspace, id: workspace }]
        }));
        try {
            const response = await invoke('get', '/projects');
            const project = response.payload.find(p => p.path === workspace);
            expect(project.name).toBe('yodaman');
            expect(project.indexName).toBe('yodaman-bbc91a');
        } finally {
            contextEngine.executeJson = originalExecuteJson;
        }
    });

    test('DELETE /plugins/:name refuses to remove mandatory Graphify plugin', async () => {
        const response = await invoke('delete', '/plugins/:name', {
            params: { name: 'graphify' }
        });

        expect(response.statusCode).toBe(403);
        expect(response.payload).toEqual(expect.objectContaining({
            code: 'mandatory_plugin'
        }));
    });

    test('security defaults require remote pairing tokens', () => {
        const original = process.env.YODAMAN_REQUIRE_PAIRING_TOKEN;
        delete process.env.YODAMAN_REQUIRE_PAIRING_TOKEN;

        try {
            expect(router.isPairingRequiredByDefault()).toBe(true);
        } finally {
            if (original === undefined) {
                delete process.env.YODAMAN_REQUIRE_PAIRING_TOKEN;
            } else {
                process.env.YODAMAN_REQUIRE_PAIRING_TOKEN = original;
            }
        }
    });

    describe('plugin uploads add plugins, never replace or half-install them', () => {
        const bundledDir = path.resolve(__dirname, '../../plugins');
        const pluginsDir = require('../../backend/infrastructure/DataPaths').userPluginsDir();
        beforeAll(() => fs.mkdirSync(pluginsDir, { recursive: true }));
        const uploadHandler = () => {
            const layer = router.stack.find((l) => l.route?.path === '/plugins' && l.route.methods.post);
            return layer.route.stack.at(-1).handle;
        };
        const zipOf = (name, source) => {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-zip-'));
            fs.writeFileSync(path.join(dir, name), source);
            const zip = path.join(pluginsDir, `upload-${process.pid}-${Date.now()}.zip`);
            require('child_process').execFileSync('zip', ['-j', '-q', zip, path.join(dir, name)]);
            return zip;
        };
        const send = async (zip) => {
            const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(p) { this.payload = p; return this; }, send(p) { this.payload = p; return this; } };
            await uploadHandler()({ file: { originalname: path.basename(zip), path: zip, size: 1 } }, res);
            return res;
        };

        test('a file name already installed is refused', () => {
            expect(() => router.newPluginFilename('graphify.js')).toThrow('already installed');
            expect(() => router.newPluginFilename('main.js')).toThrow('already installed');
            expect(router.newPluginFilename(`not-installed-${process.pid}.js`)).toBe(`not-installed-${process.pid}.js`);
        });

        test("an archive's main.js is installed under the archive's name, never over Holocron's", async () => {
            const before = fs.readFileSync(path.join(bundledDir, 'main.js'), 'utf8');
            const pluginName = `zipped-${process.pid}`;
            const zip = zipOf('main.js', `module.exports = { name: '${pluginName}', permissions: [], execute() {} };`);
            const installed = path.join(pluginsDir, `${path.basename(zip, '.zip')}.js`);
            try {
                const res = await send(zip);
                expect(res.payload).toEqual({ message: 'Plugin uploaded and loaded', name: path.basename(installed) });
                expect(fs.existsSync(installed)).toBe(true);
                expect(fs.readFileSync(path.join(bundledDir, 'main.js'), 'utf8')).toBe(before);
            } finally {
                fs.rmSync(installed, { force: true });
                fs.rmSync(zip, { force: true });
                require('../../backend/infrastructure/ToolBox').plugins.delete(pluginName);
            }
        });

        test('an upload cannot take over an installed plugin by its name', async () => {
            const zip = zipOf('main.js', 'module.exports = { name: "graphify", permissions: [], execute() {} };');
            const installed = path.join(pluginsDir, `${path.basename(zip, '.zip')}.js`);
            try {
                const res = await send(zip);
                expect(res.statusCode).toBe(409);
                expect(res.payload.code).toBe('plugin_exists');
                expect(fs.existsSync(installed)).toBe(false);
            } finally {
                fs.rmSync(installed, { force: true });
                fs.rmSync(zip, { force: true });
            }
        });

        test('a plugin that fails validation is removed again', async () => {
            const name = `half-installed-${process.pid}.js`;
            try {
                const res = await send(zipOf(name, 'module.exports = { name: "no-execute" };'));
                expect(res.statusCode).toBe(400);
                expect(fs.existsSync(path.join(pluginsDir, name))).toBe(false);
            } finally {
                fs.rmSync(path.join(pluginsDir, name), { force: true });
            }
        });
    });

    test('a pairing token is not enough to change settings or model configuration', () => {
        // Otherwise a paired phone could turn off the token requirement itself,
        // or turn on agent shell commands.
        const res = { status(c) { this.statusCode = c; return this; }, json(p) { this.payload = p; return this; } };
        const next = jest.fn();
        router.configLocalOnly({ ip: '192.168.1.30' }, res, next);
        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        router.configLocalOnly({ ip: '127.0.0.1' }, res, next);
        expect(next).toHaveBeenCalled();

        const guarded = (method, routePath) => router.stack
            .find((l) => l.route?.path === routePath && l.route.methods[method]).route.stack[0].handle === router.configLocalOnly;
        expect(guarded('put', '/settings')).toBe(true);
        expect(guarded('post', '/ctx/config')).toBe(true);
        expect(guarded('post', '/ollama/context')).toBe(true);
    });

    test('pairing can only be managed from this computer', () => {
        // /pairing is exempt from the token gate, so without this a device on
        // the LAN could mint its own token and then use the whole API.
        const run = (ip) => {
            const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(p) { this.payload = p; return this; } };
            const next = jest.fn();
            router.pairingLocalOnly({ ip }, res, next);
            return { res, next };
        };
        expect(run('127.0.0.1').next).toHaveBeenCalled();
        expect(run('::1').next).toHaveBeenCalled();
        const remote = run('192.168.1.30');
        expect(remote.next).not.toHaveBeenCalled();
        expect(remote.res.statusCode).toBe(403);
        expect(remote.res.payload.code).toBe('pairing_local_only');
        // And it is mounted, ahead of the pairing routes.
        const guard = router.stack.findIndex((layer) => layer.handle === router.pairingLocalOnly);
        const create = router.stack.findIndex((layer) => layer.route?.path === '/pairing' && layer.route.methods.post);
        expect(guard).toBeGreaterThan(-1);
        expect(guard).toBeLessThan(create);
    });

    test('plugin uploads are disabled by default and filenames are restricted', () => {
        const original = process.env.YODAMAN_ALLOW_PLUGIN_UPLOADS;
        delete process.env.YODAMAN_ALLOW_PLUGIN_UPLOADS;

        try {
            expect(router.arePluginUploadsEnabled()).toBe(false);
            expect(() => router.safePluginFilename('../evil.js')).toThrow('Invalid plugin filename');
            expect(() => router.safePluginFilename('evil.txt')).toThrow('Plugin upload must be a .js or .zip file');
            expect(router.safePluginFilename('good-plugin.js')).toBe('good-plugin.js');
        } finally {
            if (original === undefined) {
                delete process.env.YODAMAN_ALLOW_PLUGIN_UPLOADS;
            } else {
                process.env.YODAMAN_ALLOW_PLUGIN_UPLOADS = original;
            }
        }
    });

    describe('Graphify artifact routes', () => {
        let workspace;
        let originalConfig;

        beforeEach(() => {
            workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-rest-graph-workspace-'));
            fs.mkdirSync(path.join(workspace, 'graphify-out'), { recursive: true });
            originalConfig = fs.existsSync(configPath())
                ? fs.readFileSync(configPath(), 'utf8')
                : undefined;
            fs.writeFileSync(configPath(), JSON.stringify({
                watchedDirectories: [workspace],
                removedDirectories: []
            }, null, 2));
            router.loadConfig();
        });

        afterEach(() => {
            if (originalConfig === undefined) {
                fs.rmSync(configPath(), { force: true });
            } else {
                fs.writeFileSync(configPath(), originalConfig);
            }
            router.loadConfig();
            watcherService.removeWatcher?.(workspace);
            fs.rmSync(workspace, { recursive: true, force: true });
        });

        test('GET /graphify/artifact serves a known generated artifact', async () => {
            const artifactPath = path.join(workspace, 'graphify-out', 'graph.html');
            fs.writeFileSync(artifactPath, '<html><body>graph</body></html>');

            const response = await invoke('get', '/graphify/artifact', {
                query: { path: workspace, type: 'mindmap' }
            });

            expect(response.statusCode).toBe(200);
            expect(response.payload).toContain('<html><body>graph</body></html>');
            // 'unsafe-inline' is still required: Graphify writes the graph data
            // and its init call as inline <script> blocks we do not control.
            expect(response.headers['Content-Security-Policy']).toContain("'unsafe-inline'");
            // But the CDN and 'unsafe-eval' are gone — vis-network is served from
            // /vendor now (GraphifyService.localizeVendorScripts).
            expect(response.headers['Content-Security-Policy']).not.toContain('unpkg.com');
            expect(response.headers['Content-Security-Policy']).not.toContain("'unsafe-eval'");
        });

        test('GET /graphify/artifact allows same-origin embedding in Graph Studio', async () => {
            const artifactPath = path.join(workspace, 'graphify-out', 'graph.html');
            fs.writeFileSync(artifactPath, '<html><body>graph</body></html>');

            const response = await invoke('get', '/graphify/artifact', {
                query: { path: workspace, type: 'mindmap' }
            });

            expect(response.statusCode).toBe(200);
            expect(response.headers['X-Frame-Options']).toBe('SAMEORIGIN');
            expect(response.headers['X-Frame-Options']).not.toBe('DENY');
        });

        test('GET /graphify/artifact rejects unknown artifact types', async () => {
            const response = await invoke('get', '/graphify/artifact', {
                query: { path: workspace, type: 'passwd' }
            });

            expect(response.statusCode).toBe(400);
            expect(response.payload).toEqual(expect.objectContaining({
                code: 'invalid_graphify_artifact'
            }));
        });

        test('GET /graphify/artifact reports missing generated artifacts', async () => {
            const response = await invoke('get', '/graphify/artifact', {
                query: { path: workspace, type: 'mindmap' }
            });

            expect(response.statusCode).toBe(404);
            expect(response.payload).toEqual(expect.objectContaining({
                code: 'graphify_artifact_missing'
            }));
        });

        test('GET /graphify/artifact rejects non-file generated artifacts', async () => {
            fs.mkdirSync(path.join(workspace, 'graphify-out', 'graph.html'));

            const response = await invoke('get', '/graphify/artifact', {
                query: { path: workspace, type: 'mindmap' }
            });

            expect(response.statusCode).toBe(404);
            expect(response.payload).toEqual(expect.objectContaining({
                code: 'graphify_artifact_missing'
            }));
        });

        test('GET /graphify/artifact rejects symlinked generated artifacts', async () => {
            const externalFile = path.join(os.tmpdir(), `yodaman-graph-artifact-${Date.now()}.html`);
            const artifactPath = path.join(workspace, 'graphify-out', 'graph.html');
            fs.writeFileSync(externalFile, '<html><body>outside</body></html>');

            try {
                fs.symlinkSync(externalFile, artifactPath);
            } catch (_err) {
                fs.rmSync(externalFile, { force: true });
                return;
            }

            try {
                const response = await invoke('get', '/graphify/artifact', {
                    query: { path: workspace, type: 'mindmap' }
                });

                expect(response.statusCode).toBe(404);
                expect(response.payload).toEqual(expect.objectContaining({
                    code: 'graphify_artifact_missing'
                }));
            } finally {
                fs.rmSync(externalFile, { force: true });
            }
        });

        test('GET /graphify/artifact rejects symlinked graphify output directories', async () => {
            const externalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-graph-out-'));
            fs.writeFileSync(path.join(externalDir, 'graph.html'), '<html><body>outside</body></html>');
            fs.rmSync(path.join(workspace, 'graphify-out'), { recursive: true, force: true });

            try {
                fs.symlinkSync(externalDir, path.join(workspace, 'graphify-out'), 'dir');
            } catch (_err) {
                fs.rmSync(externalDir, { recursive: true, force: true });
                fs.mkdirSync(path.join(workspace, 'graphify-out'), { recursive: true });
                return;
            }

            try {
                const response = await invoke('get', '/graphify/artifact', {
                    query: { path: workspace, type: 'mindmap' }
                });

                expect(response.statusCode).toBe(404);
                expect(response.payload).toEqual(expect.objectContaining({
                    code: 'graphify_artifact_missing'
                }));
            } finally {
                fs.rmSync(externalDir, { recursive: true, force: true });
            }
        });

        test('GET /graphify/report returns markdown report text', async () => {
            fs.writeFileSync(path.join(workspace, 'graphify-out', 'graph_report.md'), '# Report\n\nHello graph.');

            const response = await invoke('get', '/graphify/report', {
                query: { path: workspace }
            });

            expect(response.statusCode).toBe(200);
            expect(response.payload).toEqual({
                path: workspace,
                report: '# Report\n\nHello graph.',
                reportPath: path.join(workspace, 'graphify-out', 'graph_report.md')
            });
        });

        test('GET /graphify/report rejects symlinked graphify output directories', async () => {
            const externalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-graph-out-'));
            fs.writeFileSync(path.join(externalDir, 'graph_report.md'), '# Outside report');
            fs.rmSync(path.join(workspace, 'graphify-out'), { recursive: true, force: true });

            try {
                fs.symlinkSync(externalDir, path.join(workspace, 'graphify-out'), 'dir');
            } catch (_err) {
                fs.rmSync(externalDir, { recursive: true, force: true });
                fs.mkdirSync(path.join(workspace, 'graphify-out'), { recursive: true });
                return;
            }

            try {
                const response = await invoke('get', '/graphify/report', {
                    query: { path: workspace }
                });

                expect(response.statusCode).toBe(404);
                expect(response.payload).toEqual(expect.objectContaining({
                    code: 'graphify_report_missing'
                }));
            } finally {
                fs.rmSync(externalDir, { recursive: true, force: true });
            }
        });

        test('GET /graphify/report rejects symlinked reports', async () => {
            const externalFile = path.join(os.tmpdir(), `yodaman-graph-report-${Date.now()}.md`);
            const reportPath = path.join(workspace, 'graphify-out', 'graph_report.md');
            fs.writeFileSync(externalFile, '# Outside report');

            try {
                fs.symlinkSync(externalFile, reportPath);
            } catch (_err) {
                fs.rmSync(externalFile, { force: true });
                return;
            }

            try {
                const response = await invoke('get', '/graphify/report', {
                    query: { path: workspace }
                });

                expect(response.statusCode).toBe(404);
                expect(response.payload).toEqual(expect.objectContaining({
                    code: 'graphify_report_missing'
                }));
            } finally {
                fs.rmSync(externalFile, { force: true });
            }
        });

        test('GET /graphify/report rejects non-file reports', async () => {
            fs.mkdirSync(path.join(workspace, 'graphify-out', 'graph_report.md'));

            const response = await invoke('get', '/graphify/report', {
                query: { path: workspace }
            });

            expect(response.statusCode).toBe(404);
            expect(response.payload).toEqual(expect.objectContaining({
                code: 'graphify_report_missing'
            }));
        });

        test('GET /graphify/build/status never reports an orphaned running build', async () => {
            // The freeze the user hit: a `running` status left on disk by a
            // build that died (runtime killed, request abandoned, child process
            // timed out) was returned verbatim by this endpoint, because it
            // called readBuildStatus() raw while /graphify/status went through
            // the reconciliation in summarizeBuildStatus(). Graph Studio polls
            // THIS one, saw state 'running' with no job behind it, and sat on
            // "Graph build in progress" until the stale window expired.
            fs.writeFileSync(path.join(workspace, 'graphify-out', 'graph.json'), JSON.stringify({ nodes: [], links: [] }));
            graphifyService.writeBuildStatus(workspace, {
                state: 'running',
                message: 'Graphify build running',
                startedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString()
            });
            // Age it past any window a real build could occupy. writeBuildStatus
            // stamps updatedAt with now, so it has to be rewritten by hand —
            // this is the exact on-disk shape a killed runtime leaves behind.
            const statusFile = graphifyService.buildStatusPath(workspace);
            const orphaned = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
            orphaned.updatedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
            fs.writeFileSync(statusFile, JSON.stringify(orphaned));

            const response = await invoke('get', '/graphify/build/status', {
                query: { path: workspace }
            });

            expect(response.statusCode).toBe(200);
            // No job was ever started in this test, so there is nothing that
            // could legitimately be running.
            expect(response.payload.job).toBeNull();
            expect(response.payload.build.state).not.toBe('running');
            expect(response.payload.build.staleRunning).toBe(true);
        });

        test('GET /graphify/build/status and GET /graphify/status agree on the build state', async () => {
            // The two endpoints reported the same field from different code
            // paths, and only one of them reconciled. Whatever they do, they
            // must not contradict each other — a UI reading both cannot show a
            // coherent state if they disagree.
            fs.writeFileSync(path.join(workspace, 'graphify-out', 'graph.json'), JSON.stringify({ nodes: [], links: [] }));
            graphifyService.writeBuildStatus(workspace, {
                state: 'running',
                message: 'Graphify build running',
                startedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString()
            });
            const statusFile = graphifyService.buildStatusPath(workspace);
            const orphaned = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
            orphaned.updatedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
            fs.writeFileSync(statusFile, JSON.stringify(orphaned));

            const buildStatus = await invoke('get', '/graphify/build/status', { query: { path: workspace } });
            const graphStatus = await invoke('get', '/graphify/status', { query: { path: workspace } });

            expect(buildStatus.payload.build.state).toBe(graphStatus.payload.build.state);
        });

        test('remembers a bounded number of build jobs, oldest dropped first', async () => {
            // 0.5.7 shipped this cap as dead code: an edit replaced the wrong
            // line, so the function called itself and the real call site never
            // used it. Lint reported it only as a warning (now an error). This
            // asserts the bound itself, so the leak cannot quietly return.
            const graphifyRoutes = require('../../backend/interfaces/routes/graphifyRoutes');
            const originalBuild = graphifyService.build;
            graphifyService.build = jest.fn(async () => ({ build: { state: 'succeeded' } }));
            try {
                const max = graphifyRoutes.MAX_REMEMBERED_BUILD_JOBS;
                for (let i = 0; i < max + 15; i += 1) {
                    const queued = await invoke('post', '/graphify/build', { body: { path: workspace } });
                    expect(queued.statusCode).toBe(202);
                    // Let the job finish so the next request starts a new one.
                    await new Promise(resolve => setImmediate(resolve));
                }
                expect(graphifyRoutes.rememberedBuildJobCount()).toBe(max);
                expect(graphifyService.build).toHaveBeenCalledTimes(max + 15);
            } finally {
                graphifyService.build = originalBuild;
            }
        });

        test('POST /graphify/build queues a build and exposes job status', async () => {
            const originalBuild = graphifyService.build;
            graphifyService.build = jest.fn(async () => ({ graphPath: path.join(workspace, 'graphify-out', 'graph.json'), output: 'ok' }));

            try {
                const queued = await invoke('post', '/graphify/build', {
                    body: { path: workspace }
                });

                expect(queued.statusCode).toBe(202);
                expect(queued.payload).toEqual(expect.objectContaining({
                    message: 'Graphify build queued',
                    jobId: expect.any(String),
                    path: workspace
                }));

                await new Promise(resolve => setImmediate(resolve));

                const status = await invoke('get', '/graphify/build/status', {
                    query: { path: workspace, jobId: queued.payload.jobId }
                });

                expect(status.statusCode).toBe(200);
                expect(status.payload.job).toEqual(expect.objectContaining({
                    id: queued.payload.jobId,
                    state: 'succeeded'
                }));
                expect(graphifyService.build).toHaveBeenCalledWith(workspace, { update: true });
            } finally {
                graphifyService.build = originalBuild;
            }
        });
    });

    describe('/ask and /readiness take registered workspaces only', () => {
        const toolBox = require('../../backend/infrastructure/ToolBox');
        const searchPipeline = require('../../backend/core/SearchPipeline');
        let workspace;
        let before;
        const originals = {};

        beforeEach(() => {
            workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-ask-registered-'));
            fs.writeFileSync(path.join(workspace, 'menu.js'), 'function publishMenu() {}\n');
            before = fs.readFileSync(configPath(), 'utf8');
            fs.writeFileSync(configPath(), JSON.stringify({ watchedDirectories: [workspace], removedDirectories: [] }));
            router.loadConfig();
            Object.assign(originals, {
                execute: contextEngine.execute,
                query: graphifyService.query,
                readReport: graphifyService.readReport,
                saveResult: graphifyService.saveResult,
                contextExpertSearch: toolBox.contextExpertSearch
            });
            contextEngine.forgetProjects();
            graphifyService.query = jest.fn(async () => 'graph says hi');
            graphifyService.readReport = jest.fn(() => '');
            graphifyService.saveResult = jest.fn(async () => ({}));
            toolBox.contextExpertSearch = jest.fn(async () => [
                { content: 'function publishMenu() {}', score: 0.9, metadata: { path: path.join(workspace, 'menu.js') } }
            ]);
        });

        afterEach(() => {
            contextEngine.execute = originals.execute;
            graphifyService.query = originals.query;
            graphifyService.readReport = originals.readReport;
            graphifyService.saveResult = originals.saveResult;
            toolBox.contextExpertSearch = originals.contextExpertSearch;
            contextEngine.forgetProjects();
            jest.restoreAllMocks();
            fs.writeFileSync(configPath(), before);
            router.loadConfig();
            fs.rmSync(workspace, { recursive: true, force: true });
        });

        test('POST /ask refuses a folder that is not registered, and writes nothing into it', async () => {
            const stranger = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-ask-stranger-'));
            try {
                const response = await invoke('post', '/ask', { body: { question: 'menu', projectId: stranger } });
                expect(response.statusCode).toBe(404);
                expect(response.payload.code).toBe('workspace_not_registered');
                expect(graphifyService.saveResult).not.toHaveBeenCalled();
                expect(fs.readdirSync(stranger)).toEqual([]);
            } finally {
                fs.rmSync(stranger, { recursive: true, force: true });
            }
        });

        test('POST /ask accepts a workspace by folder name, and gives the model what the pipeline found', async () => {
            const search = jest.spyOn(searchPipeline, 'search');
            const localModel = require('../../backend/infrastructure/LocalModel');
            const ask = jest.spyOn(localModel, 'ask').mockResolvedValue({ output: 'It publishes the menu.' });
            contextEngine.execute = jest.fn(async () => ({ output: JSON.stringify({ projects: [{ name: 'menu-index', path: workspace }] }), code: 0 }));
            try {
                const response = await invoke('post', '/ask', { body: { question: 'menu', projectId: path.basename(workspace) } });

                expect(response.statusCode).toBe(200);
                expect(response.payload).toEqual({ answer: 'It publishes the menu.' });
                expect(search).toHaveBeenCalledWith(expect.objectContaining({ query: 'menu', project: workspace }));
                // The ranked, tagged hits are in the prompt the model answers from.
                expect(ask.mock.calls[0][0]).toContain('menu.js');
                expect(ask.mock.calls[0][0]).toContain('ranked by Graphify');
            } finally {
                ask.mockRestore();
            }
        });

        test('GET /readiness refuses an unregistered projectId and sees a workspace registered since the last read', async () => {
            const refused = await invoke('get', '/readiness', { query: { projectId: path.join(os.tmpdir(), 'not-registered-here') } });
            expect(refused.statusCode).toBe(404);
            expect(refused.payload.code).toBe('workspace_not_registered');

            const added = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-ready-added-'));
            try {
                // Written behind the router's back, as another request or the CLI would.
                fs.writeFileSync(configPath(), JSON.stringify({ watchedDirectories: [workspace, added], removedDirectories: [] }));
                const all = await invoke('get', '/readiness');
                expect(JSON.stringify(all.payload)).toContain(added);
            } finally {
                fs.rmSync(added, { recursive: true, force: true });
            }
        });

        test('PUT /projects refuses a new path that does not exist or is generated output', async () => {
            const missing = await invoke('put', '/projects', { body: { path: workspace, nextPath: path.join(workspace, 'nope') } });
            expect(missing.statusCode).toBe(404);
            expect(missing.payload.code).toBe('workspace_missing');

            fs.mkdirSync(path.join(workspace, 'node_modules'));
            const generated = await invoke('put', '/projects', { body: { path: workspace, nextPath: path.join(workspace, 'node_modules') } });
            expect(generated.statusCode).toBe(400);
            expect(generated.payload.code).toBe('workspace_generated');

            expect(JSON.parse(fs.readFileSync(configPath(), 'utf8')).watchedDirectories).toEqual([workspace]);
        });
    });

    test('GET /plugins marks the five defaults, which cannot be deleted', async () => {
        const res = await invoke('get', '/plugins');
        const defaults = res.payload.filter((p) => p.isDefault).map((p) => p.name).sort();
        expect(defaults).toEqual(['CodeTrooper', 'Droid-Sweep', 'Grand-Inquisitor', 'graphify', 'lightsaber']);
        expect(res.payload.find((p) => p.name === 'holocron-vr')?.isDefault).toBe(false);
    });

    test('no bundled plugin can be deleted, loaded or disabled: its file is part of the app', async () => {
        const toolBox = require('../../backend/infrastructure/ToolBox');
        toolBox.loadPlugins();
        const file = path.resolve(__dirname, '../../plugins/main.js');
        const refused = async () => {
            const response = await invoke('delete', '/plugins/:name', { params: { name: 'holocron-vr' } });
            expect(response.statusCode).toBe(403);
            expect(response.payload.code).toBe('mandatory_plugin');
            expect(fs.existsSync(file)).toBe(true);
        };
        expect((await invoke('get', '/plugins')).payload.every((p) => p.bundled)).toBe(true);
        await refused();
        toolBox.disabledPlugins.add('holocron-vr');
        toolBox.plugins.delete('holocron-vr');
        // As at the next start: its name is in backticks, which was not recognised, so it came back.
        toolBox.loadPlugins();
        try {
            expect(toolBox.plugins.has('holocron-vr')).toBe(false);
            await refused();
        } finally {
            toolBox.disabledPlugins.delete('holocron-vr');
            toolBox.loadPlugins();
        }
    });

    test('DELETE /plugins/:name deletes a disabled plugin too', async () => {
        const toolBox = require('../../backend/infrastructure/ToolBox');
        const name = `disabled-${process.pid}`;
        const file = path.join(require('../../backend/infrastructure/DataPaths').userPluginsDir(), `${name}.js`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `module.exports = { name: '${name}', permissions: [], execute() {} };`);
        const originalSave = toolBox.saveDisabledConfig;
        toolBox.saveDisabledConfig = jest.fn();
        toolBox.disabledPlugins.add(name);
        try {
            const response = await invoke('delete', '/plugins/:name', { params: { name } });
            expect(response.statusCode).toBe(200);
            expect(response.payload).toEqual({ message: 'Plugin deleted' });
            expect(fs.existsSync(file)).toBe(false);
            expect(toolBox.disabledPlugins.has(name)).toBe(false);
            expect(toolBox.saveDisabledConfig).toHaveBeenCalled();

            const unknown = await invoke('delete', '/plugins/:name', { params: { name } });
            expect(unknown.statusCode).toBe(404);
            expect(unknown.payload.code).toBe('plugin_not_found');
        } finally {
            toolBox.saveDisabledConfig = originalSave;
            toolBox.disabledPlugins.delete(name);
            fs.rmSync(file, { force: true });
        }
    });

    test('a refused pairing token is a 401 with a code', () => {
        const original = process.env.YODAMAN_REQUIRE_PAIRING_TOKEN;
        delete process.env.YODAMAN_REQUIRE_PAIRING_TOKEN;
        const res = { status(c) { this.statusCode = c; return this; }, json(p) { this.payload = p; return this; } };
        const next = jest.fn();
        try {
            router.pairingTokenGate({ path: '/projects', ip: '192.168.1.30', get: () => 'not-a-token' }, res, next);
            expect(next).not.toHaveBeenCalled();
            expect(res.statusCode).toBe(401);
            expect(res.payload).toEqual({ error: 'Valid YodaMan pairing token is required', code: 'pairing_token_required' });
        } finally {
            if (original !== undefined) process.env.YODAMAN_REQUIRE_PAIRING_TOKEN = original;
        }
    });

    test('POST /agent/task ids are random UUIDs', async () => {
        const originalExecute = agentEngine.executeTask;
        agentEngine.executeTask = jest.fn(async () => 'done');
        const ids = [];
        try {
            for (let i = 0; i < 2; i += 1) {
                const res = { setHeader: jest.fn(), write: jest.fn(), end: jest.fn() };
                await routeHandler('post', '/agent/task')({ body: { task: 'hi' }, id: 'r' }, res);
                ids.push(JSON.parse(res.write.mock.calls[0][0].slice('data: '.length)).taskId);
            }
            for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
            expect(ids[0]).not.toBe(ids[1]);
        } finally {
            agentEngine.executeTask = originalExecute;
        }
    });

    test('desktop diagnostics say where the user\'s config.json and yodaman.db are, for the Dashboard', async () => {
        const res = await invoke('get', '/desktop/diagnostics');
        const { data } = res.payload;
        expect(data.config).toMatchObject({ path: configPath(), exists: true });
        expect(data.config.bytes).toBeGreaterThan(0);
        expect(data.database.path).toBe(require('../../backend/infrastructure/DataPaths').databasePath());
        expect(typeof data.database.exists).toBe('boolean');
    });
});
