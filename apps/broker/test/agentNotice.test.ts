// A MADS note about one agent carries that agent in provenance, so its workstation card can show it; plain notes stay untagged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { agentNotice } from '../src/agentNotice.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

test('agentNotice posts the usual system note tagged with the agent; Broker.notice stays untagged', () => {
  const root = tempDir('mas-notice-');
  const store = closeLater(new Store(path.join(root, 'studio.db')));
  const b = new Broker(store, { projects: [{ id: 'p', name: 'P', root, exchangePrefix: 'PT' }] } as any, {} as any, { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') }, () => {}, () => {});
  const conv = b.createConversation('p', 'T');
  const seen: string[] = [];
  const emit = b.emit.bind(b); b.emit = ((c: string, r: unknown, type: string, payload: unknown) => { seen.push(type); return emit(c, r as any, type, payload as any); }) as typeof b.emit;
  agentNotice(b, conv, 'codex', 'Claude hand-off waiting.');
  b.notice(conv, 'General note');
  const notes = store.all<{ sender: string; body: string; provenance: string }>(`SELECT sender, body, provenance FROM messages WHERE conversation_id=? ORDER BY seq`, conv);
  assert.deepEqual(notes.map(n => [n.sender, n.body, JSON.parse(n.provenance).agent]), [['system', 'Claude hand-off waiting.', 'codex'], ['system', 'General note', undefined]]);
  assert.equal(JSON.parse(notes[0].provenance).kind, 'studio-notice');
  assert.deepEqual(seen, ['message.committed', 'message.committed']);
});
