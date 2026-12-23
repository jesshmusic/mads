import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import { buildState, finishBuildStartup, installedBuildLine, readBuildInfo, stampDesktop } from '../src/build.ts';
import { buildInfo } from '../../../scripts/build-info.mjs';
import { tempDir } from './helpers/tmp.ts';

const c1 = '33dfb80'.padEnd(40, '1'), c2 = 'b234567'.padEnd(40, '2');
const repo = process.cwd();
function fixture() {
  const dir = tempDir('mads-build-');
  const resources = path.join(dir, 'resources');
  for (const name of ['broker/apps/broker/src', 'web', 'runtime']) fs.mkdirSync(path.join(resources, name), { recursive: true });
  for (const name of ['app.asar', '../MADS.exe', 'runtime/node.exe', 'web/index.html', 'broker/apps/broker/src/main.ts'])
    fs.writeFileSync(path.join(resources, name), name);
  return resources;
}

test('MADS-069: Git sees an untracked imported file and the private manifest hashes the actual staged files', t => {
  const dir = fixture();
  const src = path.join(dir, 'broker/apps/broker/src');
  fs.writeFileSync(path.join(src, 'main.ts'), "import './new.ts';");
  fs.writeFileSync(path.join(src, 'new.ts'), 'export const value = 1;');
  t.mock.method(childProcess, 'execFileSync', (_exe: string, args: string[]) => {
    if (args[0] === 'status') return args.includes('--untracked-files=normal') ? '?? apps/broker/src/new.ts' : '';
    return args[1] === 'HEAD' ? c1 : repo;
  });
  const dirty = buildInfo(repo);
  assert.equal(dirty.commit, c1);
  assert.equal(dirty.dirty, true);
  const info = stampDesktop(dir, c1, dirty);
  assert.equal(readBuildInfo(dir)?.digest, info.digest);
  assert.equal(fs.existsSync(path.join(dir, 'web/build.json')), false);
  assert.equal(JSON.stringify(info).includes(JSON.stringify(repo).slice(1, -1)), false);
  fs.appendFileSync(path.join(src, 'new.ts'), 'export const changed = true;');
  assert.equal(readBuildInfo(dir), undefined);
});
