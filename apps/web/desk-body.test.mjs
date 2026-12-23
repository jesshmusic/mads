import test from 'node:test';
import assert from 'node:assert/strict';
import { assignedTask, deskBody, excerpt, touchedFiles, turnReport } from './src/deskBody.ts';
import { shownAgents } from './src/agentFilter.ts';

test('card body defaults to the task; idle always returns to the task', () => {
  assert.equal(deskBody({ live: true, files: [] }).kind, 'task');
  assert.deepEqual(deskBody({ live: true, files: [], reply: 'Working on it' }), { kind: 'reply', reply: 'Working on it' });
  assert.equal(deskBody({ live: false, files: ['a.ts'], reply: 'done' }).kind, 'task');
});

test('live turn with files shows files until a reply appears, then both', () => {
  const files = deskBody({ live: true, files: ['a.ts', 'b.ts'] });
  assert.deepEqual(files, { kind: 'files', files: ['b.ts', 'a.ts'], more: 0 });
  const both = deskBody({ live: true, files: ['a.ts'], reply: '  Fixed   the\nbug. ' });
  assert.deepEqual(both, { kind: 'files+reply', files: ['a.ts'], more: 0, reply: 'Fixed the bug.' });
  assert.equal(deskBody({ live: true, files: ['a.ts'], reply: '   ' }).kind, 'files');
});

test('file list is capped with a count of the rest and duplicates removed', () => {
  const b = deskBody({ live: true, files: ['1', '2', '3', '4', '5', '6', '1'], maxFiles: 4 });
  assert.equal(b.files.length, 4);
  assert.equal(b.more, 2);
});

test('excerpt drops code blocks and cuts long text at a word', () => {
  assert.equal(excerpt('Done.\n```js\nx=1\n```\nNext', 50), 'Done. Next');
  const long = excerpt('word '.repeat(100), 40);
  assert.ok(long.length <= 41 && long.endsWith('…'));
});

test('touchedFiles reads the recorded paths and tolerates bad provenance', () => {
  assert.deepEqual(touchedFiles(JSON.stringify({ changedPaths: ['x', 3, 'y'] })), ['x', 'y']);
  assert.deepEqual(touchedFiles('nope'), []);
  assert.deepEqual(touchedFiles(undefined), []);
});

test('agent list: only connected, live, or team agents show; a first run shows none', () => {
  const providers = [{ id: 'claude', ready: true }, { id: 'codex', state: 'Not connected' }, { id: 'gpt', state: 'Connected' }, { id: 'copilot', state: 'Not connected' }];
  assert.deepEqual(shownAgents(providers.map(p => ({ ...p, ready: false, state: 'Not connected' })), { access: {} }), []);
  const project = { access: { codex: { enabled: true, share: true }, copilot: { enabled: false, share: true } } };
  assert.deepEqual(shownAgents(providers, project).map(p => p.id), ['claude', 'codex', 'gpt']);
  assert.deepEqual(shownAgents(providers, undefined, ['copilot']).map(p => p.id), ['claude', 'gpt', 'copilot']);
});

test('a card with no linked task falls back to the agent\'s In progress task, else To do', () => {
  const t = [{ id: 'T-2', status: 'TODO', assignee: 'claude' }, { id: 'T-1', status: 'IN PROGRESS', assignee: 'claude' }, { id: 'T-3', status: 'IN PROGRESS', assignee: 'codex' }];
  assert.equal(assignedTask(t, 'claude')?.id, 'T-1');
  assert.equal(assignedTask(t.slice(0, 1), 'claude')?.id, 'T-2');
  assert.equal(assignedTask(t, 'gpt'), undefined);
});

import { agentNoticeLine, changeSnippets, turnImages } from './src/deskBody.ts';

const sys = (id, at, provenance, body = '') => ({ id, sender: 'system', created_at: at, body, provenance: JSON.stringify(provenance) });

test('a pending access request stays in chat and never opens code on the desk', () => {
  const request = sys('m1', '2026-12-18T10:00:00Z', { accessRequest: { requestedBy: 'gpt', path: 'src/a.ts', status: 'pending' } });
  assert.equal(agentNoticeLine([request], 'gpt'), undefined);
  const body = deskBody({live:true,files:['src/a.ts'],needs:[{text:'review a.ts'}],snippets:{'src/a.ts':'+ one'}});
  assert.equal(body.kind, 'files');
  assert.equal(body.changes, undefined);
  assert.equal(body.needs, undefined);
});

test('code samples show only for files the owner opened, and only when recorded', () => {
  const snippets = { 'a.ts': '- x\n+ y' };
  const closed = deskBody({ live: true, files: ['a.ts', 'b.ts'], snippets });
  assert.deepEqual(closed.withSnippet, ['a.ts']);
  assert.equal(closed.changes, undefined);
  assert.deepEqual(deskBody({ live: true, files: ['a.ts', 'b.ts'], snippets, open: ['a.ts', 'b.ts'] }).changes, [{ file: 'a.ts', snippet: '- x\n+ y' }]);
  assert.deepEqual(changeSnippets(JSON.stringify({ changeSnippets: { 'a.ts': 't', b: 3 } })), { 'a.ts': 't' });
  assert.deepEqual(changeSnippets('nope'), {});
});

test('the MADS notice is the newest one for that agent, dropped once a newer turn starts or it is old', () => {
  const msgs = [sys('1', '2026-12-18T10:00:00Z', { kind: 'studio-notice', agent: 'codex' }, 'Claude hand-off is **waiting**'),
    sys('2', '2026-12-18T10:05:00Z', { kind: 'studio-notice', agent: 'codex' }, 'Claude hand-off reached Codex.'),
    sys('3', '2026-12-18T10:06:00Z', { kind: 'studio-notice' }, 'untagged'), sys('4', '2026-12-18T10:06:00Z', { kind: 'studio-notice', agent: 'claude' }, 'for claude')];
  const at = Date.parse('2026-12-18T10:10:00Z');
  assert.equal(agentNoticeLine(msgs, 'codex', { now: at }), 'Claude hand-off reached Codex.');
  assert.equal(agentNoticeLine(msgs.slice(0, 1), 'codex', { now: at }), 'Claude hand-off is waiting');
  assert.equal(agentNoticeLine(msgs, 'codex', { since: '2026-12-18T10:07:00Z', now: at }), undefined);
  assert.equal(agentNoticeLine(msgs, 'codex', { now: at + 3_600_000 }), undefined);
  assert.equal(agentNoticeLine(msgs, 'gpt'), undefined);
  assert.equal(deskBody({ live: false, files: [], notice: 'n' }).notice, 'n');
});

test('thumbnails come from image attachments and project images in the reply, not other files or web images', () => {
  const input = { id: 'i', sender: 'owner', created_at: 't', body: '', provenance: JSON.stringify({ attachments: [{ id: 'att1', kind: 'image', name: 'shot.png' }, { id: 'att2', kind: 'text', name: 'n.txt' }] }) };
  const output = { id: 'o', sender: 'claude', created_at: 't', body: 'See ![HUD](out/hud.png) and ![web](https://x.test/a.png)', provenance: '{}' };
  const t = turnImages([input, output], 'proj1');
  assert.deepEqual(t.map(x => x.path), ['/api/attachments/att1', '/api/projects/proj1/image?path=out%2Fhud.png']);
  assert.deepEqual(turnImages([undefined], 'p'), []);
  assert.equal(deskBody({ live: false, files: [], images: t }).images.length, 2);
});

test('end-of-turn report: time, tokens in/out and files, leaving out what was not reported', () => {
  const provenance = JSON.stringify({ usage: { inputTokens: 12345, cachedInputTokens: 8000, outputTokens: 1200 } });
  assert.equal(turnReport({ startedAt: '2026-12-19T10:00:00Z', endedAt: '2026-12-19T10:02:14Z', provenance, files: 3 }),
    'Last turn · 2m 14s · 12k in (8k cached) · 1.2k out · 3 files changed');
  assert.equal(turnReport({ startedAt: '2026-12-19T10:00:00Z', endedAt: '2026-12-19T10:00:09Z', provenance: '{}', files: 1 }), 'Last turn · 9s · 1 file changed');
  assert.equal(turnReport({ provenance: '{}' }), undefined);
  assert.equal(turnReport({ provenance: 'not json' }), undefined);
});
