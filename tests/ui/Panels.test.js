/**
 * @jest-environment ./tests/helpers/jsdomEnvironment.js
 */
const { serve, mount, fail, screen, fireEvent, waitFor } = require('../helpers/ui');

const A = { id: 'a', name: 'alpha', path: '/w/alpha' };
beforeEach(() => { localStorage.clear(); window.confirm = () => true; window.alert = jest.fn(); });

describe('Plugins page', () => {
    const plugins = [
        { name: 'holocron-vr', bundled: true, isDefault: false, permissions: ['webxr'], parameters: {} },
        { name: 'my-tool', bundled: false, isDefault: false, permissions: ['read'], parameters: { target: 'x' } }
    ];

    test('offers to remove only a plugin the user added, after asking', async () => {
        const calls = serve({ 'GET /api/plugins': plugins, 'GET /api/plugins/disabled': [], 'DELETE /api/plugins/my-tool': { message: 'Plugin deleted' } });
        mount('components/PluginsWindow');
        const remove = await screen.findByLabelText('Remove my-tool');
        expect(screen.queryByLabelText('Remove holocron-vr')).toBeNull();
        window.confirm = () => false;
        fireEvent.click(remove);
        expect(calls.to('DELETE /api/plugins/my-tool')).toEqual([]);
        window.confirm = () => true;
        fireEvent.click(remove);
        await waitFor(() => expect(calls.to('DELETE /api/plugins/my-tool')).toHaveLength(1));
    });

    test('switches a plugin off and on again; the five defaults offer neither', async () => {
        const calls = serve({
            'GET /api/plugins': [...plugins, { name: 'graphify', bundled: true, isDefault: true, permissions: [], parameters: {} }],
            'GET /api/plugins/disabled': ['off-tool'],
            'POST /api/plugins/holocron-vr/disable': {}, 'POST /api/plugins/off-tool/enable': {}
        });
        mount('components/PluginsWindow');
        fireEvent.click(await screen.findByLabelText('Disable holocron-vr'));
        fireEvent.click(screen.getByLabelText('Enable off-tool'));
        await waitFor(() => expect(calls.to('POST /api/plugins/off-tool/enable')).toHaveLength(1));
        expect(calls.to('POST /api/plugins/holocron-vr/disable')).toHaveLength(1);
        expect(screen.queryByLabelText('Disable graphify')).toBeNull();
    });

    test('a refused upload says why', async () => {
        serve({ 'GET /api/plugins': plugins, 'GET /api/plugins/disabled': [], 'POST /api/plugins': fail(403, 'Plugin uploads are disabled') });
        const { container } = mount('components/PluginsWindow');
        await screen.findByText('my-tool');
        fireEvent.change(container.querySelector('input[type=file]'), { target: { files: [new File(['x'], 'x.js')] } });
        await screen.findByText('Upload failed: Plugin uploads are disabled');
    });
});

describe('Settings', () => {
    const routes = { 'GET /api/settings': { allowPluginUploads: false }, 'GET /api/mcp/clients': { clients: [] }, 'GET /api/editor/options': { detected: [{ name: 'Zed', setting: 'zed' }], editorCommand: '' } };
    const open = (extra = {}, props = {}) => {
        const calls = serve({ ...routes, ...extra });
        const onWatchChange = jest.fn(); const onClose = jest.fn();
        mount('components/SettingsModal', { watchedDirs: ['/w/alpha'], onWatchChange, onClose, ...props });
        return { calls, onWatchChange, onClose };
    };
    const uploads = () => document.querySelector('#dev-settings input[type=checkbox]:not(:disabled)');

    test('a security switch saves what it shows, and goes back when the save fails', async () => {
        const { calls } = open({ 'PUT /api/settings': fail(403, 'no'), 'POST /api/settings': fail(403, 'no'), 'PATCH /api/settings': fail(403, 'no') });
        await waitFor(() => expect(uploads()).toBeTruthy());
        const before = uploads().checked;
        fireEvent.click(uploads());
        await waitFor(() => expect(calls.some((c) => /^(PUT|POST|PATCH) \/api\/settings$/.test(c.route))).toBe(true));
        await waitFor(() => expect(uploads().checked).toBe(before));
    });

    test('adds and removes a workspace by its path', async () => {
        const { calls, onWatchChange } = open({ 'POST /api/projects': { ok: true }, 'DELETE /api/projects': { ok: true } });
        const input = screen.getByPlaceholderText('Paste an absolute repository path...');
        fireEvent.change(input, { target: { value: ' /w/new ' } });
        fireEvent.click(input.parentElement.parentElement.querySelectorAll('button')[1] || input.parentElement.querySelectorAll('button')[1]);
        await waitFor(() => expect(onWatchChange).toHaveBeenCalledTimes(1));
        expect(calls.to('POST /api/projects')[0].body).toEqual({ path: '/w/new' });
        fireEvent.click(screen.getByTitle('Stop watching'));
        await waitFor(() => expect(onWatchChange).toHaveBeenCalledTimes(2));
        expect(JSON.stringify(calls.to('DELETE /api/projects')[0])).toContain('/w/alpha');
    });

    test('picking an editor saves it; Escape closes', async () => {
        const { calls, onClose } = open({ 'PUT /api/settings': {}, 'POST /api/settings': {}, 'PATCH /api/settings': {} });
        await screen.findByText('Zed');
        fireEvent.change(screen.getByLabelText('Editor'), { target: { value: 'zed' } });
        await screen.findByText('Saved');
        expect(calls.find((c) => /settings$/.test(c.route) && c.body).body).toEqual({ editorCommand: 'zed' });
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onClose).toHaveBeenCalled();
    });
});

describe('Workspace list', () => {
    test('edits a path, checks health and syncs only with a selection', async () => {
        serve({ 'GET /api/check': fail(500, 'x') });
        const props = { projects: [A], selectedProject: null, onSelect: jest.fn(), onReindex: jest.fn(), onDelete: jest.fn(), onUpdatePath: jest.fn().mockResolvedValue(), onOpenSettings() {}, onRefresh() {} };
        const view = mount('components/ProjectList', props);
        expect(screen.getByText('Sync Repository').closest('button').disabled).toBe(true);
        view.update({ selectedProject: A });
        fireEvent.click(screen.getByText('Sync Repository'));
        expect(props.onReindex).toHaveBeenCalledTimes(1);

        const buttons = [...screen.getByText('/w/alpha').parentElement.parentElement.querySelectorAll('button')];
        const edit = buttons.find((b) => /path|edit/i.test(b.title));
        fireEvent.click(edit);
        const input = screen.getByDisplayValue('/w/alpha');
        fireEvent.change(input, { target: { value: '/w/moved' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(props.onUpdatePath).toHaveBeenCalledWith('/w/alpha', '/w/moved'));
    });
});

describe('Git panel', () => {
    test('commits with the message typed and shows a failure', async () => {
        const context = { ok: true, branch: 'dev', recentCommits: [{ hash: 'abc123', subject: 'first', relativeTime: '1h' }] };
        const calls = serve({ 'GET /api/git/context': context, 'POST /api/git/commit': { ok: false, error: 'nothing to commit' }, 'POST /api/git/branch': { ok: true } });
        mount('components/GitPanel', { project: A });
        await screen.findByText('abc123');
        fireEvent.change(screen.getByPlaceholderText('Commit message...'), { target: { value: 'my work' } });
        fireEvent.click(screen.getByText(/Commit/, { selector: 'button' }));
        await screen.findByText('✗ nothing to commit');
        expect(calls.to('POST /api/git/commit')[0].body).toMatchObject({ message: 'my work', path: '/w/alpha' });
        fireEvent.change(screen.getByPlaceholderText('New branch name...'), { target: { value: 'topic' } });
        fireEvent.click(screen.getByText(/Branch/, { selector: 'button' }));
        await waitFor(() => expect(calls.to('POST /api/git/branch')[0].body).toMatchObject({ branch: 'topic' }));
    });
});

describe('Logs', () => {
    test('shows entries, and clears only after asking', async () => {
        const calls = serve({ 'GET /api/logs': { logs: [{ timestamp: 't', level: 'info', message: 'started_up' }] }, 'DELETE /api/logs': { ok: true } });
        mount('components/LogsModal', { onClose() {} });
        await waitFor(() => expect(document.body.textContent).toContain('started_up'));
        const clear = [...document.querySelectorAll('button')].find((b) => /clear/i.test(b.textContent + b.title));
        window.confirm = () => false;
        fireEvent.click(clear);
        expect(calls.to('DELETE /api/logs')).toEqual([]);
        window.confirm = () => true;
        fireEvent.click(clear);
        await waitFor(() => expect(calls.to('DELETE /api/logs')).toHaveLength(1));
    });
});

describe('Dashboard and app shell', () => {
    const health = { status: 'ok', started: true, checks: { node: { ok: true }, ollama: { ok: false, message: 'not running' } }, services: {} };
    const routes = { 'GET /api/health': health, 'GET /api/status': { ok: true, version: '1.4.0', llm: { provider: 'ollama' }, database: {}, embedding: {} }, 'GET /api/projects': [A], 'GET /api/setup/plan': { automatic: [], manual: [] } };

    test('the dashboard runs diagnostics and shows the text', async () => {
        serve({ ...routes, 'GET /api/diagnostics/run': { text: 'all fine here' } });
        mount('components/Dashboard');
        fireEvent.click(await screen.findByText(/Diagnostics/, { selector: 'button' }));
        await waitFor(() => expect(document.body.textContent).toContain('all fine here'));
    });

    test('the app lists workspaces, selects one and syncs it', async () => {
        localStorage.setItem('yodaman_onboarding_seen', 'true');
        const calls = serve({ ...routes, 'POST /api/reindex': { message: 'Queued.' } });
        window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
        global.WebSocket = window.WebSocket = class { close() {} };
        mount('App');
        fireEvent.click((await screen.findAllByText('alpha'))[0]);
        fireEvent.click(screen.getByText('Sync Repository'));
        await waitFor(() => expect(window.alert).toHaveBeenCalledWith('Queued.'));
        expect(JSON.stringify(calls.to('POST /api/reindex')[0].body)).toContain('/w/alpha');
    });

    test('onboarding appears once', () => {
        const first = mount('components/WelcomeModal');
        expect(document.body.textContent).toContain('Welcome to YodaMan');
        fireEvent.click(document.querySelector('.absolute.inset-0'));
        first.unmount();
        mount('components/WelcomeModal');
        expect(document.body.textContent).not.toContain('Welcome to YodaMan');
    });
});
