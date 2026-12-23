import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaults, type Candidate } from '../src/routing.ts';
import { buildEngineers } from '../src/engineers.ts';

const now = Date.UTC(2026, 11, 15, 12);
const reset = now + 60_000;
const engineer = (id: Candidate['id'], facts: Partial<Candidate> = {}): Candidate => ({
  id, ready: true, files: true, edit: true, web: false, busy: false, points: 0, ...facts,
});
const fixture = (facts: Partial<Parameters<typeof buildEngineers>[0]> = {}): Parameters<typeof buildEngineers>[0] => ({
  routing: { options: defaults, candidates: [engineer('codex', { points: 24, accepted: 16, pending: 8 }),
    engineer('claude', { points: 27, accepted: 19, pending: 8, busy: true }), engineer('gpt')] },
  approved: ['codex', 'claude', 'gpt'],
  pools: { claude: { status: 'available' }, chatgpt: { status: 'available' } }, now, ...facts,
});

test('uses the shared plan suspension and distinguishes reported, exhausted and expired allowance', () => {
  const candidates = [
    engineer('codex', { short: { remaining: 60, reset }, week: { remaining: 0, reset: now } }),
    engineer('claude', { short: { remaining: 0, reset } }),
    engineer('gpt', { short: { remaining: 60, reset } }),
  ];
  const input = fixture({ routing: { options: defaults, candidates },
    pools: { claude: { status: 'available' }, chatgpt: { status: 'rate_limited', until: reset } } });
  const [codex, claude] = buildEngineers(input);
  assert.deepEqual([codex.pool, codex.ready, codex.suspendedUntil, codex.block, codex.short, codex.week],
    ['chatgpt', false, reset, 'Pool rate limited', 60, null]);
  assert.deepEqual([claude.pool, claude.ready, claude.suspendedUntil, claude.block, claude.short],
    ['claude', false, null, 'Implementation allowance reserved', 0]);
  const expired = buildEngineers({ ...input, now: reset })[0];
  assert.deepEqual([expired.ready, expired.suspendedUntil, expired.block, expired.short], [true, null, null, null]);
  const exhausted = buildEngineers({ ...input, pools: { ...input.pools, chatgpt: { status: 'exhausted' } } })[0];
  assert.deepEqual([exhausted.ready, exhausted.suspendedUntil, exhausted.block], [false, null, 'Pool allowance exhausted']);
});
