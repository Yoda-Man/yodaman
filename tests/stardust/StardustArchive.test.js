const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const stardust = require('../../backend/stardust/StardustWrapper');

/**
 * Archive, through the real `openspec` CLI. It asked "Proceed with spec
 * updates?" on a pipe nobody answered, so every change with spec deltas timed
 * out after a minute and was never archived.
 */
let hasCli = true;
try { execFileSync('openspec', ['--version'], { stdio: 'ignore' }); } catch { hasCli = false; }

(hasCli ? describe : describe.skip)('Stardust archive with the real CLI', () => {
    let root;
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-archive-'));
        const change = path.join(root, 'openspec', 'changes', 'add-menu');
        fs.mkdirSync(path.join(change, 'specs', 'menu'), { recursive: true });
        fs.mkdirSync(path.join(root, 'openspec', 'specs'));
        fs.writeFileSync(path.join(root, 'openspec', 'config.yaml'), 'schema: spec-driven\n');
        fs.writeFileSync(path.join(change, 'proposal.md'), '## Why\nA menu is needed so that people can find the pages they want.\n\n## What Changes\n- Add a menu\n');
        fs.writeFileSync(path.join(change, 'tasks.md'), '- [x] 1.1 Add it\n');
        fs.writeFileSync(path.join(change, 'specs', 'menu', 'spec.md'), '## ADDED Requirements\n\n### Requirement: Menu\nThe app SHALL show a menu.\n\n#### Scenario: Open\n- **WHEN** the app opens\n- **THEN** the menu shows\n');
    });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    test('moves the change and merges its deltas into the specs', async () => {
        const result = await stardust.archive('add-menu', { cwd: root });
        expect(result).toMatchObject({ success: true });
        expect(fs.readFileSync(path.join(root, 'openspec', 'specs', 'menu', 'spec.md'), 'utf8')).toContain('SHALL show a menu');
        expect(fs.existsSync(path.join(root, 'openspec', 'changes', 'add-menu'))).toBe(false);
    }, 45000);

    test('a name that looks like an option is a name', async () => {
        const result = await stardust.archive('--no-validate', { cwd: root });
        expect(result.success).toBe(false);
        expect(fs.existsSync(path.join(root, 'openspec', 'changes', 'add-menu'))).toBe(true);
    }, 45000);
});
