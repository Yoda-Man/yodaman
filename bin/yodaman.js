#!/usr/bin/env node

/**
 * LOAD-BEARING — DO NOT DELETE BECAUSE "NOTHING IMPORTS IT".
 *
 * CLI entry point. Reached via the "bin" field in package.json ("yodaman"),
 * so npm/npx resolves it by name and nothing in this repo imports it.
 *
 */

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
// The doctors are NOT required here. Loading them pulls in the toolbox, the
// plugin registry and the logger, all of which write to stdout on init — so
// `yodaman --version` printed log lines before the version, and its test
// passed locally (quiet logger) while failing in CI (verbose one). A flag that
// answers a question about the CLI should not boot the product to answer it.
// They are required lazily, inside the commands that use them.

/**
 * The config.json the runtime itself uses, in the user's data folder, with
 * an older install's copy brought over first. These commands used to prefer
 * a config.json in the current directory, which the runtime never read, so
 * they could report on different workspaces than YodaMan was watching.
 */
function runtimeConfigPath() {
    const dataPaths = require('../backend/infrastructure/DataPaths');
    dataPaths.prepareDataDir();
    return dataPaths.configPath();
}

const args = process.argv.slice(2);

// ─── help / version ────────────────────────────────────────────────────
// Deliberately before every other require below runs any real work: `yodaman
// --help` used to fall through this file entirely and BOOT THE RUNTIME, so a
// user asking what the commands were got a server instead of an answer.
// Anywhere on the line, not only first: `yodaman setup --help` ran setup.
if (args[0] === 'help' || args.includes('--help') || args.includes('-h')) {
    const { version } = require('../package.json');
    const port = Number(process.env.YODAMAN_PORT || 3090);
    console.log(`
YodaMan ${version} — local-first workspace intelligence

  yodaman                    Start the runtime (http://localhost:${port})
  yodaman setup              Install the dependencies YodaMan needs
  yodaman uninstall          Show what removing YodaMan would delete
  yodaman doctor             Check dependency health
  yodaman doctor --graph     Check knowledge-graph health
  yodaman create-plugin <n>  Scaffold a new plugin

Options
  --help, -h                 Show this
  --version, -v              Show the version

Setup
  yodaman setup --dry-run    Show what would be installed, change nothing
  yodaman setup --yes        Install without prompting

Uninstall
  yodaman uninstall          Dry run — lists what would be removed
  yodaman uninstall --yes    Actually remove it

Docs: https://github.com/Yoda-Man/yodaman
`.trim());
    process.exit(0);
}

if (args[0] === '--version' || args[0] === '-v' || args[0] === 'version') {
    console.log(require('../package.json').version);
    process.exit(0);
}

// ─── uninstall — show what removing YodaMan would delete ───────────────
// Dry-run by DEFAULT. Deleting user data is the one operation where a flag
// people forget is not an acceptable design, so `--yes` is required to remove
// anything and the printed plan is identical either way.
if (args[0] === 'uninstall' || args[0] === 'clean') {
    const fsx = require('fs');
    const uninstallPlanner = require('../backend/infrastructure/UninstallPlanner');

    const confirmed = args.includes('--yes') || args.includes('-y');

    try {
        // Workspaces come from the runtime's own config, so this only ever
        // looks where YodaMan was actually told to work.
        const configPath = runtimeConfigPath();

        let workspaces = [];
        if (fsx.existsSync(configPath)) {
            const config = JSON.parse(fsx.readFileSync(configPath, 'utf8'));
            workspaces = Array.isArray(config.watchedDirectories) ? config.watchedDirectories : [];
        }

        const dataPaths = require('../backend/infrastructure/DataPaths');
        const { DATA_FOLDER_STATE } = require('../shared/generatedPaths');
        const dataFiles = [configPath, dataPaths.databasePath(), ...DATA_FOLDER_STATE.map((name) => dataPaths.dataFile(name))];
        const plan = uninstallPlanner.buildUninstallPlan({ workspaces, dataFiles });
        console.log(uninstallPlanner.formatUninstallPlan(plan));

        if (!confirmed) {
            if (plan.remove.length) {
                console.log(`\nNothing was deleted. Re-run with --yes to remove the ${plan.remove.length} item(s) above.`);
            }
            process.exit(0);
        }

        let removed = 0;
        const failed = [];
        for (const item of plan.remove) {
            try {
                fsx.rmSync(item.path, { recursive: true, force: true });
                console.log(`  removed ${item.path}`);
                removed += 1;
            } catch (err) {
                // Keep going and report: a permission error on one directory
                // should not leave the rest behind with no explanation.
                failed.push(`${item.path}: ${err.message}`);
            }
        }

        console.log(`\n${removed} removed.`);
        if (failed.length) {
            console.error('Could not remove:');
            failed.forEach((f) => console.error(`  ${f}`));
            process.exit(1);
        }
        process.exit(0);
    } catch (err) {
        console.error(`Uninstall planning failed: ${err.message}`);
        process.exit(1);
    }
}

// ─── setup — install the dependencies YodaMan needs ────────────────────
if (args[0] === 'setup' || args[0] === 'install') {
    const { execSync } = require('child_process');
    const dependencyChecker = require('../backend/infrastructure/DependencyChecker');
    const setupPlanner = require('../backend/infrastructure/SetupPlanner');

    const dryRun = args.includes('--dry-run');
    const assumeYes = args.includes('--yes') || args.includes('-y');

    (async () => {
        console.log('Checking what YodaMan needs...\n');
        const checks = await dependencyChecker.checkAll();
        const plan = setupPlanner.buildSetupPlan({ checks });

        console.log(setupPlanner.formatSetupPlan(plan));

        if (plan.ok) process.exit(0);
        if (!plan.automatic.length) {
            // Manual steps only. Nothing to run, but this is not success —
            // YodaMan still cannot work until they are done.
            process.exit(1);
        }
        if (dryRun) {
            console.log('Dry run — nothing was installed.');
            process.exit(0);
        }

        if (!assumeYes) {
            const readline = require('readline');
            const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
            const answer = await new Promise((resolve) => {
                rl.question(`Run ${plan.automatic.length} command(s)? [y/N] `, (a) => { rl.close(); resolve(a); });
            });
            if (!/^y(es)?$/i.test(answer.trim())) {
                console.log('Nothing was installed.');
                process.exit(0);
            }
            console.log('');
        }

        const { failed, stillMissing } = await setupPlanner.runSetupPlan(plan, {
            run: (command) => {
                console.log(`→ ${command}`);
                execSync(command, { stdio: 'inherit' });
            },
            checkAll: async () => {
                console.log('\nVerifying...');
                dependencyChecker.resetCtxModelCache?.();
                return dependencyChecker.checkAll();
            }
        });
        for (const step of failed) console.error(`  ${step.name} failed — see the output above.`);

        if (stillMissing.length === 0) {
            console.log('All dependencies are installed. Run `yodaman` to start.');
            process.exit(0);
        }

        console.log(`Still missing: ${stillMissing.join(', ')}`);
        console.log('Run `yodaman doctor` for detail.');
        // Ollama being absent is expected here — it is never auto-installed —
        // so only a failed automatic step is an error.
        process.exit(failed.length ? 1 : 0);
    })().catch((err) => {
        console.error(`Setup failed: ${err.message}`);
        process.exit(1);
    });
    return;
}

// ─── create-plugin command ─────────────────────────────────────────────
if (args[0] === 'create-plugin') {
    const pluginName = args[1];
    if (!pluginName) {
        console.error('Usage: yodaman create-plugin <plugin-name>');
        process.exit(1);
    }
    // The name becomes a file name, a JS identifier and a string literal, so
    // `../x` must not write outside the plugins folder and a quote must not break the source.
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(pluginName)) {
        console.error(`Invalid plugin name "${pluginName}": use a letter, then letters, digits, - or _ (at most 64).`);
        process.exit(1);
    }

    // The user's own folder: the install's plugins/ is replaced by every upgrade.
    const pluginsDir = require('../backend/infrastructure/DataPaths').userPluginsDir();
    const targetFile = path.join(pluginsDir, `${pluginName}.js`);
    const testFile = path.join(pluginsDir, `${pluginName}.test.js`);
    const readmeFile = path.join(pluginsDir, 'README.md');

    const existing = [targetFile, path.join(__dirname, '..', 'plugins', `${pluginName}.js`)].find((file) => fs.existsSync(file));
    if (existing) {
        console.error(`Plugin "${pluginName}" already exists at ${existing}`);
        process.exit(1);
    }

    const toolBox = require('../backend/infrastructure/ToolBox');
    if (toolBox.constructor.CALLABLE.has(pluginName) || toolBox.plugins.has(pluginName) || toolBox.disabledPlugins.has(pluginName)) {
        console.error(`The name "${pluginName}" is taken by a built-in tool or an installed plugin. Choose another.`);
        process.exit(1);
    }

    // Generate plugin source
    const pluginSource = `/**
 * YodaMan Plugin: ${pluginName}
 * 
 * ${pluginName.replace(/[-_]/g, ' ')} — auto-generated plugin scaffold.
 * 
 * Parameters, permissions, and description should be updated to match
 * the actual tool functionality before use.
 */
module.exports = {
    name: '${pluginName}',
    description: '${pluginName.replace(/[-_]/g, ' ')} — describe what this tool does.',
    permissions: ['read'],
    parameters: {
        target: 'Describe the first parameter'
    },
    async execute(parameters = {}) {
        const { target } = parameters;
        if (!target) throw new Error('target is required');
        return {
            message: module.exports.name + ' executed on "' + target + '"',
            result: null
        };
    }
};
`;

    // Generate test file
    const testSource = `const test = require('node:test');
const assert = require('node:assert');
const plugin = require('./${pluginName}');

test('exports what YodaMan needs', () => {
    assert.equal(plugin.name, '${pluginName}');
    assert.equal(typeof plugin.description, 'string');
    assert.ok(Array.isArray(plugin.permissions));
    assert.equal(typeof plugin.parameters, 'object');
    assert.equal(typeof plugin.execute, 'function');
});

test('throws without its required parameter', async () => {
    await assert.rejects(plugin.execute({}), /target is required/);
});

test('runs with valid parameters', async () => {
    const result = await plugin.execute({ target: 'test' });
    assert.match(result.message, /test/);
});
`;

    // Generate README entry
    let readmeContent;
    if (fs.existsSync(readmeFile)) {
        readmeContent = fs.readFileSync(readmeFile, 'utf8');
    } else {
        readmeContent = '# My YodaMan plugins\n\n';
    }

    const pluginEntry = [
        '',
        `## ${pluginName}`,
        '',
        `${pluginName.replace(/[-_]/g, ' ')} — auto-generated plugin.`,
        '',
        '### Parameters',
        '',
        '| Parameter | Type | Required | Description |',
        '|-----------|------|----------|-------------|',
        '| `target`  | string | yes | Describe the first parameter |',
        '',
        '### Permissions',
        '',
        '`read`',
        '',
        '### Example',
        '',
        '```json',
        '{',
        `  "name": "${pluginName}",`,
        '  "parameters": { "target": "example-value" }',
        '}',
        '```',
        ''
    ].join('\n');

    // Write files
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.writeFileSync(targetFile, pluginSource, 'utf8');
    console.log(`✅ Created plugin source: ${targetFile}`);

    fs.writeFileSync(testFile, testSource, 'utf8');
    console.log(`✅ Created test file: ${testFile}`);

    // Append or update README
    if (readmeContent.includes(`## ${pluginName}`)) {
        // Update existing entry — simple replace
        console.log(`ℹ️  README entry for "${pluginName}" already exists — not modified.`);
    } else {
        fs.writeFileSync(readmeFile, readmeContent + pluginEntry, 'utf8');
        console.log(`✅ Updated plugin README: ${readmeFile}`);
    }

    console.log('');
    console.log('📦 Plugin scaffold complete. Next steps:');
    console.log(`   1. Edit ${targetFile} to implement your tool logic`);
    console.log(`   2. Update parameters, description, and permissions`);
    console.log(`   3. Run tests: node --test "${testFile}"`);
    console.log(`   4. Start YodaMan to load the plugin`);
    process.exit(0);
}

if (args[0] === 'doctor' && args.includes('--graph')) {
    try {
        const configPath = runtimeConfigPath();
        const graphifyDoctor = require('../backend/infrastructure/GraphifyDoctor');
        const report = graphifyDoctor.runGraphDoctor({ configPath });
        console.log(graphifyDoctor.formatGraphDoctorReport(report));
        process.exit(report.activeProjects === 0 ? 1 : 0);
    } catch (err) {
        console.error(`Graphify health check failed: ${err.message}`);
        process.exit(1);
    }
}

// ─── doctor (no flags) — required runtime dependency health ────────────
// Checks the same dependency set the runtime validates at startup:
// Ollama, Context Expert (ctx), Graphify, and OpenSpec.
if (args[0] === 'doctor') {
    const asJson = args.includes('--json');

    const dependencyDoctor = require('../backend/infrastructure/DependencyDoctor');
    dependencyDoctor.runDependencyDoctor()
        .then(report => {
            if (asJson) {
                console.log(JSON.stringify(report, null, 2));
            } else {
                console.log(dependencyDoctor.formatDependencyReport(report));
            }
            process.exit(report.ok ? 0 : 1);
        })
        .catch(err => {
            console.error(`Dependency health check failed: ${err.message}`);
            process.exit(1);
        });
    return;
}

// The main server file is in the parent directory of this script
const serverPath = path.join(__dirname, '..', 'server.js');

console.log('🚀 Starting YodaMan...');

const server = spawn('node', [serverPath], {
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'production' }
});

server.on('exit', (code) => {
    process.exit(code || 0);
});
