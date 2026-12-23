// The connector's performance report: read-only, sizes only, plain findings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { performanceReport } from '../src/performance.ts';

test('reports the busiest chat, timings and process memory without changing data', async () => {
  const store = new Store(':memory:');
  store.ensureProject('p', 'P');
  store.run(`INSERT INTO conversations (id, project_id, title, created_at) VALUES ('c','p','Long chat','2026-12-01T00:00:00Z')`);
  for (let i = 1; i <= 50; i++) store.run(`INSERT INTO messages (id, conversation_id, seq, sender, recipients, status, body, provenance, created_at, completed_at) VALUES (?, 'c', ?, 'owner', '[]', 'completed', ?, ?, ?, 't')`,
    'm' + i, i, 'hello '.repeat(10), JSON.stringify({ note: 'x'.repeat(5000) }), new Date(1.7e12 + i * 1000).toISOString());
  const before = store.get<{ n: number }>('SELECT COUNT(*) n FROM messages')!.n;
  const r = await performanceReport({ store } as any, { sampleMs: 500, streams: [{ conv: 'c', queuedBytes: 2 << 20 }] });
  assert.equal(r.chat?.conversationId, 'c');
  assert.equal(r.chat?.messages, 50);
  assert.ok((r.chat?.metadataKb ?? 0) > (r.chat?.textKb ?? 0));
  assert.equal(r.streams.open, 1);
  assert.ok(r.broker.rssMb > 0 && r.broker.eventLoopDelayMs.max >= 0);
  assert.ok(r.findings.some(f => /metadata/.test(f)) && r.findings.some(f => /queued/.test(f)));
  assert.equal(store.get<{ n: number }>('SELECT COUNT(*) n FROM messages')!.n, before);
});
