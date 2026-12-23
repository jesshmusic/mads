// The Free app must work with every pro/ folder absent (docs/distribution/FREE_PRO_SPLIT.md), so nothing outside them may
// import from them, types included. main.ts and mcp.ts load Pro by checking for the folder first.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRODUCTION_KINDS, KIND_FEATURE } from '../src/messageKinds.ts';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
function core(dir: string): string[] {
  return fs.readdirSync(path.join(repo, dir), { withFileTypes: true }).flatMap(f =>
    f.isDirectory() ? f.name === 'pro' ? [] : core(dir + '/' + f.name) : /\.(ts|tsx|mts|mjs|cjs)$/.test(f.name) ? [dir + '/' + f.name] : []);
}

test('no Free source or test file imports from a pro folder', () => {
  const files = [...core('apps/broker/src'), ...core('apps/broker/test'), ...core('apps/web/src')];
  assert.ok(files.length > 100);
  const found = files.flatMap(f => [...fs.readFileSync(path.join(repo, f), 'utf8').matchAll(/(?:from|import|import\()\s*['"][^'"]*\/pro\/[^'"]*['"]/g)].map(m => f + ': ' + m[0]));
  assert.deepEqual(found, []);
});

test('every production turn belongs to automation', () => {
  assert.deepEqual(PRODUCTION_KINDS, ['mads-failover', 'mads-work', 'mads-plan', 'mads-review']);
  assert.deepEqual([...new Set(PRODUCTION_KINDS.map(kind => KIND_FEATURE[kind]))], ['automation']);
});
