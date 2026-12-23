// In-chat search and windowed history (owner review, 2026-12-19).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { searchInChat, messagesAround, messagesAfter, PAGE } from '../src/conversationSearch.ts';

function fixture(n = 300) {
  const store = new Store(':memory:');
  store.ensureProject('p', 'P');
  store.run(`INSERT INTO conversations (id, project_id, title, created_at) VALUES ('c','p','Chat','2026-12-01T00:00:00Z')`);
  for (let i = 1; i <= n; i++) store.run(`INSERT INTO messages (id, conversation_id, seq, sender, recipients, status, body, created_at, completed_at) VALUES (?, 'c', ?, 'owner', '[]', 'completed', ?, 't', 't')`,
    'm' + i, i, i % 100 === 0 ? `dispatcher note ${i} with 50% off_` : `message ${i}`);
  const b: any = { store, conversation: (id: string) => { const c = store.get<any>('SELECT * FROM conversations WHERE id=?', id); if (!c) throw new Error('unknown'); return c; } };
  return b;
}

test('search finds every match with its position, newest first, treating % and _ literally', () => {
  const b = fixture();
  assert.deepEqual(searchInChat(b, 'c', 'dispatcher').hits.map(h => h.seq), [300, 200, 100]);
  assert.deepEqual(searchInChat(b, 'c', '50% off_').hits.map(h => h.seq), [300, 200, 100]);
  assert.deepEqual(searchInChat(b, 'c', '%').hits.map(h => h.seq), [300, 200, 100]);
  assert.deepEqual(searchInChat(b, 'c', '  ').hits, []);
  assert.equal(searchInChat(b, 'c', 'message', 5).truncated, true);
});

test('a window around an old position opens without loading the pages between', () => {
  const b = fixture();
  const w = messagesAround(b, 'c', 100);
  assert.equal(w.messages.length, PAGE); assert.equal(w.messages[0].seq, 61); assert.equal(w.messages.at(-1)!.seq, 140);
  assert.deepEqual([w.older, w.newer], [true, true]);
  const top = messagesAround(b, 'c', 3); assert.equal(top.messages[0].seq, 1); assert.equal(top.older, false);
  const end = messagesAround(b, 'c', 300); assert.equal(end.messages.at(-1)!.seq, 300); assert.equal(end.newer, false);
  assert.throws(() => messagesAround(b, 'c', 0), /Invalid/);
});

test('reading forward from a window reaches the newest message', () => {
  const b = fixture();
  let at = 140, more = true, pages = 0;
  while (more) { const r = messagesAfter(b, 'c', at); at = r.messages.at(-1)!.seq; more = r.newer; pages++; }
  assert.equal(at, 300); assert.equal(pages, 2);
});
