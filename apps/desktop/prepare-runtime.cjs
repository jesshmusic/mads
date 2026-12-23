// Copies the pinned Node runtime (the official binary this build was tested with) and its license into build/runtime.
'use strict';
const fs = require('node:fs'); const path = require('node:path'); const { execFileSync } = require('node:child_process');
const out = path.join(__dirname, 'build', 'runtime'); fs.mkdirSync(out, { recursive: true });
const node = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['node'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim();
const v = execFileSync(node, ['--version'], { encoding: 'utf8' }).trim();
if (!/^v24\./.test(v)) throw new Error(`Node 24 is required for the bundled runtime; found ${v}`);
fs.copyFileSync(node, path.join(out, path.basename(node)));
const lic = path.join(path.dirname(node), 'LICENSE'); if (fs.existsSync(lic)) fs.copyFileSync(lic, path.join(out, 'LICENSE'));
fs.writeFileSync(path.join(out, 'VERSION'), v + '\n');
console.log(`runtime: ${node} ${v}`);
