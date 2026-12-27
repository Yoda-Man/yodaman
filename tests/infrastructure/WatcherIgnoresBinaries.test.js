/** Copying a release build into a workspace re-indexed it once per file. */
const watcher = require('../../backend/infrastructure/FileSystemWatcher');

test.each(['YodaMan-0.6.8.dmg', 'website/a.zip', 'x.AppImage', 'data/app.db', 'data/app.db-wal', 'run.log', '.DS_Store', 'a.tgz', 'a.js.swp', 'a.js~'])('%s does not re-index the workspace', (file) => {
    expect(watcher.isIgnored(`/w/${file}`, '/w')).toBe(true);
});

test.each(['src/a.js', 'src/Main.java', 'src/zip.py', 'docs/log.md', 'src/dmg/index.ts', 'a.sql', 'Makefile', 'src/db.go', 'src/catalog', '.env.example'])('%s still does', (file) => {
    expect(watcher.isIgnored(`/w/${file}`, '/w')).toBe(false);
});
