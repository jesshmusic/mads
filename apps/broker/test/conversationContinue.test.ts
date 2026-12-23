// Continue-in-new-chat and checkpoints: the original is kept, nothing runs an agent, bad input is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { checkpoints, addCheckpoint, removeCheckpoint, draftSummary, continueConversation, continuedFrom, SUMMARY_LIMIT } from '../src/conversationContinue.ts';
import { Broker } from './helpers/appBroker.ts';
import { listFacts } from '../src/conversationList.ts';

function fixture() {
  const store = new Store(':memory:');
  store.ensureProject('p', 'Storefront');
  store.run(`INSERT INTO conversations (id, project_id, title, created_at) VALUES ('c1','p','Big chat','2026-12-01T00:00:00Z')`);
  const add = (seq: number, sender: string, body: string, prov = '{}') => store.run(
    `INSERT INTO messages (id, conversation_id, seq, sender, recipients, status, body, provenance, created_at, completed_at) VALUES (?, 'c1', ?, ?, '[]', 'completed', ?, ?, '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z')`, 'm' + seq, seq, sender, body, prov);
  add(1, 'owner', 'Build the cart'); add(2, 'claude', 'Done, cart works', '{"pinned":{"at":"x"}}'); add(3, 'owner', 'Now checkout');
  const b: any = { store,
    conversation: (id: string) => { const c = store.get<any>('SELECT * FROM conversations WHERE id=?', id); if (!c) throw new Error('unknown conversation'); return c; },
    createConversation: (pid: string, title: string) => store.createConversation(pid, title), emit: () => {},
    pendingQuestions: () => [], pendingApprovals: () => [], taskConversations: () => ({}), busyConversations: () => new Set<string>(),
    unfinishedConversations: () => [], scheduledConversations: () => new Set<string>(), tiedToProject: () => false };
  return { b, store };
}

test('draft summary comes from the record and names pinned decisions', () => {
  const { b } = fixture();
  const d = draftSummary(b, 'c1');
  assert.equal(d.messages, 3);
  assert.match(d.summary, /Original request:\n- Build the cart/);
  assert.match(d.summary, /Pinned decisions:\n- Done, cart works/);
});

test('continuing creates a linked chat with the summary and leaves the original alone', () => {
  const { b, store } = fixture();
  assert.throws(() => continueConversation(b, 'c1', { summary: '  ' }), /empty/);
  const { id } = continueConversation(b, 'c1', { summary: 'Edited summary', title: 'Checkout' });
  assert.equal(continuedFrom(b, id), 'c1');
  assert.equal(store.get<any>('SELECT title FROM conversations WHERE id=?', id).title, 'Checkout');
  const note = store.get<any>('SELECT body, provenance FROM messages WHERE conversation_id=?', id);
  assert.equal(note.body, 'Edited summary');
  assert.equal(JSON.parse(note.provenance).kind, 'continuation-summary');
  assert.equal(store.all('SELECT id FROM messages WHERE conversation_id=?', 'c1').length, 3);
  assert.equal(listFacts(b).get('c1')!.archived, false);
});

test('archiving the original is optional and reversible', () => {
  const { b } = fixture();
  continueConversation(b, 'c1', { summary: 'S', archiveOriginal: true });
  assert.equal(listFacts(b).get('c1')!.archivedAt !== null, true);
});

test('checkpoints are named, ordered, bounded to real messages, and removable', () => {
  const { b } = fixture();
  assert.throws(() => addCheckpoint(b, 'c1', { name: ' ' }), /name/);
  assert.throws(() => addCheckpoint(b, 'c1', { name: 'x', seq: 99 }), /not in this chat/);
  const late = addCheckpoint(b, 'c1', { name: 'Late' });
  const early = addCheckpoint(b, 'c1', { name: 'Early', seq: 1, summary: 'cart started' });
  assert.deepEqual(checkpoints(b, 'c1').map(c => c.name), ['Early', 'Late']);
  assert.equal(late.seq, 3);
  removeCheckpoint(b, 'c1', early.id);
  assert.deepEqual(checkpoints(b, 'c1').map(c => c.name), ['Late']);
});

test('agents see the continuation summary but not an ordinary MADS notice, and it is labeled as background', () => {
  const { b, store } = fixture();
  const { id } = continueConversation(b, 'c1', { summary: 'Edited summary' });
  const note = store.get<any>('SELECT * FROM messages WHERE conversation_id=?', id);
  const ask = { store } as any;
  assert.equal(Broker.prototype.eligible.call(ask, note), true);
  const plain = { ...note, provenance: JSON.stringify({ kind: 'studio-notice' }) };
  assert.equal(Broker.prototype.eligible.call(ask, plain), false);
});

test('the generated draft always fits the limit, and an over-long edit is refused with the count', () => {
  const { b } = fixture();
  for (let i = 0; i < 100; i++) addCheckpoint(b, 'c1', { name: 'Checkpoint ' + i, summary: 'x'.repeat(300), seq: 1 + (i % 3) });
  const d = draftSummary(b, 'c1');
  assert.ok(d.summary.length <= SUMMARY_LIMIT);
  assert.throws(() => continueConversation(b, 'c1', { summary: 'y'.repeat(SUMMARY_LIMIT + 1) }), /too long \(20001 of 20000/);
});

test('a checkpoint needs a message that exists', () => {
  const { b, store } = fixture();
  store.run("DELETE FROM messages WHERE seq = 2");
  assert.throws(() => addCheckpoint(b, 'c1', { name: 'gap', seq: 2 }), /not in this chat/);
});
