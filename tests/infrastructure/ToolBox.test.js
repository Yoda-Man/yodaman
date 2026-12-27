const toolBox = require('../../backend/infrastructure/ToolBox');
const contextEngine = require('../../backend/infrastructure/ContextEngine');
const fs = require('fs');
const path = require('path');
const os = require('os');

describe('ToolBox', () => {
    let tempDir;

    beforeAll(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-test-'));
    });

    afterAll(() => {
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('writeFile and readFile should work correctly', async () => {
        const testFile = path.join(tempDir, 'test.txt');
        const content = 'Hello YodaMan';

        await toolBox.writeFile({ filePath: testFile, content });
        expect(fs.existsSync(testFile)).toBe(true);

        const readResult = await toolBox.readFile({ filePath: testFile });
        expect(readResult.content).toBe(content);
    });

    test('listFiles should return entries', async () => {
        const results = await toolBox.listFiles({ directoryPath: tempDir });
        expect(Array.isArray(results)).toBe(true);
        expect(results.some(f => f.name === 'test.txt')).toBe(true);
    });

    test('readFile should throw error for missing file', async () => {
        const missingFile = path.join(tempDir, 'missing.txt');
        await expect(toolBox.readFile({ filePath: missingFile })).rejects.toThrow('File not found');
    });

    test('applyPatch should replace one exact match', async () => {
        const patchFile = path.join(tempDir, 'patch.txt');
        fs.writeFileSync(patchFile, 'alpha\nbeta\ngamma\n', 'utf8');

        const result = await toolBox.applyPatch({
            filePath: patchFile,
            oldText: 'beta',
            newText: 'delta'
        });

        expect(result.message).toContain('Successfully patched');
        expect(fs.readFileSync(patchFile, 'utf8')).toBe('alpha\ndelta\ngamma\n');
    });

    test('applyPatch writes the new text exactly, dollar signs included', async () => {
        const file = path.join(tempDir, 'dollar.js');
        const newText = 's.replace(/x/, "$& and $$ cost")';
        fs.writeFileSync(file, 'const a = OLD;');
        await toolBox.applyPatch({ filePath: file, oldText: 'OLD', newText });
        expect(fs.readFileSync(file, 'utf8')).toBe(`const a = ${newText};`);
    });

    test('readFile returns the lines asked for and how many there are', async () => {
        const file = path.join(tempDir, 'long.txt');
        fs.writeFileSync(file, ['one', 'two', 'three', 'four'].join('\n'));
        expect(await toolBox.readFile({ filePath: file, startLine: 2, endLine: 3 })).toEqual({ content: 'two\nthree', startLine: 2, totalLines: 4 });
        expect((await toolBox.readFile({ filePath: file, startLine: '3' })).content).toBe('three\nfour');
        await expect(toolBox.readFile({ filePath: file, startLine: 9 })).rejects.toThrow('has 4 lines');
    });

    test('only offered tools can be called, not other ToolBox methods', async () => {
        await expect(toolBox.callTool('enablePlugin', 'x')).rejects.toThrow('Tool not found: enablePlugin');
        await expect(toolBox.callTool('constructor', {})).rejects.toThrow('Tool not found');
    });

    test('a plugin cannot take the name of a built-in tool', () => {
        expect(() => toolBox.validatePlugin({ name: 'writeFile', permissions: ['read'], execute: async () => ({}) }))
            .toThrow('taken by a built-in tool');
    });

    test('applyPatch should reject ambiguous matches', async () => {
        const patchFile = path.join(tempDir, 'ambiguous.txt');
        fs.writeFileSync(patchFile, 'same\nsame\n', 'utf8');

        await expect(toolBox.applyPatch({
            filePath: patchFile,
            oldText: 'same',
            newText: 'changed'
        })).rejects.toThrow('matched more than once');
    });

    test('sanitizeParameters should redact patch payloads in audit metadata', () => {
        expect(toolBox.sanitizeParameters({
            filePath: 'example.js',
            oldContent: 'old text',
            newContent: 'new text here',
            content: 'full file'
        })).toEqual({
            filePath: 'example.js',
            oldContent: '[8 chars]',
            newContent: '[13 chars]',
            content: '[9 chars]'
        });
    });

    test('resolveAllowedPath should reject paths outside allowed roots', () => {
        const outsidePath = path.join('/private', 'var', 'not-yodaman-test.txt');
        expect(() => toolBox.resolveAllowedPath(outsidePath)).toThrow('Path is outside allowed workspaces');
    });

    test('executeCommand should block dangerous command patterns', async () => {
        await expect(toolBox.executeCommand({
            command: 'sudo rm -rf /',
            cwd: tempDir
        })).rejects.toThrow(/Agent shell commands are disabled|Command blocked by policy/);
    });

    test('executeCommand should be disabled by default', async () => {
        const original = process.env.YODAMAN_ALLOW_AGENT_COMMANDS;
        delete process.env.YODAMAN_ALLOW_AGENT_COMMANDS;

        try {
            await expect(toolBox.executeCommand({
                command: 'echo hello',
                cwd: tempDir
            })).rejects.toThrow('Agent shell commands are disabled');
        } finally {
            if (original === undefined) {
                delete process.env.YODAMAN_ALLOW_AGENT_COMMANDS;
            } else {
                process.env.YODAMAN_ALLOW_AGENT_COMMANDS = original;
            }
        }
    });

    test('contextExpertSearch falls back to filesystem search when ctx JSON search fails', async () => {
        const originalExecuteJson = contextEngine.executeJson;
        const searchFile = path.join(tempDir, 'menu-controller.js');
        fs.writeFileSync(searchFile, 'export function publishMenu() { return "menu"; }\n', 'utf8');
        contextEngine.executeJson = jest.fn(async () => {
            throw new Error('Failed to parse CLI JSON: No valid JSON block found in CLI output');
        });

        try {
            const results = await toolBox.contextExpertSearch({ query: 'menu', project: tempDir, top: 5 });

            expect(results.length).toBeGreaterThan(0);
            expect(results[0]).toEqual(expect.objectContaining({
                content: expect.stringContaining('publishMenu'),
                score: expect.any(Number),
                metadata: expect.objectContaining({
                    path: searchFile
                })
            }));
        } finally {
            contextEngine.executeJson = originalExecuteJson;
        }
    });

    test('contextExpertSearch falls back when ctx returns a non-search JSON object', async () => {
        const originalExecuteJson = contextEngine.executeJson;
        const searchFile = path.join(tempDir, 'menu-service.js');
        fs.writeFileSync(searchFile, 'export const menuService = { publish: true };\n', 'utf8');
        contextEngine.executeJson = jest.fn(async () => ({
            error: 'No valid JSON block found in CLI output'
        }));

        try {
            const results = await toolBox.contextExpertSearch({ query: 'menuService', project: tempDir, top: 5 });

            expect(results).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    content: expect.stringContaining('menuService'),
                    metadata: expect.objectContaining({
                        source: 'filesystem-fallback'
                    })
                })
            ]));
        } finally {
            contextEngine.executeJson = originalExecuteJson;
        }
    });

    test('contextExpertSearch falls back to literal search when ctx returns no matches', async () => {
        const originalExecuteJson = contextEngine.executeJson;
        const searchFile = path.join(tempDir, 'plugin-registry.js');
        fs.writeFileSync(searchFile, 'export const plugins = new Map();\n', 'utf8');
        contextEngine.executeJson = jest.fn(async () => []);

        try {
            const results = await toolBox.contextExpertSearch({ query: 'plugins', project: tempDir, top: 5 });

            expect(results).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    content: expect.stringContaining('plugins'),
                    metadata: expect.objectContaining({
                        path: searchFile,
                        source: 'filesystem-fallback'
                    })
                })
            ]));
        } finally {
            contextEngine.executeJson = originalExecuteJson;
        }
    });

    test('filesystem search fallback skips secret environment files', async () => {
        const secretFile = path.join(tempDir, '.env');
        const publicFile = path.join(tempDir, 'menu-docs.md');
        fs.writeFileSync(secretFile, 'SECRET_MENU_TOKEN=do-not-return\n', 'utf8');
        fs.writeFileSync(publicFile, 'menu docs are safe to return\n', 'utf8');

        const results = toolBox.searchCodeFilesystem({ query: 'menu', project: tempDir, top: 10 });
        const resultPaths = results.map(result => result.metadata.path);

        expect(resultPaths).toContain(publicFile);
        expect(resultPaths).not.toContain(secretFile);
    });

    test('filesystem fallback hits have the same shape as Context Expert hits', () => {
        // Clients (MCP, the Search view) read filePath and the line span. The
        // fallback omitted them, so a slow ctx changed the response shape.
        fs.writeFileSync(path.join(tempDir, 'menu.js'), 'line one\nconst menu = 1;\n', 'utf8');
        const [hit] = toolBox.searchCodeFilesystem({ query: 'menu', project: tempDir, top: 1 });
        expect(hit).toEqual(expect.objectContaining({
            filePath: expect.any(String),
            lineStart: expect.any(Number),
            lineEnd: expect.any(Number)
        }));
        expect(hit.lineStart).toBeGreaterThan(0);
    });
});

describe('plugin loading skips scaffolded test files', () => {
    test('a plugins/<name>.test.js written by create-plugin is never loaded as a plugin', () => {
        const fs = require('fs');
        const path = require('path');
        const toolBox = require('../../backend/infrastructure/ToolBox');
        const logger = require('../../backend/infrastructure/Logger');
        // Its own folder: in the real plugins/ it broke suites scanning that folder.
        const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'yodaman-plugins-'));
        const file = path.join(dir, 'scaffold.test.js');
        const plugin = path.join(dir, 'scaffold.js');
        fs.writeFileSync(plugin, "module.exports = { name: 'scaffold-check', permissions: ['read'], execute: async () => ({}) };\n");
        // Stands in for a scaffolded Jest file, which cannot run as a plugin.
        fs.writeFileSync(file, "throw new Error('a test file was loaded as a plugin');\n");
        const failed = jest.spyOn(logger, 'error');
        try {
            toolBox.loadPlugins([dir]);
            expect(toolBox.plugins.has('scaffold-check')).toBe(true);   // the folder was read
            expect(failed.mock.calls.filter(([message, , meta]) => message === 'toolbox_plugin_load_failed' && meta?.file === path.basename(file))).toEqual([]);
        } finally {
            failed.mockRestore();
            toolBox.plugins.delete('scaffold-check');
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('ToolBox data and schema', () => {
    const toolBox = require('../../backend/infrastructure/ToolBox');
    const { dataFile } = require('../../backend/infrastructure/DataPaths');

    test('the disabled-plugin list lives in the data folder, copied once from the old in-bundle file', () => {
        const target = dataFile('plugins.json');
        const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-legacy-plugins-'));
        const legacy = path.join(legacyDir, 'config.json');
        const before = toolBox.disabledPlugins;
        fs.rmSync(target, { force: true });
        try {
            fs.writeFileSync(legacy, JSON.stringify({ disabled: ['old-plugin'] }));
            toolBox.loadDisabledConfig(legacy);
            expect([...toolBox.disabledPlugins]).toEqual(['old-plugin']);
            expect(JSON.parse(fs.readFileSync(target, 'utf8')).disabled).toEqual(['old-plugin']);

            // Once: the data-folder copy wins from then on, and saves go there.
            fs.writeFileSync(legacy, JSON.stringify({ disabled: ['stale'] }));
            toolBox.loadDisabledConfig(legacy);
            expect([...toolBox.disabledPlugins]).toEqual(['old-plugin']);
            toolBox.disabledPlugins.add('another');
            toolBox.saveDisabledConfig();
            expect(JSON.parse(fs.readFileSync(target, 'utf8')).disabled).toEqual(['old-plugin', 'another']);
            expect(JSON.parse(fs.readFileSync(legacy, 'utf8')).disabled).toEqual(['stale']);
        } finally {
            toolBox.disabledPlugins = before;
            fs.rmSync(target, { force: true });
            fs.rmSync(legacyDir, { recursive: true, force: true });
        }
    });

    test('searchCode documents the default the search pipeline really uses', () => {
        const source = fs.readFileSync(path.join(__dirname, '../../backend/core/SearchPipeline.js'), 'utf8');
        const pipelineDefault = /async function search\(\{[^}]*\btop = (\d+)/.exec(source)[1];
        const [, parameters] = toolBox.constructor.TOOL_SCHEMA.find(([name]) => name === 'searchCode');
        expect(parameters.top.note).toBe(`max 50, default ${pipelineDefault}`);
    });
});
