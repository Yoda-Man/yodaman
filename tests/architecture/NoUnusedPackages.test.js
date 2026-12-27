const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../..');
const manifest = require('../../package.json');
// Nothing imports it; @testing-library/react needs it installed beside it.
const PEERS = ['@testing-library/dom'];

/** The commands a package installs, so `jest` in a script counts as using jest. */
function commands(name) {
    const { bin = {} } = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
    return typeof bin === 'string' ? [name.split('/').pop()] : Object.keys(bin);
}

test('every installed package is used by a script or a file', () => {
    const source = execFileSync('git', ['ls-files', '-z', '--', '*.js', '*.mjs', '*.cjs', '*.jsx', '*.css'], { cwd: root, encoding: 'utf8' })
        .split('\0').filter((file) => file && !/^(public\/vendor|apps|extensions)\//.test(file) && fs.existsSync(path.join(root, file)))
        .map((file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')).join('\n');
    const words = Object.values(manifest.scripts).join(' ').split(/\s+/);
    const unused = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })
        .filter((name) => !PEERS.includes(name) && !commands(name).some((command) => words.includes(command))
            && !['"', "'", '/'].some((end) => source.includes(`'${name}${end}`) || source.includes(`"${name}${end}`) || source.includes(`node_modules/${name}/`)));
    expect(Object.keys(manifest.devDependencies).length).toBeGreaterThan(10);
    expect(unused).toEqual([]);
});
