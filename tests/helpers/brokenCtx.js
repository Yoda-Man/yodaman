/**
 * PATH with a `ctx` that always fails in front, for tests that start the real
 * runtime but need no search. With the real ctx, an empty config makes startup
 * adopt every project ctx knows on this machine and build their graphs.
 */
const fs = require('fs');
const path = require('path');

module.exports = function pathWithBrokenCtx(dir) {
    const bin = path.join(dir, 'broken-ctx-bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'ctx'), '#!/bin/sh\necho "ctx is broken" >&2\nexit 1\n', { mode: 0o755 });
    return `${bin}${path.delimiter}${process.env.PATH}`;
};
