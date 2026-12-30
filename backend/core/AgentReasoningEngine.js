const fs = require('fs');
const path = require('path');
const localModel = require('../infrastructure/LocalModel');
const { hasSubstantiveAnswer } = require('../infrastructure/CliOutput');
const impactAnalyzer = require('../infrastructure/ImpactAnalyzer');
const specDrift = require('../stardust/SpecDrift');
const { citesFile } = specDrift;
const toolBox = require('../infrastructure/ToolBox');
const { pluginCapability } = require('../../shared/pluginInvocation');
const taskStore = require('../infrastructure/TaskStore');
const graphifyService = require('../infrastructure/GraphifyService');
const logger = require('../infrastructure/Logger');
const defaultCodingSkill = require('./DefaultCodingSkill');
const queueService = require('./QueueService');
const ConversationBuffer = require('./ConversationBuffer');
const { promptBudgetFor } = require('./promptBudget');
const { servedContextTokens } = require('../infrastructure/OllamaConfig');

// The parameters a directly routed plugin call can fill: the workspace, under each name plugins use.
const DIRECT_PLUGIN_PARAMS = ['workspacePath', 'projectPath', 'projectRoot'];
const { requiresApproval } = require('../../shared/toolCapabilities');
const stardustBrief = require('./StardustBrief');
const dependencyChecker = require('../infrastructure/DependencyChecker');
const { patchedText } = require('../../shared/patchedText');
const { hitPath, hitLine, hitPreview, hitText, chipPath } = require('../../shared/searchHits');

// Tools whose success invalidates the retrieval index and the knowledge graph.
const FILE_TOOLS = new Set(['readFile', 'writeFile', 'applyPatch']);
// Built-ins that take `project`. A test checks this against ToolBox.TOOL_SCHEMA.
const PROJECT_TOOLS = new Set([
    'searchCode', 'impactOf', 'graphifyQuery', 'graphifyExplain', 'graphifyPath', 'graphifyAffected',
    'specDrift', 'specPropose', 'specDraft', 'specValidate', 'specArchive', 'specInit'
]);

const REJECTED = 'User rejected this change.';

/**
 * Most tool calls a model may act on in a single turn.
 *
 * A bound, not a target. A model that has lost the thread can emit dozens of
 * calls, and fanning all of them out at once turns one confused turn into a
 * burst of filesystem work. Five covers every legitimate "read these files
 * together" case seen in practice.
 */
const MAX_PARALLEL_TOOL_CALLS = 5;

/**
 * The JSON object starting at `start`, to its matching brace, so a call spread
 * over several lines or followed by prose still parses. Unbalanced (the model
 * was cut off, or dropped a brace) gives the rest of the line for repairJSON.
 */
function jsonObjectAt(text, start) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (inString) {
            if (c === '\\') i++;
            else if (c === '"') inString = false;
        } else if (c === '"') inString = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) return text.slice(start, i + 1);
    }
    return text.slice(start).split('\n')[0];
}

/**
 * Every tool call in a model response, in the order it wrote them.
 *
 * THE BUG THIS REPLACES:
 *
 *     const toolCallMatch = response.match(/<tool_call>([\s\S]*?)<\/tool_call>/)
 *
 * `String.match` without the `g` flag returns the FIRST match only. Everything
 * after it was discarded with no error and no log line. A model emitting three
 * reads had two thrown away silently.
 *
 * The cost was mostly not lost work — it was wasted iterations. The model saw
 * one result, re-emitted the rest, and three calls consumed three turns instead
 * of one. Against `maxIterations = 10` that burns the budget roughly three
 * times faster than the work requires, and the user sees "I reached the maximum
 * number of steps without finishing" on a task that needed a dozen file reads.
 * The logs showed nothing but ordinary `agent_iteration` events.
 *
 * Returns `{ calls, malformed }`. Malformed blocks are RETURNED, never dropped:
 * silence is the defect being fixed here, and a bad block the model is told
 * about is something it can correct on the next turn.
 *
 * @param {string} response
 * @param {number} limit
 * @returns {{calls: object[], malformed: string[], total: number}}
 */
function extractToolCalls(response, limit = MAX_PARALLEL_TOOL_CALLS) {
    if (typeof response !== 'string' || !response) {
        return { calls: [], malformed: [], total: 0 };
    }

    // Both delimiters, global this time. TOOL_CALL is the wire format; the
    // angle-bracket form is still parsed because a model may emit it from
    // habit.
    const raw = [
        ...[...response.matchAll(/TOOL_CALL\s*(?:```\w*\s*)?(?=\{)/g)].map((m) => ({
            index: m.index,
            1: jsonObjectAt(response, m.index + m[0].length)
        })),
        ...response.matchAll(/<tool_call>([\s\S]*?)<\/tool_call>/g)
    ];

    // A model that emits both forms in one response would otherwise have its
    // calls ordered by delimiter rather than by what it actually wrote.
    raw.sort((a, b) => a.index - b.index);

    const calls = [];
    const malformed = [];

    for (const match of raw) {
        const text = String(match[1]).trim();
        if (!text) continue;

        let parsed = null;
        let reason = null;

        try {
            parsed = JSON.parse(text);
        } catch (err) {
            // Keep the message: the caller reports it to the model and to the
            // task record, and "Unexpected end of JSON input" is far more
            // actionable than "a call failed". Small models truncate mid-object
            // often enough that this is the common path, not the rare one.
            reason = err.message;
            const repaired = repairJSON(text);
            if (repaired) {
                try {
                    parsed = JSON.parse(repaired);
                    reason = null;
                } catch (_repairErr) {
                    // Repair produced something still unparseable. The ORIGINAL
                    // error is the useful one — it describes what the model
                    // actually wrote — so keep it and discard this second one.
                    reason = err.message;
                }
            }
        }

        if (parsed && typeof parsed.name === 'string') {
            calls.push({ call: parsed, raw: text });
        } else {
            malformed.push({
                raw: text.slice(0, 200),
                reason: reason || 'tool call had no "name"'
            });
        }
    }

    return { calls: calls.slice(0, limit), malformed, total: calls.length };
}

/**
 * AgentReasoningEngine (Core Layer)
 * 
 * Orchestrates the autonomous "thought" loop of the AI.
 * It manages context, parses tool calls, and interacts with the infrastructure layer
 * to execute actions and gather information.
 */
// Budgets for a small model, whose context the full prompt plus ctx's retrieved
// chunks will not fit. Both are deliberately conservative: an answer that fits
// beats a richer prompt that gets truncated from the front.
/**
 * A request that is only a search, phrased the way people type into a search
 * box: "find where user login is handled", "search for the main entry point",
 * "where is the config loaded".
 *
 * WHY THIS ROUTES DIRECTLY:
 *
 * Typed into Chat, a one-line search went through the full reasoning loop. On a
 * large workspace each step is a `ctx ask` of two to three minutes, the model
 * spends a step deciding to search, another reading, another searching again,
 * and the task ended ten steps later on "I reached the maximum number of steps
 * without finishing" with everything it had found thrown away. Measured on an
 * 8,255-file workspace: three steps took ten minutes and had not answered yet.
 * A search does not need a model to decide that it is a search.
 *
 * Deliberately narrow, like resolveDirectPluginCall: one line, short, starting
 * with a search verb, and containing nothing that asks for reasoning or a change.
 * Anything else takes the full loop. Getting this wrong in the safe direction
 * costs a slower answer; getting it wrong the other way would return search hits
 * to someone who asked for an explanation, so the exclusion list is broad.
 */
const SEARCH_INTENT = /^(?:please\s+)?(?:search(?:\s+for)?|find|locate|look\s+for|grep\s+for|where\s+(?:is|are|'s|does|do)|show\s+me\s+where)\s+(.+?)[\s?.!]*$/i;
const NOT_JUST_A_SEARCH = /\b(?:why|how|explain|describe|summari[sz]e|review|compare|fix|change|refactor|rewrite|write|create|add|remove|delete|rename|implement|update|edit|modify|run|install|build|deploy|test|debug|and\s+(?:then|also))\b/i;
const MAX_DIRECT_SEARCH_CHARS = 160;
const DIRECT_SEARCH_TOP = 8;

/**
 * "Draft baseline specs" — the Stardust button's task. Exact, so ordinary prose
 * about specs still reaches the model.
 */
const DRAFT_SPECS_TASK = /^draft\s+baseline\s+specs?(?:\s+for\s+this\s+(?:workspace|project))?\.?$/i;

function resolveDirectSpecDraft(task) {
    return DRAFT_SPECS_TASK.test(String(task || '').trim());
}

function resolveDirectSearch(task) {
    const text = String(task || '').trim();
    if (!text || text.length > MAX_DIRECT_SEARCH_CHARS || /\n/.test(text)) return null;
    const match = SEARCH_INTENT.exec(text);
    if (!match) return null;
    if (NOT_JUST_A_SEARCH.test(text)) return null;
    // "where the login is handled" searches better without its leading glue.
    const query = match[1].replace(/^(?:where|the\s+code\s+(?:that|for))\s+/i, '').trim();
    return query.length >= 2 ? { query } : null;
}

/**
 * One sentence on which pillars shaped these results, built from what the
 * pipeline reports rather than assumed. Claiming a pillar that did not apply
 * would make a degraded search look like a full one.
 */
function describePillars({ contextExpert = true, graphify = false, openspec = false } = {}) {
    const found = contextExpert
        ? 'Found by Context Expert'
        : 'Found by a plain text scan (Context Expert has not indexed this workspace; run Sync Repository)';
    const ranked = graphify
        ? 'ranked with the Graphify knowledge graph'
        : 'not ranked by Graphify (no graph for this workspace yet, or none of these files are in it; build it in Graph Studio)';
    const tagged = openspec
        ? 'tagged with the OpenSpec specs that cover them'
        : 'not tagged by OpenSpec (no specs in this workspace)';
    return `${found}, ${ranked}, ${tagged}.`;
}

function formatSearchAnswer(query, hits, workspaceName, pillars = {}) {
    // The pipeline has already deduplicated, filtered and ranked these.
    const unique = (Array.isArray(hits) ? hits : []).filter(hitPath).slice(0, DIRECT_SEARCH_TOP);
    if (!unique.length) {
        return `No matches for **${query}** in ${workspaceName}. Try different keywords, or ask a question in Chat and the agent will investigate.`;
    }
    const lines = unique.map((hit, i) => {
        const line = hitLine(hit);
        const ref = `${chipPath(hitPath(hit))}${line ? `:${line}` : ''}`;
        const preview = hitPreview(hit);
        const specs = hit?.specFlag?.covered && hit.specFlag.specs?.length ? ` (spec: ${hit.specFlag.specs.join(', ')})` : '';
        return `${i + 1}. \`${ref}\`${specs}${preview ? `\n   ${preview}` : ''}`;
    });
    return [
        `Top ${unique.length} match${unique.length === 1 ? '' : 'es'} for **${query}** in ${workspaceName}:`,
        '',
        ...lines,
        '',
        `_${describePillars(pillars)}_`,
        '',
        'Click a file to open it in your editor. For an explanation, ask a follow-up such as "explain how the first one works".'
    ].join('\n');
}

/**
 * Files the agent has actually looked at, so running out of steps can report
 * them instead of discarding them. Only paths and lines, never content: this
 * exists to point the user somewhere, not to rebuild the transcript.
 */
function collectEvidence(evidence, toolName, params, result) {
    if (!evidence || result?.error) return;
    if (toolName === 'readFile' && params?.filePath) {
        evidence.set(String(params.filePath), { path: String(params.filePath), line: null, via: 'read' });
        return;
    }
    if (toolName === 'searchCode') {
        const hits = Array.isArray(result) ? result : (Array.isArray(result?.results) ? result.results : []);
        for (const hit of hits.filter(hitPath).slice(0, 5)) {
            const key = hitPath(hit);
            if (!evidence.has(key)) evidence.set(key, { path: key, line: hitLine(hit), via: 'search' });
        }
    }
}

const MAX_STEPS_FALLBACK = 'I reached the maximum number of steps without finishing. Please try breaking the task into smaller parts.';

// Below this window a small model gets the short prompt.
const FULL_PROMPT_TOKENS = 16384;
// The passages found for the task may take this much of the prompt.
const RETRIEVED_SHARE = 0.25;

/**
 * What the file will contain if this edit is approved.
 *
 * The reviewer is asked to consent to a result, not to a parameter list.
 * applyPatch supplies oldText/newText rather than whole content, so without
 * this the diff panel had nothing to show for the tool that does most editing.
 * Mirrors ToolBox.applyPatch exactly — single unique occurrence, replaced once —
 * so the preview is what will actually be written, not an approximation.
 *
 * Returns null when the result cannot be predicted; the caller then falls back
 * to showing the raw arguments rather than inventing a diff.
 */
function proposedContent(toolCall, oldContent) {
    const params = toolCall.parameters || {};

    switch (toolCall.name) {
    case 'writeFile':
        return params.content;

    case 'applyPatch': {
        const { oldText, newText } = params;
        if (typeof oldContent !== 'string' || typeof oldText !== 'string' || typeof newText !== 'string') {
            return null;
        }
        // A patch that does not match uniquely fails in ToolBox anyway, so
        // showing a speculative diff for it would be a lie.
        if (oldContent.split(oldText).length - 1 !== 1) return null;
        return patchedText(oldContent, oldText, newText);
    }

    default:
        // Not a file edit, so there is no "after" to show. The caller falls
        // back to displaying the arguments.
        return null;
    }
}

const MAX_TASKS_IN_MEMORY = 50;
const FINISHED_STATUSES = new Set(['completed', 'error', 'cancelled']);


class AgentReasoningEngine {
    constructor() {
        /** @type {Map<string, Function>} Pending approval resolvers. */
        this.pendingApprovals = new Map();
        /** @type {Map<string, object>} Recent task state for external clients. */
        // A restart ends every loop and drops every approval resolver, so a task
        // stored mid-flight can neither resume nor be approved: close it.
        this.tasks = new Map(taskStore.list().slice(0, MAX_TASKS_IN_MEMORY).map((task) => [task.taskId, FINISHED_STATUSES.has(task.status) && !task.pendingApproval
            ? task
            : { ...task, status: 'cancelled', pendingApproval: null, error: task.error || 'Interrupted by a runtime restart.' }]));
        /** @type {Set<string>} Task IDs that should stop at the next safe point. */
        this.cancelledTasks = new Set();
        /** @type {number} Maximum number of tool iterations to prevent infinite loops. */
        this.maxIterations = 10;
    }

    /**
     * Dynamically builds the system prompt with current tools and plugins.
     */
    getSystemPrompt() {
        return `
You are Yoda-Agent, a powerful coding assistant integrated into the YodaMan platform.
You have access to the following tools to help the user with their coding tasks:

${toolBox.getToolDefinitions()}

${defaultCodingSkill}

### Process:
- Read the Stardust Brief below the system prompt first — it contains the workspace's structural state,
  OpenSpec intent, and per-file risk analysis. Do not re-derive what it already tells you.
- Use tools to gather information or make changes. To call one, write a line of
  literal text in exactly this form — do not use native function calling:
TOOL_CALL {"name": "readFile", "parameters": { "filePath": "path/to/file.js" }}

  Use a real tool name from the list above. The line here is a worked example,
  not a template to copy the words out of.
- If the user names a tool to run ("Run CodeTrooper"), call it immediately as
  your entire reply, using the active workspace path given below.
- After a tool call the system provides the result. Continue until the task is done, then give a final summary.
- If a tool the user asked for by name fails, tell them why and stop. Do not go looking for a substitute.
- Answer as soon as you have enough. Every extra step makes the user wait.
- Be concise and precise.

### The three tools that power every answer:
- Context Expert (semantic search + LLM reasoning): use searchCode(query, project) to find files by meaning.
- Graphify (knowledge graph): use impactOf(file, project) before editing to see blast radius and tests.
  The brief already covers focus files — call impactOf only for files it does not name.
- OpenSpec (architecture intent): use specDrift before building to avoid re-implementing documented work.
  Use specPropose → specValidate → specArchive for multi-file features.

### Before you edit:
- Call impactOf(file, project) on any file you intend to change that the brief does not already cover.
  It returns dependents, covering tests and the specs describing that file from an in-process graph read.
- If impactOf reports dependents and no covering tests, say so and add or extend a test before changing behaviour.
- Prefer applyPatch over writeFile for edits to existing files: a targeted replacement, not a whole-file rewrite.
- When you cite structure from the graph or the brief, say how many files a proposed change would reach.

### Context discipline:
Earlier steps of a long task may appear collapsed under "Earlier steps in this task".
That is a real record of work already done — do not repeat those tool calls. If you need a
detail that was collapsed, call the tool again for that detail rather than re-running the
whole sequence.
`;
    }

    /**
     * Shorter prompt for models below 14B params.
     * Drops verbose sections, uses terse one-line-per-tool summary.
     */
    getCompactSystemPrompt() {
        return `
You are Yoda-Agent. Tools:

${toolBox.getBriefToolDefinitions()}

Rules:
- Read the Stardust Brief first — it has graph structure, specs, and per-file risks.
- Call (literal text, never native function calling), using a real tool name:
  TOOL_CALL {"name":"readFile","parameters":{"filePath":"path/to/file.js"}}
- If the user names a tool to run ("Run CodeTrooper"), call it immediately as
  your entire reply, using the active workspace path given below.
- Before editing: impactOf(file). No tests covering → say so.
- Multi-file features: specPropose → specValidate → specArchive.
- Check specDrift first to avoid re-implementing documented work.
- If a tool the user named fails, tell them why and stop. Do not look for a substitute.
- Answer as soon as you have enough.
- Be concise.
- You may emit SEVERAL read-only calls in one turn (readFile, listFiles, searchCode, graphify*, specDrift, specValidate) and they run together. Prefer this to asking for files one at a time.
- Emit only ONE call per turn when it changes anything (writeFile, applyPatch, specPropose, specArchive, executeCommand): each needs separate approval.
`;
    }

    /**
     * Signals that an action has been approved or rejected.
     */
    signalApproval(taskId, decision) {
        // Only a real `true` approves: a JSON body of "false" or 1 must not write.
        const approved = decision === true;
        const resolver = this.pendingApprovals.get(taskId);
        if (resolver) {
            if (this.tasks.has(taskId)) this.recordTask(taskId, { status: approved ? 'running' : 'rejected', pendingApproval: null });
            resolver(approved);
            this.pendingApprovals.delete(taskId);
        }
    }

    /**
     * Requests cancellation for an active task.
     */
    cancelTask(taskId) {
        const task = this.tasks.get(taskId);
        // A finished task has nothing left to stop, and its record must stay as it ended.
        if (FINISHED_STATUSES.has(task?.status)) return;
        this.cancelledTasks.add(taskId);
        if (task) this.recordTask(taskId, { status: 'cancelling' });
        const resolver = this.pendingApprovals.get(taskId);
        if (resolver) {
            resolver(false);
            this.pendingApprovals.delete(taskId);
        }
    }

    isCancelled(taskId) {
        return this.cancelledTasks.has(taskId);
    }

    /** Close a cancelled task: tell the client, record it, and return no answer. */
    endCancelled(taskId, onStep) {
        const event = { type: 'task_cancelled', taskId, message: 'Task cancelled.' };
        this.recordTaskEvent(taskId, event);
        if (onStep) onStep(event);
        this.recordTask(taskId, { status: 'cancelled', pendingApproval: null });
        this.cancelledTasks.delete(taskId);
        return null;
    }

    getTasks() {
        return Array.from(this.tasks.values()).sort((a, b) => {
            const left = a.updatedAt || a.createdAt || '';
            const right = b.updatedAt || b.createdAt || '';
            return right.localeCompare(left);
        });
    }

    getPendingApprovals() {
        return this.getTasks()
            .filter((task) => task.pendingApproval)
            .map((task) => ({
                taskId: task.taskId,
                task: task.task,
                projectId: task.projectId,
                createdAt: task.createdAt,
                updatedAt: task.updatedAt,
                approval: task.pendingApproval
            }));
    }

    getTaskEvents(taskId) {
        return (this.tasks.get(taskId) || {}).events || [];
    }

    recordTask(taskId, patch) {
        const current = this.tasks.get(taskId) || {};
        const nextTask = {
            ...current,
            ...patch,
            taskId,
            updatedAt: new Date().toISOString()
        };
        this.tasks.set(taskId, nextTask);

        if (this.tasks.size > MAX_TASKS_IN_MEMORY) {
            // Never one that is still running or waiting for a decision.
            const oldest = this.getTasks().findLast((task) => task.taskId !== taskId && FINISHED_STATUSES.has(task.status));
            if (oldest) this.tasks.delete(oldest.taskId);
        }

        taskStore.upsert(taskId, nextTask);
    }

    recordTaskEvent(taskId, event) {
        const current = this.tasks.get(taskId) || { taskId, events: [] };
        const events = [...(current.events || []), {
            timestamp: new Date().toISOString(),
            ...event
        }].slice(-200);
        this.recordTask(taskId, { events });
    }

    /**
     * The plugin a task names outright, or null when there is any doubt.
     *
     * Matches "run <name>", tolerating the separator drift between a plugin's
     * registered name and how a person writes it (Droid-Sweep vs "Droid Sweep"),
     * and a trailing qualifier such as "on this workspace". Everything else —
     * two candidates, a plugin that can modify anything, an unloaded name —
     * returns null and takes the normal reasoning path.
     */
    resolveDirectPluginCall(task) {
        const named = this.pluginNamedIn(task);
        if (!named) return null;

        // Reuse the capability map the chat dropdown labels plugins with, rather
        // than keeping a second list here. A hand-written check for 'write' and
        // 'command' let holocron-vr through: it declares agent:invoke,
        // task:create and audit:write, none of which match those bare strings,
        // and a plugin that can start agent tasks is exactly what should take
        // the path with the approval gate on it.
        if (pluginCapability(named.plugin)) return null;

        // Only the workspace path is filled in here. A plugin that also requires
        // something else (Lightsaber's and Graphify's `action`) failed with
        // "Unknown action: undefined"; the agent loop picks that value instead.
        const missing = Object.entries(named.plugin.parameters || {})
            .some(([key, spec]) => spec?.required && !DIRECT_PLUGIN_PARAMS.includes(key));
        return missing ? null : named;
    }

    /**
     * The call to make, spelled out beside the task when it names a plugin. In a
     * list of twenty tools a 9B model sometimes missed it and made up a command.
     */
    namedPluginHint(task) {
        const named = this.pluginNamedIn(task);
        if (!named) return '';
        const signature = Object.entries(named.plugin.parameters || {}).filter(([, spec]) => spec?.required)
            .map(([key, spec]) => `${key}: ${spec.enum ? spec.enum.join(' | ') : spec.type || 'string'}`).join(', ');
        return `\n(${named.name} is one of your tools. Call it with TOOL_CALL, required parameters: ${signature || 'none'}.)`;
    }

    /** The one loaded plugin a "Run <plugin> …" task names, or null. */
    pluginNamedIn(task) {
        const text = String(task || '').trim();
        const match = /^run\s+(.+?)(?:\s+(?:on|for|against|in)\s+.*)?$/i.exec(text);
        if (!match) return null;

        const wanted = match[1].trim().toLowerCase().replace(/[\s_-]+/g, '');
        if (!wanted) return null;

        // toolBox.plugins is absent in test doubles and before plugins load.
        if (!toolBox.plugins || typeof toolBox.plugins.entries !== 'function') return null;

        const candidates = [...toolBox.plugins.entries()].filter(([name]) =>
            name.toLowerCase().replace(/[\s_-]+/g, '') === wanted);
        if (candidates.length !== 1) return null;

        const [name, plugin] = candidates[0];
        return { name, plugin };
    }

    /** Run a plain search without a model round-trip, emitting the usual events. */
    async runSearchDirectly({ query }, { taskId, onStep, metadata }) {
        const params = { query, project: metadata.projectId, top: 20 };
        logger.info('agent_search_routed_directly', { taskId, query });

        const emit = (event) => {
            this.recordTaskEvent(taskId, event);
            if (onStep) onStep(event);
        };

        // The same pipeline as the Search view: Context Expert retrieves,
        // Graphify reranks by structure, OpenSpec marks spec coverage. Calling
        // searchCode here instead would be Context Expert alone, and the same
        // query would rank differently in Chat than in Search.
        emit({ type: 'tool_start', taskId, tool: 'search', params, routed: 'direct' });
        try {
            // Required lazily: SearchPipeline -> ToolBox is already loaded here,
            // and keeping it lazy keeps the engine's import graph acyclic.
            const { search } = require('./SearchPipeline');
            const { results: hits, pillars } = await search({ query, project: metadata.projectId, top: params.top });
            if (this.isCancelled(taskId)) return this.endCancelled(taskId, onStep);
            logger.info('agent_search_completed', { taskId, hits: hits.length, pillars });
            emit({ type: 'tool_end', taskId, tool: 'search', result: hits.slice(0, DIRECT_SEARCH_TOP) });
            const workspaceName = String(metadata.projectId).split(/[\\/]/).filter(Boolean).pop() || 'this workspace';
            const answer = formatSearchAnswer(query, hits, workspaceName, pillars);
            this.recordTask(taskId, { status: 'completed', finalAnswer: answer });
            // Recorded, not emitted: RestController sends final_answer from the
            // returned value (see runPluginDirectly).
            this.recordTaskEvent(taskId, { type: 'final_answer', taskId, answer });
            return answer;
        } catch (err) {
            logger.error('agent_search_direct_failed', err, { taskId });
            this.recordTask(taskId, { status: 'error', error: err.message });
            emit({ type: 'error', taskId, message: err.message });
            return null;
        }
    }

    /**
     * The loop ran out of steps. Answer from what was gathered rather than
     * throwing it away.
     *
     * This used to return a fixed "try breaking the task into smaller parts",
     * discarding every file the agent had read and every search it had run.
     * After ten steps of real work the user got nothing they could act on. Now:
     * one last model turn with tools forbidden, and if that fails, a plain list
     * of the files that were examined, which is always worth more than a shrug.
     */
    async answerFromEvidence({ conversation, evidence, metadata, taskId }) {
        conversation.addNote(
            `You have used all ${this.maxIterations} steps. Do NOT call any tool. `
            + 'Answer the original task now using only the tool results above, naming the files and lines that matter. '
            + 'If they are not enough to answer fully, say what is still missing.'
        );
        try {
            const raw = await localModel.ask(conversation.render());
            const response = String(raw?.output || '').trim();
            const stillCallingTools = extractToolCalls(response).total > 0;
            if (!raw?.partial && hasSubstantiveAnswer(response) && !stillCallingTools) {
                logger.info('agent_max_iterations_synthesised', { taskId, chars: response.length });
                return `${response}\n\n---\n_Stopped after ${this.maxIterations} steps. This answer is based on what was found up to that point._`;
            }
        } catch (err) {
            logger.warn('agent_max_iterations_synthesis_failed', { taskId, reason: err.message });
        }

        if (!evidence.size) return MAX_STEPS_FALLBACK;
        const files = [...evidence.values()].slice(0, 10)
            .map((item) => `- \`${chipPath(metadata.projectId && path.isAbsolute(item.path) ? path.relative(metadata.projectId, item.path) : item.path)}${item.line ? `:${item.line}` : ''}\``);
        return [
            `I ran out of steps (${this.maxIterations}) before finishing. These are the files I examined, which are the best place to look:`,
            '',
            ...files,
            '',
            'Ask a narrower follow-up about one of them, for example "explain the first file".'
        ].join('\n');
    }

    /**
     * The passages the search pipeline finds for the task, for the prompt.
     * Never fatal: without them the agent can still call searchCode.
     */
    async retrieveForTask(task, { projectId, taskId, maxChars }) {
        let hits = [];
        try {
            const { search } = require('./SearchPipeline');
            hits = (await search({ query: task.slice(0, 1000), project: projectId, top: 6 })).results || [];
        } catch (err) {
            logger.warn('agent_retrieval_failed', { taskId, path: projectId, reason: err.message });
        }
        let text = '';
        for (const hit of hits) {
            const line = hitLine(hit);
            const specs = hit.specFlag?.covered ? ` (specs: ${hit.specFlag.specs.join(', ')})` : '';
            const passage = `\n--- ${hitPath(hit)}${line ? `:${line}` : ''}${specs}\n${hitText(hit)}\n`;
            if (text.length + passage.length > maxChars) break;
            text += passage;
        }
        return text && `\n\nPassages the workspace search found for this task, best first. Read the files before relying on them:\n${text}`;
    }

    /**
     * Point a tool call at the active workspace, before anyone approves or runs
     * it: a missing project is the one the user selected, and a relative path
     * belongs to it. Otherwise the path resolves in the runtime's own folder,
     * and `package.json` is YodaMan's, not the user's.
     */
    prepareCall(call, projectId) {
        const parameters = call.parameters && typeof call.parameters === 'object' ? call.parameters : (call.parameters = {});
        if (!projectId) return call;
        const declared = toolBox.plugins?.get?.(call.name)?.parameters;
        for (const key of ['workspacePath', 'projectPath', 'projectRoot']) {
            if (declared?.[key] && !parameters[key]) parameters[key] = projectId;
        }
        if (declared) return call;
        if (PROJECT_TOOLS.has(call.name) && !path.isAbsolute(String(parameters.project || ''))) parameters.project = projectId;
        if (call.name === 'executeCommand') parameters.cwd = path.resolve(projectId, parameters.cwd || '.');
        if (call.name === 'listFiles') parameters.directoryPath = path.resolve(projectId, parameters.directoryPath || '.');
        if (FILE_TOOLS.has(call.name) && typeof parameters.filePath === 'string' && parameters.filePath) {
            parameters.filePath = path.resolve(projectId, parameters.filePath);
        }
        return call;
    }

    /** Invoke a named plugin without a model round-trip, emitting the usual events. */
    async runPluginDirectly({ name, plugin }, { taskId, task, onStep, metadata }) {
        const parameters = {};
        for (const key of DIRECT_PLUGIN_PARAMS) {
            if (plugin.parameters && plugin.parameters[key]) parameters[key] = metadata.projectId;
        }

        logger.info('agent_plugin_routed_directly', { taskId, plugin: name, task });

        const emit = (event) => {
            this.recordTaskEvent(taskId, event);
            if (onStep) onStep(event);
        };

        emit({ type: 'tool_start', taskId, tool: name, params: parameters, routed: 'direct' });

        try {
            const result = await toolBox.callTool(name, parameters);
            if (this.isCancelled(taskId)) return this.endCancelled(taskId, onStep);
            const output = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
            emit({ type: 'tool_end', taskId, tool: name, result: output });

            // Say so in the transcript. A turn that behaves differently from a
            // normal one should not look identical to it.
            const answer = `Ran **${name}** directly (no model call — you named the tool).\n\n${output}`;
            this.recordTask(taskId, { status: 'completed', finalAnswer: answer });
            // Recorded for task history but NOT emitted: RestController sends
            // final_answer from the returned value, and emitting here too put
            // two of them on the stream.
            this.recordTaskEvent(taskId, { type: 'final_answer', taskId, answer });
            return answer;
        } catch (err) {
            logger.error('agent_plugin_direct_failed', err, { taskId, plugin: name });
            this.recordTask(taskId, { status: 'error', error: err.message });
            emit({ type: 'error', taskId, message: err.message });
            return null;
        }
    }

    /**
     * THE approval gate: show the reviewer the diff, blast radius and covering
     * specs for one tool call, then wait for their decision. Every write the
     * engine makes passes through here, whether the model asked for it or a
     * direct route (runSpecDraftDirectly) did, so there is one gate to audit.
     *
     * @returns {Promise<'approved'|'rejected'|'cancelled'>}
     */
    async awaitApproval(toolCall, { taskId, onStep, metadata = {} }) {
        // Both editing tools name a file; anything else may not.
        const filePath = toolCall.parameters && toolCall.parameters.filePath;
        const oldContent = filePath ? await toolBox.getFileContent(filePath) : null;
        const newContent = filePath
            ? proposedContent(toolCall, oldContent)
            : null;

        // A line diff says what changed; it never says what it costs.
        // Attach the graph-derived blast radius so the reviewer is
        // making a risk decision, not just reading a diff.
        const impact = metadata.projectId && filePath
            ? impactAnalyzer.analyzeFile(metadata.projectId, filePath)
            : { available: false, reason: filePath ? 'no workspace selected' : 'not a file edit' };

        // Goldust: add OpenSpec spec awareness to the impact.
        // Which specs describe this file, and would the change cause drift?
        let specImpact = { available: false, reason: 'no projectId' };
        if (metadata.projectId) {
            try {
                const specs = specDrift.readSpecs(metadata.projectId);
                const mentionedIn = [];
                for (const spec of specs) {
                    const refs = specDrift.extractReferences(spec.text);
                    if (filePath && refs.some(r => citesFile(r, filePath))) {
                        mentionedIn.push(spec.id);
                    }
                }
                specImpact = { available: true, specCount: specs.length, mentionedIn };
            } catch (_) { /* OpenSpec unavailable */ }
        }

        logger.info('approval_impact_assessed', {
            taskId,
            tool: toolCall.name,
            filePath: filePath || null,
            available: impact.available,
            impactedCount: impact.impactedCount ?? null,
            testCount: impact.testCount ?? null,
            risk: impact.risk ?? null,
            summary: impactAnalyzer.summarize(impact)
        });

        const pendingApproval = {
            tool: toolCall.name,
            params: {
                filePath: filePath || null,
                oldContent,
                newContent,
                // Tools that touch no file still have to show what
                // they intend to do, or consent means nothing.
                arguments: filePath ? undefined : toolBox.sanitizeParameters
                    ? toolBox.sanitizeParameters(toolCall.parameters)
                    : toolCall.parameters
            },
            impact,
            specImpact
        };

        this.recordTask(taskId, {
            status: 'awaiting_approval',
            pendingApproval
        });

        const approvalEvent = {
            type: 'awaiting_approval',
            tool: toolCall.name,
            taskId,
            params: pendingApproval.params,
            impact,
            specImpact
        };
        this.recordTaskEvent(taskId, approvalEvent);
        if (onStep) onStep(approvalEvent);

        // Wait for approval signal
        const approved = await new Promise((resolve) => {
            this.pendingApprovals.set(taskId, resolve);
        });

        if (this.isCancelled(taskId)) {
            this.endCancelled(taskId, onStep);
            return 'cancelled';
        }

        if (!approved) {
            const event = { type: 'tool_end', taskId, tool: toolCall.name, result: { error: REJECTED } };
            this.recordTaskEvent(taskId, event);
            if (onStep) onStep(event);
            this.recordTask(taskId, { status: 'running', pendingApproval: null });
            return 'rejected';
        }

        this.recordTask(taskId, { status: 'running', pendingApproval: null });
        return 'approved';
    }

    /**
     * Draft baseline specs, then put every write to the reviewer one at a time.
     *
     * The drafting is deterministic plumbing (graph → pipeline → local model), so
     * there is nothing for the agent loop to decide. The writes are not: each one,
     * `openspec init` included, goes through awaitApproval, the same gate a
     * model-requested write passes. A rejected draft is simply not written.
     */
    async runSpecDraftDirectly({ taskId, onStep, metadata }) {
        const project = metadata.projectId;
        const emit = (event) => {
            this.recordTaskEvent(taskId, event);
            if (onStep) onStep(event);
        };
        const finish = (answer) => {
            this.recordTask(taskId, { status: 'completed', finalAnswer: answer });
            // Not emitted: RestController sends final_answer from the return value.
            this.recordTaskEvent(taskId, { type: 'final_answer', taskId, answer });
            return answer;
        };
        // Runs one gated tool call; true only when it was approved and succeeded.
        const gated = async (toolCall) => {
            const decision = await this.awaitApproval(toolCall, { taskId, onStep, metadata });
            if (decision !== 'approved') return decision;
            emit({ type: 'tool_start', taskId, tool: toolCall.name, params: toolBox.sanitizeParameters ? toolBox.sanitizeParameters(toolCall.parameters) : toolCall.parameters });
            const result = await toolBox.callTool(toolCall.name, toolCall.parameters);
            metadata.touchedWorkspaces.add(project);
            emit({ type: 'tool_end', taskId, tool: toolCall.name, result });
            return 'approved';
        };

        logger.info('agent_spec_draft_routed_directly', { taskId, path: project });

        try {
            emit({ type: 'tool_start', taskId, tool: 'specDraft', params: { project }, routed: 'direct' });
            const drafted = await toolBox.callTool('specDraft', { project });
            emit({ type: 'tool_end', taskId, tool: 'specDraft', result: drafted.message });
            // Drafting takes minutes on a local model; honour a Stop pressed meanwhile.
            if (this.isCancelled(taskId)) return this.endCancelled(taskId, onStep);

            const skippedLines = (drafted.skipped || []).map(entry => `- ${entry.capability}: skipped, ${entry.reason}`);
            if (!drafted.available || drafted.drafts.length === 0) {
                return finish([drafted.message || 'No drafts.', ...skippedLines].join('\n'));
            }

            if (!drafted.openSpecInitialized) {
                const decision = await gated({ name: 'specInit', parameters: { project } });
                if (decision === 'cancelled') return null;
                if (decision === 'rejected') {
                    return finish('Nothing written: OpenSpec initialization was rejected, and the drafts need an openspec/ folder.');
                }
            }

            const written = [];
            const rejected = [];
            for (const draft of drafted.drafts) {
                const decision = await gated({ name: 'writeFile', parameters: { filePath: draft.filePath, content: draft.content } });
                if (decision === 'cancelled') return null;
                (decision === 'approved' ? written : rejected).push(draft.relativePath);
            }

            return finish([
                written.length
                    ? `Wrote ${written.length} draft spec(s). Each is marked DRAFT in its Purpose: review and edit them, then run \`openspec validate --specs\`.`
                    : 'No draft specs were written.',
                ...written.map(file => `- \`${file}\``),
                ...rejected.map(file => `- ${file}: rejected, not written`),
                ...skippedLines,
            ].join('\n'));
        } catch (err) {
            logger.error('agent_spec_draft_failed', err, { taskId, path: project });
            this.recordTask(taskId, { status: 'error', error: err.message });
            emit({ type: 'error', taskId, message: err.message });
            return null;
        }
    }

    /** Run a task, and leave its record closed and its workspaces refreshed however it ends. */
    async executeTask(task, taskId, onStep, metadata = {}) {
        // Workspaces this task wrote to: a cancel or a crash does not undo an approved write.
        const touchedWorkspaces = new Set();
        try {
            return await this.runTask(task, taskId, onStep, { ...metadata, touchedWorkspaces });
        } catch (err) {
            this.recordTask(taskId, { status: 'error', error: err.message, pendingApproval: null });
            throw err;
        } finally {
            this.cancelledTasks.delete(taskId);
            this.refreshTouchedWorkspaces(touchedWorkspaces, taskId);
        }
    }

    async runTask(task, taskId, onStep, metadata) {
        const now = new Date().toISOString();
        this.recordTask(taskId, {
            task,
            projectId: metadata.projectId,
            status: 'running',
            createdAt: now,
            events: [],
            pendingApproval: null,
            finalAnswer: null,
            error: null
        });

        // A workspace whose folder is gone cannot be worked on, and its stale
        // index would send every step after files that no longer exist: the
        // reported "maximum number of steps" on a simple search came from
        // exactly this. Say so before spending a single step.
        if (metadata.projectId && path.isAbsolute(metadata.projectId) && !fs.existsSync(metadata.projectId)) {
            const answer = `The workspace folder **${metadata.projectId}** was not found. It may have been moved or deleted. `
                + 'Edit its path in Settings, or remove it there, then ask again.';
            logger.warn('agent_workspace_missing', { taskId, path: metadata.projectId });
            this.recordTask(taskId, { status: 'completed', finalAnswer: answer });
            this.recordTaskEvent(taskId, { type: 'final_answer', taskId, answer });
            return answer;
        }

        // ── Direct plugin routing ────────────────────────────────────────
        // "Run CodeTrooper" names the tool outright. Asking a 9B model to infer
        // which tool that means costs a retrieval, a model round-trip and about
        // 50 seconds — and it gets it wrong often enough to fail a release gate:
        // Grand-Inquisitor passed twice and then answered in prose instead of
        // calling anything. There is nothing to infer here, so we do not infer.
        //
        // Deliberately narrow. Only an exact name match on a loaded, read-only
        // plugin routes directly. Anything that can write, run commands or holds
        // unrestricted permission goes the long way round, because that path
        // carries the approval gate and speed is never worth skipping consent.
        // Anything ambiguous also goes the long way: this replaces guessing with
        // certainty, and a fuzzy match would just be guessing again.
        const routed = this.resolveDirectPluginCall(task);
        if (routed && metadata.projectId) {
            return this.runPluginDirectly(routed, { taskId, task, onStep, metadata });
        }

        if (metadata.projectId && resolveDirectSpecDraft(task)) {
            return this.runSpecDraftDirectly({ taskId, onStep, metadata });
        }

        // A plain search runs as a search: one read-only call, no model, no
        // step budget to run out of. See resolveDirectSearch for why.
        const search = metadata.projectId && !(metadata.uploadedFiles || []).length
            ? resolveDirectSearch(task)
            : null;
        if (search) {
            return this.runSearchDirectly(search, { taskId, task, onStep, metadata });
        }

        // The workspace's own state, composed from all three tools and scoped to
        // the files this task names. Replaces the blind 4,000-character dump of
        // GRAPH_REPORT.md that used to be prepended to every task regardless of
        // whether the task was structural. Never fatal: a failed brief costs
        // context, not the task.
        let brief = '';
        if (metadata.projectId) {
            try {
                brief = (await stardustBrief.build(metadata.projectId, task)).text;
            } catch (err) {
                logger.warn('stardust_brief_failed', { taskId, path: metadata.projectId, reason: err.message });
            }
        }

        const uploadedFileContext = Array.isArray(metadata.uploadedFiles) && metadata.uploadedFiles.length
            ? [
                '',
                '',
                'Attached local files for this task:',
                ...metadata.uploadedFiles.map(file => `- ${file.filename} (${file.size} bytes): ${file.path}`)
            ].join('\n')
            : '';

        // Bounded transcript: every step re-sends the conversation.
        // Models <14B get a shorter prompt + tighter budget automatically.
        let compact = false;
        try {
            compact = dependencyChecker.isWeakModel(await dependencyChecker.detectCtxModel());
        } catch (err) {
            // Never block a task on model detection — but say so, because a
            // silent failure here downgrades every prompt without explanation.
            logger.warn('agent_model_detect_failed', { taskId, reason: err?.message });
        }
        // Several plugins declare workspacePath as a required ABSOLUTE path, and
        // neither the system prompt nor the Stardust Brief ever stated it — the
        // brief describes files workspace-relative. Asked to "Run CodeTrooper"
        // the agent correctly replied that it needed an absolute path nobody had
        // given it, and never called the tool. Say it plainly.
        const workspaceContext = metadata.projectId
            ? `\n\nActive workspace (absolute path — use this for any tool needing workspacePath, projectPath or a project root): ${metadata.projectId}`
            : '';

        // LocalModel asks Ollama for this window, so the budget is what is really
        // served. A weak model on a small window gets the short prompt; the space
        // that frees goes to files and results.
        const windowTokens = servedContextTokens();
        const compactPrompt = compact && windowTokens < FULL_PROMPT_TOKENS;
        const budget = promptBudgetFor(windowTokens);

        // Retrieval happens here, once, on the task itself and through the
        // pipeline: Context Expert finds, Graphify ranks, OpenSpec tags.
        const retrieved = metadata.projectId
            ? await this.retrieveForTask(task, { projectId: metadata.projectId, taskId, maxChars: Math.floor(budget.maxPromptChars * RETRIEVED_SHARE) })
            : '';

        const conversation = new ConversationBuffer({
            maxPromptChars: budget.maxPromptChars,
            maxEntryChars: budget.maxEntryChars,
            system: (compactPrompt ? this.getCompactSystemPrompt() : this.getSystemPrompt()) + workspaceContext + uploadedFileContext,
            brief: brief + retrieved,
            task: task + this.namedPluginHint(task),
        });

        let iteration = 0;
        let finalAnswer = '';
        // What the agent has looked at, kept so running out of steps can
        // still point somewhere. See answerFromEvidence.
        const evidence = new Map();
        // Calls that failed or were rejected, so the same one is not made again.
        const refused = new Map();

        logger.info('agent_loop_started', { taskPreview: task.substring(0, 50) });

        while (iteration < this.maxIterations) {
            if (this.isCancelled(taskId)) return this.endCancelled(taskId, onStep);

            iteration++;
            logger.info('agent_iteration', { iteration, maxIterations: this.maxIterations });

            const prompt = conversation.render();
            const stats = conversation.stats();
            logger.info('agent_prompt_built', {
                taskId,
                iteration,
                promptChars: stats.promptChars,
                budget: stats.budget,
                turns: stats.turns,
                digested: stats.digested,
            });

            // The fixed parts alone are over budget, so compaction cannot help.
            // Answer quality falls off measurably past the budget, so this is the
            // one prompt condition worth surfacing rather than absorbing.
            if (stats.overBudget) {
                logger.warn('agent_prompt_over_budget', {
                    taskId,
                    iteration,
                    promptChars: stats.promptChars,
                    budget: stats.budget,
                    hint: 'The system prompt and Stardust brief exceed the budget on their own. Reduce the number of loaded plugins, or raise the context window Ollama serves (the budget follows it; YODAMAN_AGENT_PROMPT_CHARS overrides it).',
                });
            }

            const raw = await localModel.ask(prompt);
            const output = String(raw.output || '');

            if (this.isCancelled(taskId)) return this.endCancelled(taskId, onStep);
            
            const response = output.trim();
            conversation.addAssistant(response);

            // A reply can break off part way. What was written is kept, but it must
            // not be presented as finished.
            if (raw.partial) {
                logger.warn('agent_response_truncated', {
                    taskId,
                    iteration,
                    chars: response.length,
                    reason: raw.error,
                    hint: 'The local model stopped before finishing. What it wrote was kept.',
                });
                const event = { type: 'response_truncated', taskId, iteration, message: raw.error };
                this.recordTaskEvent(taskId, event);
                if (onStep) onStep(event);
            }

            // Nothing usable came back. Retrying is worth a step.
            if (!hasSubstantiveAnswer(response)) {
                logger.warn('agent_empty_answer', {
                    taskId,
                    iteration,
                    chars: response.length,
                    hint: 'The model returned no answer. Retrying with an explicit instruction.',
                });
                conversation.addNote('Your previous response had no answer in it. Reply with exactly ONE of: a direct answer in prose, or a single TOOL_CALL {"name":"readFile","parameters":{"filePath":"path/to/file"}} line.');
                if (iteration < this.maxIterations) continue;

                finalAnswer = 'The local model returned no answer on any attempt. Check that it is reachable (`yodaman doctor`). A model of 14B or more calls tools more reliably (e.g. qwen2.5:14b, codestral:22b).';
                break;
            }

            // TOOL_CALL is the wire format; <tool_call> is still parsed because a
            // model may write it from habit.
            const extracted = extractToolCalls(response);
            extracted.calls.forEach(({ call }) => this.prepareCall(call, metadata.projectId));
            const descriptorFor = (name) => (
                toolBox.plugins && typeof toolBox.plugins.get === 'function'
                    ? toolBox.plugins.get(name)
                    : null
            );

            // A block the model wrote and we could not parse is reported, never
            // discarded. Being told about a malformed call is what lets a model
            // correct it; silence is what made the original bug invisible.
            // A malformed call is an ERROR the task must surface, not a note to
            // file away. The first version of this change filtered malformed
            // blocks out silently; with no valid call left, the loop fell
            // through to "no tool call" and returned the raw broken text as the
            // final answer. That is a new silent failure introduced inside the
            // fix for silent failures, and AgentReasoningEngine.test.js caught
            // it. The pre-existing contract is: emit an error, record it, and
            // let the model try again.
            if (extracted.malformed.length) {
                const reason = extracted.malformed[0].reason;
                logger.error('agent_tool_call_malformed', new Error(reason), {
                    taskId, iteration, count: extracted.malformed.length,
                    userAction: 'agent_tool_call', severity: 'high'
                });

                const event = { type: 'error', taskId, message: reason };
                this.recordTaskEvent(taskId, event);
                if (onStep) onStep(event);
                this.recordTask(taskId, { error: reason });
                conversation.addNote(`Error: ${reason}`);

                // Only when nothing else survived. If some calls parsed, run
                // them — one bad block must not discard the good ones.
                if (!extracted.calls.length) {
                    if (iteration < this.maxIterations) continue;
                    finalAnswer = `The model produced an unparseable tool call: ${reason}`;
                    break;
                }
            }

            if (extracted.total > extracted.calls.length) {
                const deferred = extracted.total - extracted.calls.length;
                logger.info('agent_tool_calls_capped', { taskId, iteration, deferred });
                conversation.addNote(
                    `Only the first ${extracted.calls.length} tool calls were run; `
                    + `${deferred} were not. Re-request them if you still need them.`
                );
            }

            // ─── PARALLEL READ-ONLY BATCH ──────────────────────────────────
            //
            // Only when EVERY call in the turn is read-only. Reads cannot
            // conflict with each other, so running them together is safe by
            // construction and the approval gate is not involved at all.
            //
            // Anything requiring consent falls through to the single-call path
            // below, unchanged. Approvals must arrive one at a time and in a
            // predictable order, or a user cannot tell what they are approving
            // — so a batch containing a write is never parallelised.
            const allReadOnly = extracted.calls.length > 1
                && extracted.calls.every(({ call }) => !requiresApproval(call.name, descriptorFor(call.name) || {}));

            if (allReadOnly) {
                logger.info('agent_parallel_tools', {
                    taskId, iteration, count: extracted.calls.length,
                    tools: extracted.calls.map(({ call }) => call.name)
                });

                for (const { call } of extracted.calls) {
                    const startEvent = { type: 'tool_start', taskId, tool: call.name, params: call.parameters };
                    this.recordTaskEvent(taskId, startEvent);
                    if (onStep) onStep(startEvent);
                }

                // allSettled, not all: one failing read must not discard the
                // results of the others — that is the defect being fixed.
                const keys = extracted.calls.map(({ call }) => JSON.stringify([call.name, call.parameters]));
                const settled = await Promise.allSettled(extracted.calls.map(async ({ call }, i) => (refused.has(keys[i])
                    ? { error: `You already made this exact call and it did not work: ${refused.get(keys[i])}` }
                    : toolBox.callTool(call.name, call.parameters))));

                // Recorded in CALL order, after every one has settled — never
                // in completion order. ConversationBuffer.addToolResult
                // appends, so completion order would reorder the transcript
                // between runs and show the model a different history for
                // identical work.
                settled.forEach((outcome, i) => {
                    const { call } = extracted.calls[i];
                    const result = outcome.status === 'fulfilled'
                        ? outcome.value
                        : { error: outcome.reason?.message || 'tool failed' };
                    if (result?.error && !refused.has(keys[i])) refused.set(keys[i], String(result.error));

                    conversation.addToolResult(call.name, result, call.parameters);
                    collectEvidence(evidence, call.name, call.parameters, result);
                    const endEvent = { type: 'tool_end', taskId, tool: call.name, result };
                    this.recordTaskEvent(taskId, endEvent);
                    if (onStep) onStep(endEvent);
                });

                continue;
            }
            // ───────────────────────────────────────────────────────────────

            // Only the first call runs this turn, because the batch contains
            // something needing approval. The REST MUST BE ANNOUNCED: dropping
            // them quietly is the original defect wearing different clothes,
            // and it would be a poor joke to reintroduce it inside its own fix.
            if (extracted.calls.length > 1) {
                const deferred = extracted.calls.slice(1).map(({ call }) => call.name);
                logger.info('agent_tool_calls_deferred', {
                    taskId, iteration, ran: extracted.calls[0].call.name, deferred
                });
                conversation.addNote(
                    `Only ${extracted.calls[0].call.name} ran this turn: a call that changes something `
                    + 'needs its own approval, so calls are not batched with it. '
                    + `Not run: ${deferred.join(', ')}. Re-request them next turn.`
                );
            }

            const toolCall = extracted.calls[0]?.call;

            const callKey = toolCall && JSON.stringify([toolCall.name, toolCall.parameters]);

            if (toolCall && refused.has(callKey)) {
                logger.info('agent_repeat_call_skipped', { taskId, iteration, tool: toolCall.name });
                conversation.addNote(`You already made this exact ${toolCall.name} call and it did not work: ${refused.get(callKey)} Do something different, or tell the user why it failed.`);
                continue;
            }

            if (toolCall) {
                try {
                    // --- DIFF APPROVAL (The "Trust Gap") ---
                    //
                    // Gated on capability, not on a tool's name. This used to read
                    // `toolCall.name === 'writeFile'`, so applyPatch — which also
                    // writes to disk — ran unchallenged, and writeFile's own
                    // description told the model to prefer it for exactly that
                    // reason. Asking the agent to edit a file without naming a tool
                    // changed the file on disk with no approval event at all.
                    const toolDescriptor = toolBox.plugins && typeof toolBox.plugins.get === 'function'
                        ? toolBox.plugins.get(toolCall.name)
                        : null;

                    const gated = requiresApproval(toolCall.name, toolDescriptor || {});
                    if (gated) {
                        const decision = await this.awaitApproval(toolCall, { taskId, onStep, metadata });
                        if (decision === 'cancelled') return null;
                        if (decision === 'rejected') {
                            conversation.addToolResult(toolCall.name, { error: REJECTED });
                            refused.set(callKey, REJECTED);
                            continue;
                        }
                    }
                    // ---------------------------

                    const startEvent = { type: 'tool_start', taskId, tool: toolCall.name, params: toolCall.parameters };
                    this.recordTaskEvent(taskId, startEvent);
                    if (onStep) onStep(startEvent);

                    // Use the unified toolBox.callTool which handles built-ins and plugins
                    const result = await toolBox.callTool(toolCall.name, toolCall.parameters);

                    // Clipped on arrival: a large file read must not be re-sent in
                    // full on every remaining iteration.
                    conversation.addToolResult(toolCall.name, result, toolCall.parameters);
                    if (result?.error) refused.set(callKey, String(result.error));
                    collectEvidence(evidence, toolCall.name, toolCall.parameters, result);


                    // An accepted change (a write, a patch, a command) makes the ctx index
                    // and the graph stale the moment it lands. Mark the workspace dirty and refresh once
                    // when the task ends, rather than rebuilding per write.
                    if (gated && !result?.error && metadata.projectId) {
                        metadata.touchedWorkspaces.add(metadata.projectId);
                    }

                    const endEvent = { type: 'tool_end', taskId, tool: toolCall.name, result };
                    this.recordTaskEvent(taskId, endEvent);
                    if (onStep) onStep(endEvent);
                } catch (err) {
                    logger.error('agent_tool_failed', err, {
                        taskId,
                        projectId: metadata.projectId,
                        tool: toolCall.name,
                        userAction: 'agent_tool_call',
                        severity: 'high'
                    });
                    conversation.addNote(`Error: ${err.message}`);
                    refused.set(callKey, err.message);
                    const event = { type: 'error', taskId, message: err.message };
                    this.recordTaskEvent(taskId, event);
                    if (onStep) onStep(event);
                    this.recordTask(taskId, { error: err.message });
                }
            } else {
                logger.info('agent_task_completed');
                // No tool call to act on. If the response was cut off, say so —
                // otherwise a half-finished thought reads as a considered answer.
                finalAnswer = raw.partial
                    ? `${response}\n\n---\n⚠️ This answer is incomplete: the local model stopped before finishing (${raw.error || 'unknown reason'}). Ask again, or run the tool the answer was reaching for directly.`
                    : response;
                break;
            }
        }



        // Only when the loop genuinely ran out of steps. A branch that already
        // reached a conclusion — including a specific diagnosis of why it could not
        // answer — has said something more useful than "try smaller parts".
        if (iteration >= this.maxIterations && !finalAnswer) {
            logger.warn('agent_max_iterations_reached', { maxIterations: this.maxIterations, evidence: evidence.size });
            finalAnswer = await this.answerFromEvidence({ conversation, evidence, metadata, taskId });
            if (this.isCancelled(taskId)) return this.endCancelled(taskId, onStep);
        }

        this.recordTask(taskId, { status: 'completed', finalAnswer });
        this.recordTaskEvent(taskId, { type: 'final_answer', taskId, answer: finalAnswer });
        return finalAnswer;
    }

    /**
     * Re-sync the retrieval index and knowledge graph for workspaces this task
     * modified. Fire-and-forget: the answer is already on its way to the user,
     * and a failed refresh must never fail the task. Without this, every
     * accepted write silently degrades the next answer.
     */
    refreshTouchedWorkspaces(workspaces, taskId) {
        for (const projectPath of workspaces) {
            logger.info('post_write_refresh_started', { taskId, path: projectPath });

            try {
                queueService.addToQueue(projectPath);
            } catch (err) {
                logger.error('post_write_reindex_failed', err, { taskId, path: projectPath });
            }

            graphifyService.build(projectPath, { update: true })
                .then(() => logger.info('post_write_graph_updated', { taskId, path: projectPath }))
                .catch(err => logger.error('post_write_graph_failed', err, { taskId, path: projectPath }));
        }
    }

    clearTasks() {
        // A task still running, or waiting for a decision, is not history: dropping
        // its approval resolver left it waiting for ever.
        const active = [...this.tasks].filter(([, task]) => !FINISHED_STATUSES.has(task.status));
        this.tasks = new Map(active);
        taskStore.clear();
        active.forEach(([taskId, task]) => taskStore.upsert(taskId, task));
    }
}

/**
 * JSON repair for small models. Fixes common mistakes: trailing commas,
 * single quotes used as key/value delimiters, missing closing braces,
 * and unquoted keys. Returns the repaired string or null if unfixable.
 */
function repairJSON(raw) {
    let s = raw.trim();
    // Strip markdown backtick fences some models wrap JSON in
    s = s.replace(/^```\w*\s*/, '').replace(/\s*```$/, '');
    // Fix trailing comma before }
    s = s.replace(/,\s*}/g, '}');
    // Fix trailing comma before ]
    s = s.replace(/,\s*\]/g, ']');
    // Fix single-quoted keys and values (simple case)
    if (!s.includes('"') && s.includes("'")) {
        try {
            JSON.parse(s.replace(/'/g, '"'));
            s = s.replace(/'/g, '"');
        } catch (_) {
            // The quote swap did not produce valid JSON, so keep the original
            // and let the caller's final parse check reject it.
        }
    }
    // Add missing closing brace
    if (s.startsWith('{')) {
        const openBraces = (s.match(/{/g) || []).length;
        const closeBraces = (s.match(/}/g) || []).length;
        s += '}'.repeat(Math.max(0, openBraces - closeBraces));
    }
    // Verify the repair actually parses
    try { JSON.parse(s); return s; } catch (_) { return null; }
}

module.exports = new AgentReasoningEngine();

// Test seams. The engine is a singleton, so the pure helpers are attached here
// rather than exported separately — the same pattern as McpClients.reset().
// extractToolCalls is where the dropped-call bug lived, so it is tested
// directly rather than only through a full agent run.
module.exports.extractToolCalls = extractToolCalls;
module.exports.MAX_PARALLEL_TOOL_CALLS = MAX_PARALLEL_TOOL_CALLS;
module.exports.resolveDirectSearch = resolveDirectSearch;
module.exports.resolveDirectSpecDraft = resolveDirectSpecDraft;
module.exports.formatSearchAnswer = formatSearchAnswer;
module.exports.MAX_STEPS_FALLBACK = MAX_STEPS_FALLBACK;
