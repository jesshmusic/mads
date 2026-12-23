import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { p4Check, VcsCache } from '../src/vcs.ts';

const READ_ONLY = /^(info|opened|diff|reconcile)$/;
function fake(log: { cmd: string[]; pwd?: string }[], slow?: () => Promise<void>) {
  return async (cmd: string[], _cwd: string, env: NodeJS.ProcessEnv) => {
    log.push({ cmd, pwd: env.PWD });
    const sub = cmd.find(c => READ_ONLY.test(c))!;
    if (sub === 'info') return { code: 0, out: 'ws1|//stream/main\n', err: '' };
    if (sub === 'opened') return { code: 0, out: '//depot/a.cpp|edit\n//depot/b.cpp|add\n', err: '' };
    if (sub === 'diff') { await slow?.(); return { code: 0, out: '//depot/c.cpp\n//depot/a.cpp\n', err: '' }; }
    return { code: 0, out: '/ws/new.txt#1 - reconcile to add //ws1/new.txt\n/ws/c.cpp#2 - reconcile to edit //ws1/c.cpp\n', err: '' };
  };
}

test('Perforce full check lists opened plus reconcile-preview files; the count is the list length; every call is read-only with PWD at the root', async () => {
  const log: { cmd: string[]; pwd?: string }[] = [];
  const c = await p4Check('/ws', 'full', [], { p4: 'p4', run: fake(log) });
  assert.deepEqual(c.files!.map(f => f.path).sort(), ['//depot/a.cpp', '//depot/b.cpp', '/ws/c.cpp', '/ws/new.txt']);
  assert.ok(log.every(l => l.pwd === '/ws'));
  for (const l of log) { const sub = l.cmd.find(x => READ_ONLY.test(x)); assert.ok(sub, l.cmd.join(' ')); if (sub === 'reconcile') assert.ok(l.cmd.includes('-n')); }
  assert.ok(!log.some(l => l.cmd.some(x => /^(sync|revert|submit|edit|add|delete)$/.test(x))));
});

test('Quick check never runs the reconcile preview, de-duplicates, and keeps the last preview adds', async () => {
  const log: { cmd: string[]; pwd?: string }[] = [];
  const c = await p4Check('/ws', 'quick', [{ path: '/ws/new.txt', status: 'add' }], { p4: 'p4', run: fake(log) });
  assert.ok(!log.some(l => l.cmd.includes('reconcile')));
  assert.deepEqual(c.files!.map(f => f.path).sort(), ['//depot/a.cpp', '//depot/b.cpp', '//depot/c.cpp', '/ws/new.txt']);
  assert.equal(c.full, false);
});

test('A failed read reports an error instead of a count', async () => {
  const c = await p4Check('/ws', 'quick', [], { p4: 'p4', run: async cmd => cmd.includes('diff') ? { code: 1, out: '', err: 'boom\n' } : fake([])(cmd, '/ws', {}) });
  assert.equal(c.files, null); assert.equal(c.error, 'boom');
});

test('Cache: first check is full, later ones quick; invalidate re-reads at once and never overlaps checks', async () => {
  fs.mkdirSync('/pw', { recursive: true }); fs.writeFileSync('/pw/.p4config', 'P4CLIENT=ws1\n');
  const log: { cmd: string[]; pwd?: string }[] = [];
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  let running = 0, peak = 0; let first = true;
  const base = fake(log, async () => { if (first) { first = false; await gate; } });
  const cache = new VcsCache({ p4: 'p4', run: async (...a) => { running++; peak = Math.max(peak, running); try { return await base(a[0], a[1], a[2]); } finally { running--; } } });
  cache.get('p', '/pw', 20_000);                       // full: reconcile
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  cache.invalidate('p', '/pw'); cache.invalidate('p', '/pw'); cache.get('p', '/pw', 0);   // while one runs: only one re-read queued
  release();
  for (let i = 0; i < 200; i++) await new Promise(r => setImmediate(r));
  assert.equal(peak, 1, 'one p4 command at a time');
  assert.equal(log.filter(l => l.cmd.includes('reconcile')).length, 1, 'one reconcile preview');
  assert.equal(cache.get('p', '/pw', 60_000).changes, 4);
});
