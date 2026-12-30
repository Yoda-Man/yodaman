#!/usr/bin/env node
/**
 * Does the agent answer correctly? Real local model, real Context Expert index,
 * this repository, questions whose answers are known.
 *
 * Every other gate checks that the parts run. All of them passed while each
 * agent step retrieved the same three irrelevant files for every question.
 *
 *     npm run test:agent
 *
 * Fails, never skips: a gate that measured nothing must not pass a release.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-agent-eval-'));
process.env.YODAMAN_DATA_DIR = dataDir;
process.env.YODAMAN_LOG_DIR = dataDir;
fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ watchedDirectories: [ROOT] }));
// The runtime logs to stdout; keep this gate's output readable.
console.log = () => {};

const CASES = [
    // Found by the search made for the task.
    { task: 'How long is a device pairing token valid before it expires, and which file decides that?', expect: [/24[\s-]?h|one day|1 day|24 hours/i, /PairingService/] },
    { task: 'Which script calculates the sha256 checksum for the Homebrew formula?', expect: [/brew-formula/] },
    // Uses readFile with a line range.
    { task: 'Read lines 1 to 40 of backend/core/promptBudget.js, then the rest of it. What is the value of PROMPT_SHARE?', expect: [/0\.6\b/] }
];
const NEEDED = CASES.length;

async function main() {
    const engine = require('../backend/core/AgentReasoningEngine');
    const { localModel } = require('../backend/infrastructure/LocalModel');
    const contextEngine = require('../backend/infrastructure/ContextEngine');
    if (!await contextEngine.projectName(ROOT, { exact: true })) {
        throw new Error(`${ROOT} is not indexed. Run: ctx index "${ROOT}" --force`);
    }
    process.stdout.write(`Agent quality with ${await localModel()}\n`);
    let passed = 0;
    for (const [i, { task, expect }] of CASES.entries()) {
        const started = Date.now();
        const answer = String(await engine.executeTask(task, `agent-eval-${i}`, undefined, { projectId: ROOT }));
        const ok = expect.every((wanted) => wanted.test(answer));
        passed += ok ? 1 : 0;
        process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${Math.round((Date.now() - started) / 1000)}s  ${task}\n`);
        if (!ok) process.stdout.write(`      answered: ${answer.replace(/\s+/g, ' ').slice(0, 400)}\n`);
    }
    process.stdout.write(`${passed}/${CASES.length} correct, ${NEEDED} needed.\n`);
    return passed >= NEEDED;
}

main()
    .catch((err) => { process.stderr.write(`Agent quality failed: ${err.message}\n`); return false; })
    .then((ok) => { fs.rmSync(dataDir, { recursive: true, force: true }); process.exit(ok ? 0 : 1); });
