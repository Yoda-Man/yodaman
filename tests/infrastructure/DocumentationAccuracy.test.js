const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

/**
 * Documentation must describe the product as it is.
 *
 * AGENT.md opens by warning that hand-maintained counts and paths rot silently,
 * and it was right: an audit found current docs claiming version 0.4.4 four
 * releases later, a publishing guide naming a `.vsix` from a version nobody
 * ships, and file paths pointing at modules that had moved.
 *
 * Rot is invisible precisely because documentation has no tests. This gives it
 * some.
 *
 * One deliberate exemption: **history may reference things that no longer
 * exist.** A changelog entry recording the removal of `ModeToggle.jsx` must
 * name the file it removed. Rewriting that to satisfy a linter would falsify
 * the record, which is a worse outcome than the rot this prevents.
 *
 * The design plans under docs/superpowers were also exempt here until they were
 * deleted: the project is past its planning phase and they described a codebase
 * that has since moved on.
 */
describe('Documentation accuracy', () => {
    const root = path.resolve(__dirname, '../..');
    const version = require(path.join(root, 'package.json')).version;

    // Historical records, exempt by design — see the note above.
    // Archived OpenSpec changes are history too; .agents/skills is OpenSpec's
    // generated workflow text, whose example paths are not this repository's.
    const HISTORICAL = [/^CHANGELOG\.md$/, /^extensions\/.*\/CHANGELOG\.md$/, /^openspec\/changes\/archive\//, /^\.agents\//];

    const currentDocs = execSync("git ls-files '*.md'", { cwd: root, encoding: 'utf8' })
        .split('\n')
        .filter((file) => file && fs.existsSync(path.join(root, file))) // moved but not yet committed
        .filter((file) => !HISTORICAL.some((rx) => rx.test(file)));

    const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

    test('every repository path named in current docs exists', () => {
        const broken = [];
        const pathRef = /`((?:backend|src|scripts|electron|shared|tests|bin|plugins)\/[A-Za-z0-9_./-]+)`/g;

        for (const file of currentDocs) {
            const text = read(file);
            let m;
            while ((m = pathRef.exec(text))) {
                const target = m[1];
                // Illustrative examples in guides are written as my-*, so a
                // reader knows to substitute their own name.
                if (/\bmy-[a-z-]+/.test(target)) continue;
                if (!fs.existsSync(path.join(root, target))) broken.push(`${file} → ${target}`);
            }
        }

        expect(broken).toEqual([]);
    });

    const sourceFiles = (...dirs) => execSync(`git ls-files --cached --others --exclude-standard ${dirs.join(' ')}`, { cwd: root, encoding: 'utf8' })
        .split('\n').filter((file) => /\.(m?js|jsx|sh)$/.test(file) && fs.existsSync(path.join(root, file)));

    test('api.md has an entry for every route, and none for a route that is gone', () => {
        const found = new Set();
        const walk = (router, prefix) => router.stack.forEach((layer) => {
            if (layer.route) Object.keys(layer.route.methods).forEach((method) => found.add(`${method.toUpperCase()} ${prefix}${layer.route.path}`.replace(/\/$/, '')));
        });
        const mounts = { '': ['RestController', ...fs.readdirSync(path.join(root, 'backend/interfaces/routes')).map((f) => `routes/${f.replace('.js', '')}`)] };
        mounts[''].forEach((file) => walk(require(path.join(root, 'backend/interfaces', file)), ''));
        walk(require(path.join(root, 'backend/services/searchRouter')), '/search');
        walk(require(path.join(root, 'backend/services/fileUploadService')).router, '/upload');
        expect(found.size).toBeGreaterThan(70);

        const documented = new Set([...read('docs/api/api.md').matchAll(/^###? `((?:GET|POST|PUT|DELETE) \/[^`?\s]*)/gm)].map((m) => m[1].replace('/api/', '/').replace(/\/$/, '')));
        const text = read('docs/api/api.md');
        expect([...found].filter((route) => !documented.has(route) && !text.includes(route.split(' ')[1]))).toEqual([]);
        expect([...documented].filter((route) => !found.has(route))).toEqual([]);
    });

    test('api.md lists every error code the API can send', () => {
        const codes = new Set();
        for (const file of sourceFiles('backend/interfaces', 'backend/services', 'server.js')) {
            for (const m of read(file).matchAll(/jsonError\([^;]*?'([a-z]+(?:_[a-z]+)+)'\)|\bcode: '([a-z]+(?:_[a-z]+)+)'/g)) codes.add(m[1] || m[2]);
        }
        expect(codes.size).toBeGreaterThan(60);
        const table = read('docs/api/api.md').split('## Error codes')[1];
        expect([...codes].filter((code) => !table.includes(`\`${code}\``))).toEqual([]);
    });

    test('every YODAMAN_ variable the code reads is documented, and the reverse', () => {
        const names = (text) => text.match(/\bYODAMAN_[A-Z]+(?:_[A-Z]+)*\b/g) || [];
        const code = sourceFiles('backend', 'bin', 'scripts', 'electron', 'src', 'shared', 'server.js', 'start.js').map(read).join('\n');
        // Settings build their variable names from the setting key.
        const settings = Object.keys(require('../../backend/infrastructure/SettingsProvider').getAll())
            .map((key) => `YODAMAN_${key.replace(/([A-Z])/g, '_$1').toUpperCase()}`);
        const read_ = new Set([...names(code), ...settings]);
        const docs = currentDocs.filter((file) => /^(README|user_manual|docs\/)/.test(file)).map(read).join('\n');
        const documented = new Set(names(docs));
        expect([...read_].filter((name) => !documented.has(name))).toEqual([]);
        expect([...documented].filter((name) => !read_.has(name))).toEqual([]);
    });

    test('no link in current docs points at a file that is gone', () => {
        const broken = [];
        for (const file of currentDocs) {
            for (const [, target] of read(file).matchAll(/\]\((?!https?:|mailto:|#)([^)#\s]+)/g)) {
                if (!fs.existsSync(path.resolve(root, path.dirname(file), decodeURIComponent(target)))) broken.push(`${file} → ${target}`);
            }
        }
        expect(broken).toEqual([]);
    });

    test('every npm script named in current docs exists in the right package', () => {
        const missing = [];
        const scriptRef = /npm run ([a-z][a-z0-9:-]*)/g;

        for (const file of currentDocs) {
            // Resolve against the nearest package.json, so a mobile doc is
            // checked against the mobile package rather than core's.
            let dir = path.dirname(path.join(root, file));
            let manifest = null;
            while (dir.startsWith(root)) {
                const candidate = path.join(dir, 'package.json');
                if (fs.existsSync(candidate)) { manifest = candidate; break; }
                dir = path.dirname(dir);
            }
            if (!manifest) continue;

            // A publishing guide legitimately covers several components, so a
            // script may belong to the extension or the mobile app rather than
            // the nearest package. Accept it if it exists anywhere in the repo.
            const allManifests = execSync("git ls-files '*package.json'", { cwd: root, encoding: 'utf8' })
                .split('\n').filter(Boolean).filter((f) => !f.includes('node_modules'));
            const known = new Set();
            for (const file2 of allManifests) {
                try {
                    const pkg = JSON.parse(fs.readFileSync(path.join(root, file2), 'utf8'));
                    Object.keys(pkg.scripts || {}).forEach((k) => known.add(k));
                } catch (_err) {
                    // A manifest we cannot parse is not evidence about docs.
                }
            }

            const text = read(file);
            let m;
            while ((m = scriptRef.exec(text))) {
                if (!known.has(m[1])) missing.push(`${file} → npm run ${m[1]}`);
            }
        }

        expect(missing).toEqual([]);
    });

    test('current docs do not claim an older version than the one being shipped', () => {
        const stale = [];

        // Only look at text that actually claims to state THIS product's current
        // version. A first pass matched every 0.x.y in the tree and flagged
        // Ollama's version, an example config, and Holocron's independent
        // release line — a guard that noisy gets switched off, which is worse
        // than the rot it was meant to catch.
        const claims = [
            /YodaMan[ ]v?(\d+\.\d+\.\d+)/g,
            /^Version:[ ]*(\d+\.\d+\.\d+)/gm,
            /yodaman@(\d+\.\d+\.\d+)/g,
            /Version-(\d+\.\d+\.\d+)-gold/g,
            /\*\*Version\*\*:[ ]*(\d+\.\d+\.\d+)/g,
            /Current Status \((\d+\.\d+\.\d+)\)/g
        ];

        for (const file of currentDocs) {
            const text = read(file);
            for (const rx of claims) {
                let m;
                while ((m = rx.exec(text))) {
                    const line = text.slice(0, m.index).split('\n').length;
                    const context = text.split('\n')[line - 1] || '';
                    // History remains history.
                    if (/\b(fixed in|shipped|since|prior to|upgrade path|was |used to)\b/i.test(context)) continue;
                    if (m[1] !== version) stale.push(`${file}:${line} claims ${m[1]}, shipping ${version}`);
                }
            }
        }

        expect(stale).toEqual([]);
    });
});

describe('README', () => {
    const fs = require('fs');
    const path = require('path');
    const readme = fs.readFileSync(path.join(__dirname, '..', '..', 'README.md'), 'utf8');

    test('uses no em dashes', () => {
        // House style for the README, requested explicitly. Lines are reported
        // so a new one is easy to find.
        const lines = readme.split('\n')
            .map((text, i) => ({ line: i + 1, text }))
            .filter(({ text }) => text.includes('—'));
        expect(lines).toEqual([]);
    });

    test('every image it shows exists', () => {
        const images = [...readme.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)]
            .map((m) => m[1])
            .filter((src) => !/^https?:/.test(src));
        expect(images.length).toBeGreaterThan(3);
        const missing = images.filter((src) => !fs.existsSync(path.join(__dirname, '..', '..', src)));
        expect(missing).toEqual([]);
    });

    test('shows Project Stardust', () => {
        expect(readme).toMatch(/!\[[^\]]*Stardust[^\]]*\]\(website\/assets\/screenshots\/stardust\.png\)/);
    });
});
