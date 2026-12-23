// `npm run open`: mint a fresh one-time link from the running broker (via <dataDir>/broker.json) and open the browser.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { dataDir } from './config.ts';

const info = JSON.parse(fs.readFileSync(path.join(dataDir(), 'broker.json'), 'utf8'));
const r = await fetch(`http://127.0.0.1:${info.port}/api/launch`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-launch-secret': info.launchSecret }, body: '{}' });
if (!r.ok) { console.error('broker refused:', r.status, await r.text()); process.exit(1); }
const { url } = await r.json() as { url: string };
console.log(url);
if (!process.argv.includes('--print')) {
  const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore', shell: false }).unref();
}
