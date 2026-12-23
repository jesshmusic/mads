// Transcript state and live feed (owner review, 2026-12-19): ordered batching, a resync that cannot stall the stream, bounded history.
import test from 'node:test';
import assert from 'node:assert/strict';
import { reducer, emptyState, applyEvents, LiveFeed } from './src/transcriptState.ts';

const msg = (id, seq, status = 'completed') => ({ id, conversation_id: 'c', seq, sender: 'claude', status, body: id, provenance: '{}', created_at: 't', completed_at: null, run_id: 'r' + id });
const ev = (seq, type, payload) => ({ seq, type, payload });

test('a batch applies in order, copies each map once, and returns the same state when nothing changed', () => {
  const s0 = reducer(emptyState(), { t: 'snapshot', msgs: [msg('a', 1)], lastSeq: 1 });
  assert.equal(applyEvents(s0, [ev(1, 'message.delta', { messageId: 'a', text: 'x' })]), s0);   // replayed duplicate
  const s1 = applyEvents(s0, [ev(2, 'run.started', { messageId: 'a' }), ev(3, 'message.delta', { messageId: 'a', text: 'he' }), ev(4, 'message.delta', { messageId: 'a', text: 'llo' })]);
  assert.equal(s1.live.a, 'hello'); assert.equal(s1.msgs.a.status, 'streaming'); assert.equal(s1.lastSeq, 4);
  assert.equal(s0.live.a, undefined);   // the earlier state is untouched
});

test('a delta alone keeps the message map identity; completion clears live text and the run activity', () => {
  let s = reducer(emptyState(), { t: 'snapshot', msgs: [msg('a', 1, 'streaming')], lastSeq: 1 });
  const d = applyEvents(s, [ev(2, 'message.delta', { messageId: 'a', text: 'hi' }), ev(3, 'tool.status', { runId: 'ra', name: 'read_file', status: 'x.ts' })]);
  assert.equal(d.msgs, s.msgs); assert.equal(d.tool.ra, 'Reading x.ts');
  const done = applyEvents(d, [ev(4, 'run.completed', { message: msg('a', 1) })]);
  assert.equal(done.live.a, undefined); assert.equal('ra' in done.tool, false);
});

test('trim keeps the newest messages and anything streaming', () => {
  const msgs = Array.from({ length: 10 }, (_, i) => msg('m' + i, i + 1, i === 0 ? 'streaming' : 'completed'));
  const s = reducer(emptyState(), { t: 'snapshot', msgs, lastSeq: 0 });
  const t = reducer(s, { t: 'trim', keep: 3 });
  assert.deepEqual(Object.keys(t.msgs).sort(), ['m0', 'm7', 'm8', 'm9']);
  assert.equal(reducer(t, { t: 'trim', keep: 50 }), t);
});

function feed(extra = {}) {
  const log = []; let seq = 0;
  const f = new LiveFeed({ dispatch: a => { log.push(a); if (a.t === 'snapshot') seq = a.lastSeq; if (a.t === 'events') seq = Math.max(seq, ...a.es.map(e => e.seq || 0)); },
    seq: () => seq, fetchSnapshot: async () => ({ messages: [], lastEventSeq: 10, more: false }), intervalMs: 5, retryMs: 1, ...extra });
  return { f, log };
}
const tick = ms => new Promise(r => setTimeout(r, ms));

test('events publish once per interval, in order', async () => {
  const { f, log } = feed();
  for (let i = 1; i <= 50; i++) f.push(ev(i, 'message.delta', { messageId: 'a', text: 'x' }));
  await tick(30);
  assert.equal(log.length, 1); assert.equal(log[0].es.length, 50); assert.equal(log[0].es[49].seq, 50);
});

test('a resync while a flush is pending does not stall later events', async () => {
  const { f, log } = feed();
  f.push(ev(1, 'message.delta', { messageId: 'a', text: 'x' }));
  const r = f.resync();            // arrives before the timer fires
  f.push(ev(11, 'message.delta', { messageId: 'a', text: 'y' }));   // held while the snapshot loads
  await r;
  f.push(ev(12, 'message.delta', { messageId: 'a', text: 'z' }));   // ordinary batching resumes
  await tick(30);
  const kinds = log.map(a => a.t + (a.es ? ':' + a.es.map(e => e.seq).join(',') : ''));
  assert.deepEqual(kinds, ['events:1', 'snapshot', 'events:11', 'events:12']);
});

test('events the snapshot already covers are not replayed; later ones are', async () => {
  const { f, log } = feed();
  const r = f.resync();
  f.push(ev(9, 'message.delta', { messageId: 'a', text: 'old' })); f.push(ev(11, 'message.delta', { messageId: 'a', text: 'new' }));
  await r; await tick(20);
  const replay = log.filter(a => a.t === 'events').flatMap(a => a.es.map(e => e.seq));
  assert.deepEqual(replay, [11]);
});

test('a failed snapshot is retried, and if it never loads the stream still continues', async () => {
  let calls = 0; const errors = [];
  const { f, log } = feed({ retries: 2, fetchSnapshot: async () => { calls++; throw Error('down'); }, onError: m => errors.push(m) });
  const r = f.resync(); f.push(ev(5, 'message.delta', { messageId: 'a', text: 'kept' }));
  await r; await tick(20);
  assert.equal(calls, 3); assert.deepEqual(errors, ['down']);
  assert.deepEqual(log.filter(a => a.t === 'events').flatMap(a => a.es.map(e => e.seq)), [5]);
  f.push(ev(6, 'message.delta', { messageId: 'a', text: 'again' })); await tick(20);
  assert.equal(log.filter(a => a.t === 'events').at(-1).es[0].seq, 6);
});

test('overflow while loading triggers a newer snapshot; dispose stops everything', async () => {
  let n = 0;
  const { f, log } = feed({ maxHeld: 2, fetchSnapshot: async () => { n++; if (n === 1) { for (let i = 0; i < 5; i++) f.push(ev(20 + i, 'x', {})); } return { messages: [], lastEventSeq: 10 + n, more: false }; } });
  await f.resync();
  assert.equal(n, 2);
  f.dispose(); f.push(ev(99, 'x', {})); await tick(20);
  assert.equal(log.some(a => a.es?.some(e => e.seq === 99)), false);
});

test('an old window ignores live messages newer than it, and reading forward or jumping to latest lifts that', () => {
  const s0 = reducer(emptyState(), { t: 'window', msgs: [msg('a', 50), msg('b', 51)], ceiling: 51 });
  const s1 = applyEvents(s0, [ev(500, 'message.committed', { message: msg('z', 400) }), ev(501, 'message.updated', { message: { ...msg('a', 50), body: 'edited' } })]);
  assert.equal('z' in s1.msgs, false); assert.equal(s1.msgs.a.body, 'edited'); assert.equal(s1.lastSeq, 501); assert.equal(s1.ceiling, 51);
  const s2 = reducer(s1, { t: 'newer', msgs: [msg('c', 52)], ceiling: 52 });
  assert.equal(s2.ceiling, 52); assert.ok('c' in s2.msgs);
  const s3 = reducer(s2, { t: 'newer', msgs: [msg('d', 53)] });
  assert.equal(s3.ceiling, undefined);
  assert.ok('z' in applyEvents(s3, [ev(502, 'message.committed', { message: msg('z', 400) })]).msgs);
  assert.equal(reducer(s1, { t: 'snapshot', msgs: [msg('q', 9)], lastSeq: 9 }).ceiling, undefined);
});
