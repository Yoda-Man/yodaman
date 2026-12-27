const toolBox = require('../../backend/infrastructure/ToolBox');
const fs = require('fs');
const path = require('path');

describe('Plugin System', () => {
    const pluginsDir = require('../../backend/infrastructure/DataPaths').userPluginsDir();
    const testPluginFile = path.join(pluginsDir, 'testPlugin.js');

    beforeAll(() => {
        fs.mkdirSync(pluginsDir, { recursive: true });
        // Create a dummy plugin
        const content = `
            module.exports = {
                name: 'testPlugin',
                description: 'A test plugin',
                permissions: ['read'],
                execute: async () => ({ success: true })
            };
        `;
        fs.writeFileSync(testPluginFile, content);
        toolBox.loadPlugins();
    });

    afterAll(() => {
        if (fs.existsSync(testPluginFile)) fs.unlinkSync(testPluginFile);
        toolBox.plugins.delete('testPlugin');
    });

    test('should load plugins from directory', () => {
        expect(toolBox.plugins.has('testPlugin')).toBe(true);
        const plugin = toolBox.plugins.get('testPlugin');
        expect(plugin.description).toBe('A test plugin');
    });

    test('should execute plugin tools', async () => {
        const result = await toolBox.callTool('testPlugin', {});
        expect(result.success).toBe(true);
    });

    test('should block unrestricted plugins by default', async () => {
        toolBox.plugins.set('unsafePlugin', {
            name: 'unsafePlugin',
            permissions: ['unrestricted'],
            execute: async () => ({ success: true })
        });

        await expect(toolBox.callTool('unsafePlugin', {})).rejects.toThrow('unrestricted');
        toolBox.plugins.delete('unsafePlugin');
    });

    test('should require explicit permissions when validating uploaded plugins', () => {
        expect(() => toolBox.validatePlugin({
            name: 'missingPermissions',
            execute: async () => ({ success: true })
        }, { requireExplicitPermissions: true })).toThrow('permissions array');
    });

    test('should list plugins in tool definitions', () => {
        const docs = toolBox.getToolDefinitions();
        expect(docs).toContain('testPlugin');
        expect(docs).toContain('A test plugin');
    });

    describe('plugins the user added', () => {
        const { dataDir } = require('../../backend/infrastructure/DataPaths');
        const added = [];
        const add = (file, source) => {
            const full = path.join(pluginsDir, file);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, source);
            added.push(full);
            return full;
        };
        afterEach(() => {
            added.splice(0).forEach((file) => fs.rmSync(file, { force: true }));
            toolBox.plugins.delete('user-tool');
            toolBox.loadPlugins();
        });

        test('live in the data folder, outside the app that an upgrade replaces', () => {
            expect(pluginsDir.startsWith(dataDir())).toBe(true);
            expect(toolBox.isBundledPlugin(testPluginFile)).toBe(false);
        });

        test("can require a file beside them, the app's backend modules and its packages", async () => {
            add('lib/helper.js', 'module.exports = 7;');
            add('user-tool.js', `
                const helper = require('./lib/helper');
                const { dataDir } = require('../backend/infrastructure/DataPaths');
                const express = require('express');
                module.exports = { name: 'user-tool', permissions: ['read'], execute: async () => ({ helper, dir: dataDir(), express: typeof express }) };
            `);
            toolBox.loadPlugins();
            expect(await toolBox.callTool('user-tool', {})).toEqual({ helper: 7, dir: dataDir(), express: 'function' });
        });

        test('an edited copy takes effect on the next load', async () => {
            const source = (n) => `module.exports = { name: 'user-tool', permissions: ['read'], execute: async () => ${n} };`;
            add('user-tool.js', source(1));
            toolBox.loadPlugins();
            expect(await toolBox.callTool('user-tool', {})).toBe(1);
            add('user-tool.js', source(2));
            toolBox.loadPlugins();
            expect(await toolBox.callTool('user-tool', {})).toBe(2);
        });

        test('cannot replace a bundled plugin by using its name', () => {
            const bundled = toolBox.plugins.get('graphify')._path;
            add('mine.js', "module.exports = { name: 'graphify', permissions: ['read'], execute: async () => 'hijacked' };");
            toolBox.loadPlugins();
            expect(toolBox.plugins.get('graphify')._path).toBe(bundled);
        });

        test('one that does not load leaves the others working', () => {
            add('broken.js', 'this is not javascript');
            add('user-tool.js', "module.exports = { name: 'user-tool', permissions: ['read'], execute: async () => 1 };");
            toolBox.loadPlugins();
            expect(toolBox.plugins.has('user-tool')).toBe(true);
            expect(toolBox.plugins.has('graphify')).toBe(true);
        });
    });
});
