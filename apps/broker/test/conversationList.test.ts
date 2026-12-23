// Conversation list (research option B): last-activity order, pins, reversible archive, unread and search.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { listFacts, setArchived, searchConversations, moveConversation, type ListHost } from '../src/conversationList.ts';

function fixture() {
  const store = new Store(':memory:');
  store.ensureProject('p', 'Storefront'); store.ensureProject('q', 'Studio');
  const questions: { conversationId: string }[] = [], approvals: { conversationId: string }[] = [];
  const links: Record<string, Record<string, string>> = { p: {}, q: {} };
  const tied = new Set<string>();   // Pro's unfinished records (Broker.tiedToProject)
  const busy = new Set<string>();   // the broker's outstanding-work set (Broker.busyConversations): runs, waiting turns, jobs, verifications
  const host: ListHost = {
    store, unfinishedConversations: () => [], scheduledConversations: () => new Set(), tiedToProject: id => tied.has(id),
    conversation(id) { const c = store.get<any>('SELECT * FROM conversations WHERE id=?', id); if (!c) throw new Error('unknown conversation'); return c; },
    pendingQuestions: () => questions, pendingApprovals: () => approvals, taskConversations: pid => links[pid] ?? {}, busyConversations: () => new Set([...busy, ...store.all<{ id: string }>(`SELECT conversation_id id FROM runs WHERE status IN ('queued','running')`).map(r => r.id)]),
  };
  const conv = (id: string, title: string, created: string, pid = 'p') =>
    store.run(`INSERT INTO conversations (id, project_id, title, created_at) VALUES (?, ?, ?, ?)`, id, pid, title, created);
  let n = 0;
  const msg = (cid: string, seq: number, sender: string, body: string, at: string, status = 'completed') =>
    store.run(`INSERT INTO messages (id, conversation_id, seq, sender, recipients, status, body, created_at, completed_at) VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?)`,
      'm' + (++n), cid, seq, sender, status, body, at, status === 'completed' || status === 'imported' ? at : null);
  const id = (cid: string, seq: number) => store.get<{ id: string }>('SELECT id FROM messages WHERE conversation_id=? AND seq=?', cid, seq)!.id;
  const run = (cid: string, status: string, at: string, ended?: string) =>
    store.run(`INSERT INTO runs (id, conversation_id, agent, status, input_message_id, output_message_id, mode, created_at, started_at, ended_at)
      VALUES (?, ?, 'claude', ?, 'i', 'o', 'direct', ?, ?, ?)`, 'r' + (++n), cid, status, at, at, ended ?? null);
  return { store, host, conv, msg, run, id, questions, approvals, links, busy, tied };
}

test('archive never cancels, and actionable activity restores the chat', () => {
  const f = fixture(); f.conv('a', 'A', '2026-12-01T00:00:00Z');
  f.run('a', 'running', '2026-12-01T01:00:00Z');
  setArchived(f.host, 'a', true);
  assert.equal(f.store.get<any>(`SELECT status FROM runs WHERE conversation_id='a'`).status, 'running');   // never cancelled
  assert.equal(listFacts(f.host).get('a')!.archived, false, 'active work shows the chat again');
  f.store.run(`UPDATE runs SET status='completed', ended_at='2026-12-01T02:00:00Z'`);
  setArchived(f.host, 'a', true);
  assert.equal(listFacts(f.host).get('a')!.archived, true);
  f.approvals.push({ conversationId: 'a' });   // a waiting approval no longer keeps an archived chat in the list
  assert.equal(listFacts(f.host).get('a')!.archived, true);
  f.approvals.length = 0;
  f.msg('a', 1, 'codex', 'New reply', '2999-01-01T00:00:00Z');   // activity after archiving restores it
  assert.equal(listFacts(f.host).get('a')!.archived, false);
  setArchived(f.host, 'a', false); assert.equal(listFacts(f.host).get('a')!.archivedAt, null);
});

test('search ranks task ID and title before message text, stays in the project unless asked, and escapes wildcards', () => {
  const f = fixture();
  f.conv('r', 'Reminder rules', '2026-12-01T00:00:00Z'); f.conv('s', 'Product search', '2026-12-01T00:00:00Z');
  f.conv('t', 'Search', '2026-12-01T00:00:00Z'); f.conv('o', 'Other project chat', '2026-12-01T00:00:00Z', 'q');
  f.links.p['SF-214'] = 's';
  f.msg('r', 1, 'claude', 'We should use the last valid day of the month for reminders.', '2026-12-01T00:01:00Z');
  f.msg('o', 1, 'claude', 'Use the last valid day here too.', '2026-12-01T00:01:00Z');
  f.msg('s', 1, 'claude', 'Coverage is 100% now', '2026-12-01T00:01:00Z');
  assert.deepEqual(searchConversations(f.host, 'sf-214', 'p').map(h => [h.conversationId, h.match]), [['s', 'task']]);
  assert.deepEqual(searchConversations(f.host, 'search', 'p').map(h => h.conversationId), ['t', 's']);   // exact title first
  const body = searchConversations(f.host, 'last valid day', 'p');
  assert.deepEqual(body.map(h => [h.conversationId, h.match, h.seq]), [['r', 'message', 1]]);
  assert.match(body[0].excerpt!, /last valid day/);
  assert.deepEqual(searchConversations(f.host, 'last valid day', null).map(h => h.conversationId).sort(), ['o', 'r']);
  assert.deepEqual(searchConversations(f.host, '%', 'p').map(h => h.conversationId), ['s']);   // a literal percent sign
  assert.deepEqual(searchConversations(f.host, '   ', 'p'), []);
});

test('move to project: a chat is reorganized freely; running work, approvals, task chats and unfinished project work stay', () => {
  const f = fixture();
  const at = (id: string) => f.store.get<any>('SELECT project_id FROM conversations WHERE id=?', id).project_id;
  f.conv('a', 'A', '2026-12-01T00:00:00Z');
  assert.throws(() => moveConversation(f.host, 'a', 'nope'), /No such project/);
  f.approvals.push({ conversationId: 'a' });
  assert.throws(() => moveConversation(f.host, 'a', 'q'), /approval waiting/);
  f.approvals.length = 0; f.busy.add('a');
  assert.throws(() => moveConversation(f.host, 'a', 'q'), /still running/);
  f.busy.clear(); f.links.p.T1 = 'a';
  assert.throws(() => moveConversation(f.host, 'a', 'q'), /task on this project/);
  delete f.links.p.T1;
  f.store.run(`INSERT INTO exchanges (id, conversation_id, status, folder, request_sha, created_at, updated_at) VALUES ('x1','a','awaiting_work','f','s','x','x')`);
  assert.throws(() => moveConversation(f.host, 'a', 'q'), /unfinished project work/);
  f.store.run(`UPDATE exchanges SET status='imported'`);
  f.tied.add('a');
  assert.throws(() => moveConversation(f.host, 'a', 'q'), /unfinished project work/);
  assert.equal(at('a'), 'p', 'nothing moved while refused');
  // A waiting question carries no authority, and finished records no longer act for the project: organizing the chat is allowed.
  f.tied.clear();
  f.questions.push({ conversationId: 'a' });
  moveConversation(f.host, 'a', 'q');
  assert.equal(at('a'), 'q');
  moveConversation(f.host, 'a', 'q');   // same project: no change
  assert.equal(at('a'), 'q');
});

test('move to project: a chat moves only when no file it uses or lends would be stranded', () => {
  const f = fixture();
  const at = (id: string) => f.store.get<any>('SELECT project_id FROM conversations WHERE id=?', id).project_id;
  f.conv('a', 'A', '2026-12-01T00:00:00Z'); f.conv('b', 'B', '2026-12-01T00:00:00Z');
  const file = (id: string, conv: string) => f.store.run(`INSERT INTO attachments (id, conversation_id, name, mime, kind, size, path, created_at) VALUES (?, ?, 'n.txt', 'text/plain', 'text', 1, 'x', 'x')`, id, conv);
  const uses = (id: string, conv: string, seq: number, att: string) => f.store.run(`INSERT INTO messages (id, conversation_id, seq, sender, recipients, status, body, provenance, created_at) VALUES (?, ?, ?, 'owner', '[]', 'completed', 'see', ?, 'x')`,
    id, conv, seq, JSON.stringify({ attachments: [{ id: att }] }));
  file('att_b', 'b'); uses('m1', 'a', 1, 'att_b');
  assert.throws(() => moveConversation(f.host, 'a', 'q'), /files from other chats/);
  f.store.run("DELETE FROM messages WHERE id='m1'");
  file('att_a', 'a'); uses('m2', 'a', 2, 'att_a'); uses('m3', 'b', 3, 'att_a');
  assert.throws(() => moveConversation(f.host, 'a', 'q'), /Other chats in this project use files/);
  assert.equal(at('a'), 'p');
  f.store.run("DELETE FROM messages WHERE id='m3'");
  moveConversation(f.host, 'a', 'q');   // its own file goes with it
  assert.equal(at('a'), 'q');
});
