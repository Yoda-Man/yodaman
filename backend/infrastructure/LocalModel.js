/**
 * The one way YodaMan talks to a language model: the user's own Ollama.
 *
 * It never retrieves. Callers search through SearchPipeline first and put what
 * they found in the prompt, so the model reasons over results that Context
 * Expert retrieved, Graphify ranked and OpenSpec tagged. `ctx ask` retrieves by
 * embedding the whole prompt: for an agent step that is mostly tool
 * instructions, so two unrelated questions got the same three files back.
 *
 * The model is the one Context Expert is configured with, so there is no second
 * model setting to keep in step.
 */
const contextEngine = require('./ContextEngine');
const { ollamaUrl, servedContextTokens } = require('./OllamaConfig');

let modelPromise = null;
/** The model Context Expert answers with, read once from `ctx status`. */
function localModel() {
    modelPromise ??= contextEngine.executeJson(['status']).then((status) => {
        if (status?.llm?.provider !== 'ollama' || !status.llm.model) {
            throw new Error(`Context Expert is not set up with a local Ollama model (found ${status?.llm?.provider || 'none'}).`);
        }
        return status.llm.model;
    });
    // A failed lookup is retried next time rather than remembered.
    modelPromise.catch(() => { modelPromise = null; });
    return modelPromise;
}

/**
 * Stream one reply as text pieces. Returns how it ended: `{ finished, reason }`,
 * where finished is false when the model was cut off (length limit, lost stream).
 */
async function* chat({ messages, signal, fetchImpl = fetch }) {
    const model = await localModel();
    const response = await fetchImpl(`${ollamaUrl()}/api/chat`, {
        method: 'POST',
        signal,
        body: JSON.stringify({
            model,
            stream: true,
            // Thinking models (qwen3) otherwise reason at length before the first word.
            think: false,
            // The window is asked for, not assumed: Ollama's own default can be 4,096,
            // and what does not fit is dropped from the front without a word.
            options: { temperature: 0.2, num_ctx: servedContextTokens() },
            messages
        })
    });
    if (!response.ok) throw new Error(`Local model ${model} answered ${response.status}: ${(await response.text()).slice(0, 200)}`);

    // Ollama streams one JSON object per line; a network chunk can end mid-line.
    const decoder = new TextDecoder();
    let buffer = '';
    let ended = null;
    for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, end).trim();
            buffer = buffer.slice(end + 1);
            if (!line) continue;
            const message = JSON.parse(line);
            if (message.error) throw new Error(message.error);
            if (message.message?.content) yield message.message.content;
            if (message.done) ended = message.done_reason || 'stop';
        }
    }
    if (ended === 'length') return { finished: false, reason: 'the model reached its context limit' };
    return ended ? { finished: true } : { finished: false, reason: 'the model stopped before finishing' };
}

/**
 * One question, one whole answer. A reply that broke off is returned with
 * `partial: true` and the reason, so the caller can say so; only a failure with
 * nothing written throws.
 *
 * @returns {Promise<{output: string, partial?: boolean, error?: string}>}
 */
async function ask(prompt, { timeoutMs, fetchImpl } = {}) {
    const signal = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
    let output = '';
    try {
        const reply = chat({ messages: [{ role: 'user', content: String(prompt) }], signal, fetchImpl });
        let step = await reply.next();
        while (!step.done) {
            output += step.value;
            step = await reply.next();
        }
        return step.value.finished ? { output } : { output, partial: true, error: step.value.reason };
    } catch (err) {
        const reason = signal?.aborted ? `the model did not finish within ${timeoutMs}ms` : err.message;
        if (output.trim()) return { output, partial: true, error: reason };
        throw signal?.aborted ? new Error(reason, { cause: err }) : err;
    }
}

module.exports = { ask, chat, localModel };
