/** The one model client: the user's Ollama, no retrieval, honest about cut-offs. */
jest.mock('../../backend/infrastructure/ContextEngine', () => ({
    executeJson: jest.fn(async () => ({ llm: { provider: 'ollama', model: 'qwen3.5:9b' } }))
}));
const localModel = require('../../backend/infrastructure/LocalModel');

function ollama(lines, { fail } = {}) {
    const calls = [];
    const fetchImpl = async (url, init) => {
        calls.push({ url, body: JSON.parse(init.body) });
        return {
            ok: true,
            body: (async function* body() {
                for (const line of lines) yield new TextEncoder().encode(line);
                if (fail) throw new Error(fail);
            })()
        };
    };
    return { fetchImpl, calls };
}
const piece = (content) => `${JSON.stringify({ message: { content } })}\n`;

describe('LocalModel.ask', () => {
    test('sends the prompt as is, and names the window it wants', async () => {
        const { fetchImpl, calls } = ollama([piece('Hel'), piece('lo'), '{"done":true,"done_reason":"stop"}\n']);
        expect(await localModel.ask('question', { fetchImpl })).toEqual({ output: 'Hello' });
        expect(calls[0].url).toMatch(/\/api\/chat$/);
        expect(calls[0].body.messages).toEqual([{ role: 'user', content: 'question' }]);
        expect(calls[0].body.options.num_ctx).toBeGreaterThanOrEqual(4096);
    });

    test.each([
        ['the context limit', [piece('Half'), '{"done":true,"done_reason":"length"}\n'], {}, /context limit/],
        ['a stream that just ends', [piece('Half')], {}, /stopped before finishing/],
        ['a lost connection', [piece('Half')], { fail: 'socket hang up' }, /socket hang up/]
    ])('keeps what was written on %s, marked partial', async (_name, lines, options, reason) => {
        const reply = await localModel.ask('q', { fetchImpl: ollama(lines, options).fetchImpl });
        expect(reply).toMatchObject({ output: 'Half', partial: true, error: expect.stringMatching(reason) });
    });

    test('throws when nothing was written', async () => {
        await expect(localModel.ask('q', { fetchImpl: ollama([], { fail: 'refused' }).fetchImpl })).rejects.toThrow('refused');
    });

    test('says how long it waited when it times out', async () => {
        const fetchImpl = (_url, { signal }) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
        });
        await expect(localModel.ask('q', { fetchImpl, timeoutMs: 20 })).rejects.toThrow('did not finish within 20ms');
    });
});
