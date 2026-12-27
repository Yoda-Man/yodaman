const API_BASE = import.meta.env.VITE_YODAMAN_API_BASE || '/api';
const DEFAULT_TIMEOUT_MS = Number(import.meta.env.VITE_YODAMAN_FETCH_TIMEOUT_MS || 30000);

async function parseResponse(response) {
    const contentType = response.headers.get('content-type') || '';
    const payload = contentType.includes('application/json')
        ? await response.json()
        : await response.text();

    if (!response.ok) {
        const message = typeof payload === 'object' && payload?.error
            ? payload.error
            : payload || `Request failed with HTTP ${response.status}`;
        const error = new Error(message);
        error.status = response.status;
        error.payload = payload;
        throw error;
    }

    return payload;
}

async function request(url, options = {}) {
    const controller = new AbortController();
    const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(url, {
            ...options,
            signal: controller.signal
        });
        return await parseResponse(response);
    } catch (err) {
        if (err.name === 'AbortError') {
            throw new Error(`Request timed out after ${timeoutMs}ms`, { cause: err });
        }
        if (err instanceof TypeError) {
            throw new Error('YodaMan runtime is not available. Start the desktop app or run "yodaman" from Terminal, then try again.', { cause: err });
        }
        throw err;
    } finally {
        clearTimeout(timeout);
    }
}

function jsonOptions(method, body) {
    return {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    };
}

export const api = {
    async reportClientError({ message, stack, userAction, component, severity = 'medium', context }) {
        try {
            return await request(`${API_BASE}/logs/client-error`, jsonOptions('POST', {
                message,
                stack,
                userAction,
                component,
                severity,
                context
            }));
        } catch {
            return null;
        }
    },

    async getProjects() {
        return request(`${API_BASE}/projects`);
    },

    async addProject(path) {
        return request(`${API_BASE}/projects`, jsonOptions('POST', { path }));
    },

    async removeProject(path) {
        return request(`${API_BASE}/projects`, jsonOptions('DELETE', { path }));
    },

    async updateProjectPath(path, nextPath) {
        return request(`${API_BASE}/projects`, jsonOptions('PUT', { path, nextPath }));
    },

    async reindex(path) {
        return request(`${API_BASE}/reindex`, jsonOptions('POST', { path }));
    },

    /** The Search view's stream: results, then the local model's summary of them (EventSource). */
    searchStreamUrl(query, project) {
        const url = new URL(`${API_BASE}/search/stream`, window.location.origin);
        url.searchParams.append('query', query);
        if (project) url.searchParams.append('project', project);
        return url.toString();
    },

    /**
     * Open a workspace file in the user's own editor, at a line. The runtime
     * picks the editor (config, else the OS default for that file type); this
     * replaced hardcoded vscode:// links, which opened VS Code regardless.
     */
    async openInEditor(workspace, filePath, line) {
        return request(`${API_BASE}/editor/open`, jsonOptions('POST', {
            workspace,
            path: filePath,
            ...(line ? { line: Number(line) } : {})
        }));
    },

    /** Files changed in the last 30 days: { files: [{ filePath, changeCount, lastChangeDate, authors }] }. */
    async gitHeatmap(path) {
        return request(`${API_BASE}/git/heatmap?path=${encodeURIComponent(path)}`);
    },

    /** Commits with the files each touched, oldest first: { commits, truncated }. */
    async gitTimeline(path, days = 365) {
        return request(`${API_BASE}/git/timeline?path=${encodeURIComponent(path)}&days=${encodeURIComponent(days)}`);
    },

    async previewFile(workspace, filePath, line) {
        const query = new URLSearchParams({ workspace, path: filePath });
        if (line) query.set('line', String(line));
        return request(`${API_BASE}/editor/preview?${query}`);
    },

    async getEditorOptions() {
        return request(`${API_BASE}/editor/options`);
    },

    async getSettings() {
        return request(`${API_BASE}/settings`);
    },

    async updateSettings(updates) {
        return request(`${API_BASE}/settings`, jsonOptions('PUT', updates));
    },

    async getPlugins() {
        return request(`${API_BASE}/plugins`);
    },

    async getDisabledPlugins() {
        return request(`${API_BASE}/plugins/disabled`);
    },

    async setPluginEnabled(name, enabled) {
        return request(`${API_BASE}/plugins/${encodeURIComponent(name)}/${enabled ? 'enable' : 'disable'}`, jsonOptions('POST', {}));
    },

    async openPlugin(name, project, diagnostics = {}) {
        return request(`${API_BASE}/plugins/${encodeURIComponent(name)}/open`, jsonOptions('POST', { project, diagnostics }));
    },

    /** What is missing, and what Repair would install. */
    async getSetupPlan() {
        return request(`${API_BASE}/setup/plan`);
    },

    /** Install the missing user-space tools, then re-check (`yodaman setup`). npm can take minutes. */
    async repairSetup() {
        return request(`${API_BASE}/setup/repair`, { method: 'POST', timeoutMs: 11 * 60 * 1000 });
    },

    async uploadPlugin(file) {
        const formData = new FormData();
        formData.append('plugin', file);
        return request(`${API_BASE}/plugins`, {
            method: 'POST',
            body: formData
        });
    },

    async deletePlugin(name) {
        return request(`${API_BASE}/plugins/${encodeURIComponent(name)}`, {
            method: 'DELETE'
        });
    },

    async getSessions(projectId) {
        return request(`${API_BASE}/sessions?projectId=${encodeURIComponent(projectId)}`);
    },

    async clearSessions(projectId) {
        return request(`${API_BASE}/sessions?projectId=${encodeURIComponent(projectId)}`, {
            method: 'DELETE'
        });
    },

    async ask(question, projectId, mode) {
        const body = { question, projectId };
        if (mode) body.mode = mode;
        return request(`${API_BASE}/ask`, jsonOptions('POST', body));
    },

    async checkHealth(path) {
        return request(`${API_BASE}/check?path=${encodeURIComponent(path)}`);
    },

    async getStatus() {
        return request(`${API_BASE}/status`);
    },

    async getDesktopDiagnostics() {
        return request(`${API_BASE}/desktop/diagnostics`);
    },

    async getGraphifyStatus(path) {
        return request(`${API_BASE}/graphify/status?path=${encodeURIComponent(path)}`);
    },

    async buildGraphify(path) {
        return request(`${API_BASE}/graphify/build`, {
            ...jsonOptions('POST', { path })
        });
    },

    async getGraphifyBuildStatus(path, jobId) {
        const url = new URL(`${API_BASE}/graphify/build/status`, window.location.origin);
        url.searchParams.append('path', path);
        if (jobId) url.searchParams.append('jobId', jobId);
        return request(url);
    },

    graphifyArtifactUrl(path, type) {
        const url = new URL(`${API_BASE}/graphify/artifact`, window.location.origin);
        url.searchParams.append('path', path);
        url.searchParams.append('type', type);
        return url.toString();
    },

    async getGraphifyReport(path) {
        return request(`${API_BASE}/graphify/report?path=${encodeURIComponent(path)}`);
    },

    async queryGraphify(path, query) {
        return request(`${API_BASE}/graphify/query`, jsonOptions('POST', { path, query }));
    },

    async explainGraphify(path, node) {
        return request(`${API_BASE}/graphify/explain`, jsonOptions('POST', { path, node }));
    },

    async pathGraphify(path, source, target) {
        return request(`${API_BASE}/graphify/path`, jsonOptions('POST', { path, source, target }));
    },

    async affectedGraphify(path, node, depth = 2, relations = []) {
        return request(`${API_BASE}/graphify/affected`, jsonOptions('POST', { path, node, depth, relations }));
    },

    async mapGraphify(path, limit = 80, { rank } = {}) {
        const query = new URLSearchParams({ path, limit: String(limit) });
        if (rank) query.set('rank', rank);
        return request(`${API_BASE}/graphify/map?${query}`);
    },

    async getLogs(limit = 200, filters = {}) {
        const url = new URL(`${API_BASE}/logs`, window.location.origin);
        url.searchParams.append('limit', limit);
        Object.entries(filters).forEach(([key, value]) => {
            if (value) url.searchParams.append(key, value);
        });
        return request(url);
    },

    async clearLogs() {
        return request(`${API_BASE}/logs`, { method: 'DELETE' });
    },

    async createPairing(runtimeUrl) {
        return request(`${API_BASE}/pairing`, jsonOptions('POST', runtimeUrl ? { runtimeUrl } : {}));
    },

    async getTasks() {
        return request(`${API_BASE}/agent/tasks`);
    },

    async getGitContext(path) {
        return request(`${API_BASE}/git/context?path=${encodeURIComponent(path)}`);
    },

    /** commit, push, pull or branch. Push and pull may take the server's full 10-minute network timeout. */
    async gitAction(action, path, body = {}) {
        return request(`${API_BASE}/git/${encodeURIComponent(action)}`, {
            ...jsonOptions('POST', { path, ...body }),
            timeoutMs: 11 * 60 * 1000
        });
    },

    async getCtxConfig() {
        return request(`${API_BASE}/ctx/config`);
    },

    async setCtxConfig(key, value) {
        return request(`${API_BASE}/ctx/config`, jsonOptions('POST', { key, value }));
    },

    /** Restarts Ollama, which can take a minute. */
    async setOllamaContext(tokens) {
        return request(`${API_BASE}/ollama/context`, { ...jsonOptions('POST', { tokens }), timeoutMs: 3 * 60 * 1000 });
    },

    async runDiagnostics() {
        return request(`${API_BASE}/diagnostics/run`, { timeoutMs: 3 * 60 * 1000 });
    },

    async getMcpClients() {
        return request(`${API_BASE}/mcp/clients`);
    },

    async uploadTempFile(file) {
        const formData = new FormData();
        formData.append('file', file);
        return request(`${API_BASE}/upload/temp`, {
            method: 'POST',
            body: formData,
            timeoutMs: 60000
        });
    },

    async attachUploadFile(taskId, fileId) {
        return request(`${API_BASE}/upload/attach`, jsonOptions('POST', { taskId, fileId }));
    },

    async deleteTempUploadFile(fileId) {
        return request(`${API_BASE}/upload/temp/${encodeURIComponent(fileId)}`, {
            method: 'DELETE'
        });
    },

    async listTaskUploadFiles(taskId) {
        return request(`${API_BASE}/upload/task/${encodeURIComponent(taskId)}/files`);
    },

    async agentTask(task, projectId, onStep, context = {}) {
        let response;
        try {
            response = await fetch(`${API_BASE}/agent/task`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ task, projectId, context, fileIds: context.fileIds || [] })
            });
        } catch (err) {
            if (err instanceof TypeError) {
                throw new Error('YodaMan runtime is not available. Start the desktop app or run "yodaman" from Terminal, then try again.', { cause: err });
            }
            throw err;
        }


        if (!response.ok) {
            await parseResponse(response);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
                if (line.startsWith('data: ')) {
                    const data = JSON.parse(line.slice(6));
                    onStep(data);
                }
            }
        }

        if (buffer.startsWith('data: ')) {
            const data = JSON.parse(buffer.slice(6));
            onStep(data);
        }
    },

    async approve(taskId, approved) {
        return request(`${API_BASE}/agent/approve`, jsonOptions('POST', { taskId, approved }));
    },

    async getReadiness(projectId) {
        const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
        return request(`${API_BASE}/readiness${query}`);
    },

    async health() {
        return request(`${API_BASE}/health`);
    },

    async cancelAgentTask(taskId) {
        return request(`${API_BASE}/agent/cancel`, jsonOptions('POST', { taskId }));
    },


    // ── Stardust (OpenSpec wrapper) ──

    async stardustDiagnose(projectRoot) {
        const url = new URL(`${API_BASE}/stardust/diagnose`, window.location.origin);
        if (projectRoot) url.searchParams.append('projectRoot', projectRoot);
        return request(url);
    },

    async stardustRun({ action, changeId, title, description, specPath, projectRoot, dryRun, strict, specs, tools }) {
        return request(`${API_BASE}/stardust/run`, jsonOptions('POST', {
            action,
            changeId,
            title,
            description,
            specPath,
            projectRoot,
            dryRun,
            strict,
            specs,
            tools,
        }));
    },

    async stardustBoard(projectRoot) {
        const url = new URL(`${API_BASE}/stardust/board`, window.location.origin);
        if (projectRoot) url.searchParams.append('projectRoot', projectRoot);
        return request(url);
    },

    async stardustDeltas(changeName, projectRoot) {
        const url = new URL(`${API_BASE}/stardust/deltas/${encodeURIComponent(changeName)}`, window.location.origin);
        if (projectRoot) url.searchParams.append('projectRoot', projectRoot);
        return request(url);
    },

    async stardustSetValidation(changeName, status, projectRoot) {
        return request(`${API_BASE}/stardust/validation/${encodeURIComponent(changeName)}`, jsonOptions('PUT', { status, projectRoot }));
    },

    // ── Stardust cross-tool views ──

    async stardustDrift(projectRoot, { minDependents } = {}) {
        const url = new URL(`${API_BASE}/stardust/drift`, window.location.origin);
        if (projectRoot) url.searchParams.append('projectRoot', projectRoot);
        if (minDependents) url.searchParams.append('minDependents', String(minDependents));
        return request(url);
    },

    async stardustCompose(projectRoot, file, { depth, limit } = {}) {
        const url = new URL(`${API_BASE}/stardust/compose`, window.location.origin);
        if (projectRoot) url.searchParams.append('projectRoot', projectRoot);
        url.searchParams.append('file', file);
        if (depth) url.searchParams.append('depth', String(depth));
        if (limit) url.searchParams.append('limit', String(limit));
        return request(url);
    },

    /** WebSocket URL for live board updates, on the same base as every other call. */
    stardustLiveUrl(projectRoot) {
        const url = new URL(`${API_BASE}/stardust/live`, window.location.href);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        url.searchParams.append('projectRoot', projectRoot || '');
        return url.toString();
    },

    async stardustSpec(projectRoot, specId) {
        const url = new URL(`${API_BASE}/stardust/spec`, window.location.origin);
        if (projectRoot) url.searchParams.append('projectRoot', projectRoot);
        url.searchParams.append('spec', specId);
        return request(url);
    },

    async stardustChangeImpact(changeName, projectRoot) {
        const url = new URL(`${API_BASE}/stardust/change-impact/${encodeURIComponent(changeName)}`, window.location.origin);
        if (projectRoot) url.searchParams.append('projectRoot', projectRoot);
        return request(url);
    },

    /**
     * Semantic search with Graphify's ranking signal attached.
     *
     * `activeFile` is what lets proximity contribute: without it the blend has
     * nothing to measure distance from and falls back to semantic + centrality.
     */
    async searchTrace({ query, projectRoot, activeFile, top = 12 }) {
        const url = new URL(`${API_BASE}/search/code`, window.location.origin);
        url.searchParams.append('query', query);
        if (projectRoot) url.searchParams.append('project', projectRoot);
        if (activeFile) url.searchParams.append('activeFile', activeFile);
        url.searchParams.append('top', String(top));
        return request(url);
    },
};
