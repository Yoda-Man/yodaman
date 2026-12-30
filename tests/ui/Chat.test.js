/**
 * @jest-environment ./tests/helpers/jsdomEnvironment.js
 */
const { serve, mount, fail, stream, screen, fireEvent, waitFor, within, act } = require('../helpers/ui');

const A = { id: 'a', name: 'alpha', path: '/w/alpha' };
const B = { id: 'b', name: 'beta', path: '/w/beta' };
const quiet = {
    'GET /api/plugins': [], 'GET /api/sessions': [], 
    'GET /api/git/context': { branch: 'dev' }, 'GET /api/readiness': {}, 'POST /api/agent/approve': { ok: true }, 'POST /api/agent/cancel': { ok: true },
    'POST /api/client-errors': { ok: true }
};
const approval = { type: 'awaiting_approval', taskId: 't1', tool: 'writeFile', params: { filePath: '/w/alpha/a.js', oldContent: '', newContent: 'const answer = 42' } };

beforeEach(() => localStorage.clear());

function ask(text) {
    fireEvent.change(screen.getByPlaceholderText('Give YodaMan an agentic task...'), { target: { value: text } });
    fireEvent.submit(screen.getByPlaceholderText('Give YodaMan an agentic task...').closest('form'));
}

test('a task is sent for the selected workspace and its answer shown', async () => {
    const calls = serve({ ...quiet, 'POST /api/agent/task': stream({ type: 'tool_start', tool: 'readFile', params: {} }, { type: 'tool_end', tool: 'readFile', result: {} }, { type: 'final_answer', answer: 'It is a parser.' }) });
    mount('components/AgentChatTab', { selectedProject: A });
    ask('what is this?');
    await screen.findByText('It is a parser.');
    expect(calls.to('POST /api/agent/task')[0].body).toMatchObject({ task: 'what is this?', projectId: '/w/alpha' });
});

test.each([['Approve change', true, 'Approved'], ['Reject', false, 'Rejected']])('%s sends exactly that decision', async (button, approved, label) => {
    let finish;
    const calls = serve({ ...quiet, 'POST /api/agent/task': stream(approval, new Promise((resolve) => { finish = resolve; })) });
    mount('components/AgentChatTab', { selectedProject: A });
    ask('write it');
    await screen.findByText(/Approval required/);
    expect(document.body.textContent).toContain('const answer = 42');
    expect(calls.to('POST /api/agent/approve')).toEqual([]);

    fireEvent.click(screen.getByText(button));
    await waitFor(() => expect(calls.to('POST /api/agent/approve').map((c) => c.body)).toEqual([{ taskId: 't1', approved }]));
    await screen.findByText(label);
    expect(screen.queryByText('Approve change')).toBeNull();
    finish({ type: 'final_answer', answer: 'finished' });
    await screen.findByText('finished');
});

test('a decision that did not reach the runtime can be made again', async () => {
    serve({ ...quiet, 'POST /api/agent/approve': fail(500, 'boom'), 'POST /api/agent/task': stream(approval, new Promise(() => {})) });
    mount('components/AgentChatTab', { selectedProject: A });
    ask('write it');
    fireEvent.click(await screen.findByText('Approve change'));
    await screen.findByText('Could not send the approval decision: boom');
    expect(screen.getByText('Approve change')).toBeTruthy();
});

test('Stop cancels the running task', async () => {
    const calls = serve({ ...quiet, 'POST /api/agent/task': stream({ type: 'tool_start', taskId: 't9', tool: 'readFile' }, new Promise(() => {})) });
    mount('components/AgentChatTab', { selectedProject: A });
    ask('long one');
    fireEvent.click(await screen.findByTitle('Stop the running agent task'));
    await waitFor(() => expect(calls.to('POST /api/agent/cancel')[0].body).toEqual({ taskId: 't9' }));
});

test('a refused task and a stream that just ends both say so', async () => {
    serve({ ...quiet, 'POST /api/agent/task': fail(404, 'workspace not registered') });
    const view = mount('components/AgentChatTab', { selectedProject: A });
    ask('hello');
    await screen.findByText('⚠️ workspace not registered');
    view.unmount();
    localStorage.clear();

    serve({ ...quiet, 'POST /api/agent/task': stream() });
    mount('components/AgentChatTab', { selectedProject: A });
    ask('hello');
    await screen.findByText('⚠️ The agent stream ended without an answer.');
});

test("switching workspace never shows, or saves, the other one's chat", async () => {
    localStorage.setItem('yodaman:messages:a', JSON.stringify([{ id: 'm1', role: 'assistant', content: 'secret of alpha' }]));
    serve(quiet);
    const view = mount('components/AgentChatTab', { selectedProject: A });
    await screen.findByText('secret of alpha');
    view.update({ selectedProject: B });
    await waitFor(() => expect(screen.queryByText('secret of alpha')).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 400));   // past the 300 ms save delay
    expect(localStorage.getItem('yodaman:messages:b') || '').not.toContain('secret of alpha');
    expect(localStorage.getItem('yodaman:messages:a')).toContain('secret of alpha');
});

test('a slow history answer for the workspace just left is dropped', async () => {
    let answerA;
    serve({ ...quiet, 'GET /api/sessions': ({ query }) => (query.projectId === A.path
        ? new Promise((resolve) => { answerA = () => resolve([{ role: 'assistant', content: 'late alpha' }]); })
        : []) });
    const view = mount('components/AgentChatTab', { selectedProject: A });
    await waitFor(() => expect(answerA).toBeDefined());
    view.update({ selectedProject: B });
    answerA();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText('late alpha')).toBeNull();
});

test('clearing asks first, then clears the page and the server', async () => {
    localStorage.setItem('yodaman:messages:a', JSON.stringify([{ id: 'm1', role: 'user', content: 'old talk' }]));
    const calls = serve(quiet);
    mount('components/AgentChatTab', { selectedProject: A });
    await screen.findByText('old talk');
    window.confirm = () => false;
    fireEvent.click(screen.getByTitle('Clear conversation'));
    expect(screen.getByText('old talk')).toBeTruthy();
    window.confirm = () => true;
    fireEvent.click(screen.getByTitle('Clear conversation'));
    await waitFor(() => expect(screen.queryByText('old talk')).toBeNull());
    expect(calls.to('DELETE /api/sessions')[0].query).toEqual({ projectId: '/w/alpha' });
});

test('choosing a plugin fills the box and runs nothing', async () => {
    const calls = serve({ ...quiet, 'GET /api/plugins': [{ name: 'lightsaber', description: 'Hotspots. 💡 Chat usage: "run lightsaber"', permissions: ['read'], parameters: {} }] });
    mount('components/AgentChatTab', { selectedProject: A });
    const menu = screen.getByLabelText('Insert a task preset or plugin command');
    await within(menu).findByText(/lightsaber/);
    fireEvent.change(menu, { target: { value: 'plugin:lightsaber' } });
    expect(screen.getByPlaceholderText('Give YodaMan an agentic task...').value).toMatch(/lightsaber/);
    expect(calls.to('POST /api/agent/task')).toEqual([]);
});

test('a saved answer shows its tool calls as finished, not running for ever', async () => {
    serve({
        ...quiet,
        'GET /api/sessions': [{ role: 'ai', content: 'Found it.', isAgent: true, steps: [
            { type: 'task_started' }, { type: 'tool_start', tool: 'searchCode', params: {} }, { type: 'tool_end', tool: 'searchCode', result: {} },
            { type: 'awaiting_approval', tool: 'writeFile' }, { type: 'tool_end', tool: 'writeFile', result: { error: 'User rejected this change.' } }
        ] }]
    });
    mount('components/AgentChatTab', { selectedProject: A });
    await screen.findByText('Found it.');
    expect(screen.getByText('searchCode')).toBeTruthy();
    expect(screen.getByText('done')).toBeTruthy();
    expect(screen.getByText('User rejected this change.')).toBeTruthy();
    expect(screen.queryByText('running…')).toBeNull();
});

test('a slow stream that ends without an answer says so, not "Still working"', async () => {
    jest.useFakeTimers();
    try {
        let finish;
        serve({ ...quiet, 'POST /api/agent/task': stream(new Promise((resolve) => { finish = resolve; })) });
        mount('components/AgentChatTab', { selectedProject: A });
        ask('slow');
        await act(async () => { await jest.advanceTimersByTimeAsync(10500); });
        expect(document.body.textContent).toContain('Still working');
        await act(async () => { finish({ type: 'noop' }); await jest.advanceTimersByTimeAsync(10); });
        expect(document.body.textContent).toContain('ended without an answer');
        expect(document.body.textContent).not.toContain('Still working');
    } finally { jest.useRealTimers(); }
});
