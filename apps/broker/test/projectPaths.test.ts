import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveInProject } from '../src/projectPaths.ts';

test('file references resolve only inside the project, and only documents and source open', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mads-paths-')), outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mads-paths-out-'));
  try {
    fs.mkdirSync(path.join(root, 'src')); fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'x'); fs.writeFileSync(path.join(root, 'run.exe'), 'x'); fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
    const ok = resolveInProject(root, 'src/a.ts:12'); assert.equal(ok?.info.kind, 'file'); assert.equal(ok?.info.rel, 'src/a.ts'); assert.equal(ok?.info.openable, true);
    assert.equal(resolveInProject(root, 'src')?.info.kind, 'dir');
    assert.equal(resolveInProject(root, 'run.exe')?.info.openable, false);
    assert.equal(resolveInProject(root, '../' + path.basename(outside) + '/secret.txt'), undefined);
    assert.equal(resolveInProject(root, path.join(outside, 'secret.txt')), undefined);
    assert.equal(resolveInProject(root, 'missing.ts'), undefined);
    assert.equal(resolveInProject(root, 'a<b'), undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
});
