/**
 * @jest-environment ./tests/helpers/jsdomEnvironment.js
 */
const { serve, mount, fail, screen, fireEvent, waitFor, act } = require('../helpers/ui');

const A = { id: 'a', name: 'alpha', path: '/w/alpha' };
const B = { id: 'b', name: 'beta', path: '/w/beta' };

let sockets, sources;
beforeEach(() => {
    sockets = []; sources = [];
    global.WebSocket = window.WebSocket = class { constructor(url) { this.url = url; sockets.push(this); } close() { this.closed = true; this.onclose?.(); } };
    global.EventSource = window.EventSource = class {
        constructor(url) { this.url = url; this.on = {}; sources.push(this); }
        addEventListener(name, fn) { this.on[name] = fn; }
        close() { this.closed = true; }
        send(name, data) { act(() => this.on[name]({ data: JSON.stringify(data) })); }
    };
});

describe('Search', () => {
    const search = () => mount('components/SearchWindow', { selectedProject: A, searchRequest: { id: 1, query: 'parser' } });

    test('shows hits, streams the summary and opens a hit at its line', async () => {
        const calls = serve({ 'POST /api/editor/open': { ok: true } });
        search();
        expect(decodeURIComponent(sources[0].url)).toMatch(/parser.*\/w\/alpha/);
        sources[0].send('results', { results: [{ filePath: 'src/parse.js', lineStart: 12, score: 0.9, content: 'function parse' }] });
        sources[0].send('summary_start', { model: 'm' });
        sources[0].send('summary', { text: 'It par' });
        sources[0].send('summary', { text: 'ses.' });
        sources[0].send('done', {});
        await waitFor(() => expect(document.body.textContent).toContain('It parses.'));
        expect(document.body.textContent).toContain('src/parse.js');
        fireEvent.click(screen.getByTitle('Open in your editor'));
        await waitFor(() => expect(calls.to('POST /api/editor/open').map((c) => c.body)).toEqual([{ workspace: '/w/alpha', path: 'src/parse.js', line: 12 }]));
    });

    test('a lost connection stops, says so and does not search again', async () => {
        serve({});
        search();
        act(() => sources[0].onerror());
        await screen.findByText('Search could not reach the runtime');
        expect(sources).toHaveLength(1);
        expect(sources[0].closed).toBe(true);
    });
});

describe('Stardust', () => {
    const board = (name) => ({ ready: true, graphStatus: 'ready', changes: [{ name, status: 'draft', tasks: {}, artifacts: {} }] });
    const routes = {
        'GET /api/stardust/diagnose': { ready: true, layers: {} }, 'GET /api/stardust/drift': { available: false, reason: 'none' },
        'POST /api/stardust/run': { success: true, stdout: 'looks valid' }, 'PUT /api/stardust/validation/add-x': { ok: true }
    };

    test("Validate runs on the named change and records its verdict", async () => {
        const calls = serve({ ...routes, 'GET /api/stardust/board': board('add-x') });
        mount('components/Stardust', { selectedProject: A });
        fireEvent.click(screen.getByText('Commands'));
        fireEvent.change(screen.getByPlaceholderText('e.g. add-auth-middleware'), { target: { value: 'add-x' } });
        fireEvent.click(screen.getByText('Validate').closest('button'));
        await screen.findByText('✓ validate completed');
        expect(calls.to('POST /api/stardust/run')[0].body).toMatchObject({ action: 'validate', changeId: 'add-x', projectRoot: '/w/alpha' });
        await waitFor(() => expect(calls.to('PUT /api/stardust/validation/add-x')[0].body).toEqual({ status: 'ok', projectRoot: '/w/alpha' }));
    });

    test('Archive asks first, and a No runs nothing', async () => {
        const calls = serve({ ...routes, 'GET /api/stardust/board': board('add-x') });
        window.confirm = jest.fn(() => false);
        mount('components/Stardust', { selectedProject: A });
        fireEvent.click(screen.getByText('Commands'));
        fireEvent.change(screen.getByPlaceholderText('e.g. add-auth-middleware'), { target: { value: 'add-x' } });
        fireEvent.click(screen.getByText('Archive').closest('button'));
        expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Archive "add-x"?'));
        expect(calls.to('POST /api/stardust/run')).toEqual([]);
        window.confirm = jest.fn(() => true);
        fireEvent.click(screen.getByText('Archive').closest('button'));
        await waitFor(() => expect(calls.to('POST /api/stardust/run')[0].body).toMatchObject({ action: 'archive', changeId: 'add-x' }));
    });

    test('the tab stays on a workspace switch, but the typed change name does not', async () => {
        serve({ ...routes, 'GET /api/stardust/board': board('add-x') });
        const view = mount('components/Stardust', { selectedProject: A });
        fireEvent.click(screen.getByText('Commands'));
        fireEvent.change(screen.getByPlaceholderText('e.g. add-auth-middleware'), { target: { value: 'add-x' } });
        view.update({ selectedProject: B });
        await waitFor(() => expect(screen.getByPlaceholderText('e.g. add-auth-middleware').value).toBe(''));
    });

    test("a workspace whose board fails to load does not show the last one's changes", async () => {
        serve({ ...routes, 'GET /api/stardust/board': ({ query }) => (query.projectRoot === A.path ? board('alpha-change') : fail(500, 'x')) });
        const view = mount('components/Stardust', { selectedProject: A });
        await screen.findAllByText('alpha-change');
        const old = sockets[0];
        view.update({ selectedProject: B });
        await waitFor(() => expect(screen.queryAllByText('alpha-change')).toEqual([]));
        // A message still in flight from the closed socket is not this workspace's.
        act(() => old.onmessage({ data: JSON.stringify({ type: 'snapshot', data: board('alpha-change') }) }));
        expect(screen.queryAllByText('alpha-change')).toEqual([]);
        expect(old.closed).toBe(true);
    });

    test('Compose asks for the file typed and shows a failure', async () => {
        const calls = serve({ 'GET /api/stardust/compose': fail(404, 'no graph yet') });
        mount('components/ComposePanel', { projectRoot: '/w/alpha' });
        const input = screen.getByPlaceholderText(/Repo-relative file path/);
        fireEvent.change(input, { target: { value: 'src/a.js' } });
        fireEvent.submit(input.closest('form'));
        await screen.findByText(/no graph yet/);
        expect(calls.to('GET /api/stardust/compose')[0].query).toMatchObject({ projectRoot: '/w/alpha', file: 'src/a.js' });
    });
});

describe('Graph studio', () => {
    test('a slow status for the workspace just left is dropped', async () => {
        localStorage.setItem('yodaman_onboarding_seen', 'true');
        window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
        let answerA;
        serve({ 'GET /api/projects': [A, B], 'GET /api/graphify/status': ({ query }) => (query.path === A.path
            ? new Promise((resolve) => { answerA = () => resolve(fail(500, 'alpha is broken')); })
            : { available: true, graphExists: false }) });
        mount('App');
        fireEvent.click((await screen.findAllByText('alpha'))[0]);
        await waitFor(() => expect(answerA).toBeDefined());
        fireEvent.click(screen.getAllByText('beta')[0]);
        await act(async () => { answerA(); await new Promise((r) => setTimeout(r, 30)); });
        expect(document.body.textContent).not.toContain('alpha is broken');
    });

    test('Query Graph sends the question and prints the answer', async () => {
        serve({ 'GET /api/graphify/status': { available: true, graphExists: true }, 'GET /api/graphify/map': { nodes: [], edges: [] },
            'POST /api/graphify/query': ({ body }) => ({ insights: `asked: ${body.query}` }) });
        mount('components/GraphStudio', { selectedProject: A });
        const input = screen.getByPlaceholderText(/Ask about architecture/);
        fireEvent.change(input, { target: { value: 'coupling' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(document.body.textContent).toContain('asked: coupling'));
    });
});

test("the last workspace's late Git answer is not shown for this one", async () => {
    let late;
    serve({ 'GET /api/git/context': ({ query }) => (query.path === A.path ? new Promise((resolve) => { late = resolve; }) : { branch: 'beta-branch' }) });
    const React = require('react');
    const GitPanel = require('../../src/components/GitPanel').default;
    const { render } = require('../helpers/ui');
    const panel = (project) => React.createElement(GitPanel, { key: project.path, project });
    const view = render(panel(A));
    await waitFor(() => expect(late).toBeTruthy());
    view.rerender(panel(B));
    await screen.findByText('beta-branch');
    await act(async () => late({ branch: 'alpha-branch' }));
    expect(screen.queryByText('alpha-branch')).toBeNull();
});
