jest.mock('../../backend/infrastructure/LocalModel', () => ({
    execute: jest.fn(),
    ask: jest.fn(),
    projectName: jest.fn(async (p) => p)
}));

jest.mock('../../backend/infrastructure/ToolBox', () => ({
    getToolDefinitions: jest.fn(() => '1. readFile(filePath: string (path)): Returns the content of a file.'),
    getBriefToolDefinitions: jest.fn(() => 'readFile(filePath), writeFile(filePath, content), searchCode(query, project)'),
    getFileContent: jest.fn(),
    callTool: jest.fn()
}));

jest.mock('../../backend/infrastructure/Logger', () => ({
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn()
}));

jest.mock('../../backend/infrastructure/GraphifyService', () => ({
    query: jest.fn(async () => ''),
    readReport: jest.fn(() => '')
}));

const localModel = require('../../backend/infrastructure/LocalModel');
const toolBox = require('../../backend/infrastructure/ToolBox');
const logger = require('../../backend/infrastructure/Logger');
const agentEngine = require('../../backend/core/AgentReasoningEngine');

// A real folder: the engine refuses a workspace that does not exist.
const PROJECT = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'yodaman-agent-'));
afterAll(() => require('fs').rmSync(PROJECT, { recursive: true, force: true }));

const waitFor = async (predicate) => {
    for (let attempt = 0; attempt < 20; attempt++) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error('Timed out waiting for condition');
};

describe('AgentReasoningEngine', () => {
    beforeEach(() => {
        agentEngine.pendingApprovals.clear();
        agentEngine.tasks.clear();
        agentEngine.cancelledTasks.clear();
        localModel.execute.mockReset();
        localModel.ask.mockReset();
        toolBox.getFileContent.mockReset();
        toolBox.callTool.mockReset();
        logger.error.mockReset();
        agentEngine.maxIterations = 10;
    });

    test('should cancel before starting a reasoning iteration', async () => {
        const events = [];

        agentEngine.cancelTask('task-1');
        const result = await agentEngine.executeTask('Do something', 'task-1', (event) => {
            events.push(event);
        });

        expect(result).toBeNull();
        expect(localModel.ask).not.toHaveBeenCalled();
        expect(events).toEqual([
            { type: 'task_cancelled', taskId: 'task-1', message: 'Task cancelled.' }
        ]);
    });

    test('should include taskId in tool events', async () => {
        const events = [];
        localModel.ask
            .mockResolvedValueOnce({
                output: '<tool_call>{"name":"readFile","parameters":{"filePath":"README.md"}}</tool_call>'
            })
            .mockResolvedValueOnce({
                output: 'Finished.'
            });

        toolBox.callTool.mockResolvedValueOnce({ content: '# YodaMan' });

        const result = await agentEngine.executeTask('Read README', 'task-2', (event) => {
            events.push(event);
        });

        expect(result).toBe('Finished.');
        expect(events).toEqual([
            {
                type: 'tool_start',
                taskId: 'task-2',
                tool: 'readFile',
                params: { filePath: 'README.md' }
            },
            {
                type: 'tool_end',
                taskId: 'task-2',
                tool: 'readFile',
                result: { content: '# YodaMan' }
            }
        ]);
    });

    test('should expose pending approvals from task state', () => {
        agentEngine.recordTask('task-3', {
            task: 'Edit a file',
            projectId: '/project',
            status: 'awaiting_approval',
            createdAt: '2026-05-16T00:00:00.000Z',
            pendingApproval: {
                tool: 'writeFile',
                params: {
                    filePath: '/project/file.js',
                    oldContent: '',
                    newContent: 'console.log("hi");'
                }
            }
        });

        expect(agentEngine.getPendingApprovals()).toEqual([
            {
                taskId: 'task-3',
                task: 'Edit a file',
                projectId: '/project',
                createdAt: '2026-05-16T00:00:00.000Z',
                updatedAt: expect.any(String),
                approval: {
                    tool: 'writeFile',
                    params: {
                        filePath: '/project/file.js',
                        oldContent: '',
                        newContent: 'console.log("hi");'
                    }
                }
            }
        ]);
    });

    test('should continue when a write approval is rejected', async () => {
        const events = [];
        toolBox.getFileContent.mockResolvedValueOnce('old');
        localModel.ask
            .mockResolvedValueOnce({
                output: '<tool_call>{"name":"writeFile","parameters":{"filePath":"README.md","content":"new"}}</tool_call>'
            })
            .mockResolvedValueOnce({
                output: 'No change made.'
            });

        const taskPromise = agentEngine.executeTask('Update README', 'task-4', (event) => {
            events.push(event);
        });

        await waitFor(() => agentEngine.pendingApprovals.has('task-4'));
        agentEngine.signalApproval('task-4', false);
        const result = await taskPromise;

        expect(result).toBe('No change made.');
        expect(toolBox.callTool).not.toHaveBeenCalled();
        expect(events.map((event) => event.type)).toEqual([
            'awaiting_approval',
            'tool_end'
        ]);
        expect(agentEngine.tasks.get('task-4')).toMatchObject({
            status: 'completed',
            pendingApproval: null,
            finalAnswer: 'No change made.'
        });
    });

    test('clearing the history keeps a task that waits for a decision, and it can still be decided', async () => {
        toolBox.getFileContent.mockResolvedValueOnce('old');
        localModel.ask
            .mockResolvedValueOnce({ output: '<tool_call>{"name":"writeFile","parameters":{"filePath":"README.md","content":"new"}}</tool_call>' })
            .mockResolvedValueOnce({ output: 'No change made.' });
        agentEngine.recordTask('finished', { status: 'completed' });
        const running = agentEngine.executeTask('Update README', 'task-clear');
        await waitFor(() => agentEngine.pendingApprovals.has('task-clear'));

        agentEngine.clearTasks();
        expect(agentEngine.tasks.has('finished')).toBe(false);
        expect(agentEngine.getPendingApprovals().map((a) => a.taskId)).toContain('task-clear');
        agentEngine.signalApproval('task-clear', false);
        await running;   // hung for ever before
    });

    test.each(['false', 'true', 1, undefined])('only a real true approves: %p rejects', (decision) => {
        const resolver = jest.fn();
        agentEngine.tasks.set('task-strict', { status: 'awaiting_approval', pendingApproval: {} });
        agentEngine.pendingApprovals.set('task-strict', resolver);

        agentEngine.signalApproval('task-strict', decision);

        expect(resolver).toHaveBeenCalledWith(false);
        expect(agentEngine.tasks.get('task-strict').status).toBe('rejected');
        agentEngine.tasks.delete('task-strict');
    });

    test('should report malformed tool calls as task errors', async () => {
        const events = [];
        localModel.ask
            .mockResolvedValueOnce({
                output: '<tool_call>{"name":"readFile","parameters":</tool_call>'
            })
            .mockResolvedValueOnce({
                output: 'Recovered after error.'
            });

        const result = await agentEngine.executeTask('Bad tool call', 'task-5', (event) => {
            events.push(event);
        });

        expect(result).toBe('Recovered after error.');
        expect(events[0]).toMatchObject({
            type: 'error',
            taskId: 'task-5'
        });
        expect(agentEngine.tasks.get('task-5').error).toMatch(/Unexpected end of JSON input/);
    });

    test('should write agent tool failures to live logs with task context', async () => {
        const failure = new Error('Agent shell commands are disabled');
        localModel.ask
            .mockResolvedValueOnce({
                output: `<tool_call>{"name":"executeCommand","parameters":{"command":"npm test","cwd":"${PROJECT}"}}</tool_call>`
            })
            .mockResolvedValueOnce({
                output: 'I could not run the command.'
            });
        toolBox.callTool.mockRejectedValueOnce(failure);

        // executeCommand mutates the machine, so it now pauses for consent like
        // every other mutating tool. Approve it, so this still tests what it was
        // written to test: that a tool FAILURE is logged with task context.
        const taskPromise = agentEngine.executeTask('run tests', 'task-log-1', undefined, {
            projectId: PROJECT
        });
        await waitFor(() => agentEngine.pendingApprovals.has('task-log-1'));
        agentEngine.signalApproval('task-log-1', true);
        const result = await taskPromise;

        expect(result).toBe('I could not run the command.');
        expect(logger.error).toHaveBeenCalledWith('agent_tool_failed', failure, expect.objectContaining({
            taskId: 'task-log-1',
            projectId: PROJECT,
            tool: 'executeCommand',
            userAction: 'agent_tool_call'
        }));
    });

    test('should stop after maxIterations and report what it examined, not discard it', async () => {
        // This test used to assert the bare "try breaking the task into smaller
        // parts" message, which locked in the defect: ten steps of reads were
        // thrown away and the user got nothing to act on. The step limit still
        // holds (exactly two tool calls); what changed is what comes back.
        agentEngine.maxIterations = 2;
        localModel.ask.mockResolvedValue({
            output: '<tool_call>{"name":"readFile","parameters":{"filePath":"README.md"}}</tool_call>'
        });
        toolBox.callTool.mockResolvedValue({ content: '# YodaMan' });

        const result = await agentEngine.executeTask('Loop forever', 'task-6');

        expect(toolBox.callTool).toHaveBeenCalledTimes(2);
        // Two loop steps plus one tools-forbidden synthesis attempt. The model
        // kept calling tools, so the synthesis is rejected and the files are listed.
        expect(localModel.ask).toHaveBeenCalledTimes(3);
        expect(result).not.toBe(agentEngine.MAX_STEPS_FALLBACK);
        expect(result).toContain('./README.md');
    });

    // ── Prompt economics ──
    //
    // ctx keeps no session, so every iteration re-sends the conversation. The old
    // loop appended to a plain string, which made iteration N pay for iterations
    // 1..N-1 and could eventually exceed ARG_MAX. These tests hold that line.

    test('scopes retrieval to the workspace instead of every indexed project', async () => {
        localModel.ask.mockResolvedValueOnce({ output: 'Done.' });

        await agentEngine.executeTask('What does this do?', 'task-scope', undefined, {
            projectId: PROJECT
        });

        expect(localModel.ask).toHaveBeenCalledWith(expect.stringContaining(PROJECT));
    });

    test('clips a large tool result instead of re-sending it whole every iteration', async () => {
        agentEngine.maxIterations = 4;
        const huge = 'x'.repeat(200_000);
        localModel.ask.mockResolvedValue({
            output: '<tool_call>{"name":"readFile","parameters":{"filePath":"big.js"}}</tool_call>'
        });
        toolBox.callTool.mockResolvedValue({ content: huge });

        await agentEngine.executeTask('Read the big file', 'task-big');

        const prompts = localModel.ask.mock.calls.map(([prompt]) => prompt);
        // Four steps, then one tools-forbidden synthesis turn when the budget
        // runs out. That last prompt carries the whole transcript, so it is the
        // one most worth holding to the bound below.
        expect(prompts.length).toBe(5);
        for (const prompt of prompts) {
            // Four unbounded 200KB results would be 800KB — past ARG_MAX, where the
            // spawn stops failing gracefully and starts failing with E2BIG.
            expect(prompt.length).toBeLessThan(60_000);
            expect(prompt).not.toContain(huge);
        }
    });

    // ctx 1.4.0 can exit non-zero partway through streaming an answer — reliably so
    // when the model begins emitting a tool call. LocalModel.ask salvages the
    // bytes already written; the loop must not pass that off as a finished answer.
    test('marks a truncated answer as incomplete rather than presenting it as final', async () => {
        localModel.ask.mockResolvedValueOnce({
            output: "I'll analyze server/networking.py using the impactOf tool",
            partial: true,
            error: 'Error: Failed to connect to Ollama server: Cannot read properties of undefined',
        });

        const events = [];
        const result = await agentEngine.executeTask('Check that file', 'task-partial', (event) => {
            events.push(event);
        });

        expect(result).toContain('impactOf tool');
        expect(result).toContain('This answer is incomplete');
        expect(events.some(event => event.type === 'response_truncated')).toBe(true);
    });

    // `ctx ask` prints its RAG citation block whether or not the model generated
    // anything. A bare citation list is a non-empty string, so it used to be
    // accepted as the final answer and the user's reply was a list of filenames.
    test('retries when the model returns citations but no answer', async () => {
        localModel.ask
            .mockResolvedValueOnce({ output: 'Sources:\n[1] client/game_client.py (1.00)\n[2] README.md (0.88)' })
            .mockResolvedValueOnce({ output: 'server/networking.py has 2 dependents and no tests.' });

        const result = await agentEngine.executeTask('Is it safe to change?', 'task-empty');

        expect(localModel.ask).toHaveBeenCalledTimes(2);
        expect(result).toBe('server/networking.py has 2 dependents and no tests.');
        // The retry has to tell the model what went wrong, or it repeats itself.
        expect(localModel.ask.mock.calls[1][0]).toContain('had no answer in it');
    });

    test('reports plainly when every attempt returns citations only', async () => {
        agentEngine.maxIterations = 2;
        localModel.ask.mockResolvedValue({ output: 'Sources:\n[1] README.md (1.00)' });

        const result = await agentEngine.executeTask('Anything', 'task-always-empty');

        expect(result).toMatch(/returned no answer on any attempt/);
        expect(result).not.toMatch(/^Sources:/);
    });

    test('an answer that merely mentions its sources is not treated as empty', async () => {
        localModel.ask.mockResolvedValueOnce({
            output: 'It is risky.\n\nSources:\n[1] server/networking.py (1.00)'
        });

        const result = await agentEngine.executeTask('Is it risky?', 'task-cited');

        expect(localModel.ask).toHaveBeenCalledTimes(1);
        expect(result).toContain('It is risky.');
    });

    test('does not add an incomplete warning to a clean answer', async () => {
        localModel.ask.mockResolvedValueOnce({ output: 'A complete answer.' });

        const result = await agentEngine.executeTask('Ask something', 'task-clean');

        expect(result).toBe('A complete answer.');
        expect(result).not.toContain('incomplete');
    });

    test('prompt size plateaus instead of growing with every iteration', async () => {
        agentEngine.maxIterations = 10;
        localModel.ask.mockResolvedValue({
            output: '<tool_call>{"name":"readFile","parameters":{"filePath":"a.js"}}</tool_call>'
        });
        toolBox.callTool.mockResolvedValue({ content: 'z'.repeat(8000) });

        await agentEngine.executeTask('Read repeatedly', 'task-plateau');

        const sizes = localModel.ask.mock.calls.map(([prompt]) => prompt.length);
        // Once the history budget is reached, compaction holds the prompt steady:
        // the last iterations must cost about the same as each other, not N times
        // the first. Unbounded concatenation would make these strictly increasing.
        const tail = sizes.slice(-4);
        const spread = Math.max(...tail) - Math.min(...tail);
        expect(spread).toBeLessThan(6000);
        expect(Math.max(...sizes)).toBeLessThan(45_000);
    });

    test('collapses older steps rather than dropping them silently', async () => {
        agentEngine.maxIterations = 8;
        localModel.ask.mockResolvedValue({
            output: '<tool_call>{"name":"readFile","parameters":{"filePath":"a.js"}}</tool_call>'
        });
        toolBox.callTool.mockResolvedValue({ content: 'y'.repeat(9000) });

        await agentEngine.executeTask('Keep reading', 'task-collapse');

        const last = localModel.ask.mock.calls.at(-1)[0];
        expect(last).toContain('Earlier steps in this task');
        // The digest keeps the fact that the tool ran, so the model does not repeat it.
        expect(last).toMatch(/readFile\(a\.js\) → ok/);
        // And the original task survives every round of compaction.
        expect(last).toContain('User Task: Keep reading');
    });
});

describe('approval gate details', () => {
    const specDrift = require('../../backend/stardust/SpecDrift');

    afterEach(() => {
        jest.restoreAllMocks();
        agentEngine.pendingApprovals.clear();
        agentEngine.tasks.clear();
    });

    test('a spec citing Logger.js does not describe AuditLogger.js: references match on path boundaries', async () => {
        jest.spyOn(specDrift, 'readSpecs').mockReturnValue([
            { id: 'logger', text: '' },
            { id: 'audit', text: '' },
            { id: 'bare', text: '' }
        ]);
        jest.spyOn(specDrift, 'extractReferences')
            .mockReturnValueOnce(['Logger.js', 'src/Logger.js'])
            .mockReturnValueOnce(['src/AuditLogger.js'])
            .mockReturnValueOnce(['AuditLogger.js']);

        const pending = agentEngine.awaitApproval(
            { name: 'writeFile', parameters: { filePath: `${PROJECT}/src/AuditLogger.js`, content: 'x' } },
            { taskId: 'task-spec-boundary', metadata: { projectId: PROJECT } }
        );
        await waitFor(() => agentEngine.pendingApprovals.has('task-spec-boundary'));

        expect(agentEngine.tasks.get('task-spec-boundary').pendingApproval.specImpact.mentionedIn).toEqual(['audit', 'bare']);
        agentEngine.signalApproval('task-spec-boundary', false);
        await pending;
    });

    test('executeCommand without cwd runs in the active workspace, shown to the reviewer first', async () => {
        jest.spyOn(agentEngine, 'refreshTouchedWorkspaces').mockImplementation(() => {});
        localModel.ask
            .mockResolvedValueOnce({ output: '<tool_call>{"name":"executeCommand","parameters":{"command":"npm test"}}</tool_call>' })
            .mockResolvedValueOnce({ output: 'Done.' });
        toolBox.callTool.mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 });

        const run = agentEngine.executeTask('run tests', 'task-cwd', undefined, { projectId: PROJECT });
        await waitFor(() => agentEngine.pendingApprovals.has('task-cwd'));
        expect(agentEngine.tasks.get('task-cwd').pendingApproval.params.arguments).toMatchObject({ cwd: PROJECT });
        agentEngine.signalApproval('task-cwd', true);
        await run;

        expect(toolBox.callTool).toHaveBeenCalledWith('executeCommand', { command: 'npm test', cwd: PROJECT });
    });
});

describe('tasks reloaded after a restart', () => {
    test('a task stored mid-flight is closed, and its approval no longer listed as pending', () => {
        const stored = [
            { taskId: 'waiting', status: 'awaiting_approval', pendingApproval: { tool: 'writeFile' } },
            { taskId: 'looping', status: 'running', pendingApproval: null },
            { taskId: 'done', status: 'completed', pendingApproval: null, finalAnswer: 'ok' }
        ];
        let engine;
        jest.isolateModules(() => {
            jest.doMock('../../backend/infrastructure/TaskStore', () => ({ list: () => stored, upsert: jest.fn(), clear: jest.fn() }));
            engine = require('../../backend/core/AgentReasoningEngine');
        });

        expect(engine.getPendingApprovals()).toEqual([]);
        expect(engine.tasks.get('waiting')).toMatchObject({ status: 'cancelled', pendingApproval: null, error: 'Interrupted by a runtime restart.' });
        expect(engine.tasks.get('looping')).toMatchObject({ status: 'cancelled' });
        expect(engine.tasks.get('done')).toEqual(stored[2]);
    });

    test('gives the model what the search pipeline found for the task', async () => {
        const pipeline = require('../../backend/core/SearchPipeline');
        const search = jest.spyOn(pipeline, 'search').mockResolvedValue({
            results: [{ filePath: 'backend/infrastructure/PairingService.js', lineStart: 12, content: 'expiresAt: now + DAY', specFlag: { covered: true, specs: ['http-server-and-access'] } }]
        });
        localModel.ask.mockResolvedValueOnce({ output: 'After a day.' });
        try {
            await agentEngine.executeTask('How do pairing tokens expire?', 'task-retrieve', undefined, { projectId: PROJECT });
            // The task is the query, not the prompt with the tool instructions.
            expect(search).toHaveBeenCalledWith({ query: 'How do pairing tokens expire?', project: PROJECT, top: 6 });
            const [prompt] = localModel.ask.mock.calls.at(-1);
            expect(prompt).toContain('--- backend/infrastructure/PairingService.js:12 (specs: http-server-and-access)\nexpiresAt: now + DAY');
        } finally {
            search.mockRestore();
        }
    });

    test('points tool calls at the active workspace, not the runtime folder', () => {
        const call = (name, parameters) => agentEngine.prepareCall({ name, parameters }, '/ws').parameters;
        expect(call('readFile', { filePath: 'package.json' })).toEqual({ filePath: '/ws/package.json' });
        expect(call('writeFile', { filePath: '/ws/a.js', content: '' })).toEqual({ filePath: '/ws/a.js', content: '' });
        expect(call('searchCode', { query: 'q' })).toEqual({ query: 'q', project: '/ws' });
        expect(call('impactOf', { file: 'a.js', project: 'core' })).toEqual({ file: 'a.js', project: '/ws' });
        expect(call('searchCode', { query: 'q', project: '/other' })).toEqual({ query: 'q', project: '/other' });
        expect(call('listFiles', undefined)).toEqual({ directoryPath: '/ws' });
        expect(call('executeCommand', { command: 'ls', cwd: 'src' })).toEqual({ command: 'ls', cwd: '/ws/src' });
    });

    test('every built-in that takes a project gets the active one', () => {
        const { TOOL_SCHEMA } = jest.requireActual('../../backend/infrastructure/ToolBox').constructor;
        const takesProject = TOOL_SCHEMA.filter(([, parameters]) => parameters.project).map(([name]) => name);
        expect(takesProject.length).toBeGreaterThan(5);
        for (const name of takesProject) {
            expect([name, agentEngine.prepareCall({ name, parameters: {} }, '/ws').parameters.project]).toEqual([name, '/ws']);
        }
    });

    test.each(['applyPatch', 'executeCommand', 'writeFile'])('an approved %s refreshes the workspace once', async (name) => {
        const refresh = jest.spyOn(agentEngine, 'refreshTouchedWorkspaces').mockImplementation(() => {});
        toolBox.getFileContent.mockResolvedValueOnce('old');
        toolBox.callTool.mockResolvedValueOnce({ message: 'ok' });
        localModel.ask
            .mockResolvedValueOnce({ output: `TOOL_CALL {"name":"${name}","parameters":{"filePath":"a.js","command":"ls"}}` })
            .mockResolvedValueOnce({ output: 'Done.' });
        try {
            const run = agentEngine.executeTask('change it', `task-refresh-${name}`, undefined, { projectId: PROJECT });
            await waitFor(() => agentEngine.pendingApprovals.has(`task-refresh-${name}`));
            agentEngine.signalApproval(`task-refresh-${name}`, true);
            await run;
            expect([...refresh.mock.calls.at(-1)[0]]).toEqual([PROJECT]);
        } finally {
            refresh.mockRestore();
        }
    });

    test('the approval preview is exactly what the patch writes, dollar signs included', async () => {
        const newText = 's.replace(/x/, "$& and $$ cost")';
        toolBox.getFileContent.mockResolvedValueOnce('const a = OLD;');
        localModel.ask
            .mockResolvedValueOnce({ output: `TOOL_CALL ${JSON.stringify({ name: 'applyPatch', parameters: { filePath: 'a.js', oldText: 'OLD', newText } })}` })
            .mockResolvedValueOnce({ output: 'Ok.' });
        const run = agentEngine.executeTask('patch it', 'task-dollar');
        await waitFor(() => agentEngine.pendingApprovals.has('task-dollar'));
        expect(agentEngine.tasks.get('task-dollar').pendingApproval.params.newContent).toBe(`const a = ${newText};`);
        agentEngine.signalApproval('task-dollar', false);
        await run;
    });

    test('an identical call that failed is not made again', async () => {
        const call = 'TOOL_CALL {"name":"readFile","parameters":{"filePath":"/ws/gone.js"}}';
        toolBox.callTool.mockClear();
        toolBox.callTool.mockRejectedValueOnce(new Error('File not found: gone.js'));
        localModel.ask.mockResolvedValueOnce({ output: call }).mockResolvedValueOnce({ output: call }).mockResolvedValueOnce({ output: 'It is gone.' });
        expect(await agentEngine.executeTask('read it', 'task-repeat')).toBe('It is gone.');
        expect(toolBox.callTool).toHaveBeenCalledTimes(1);
        expect(localModel.ask.mock.calls.at(-1)[0]).toContain('You already made this exact readFile call and it did not work: File not found: gone.js');
    });

    test('a rejected change is not put to the user a second time', async () => {
        const call = 'TOOL_CALL {"name":"executeCommand","parameters":{"command":"rm x"}}';
        localModel.ask.mockResolvedValueOnce({ output: call }).mockResolvedValueOnce({ output: call }).mockResolvedValueOnce({ output: 'Not done.' });
        const asked = [];
        const run = agentEngine.executeTask('tidy', 'task-nag', (event) => { if (event.type === 'awaiting_approval') asked.push(event); });
        await waitFor(() => agentEngine.pendingApprovals.has('task-nag'));
        agentEngine.signalApproval('task-nag', false);
        expect(await run).toBe('Not done.');
        expect(asked).toHaveLength(1);
    });
});

describe('a task record is right however the task ends', () => {
    const build = require('../../backend/infrastructure/GraphifyService');
    const call = (name, parameters) => ({ output: `TOOL_CALL ${JSON.stringify({ name, parameters })}` });
    let refresh;
    beforeEach(() => {
        agentEngine.tasks.clear(); agentEngine.cancelledTasks.clear(); agentEngine.pendingApprovals.clear();
        localModel.ask.mockReset(); toolBox.callTool.mockReset();
        refresh = jest.spyOn(agentEngine, 'refreshTouchedWorkspaces').mockImplementation(() => {});
    });
    afterEach(() => refresh.mockRestore());

    test('a model that throws leaves the task as an error, not running for ever', async () => {
        expect(build).toBeTruthy();
        localModel.ask.mockRejectedValue(new Error('ollama gone'));
        await expect(agentEngine.executeTask('explain', 'e1', null, {})).rejects.toThrow('ollama gone');
        expect(agentEngine.tasks.get('e1')).toMatchObject({ status: 'error', error: 'ollama gone' });
    });

    test('a write approved before a cancel still refreshes the workspace', async () => {
        toolBox.callTool.mockImplementation(async () => { agentEngine.cancelTask('c1'); return { message: 'ok' }; });
        localModel.ask.mockResolvedValue(call('writeFile', { filePath: 'a.js', content: 'x' }));
        const run = agentEngine.executeTask('write it', 'c1', (e) => { if (e.type === 'awaiting_approval') setTimeout(() => agentEngine.signalApproval('c1', true)); }, { projectId: PROJECT });
        expect(await run).toBeNull();
        expect([...refresh.mock.calls.at(-1)[0]]).toEqual([PROJECT]);
        expect(agentEngine.tasks.get('c1').status).toBe('cancelled');
    });

    test('a failed read is not made again inside a batch', async () => {
        const bad = `TOOL_CALL {"name":"readFile","parameters":{"filePath":"/x/gone.js"}}`;
        const batch = { output: `${bad}\nTOOL_CALL {"name":"readFile","parameters":{"filePath":"/x/ok.js"}}` };
        toolBox.callTool.mockImplementation(async (_n, { filePath }) => { if (filePath.includes('gone')) throw new Error('File not found'); return { content: 'x' }; });
        localModel.ask.mockResolvedValueOnce(batch).mockResolvedValueOnce(batch).mockResolvedValueOnce({ output: 'The file is gone, so nothing to explain.' });
        await agentEngine.executeTask('explain', 'b1', null, {});
        expect(toolBox.callTool.mock.calls.filter(([, p]) => p.filePath.includes('gone'))).toHaveLength(1);
    });

    test('a step that failed does not make a running task look finished', async () => {
        let during;
        toolBox.callTool.mockRejectedValue(new Error('nope'));
        localModel.ask.mockResolvedValueOnce(call('readFile', { filePath: '/x/a.js' }))
            .mockImplementationOnce(async () => { during = agentEngine.tasks.get('s1').status; return { output: 'It could not be read, sorry.' }; });
        await agentEngine.executeTask('explain', 's1', null, {});
        expect(during).toBe('running');
    });

    test('cancelling a finished task leaves its record alone', () => {
        agentEngine.recordTask('f1', { status: 'completed' });
        agentEngine.cancelTask('f1');
        expect(agentEngine.tasks.get('f1').status).toBe('completed');
    });

    test('over 50 tasks, the oldest finished one goes and a waiting one stays', () => {
        agentEngine.recordTask('waiting', { status: 'awaiting_approval' });
        for (let i = 0; i < 60; i++) agentEngine.recordTask(`done-${i}`, { status: 'completed' });
        expect(agentEngine.tasks.size).toBe(50);
        expect(agentEngine.tasks.has('waiting')).toBe(true);
    });
});

test.each([
    ['one closing brace short', 'TOOL_CALL {"name":"readFile","parameters":{"filePath":"a"}'],
    ['in a json fence', '<tool_call>```json\n{"name":"readFile","parameters":{"filePath":"a"}}\n```</tool_call>'],
    ['a fence after TOOL_CALL', 'TOOL_CALL ```json\n{"name":"readFile","parameters":{"filePath":"a"}}\n```']
])('a tool call %s is repaired', (_name, text) => {
    expect(agentEngine.constructor.extractToolCalls?.(text) ?? agentEngine.extractToolCalls(text))
        .toMatchObject({ malformed: [], calls: [{ call: { name: 'readFile', parameters: { filePath: 'a' } } }] });
});
