// MADS-074 message order, chat agents, drafts and decisions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chatOrder } from './src/chatText.ts';
import { chatAgents, inChat } from './src/chatTeam.ts';
import { savedDrafts } from './src/drafts.ts';

test('a message sent into a running turn stays below the messages already shown', () => {
  const reply = { id: 'r', seq: 10, sender: 'codex', status: 'streaming', provenance: '{}' };
  const earlier = { id: 'e', seq: 11, sender: 'claude', status: 'completed', provenance: '{}' };
  const steered = { id: 's', seq: 12, sender: 'owner', status: 'completed', provenance: JSON.stringify({ steeredInto: 'r' }) };
  assert.deepEqual(chatOrder([steered, reply, earlier]).map(m => m.id), ['r', 'e', 's']);
});

test('New chat: only agents that can work in the project are offered; the composer keeps to the chosen ones', () => {
  const state = { providers: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }, { id: 'gpt', name: 'GPT' }, { id: 'copilot', name: 'GitHub Copilot' }],
    capabilities: { claude: { available: true }, codex: { available: true }, gpt: { available: false, blocker: 'signed out' } } };
  const project = { access: { claude: { enabled: true, share: true, files: true, role: 'Lead' }, codex: { enabled: true, share: true, files: false },
    gpt: { enabled: true, share: true, files: false }, copilot: { enabled: false } } };
  const offered = chatAgents(state, project);
  assert.deepEqual(offered.map(a => a.id), ['claude', 'gpt'], 'Codex lacks folder access; Copilot is off');
  assert.equal(offered[0].role, 'Lead'); assert.equal(offered[1].status, 'unavailable');
  assert.deepEqual(inChat(['claude', 'codex', 'gpt'], { agents: ['gpt', 'claude'], roles: {} }), ['claude', 'gpt']);
  assert.deepEqual(inChat(['claude', 'codex'], undefined), ['claude', 'codex']);
});

test('drafts survive a reload without previews or a resend, and a sent draft is gone', () => {
  const box = new Map(); const store = { getItem: k => box.get(k) ?? null, setItem: (k, v) => box.set(k, v) };
  const keep = ({ resend, atts, ...d }) => ({ ...d, atts: atts.map(({ preview, ...a }) => a) });
  const first = savedDrafts(keep, store);
  first.set('c1', { text: 'half a question', atts: [{ id: 'a', name: 'x.png', preview: 'blob:1' }], resend: { source: {} }, recips: ['claude'] });
  first.set('c2', { text: 'sent soon', atts: [] }); first.delete('c2'); first.flush();
  const again = savedDrafts(keep, store);
  assert.deepEqual([...again.keys()], ['c1']);
  assert.deepEqual(again.get('c1'), { text: 'half a question', atts: [{ id: 'a', name: 'x.png' }], recips: ['claude'] });
});

test('typing writes the durable copy once after a quiet moment, not on every keystroke, and a removed draft stays removed', async () => {
  const writes = []; const store = { getItem: () => null, setItem: (k, v) => writes.push(v) };
  const d = savedDrafts(x => x, store, { delayMs: 20, maxWaitMs: 60 });
  for (let i = 1; i <= 30; i++) d.set('c1', { text: 'x'.repeat(i) });
  assert.equal(writes.length, 0, 'no synchronous write per keystroke');
  await new Promise(r => setTimeout(r, 50));
  assert.equal(writes.length, 1); assert.equal(JSON.parse(writes[0]).c1.text.length, 30);
  d.set('c1', { text: 'more' }); d.delete('c1');          // sent before the pending write runs
  await new Promise(r => setTimeout(r, 50));
  assert.equal(JSON.parse(writes.at(-1)).c1, undefined, 'a pending write cannot resurrect a sent draft');
  // continuous typing is still saved within the maximum wait
  const n = writes.length;
  for (let i = 0; i < 8; i++) { d.set('c2', { text: 'k' + i }); await new Promise(r => setTimeout(r, 15)); }
  assert.ok(writes.length > n, 'saved during continuous typing');
});

test('a saved decision is appended to project memory as a dated section, never replacing what is there', async () => {
  const { appendDecision } = await import('./src/decisions.ts');
  assert.equal(appendDecision('', '  Use Lucide icons. ', 'Dec 17, 2026', 'Icons'), '## Decisions\n- Dec 17, 2026 · from “Icons”: Use Lucide icons.\n');
  assert.equal(appendDecision('# Rules\nKeep it short.\n\n\n', 'Ship B.', 'Dec 17, 2026'), '# Rules\nKeep it short.\n\n## Decisions\n- Dec 17, 2026: Ship B.\n');
  // A later decision joins the same section, before the next heading; other text is untouched.
  assert.equal(appendDecision('## Decisions\n- A\n\n## Notes\nx\n', 'Two\nlines', 'D', 'Chat'), '## Decisions\n- A\n- D · from “Chat”: Two lines\n\n## Notes\nx\n');
  // Replacing an earlier decision rewrites its line in place; nothing contradictory is left beside it.
  const { decisionsIn } = await import('./src/decisions.ts');
  const doc = '## Decisions\n- D1: Use option A\n- D1: Keep tabs\n';
  assert.deepEqual(decisionsIn(doc), ['- D1: Use option A', '- D1: Keep tabs']);
  assert.equal(appendDecision(doc, 'Use option B', 'D2', 'Chat', '- D1: Use option A'), '## Decisions\n- D2 · from “Chat”: Use option B\n- D1: Keep tabs\n');
  assert.throws(() => appendDecision(doc, 'x', 'D2', '', '- gone'), /changed meanwhile/);
});

test('order follows the sequence the broker assigned, never the clock times or whether a reply is still running', () => {
  const running = { id: 'r', seq: 4, sender: 'claude', status: 'streaming', created_at: '2026-12-18T10:05:00Z', provenance: '{}' };
  const queuedOwner = { id: 'q', seq: 5, sender: 'owner', status: 'completed', created_at: '2026-12-18T10:01:00Z', provenance: '{}' };
  const placeholder = { id: 'p', seq: 6, sender: 'claude', status: 'queued', created_at: '2026-12-18T09:00:00Z', provenance: '{}' };
  assert.deepEqual(chatOrder([placeholder, queuedOwner, running]).map(m => m.id), ['r', 'q', 'p']);
});
