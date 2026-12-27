const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');

test('electron-builder writes into the folder the website serves', () => {
    expect(require('../../electron-builder.json').directories.output).toBe('website/downloads');
});

test('the sync keeps this version and files it did not make, and drops everything else', () => {
    const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'yodaman-test-sync-'));
    const root = path.join(tree, 'core');
    const downloads = path.join(root, 'website', 'downloads');
    const put = (file, text = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
    try {
        put(path.join(root, 'package.json'), '{"version":"1.2.3"}');
        put(path.join(root, 'scripts', 'sync.js'), fs.readFileSync(path.join(ROOT, 'scripts', 'sync-website-downloads.js')));
        put(path.join(root, 'website', 'index.html'), '<a href="downloads/YodaMan-1.2.2-arm64.dmg">');
        put(path.join(root, 'extensions', 'vscode-yodaman', 'vscode-yodaman-1.2.3.vsix'));
        put(path.join(tree, 'Holocron VR', 'package.json'), '{"version":"1.2.3"}');
        put(path.join(tree, 'Holocron VR', 'holocron-vr-1.2.3.zip'));
        for (const name of ['YodaMan-1.2.3-arm64.dmg', 'YodaMan-1.2.3-arm64.dmg.blockmap', 'YodaMan-1.2.2-arm64.dmg',
            'latest-mac.yml', 'builder-debug.yml', 'mac-arm64/YodaMan.app/x', 'linux-unpacked/x', '.icon-ico/x', 'my-video.mp4']) put(path.join(downloads, name));

        execFileSync(process.execPath, [path.join(root, 'scripts', 'sync.js')], { stdio: 'pipe' });

        expect(fs.readdirSync(downloads).sort()).toEqual(['YodaMan-1.2.3-arm64.dmg', 'holocron-vr-1.2.3.zip', 'my-video.mp4', 'vscode-yodaman-1.2.3.vsix']);
        expect(fs.readFileSync(path.join(root, 'website', 'index.html'), 'utf8')).toContain('downloads/YodaMan-1.2.3-arm64.dmg');
    } finally {
        fs.rmSync(tree, { recursive: true, force: true });
    }
});
