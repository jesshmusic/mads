// Legacy memory requests (gatekeeping audit S18): once a project's memory is MADS.md, an old-style add is saved into that
// document through the revision-checked save instead of being refused. MADS.md stays the one source of truth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { addItem, emptyMemory } from '../src/memory.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

function setup() {
  const root = tempDir('mas-legacy-mem-');
  const store = closeLater(new Store(path.join(root, 'studio.db')));
  const project = { id: 'p', name: 'P', root, folderless: true, exchangePrefix: 'PT' };
  const b = new Broker(store, { projects: [project] } as any, {} as any, { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') }, () => {}, () => {});
  const doc = b.projectDocument('p');
  b.ownerDocument('p', { expected: doc.revision, text: '# Memory\n\nOwner text.\n' });
  return { b };
}

test('A legacy add goes into MADS.md at the current revision, with no second memory store', () => {
  const { b } = setup();
  b.ownerMemory('p', { op: 'add', kind: 'rule', title: 'Spelling', text: 'American spelling.' });
  const doc = b.projectDocument('p');
  assert.match(doc.text, /Owner text\.\n\n## Spelling\nAmerican spelling\.\n$/);
  assert.equal(b.memory('p').items.length, 0, 'the legacy store is not written');
});

test('A legacy request that names an older revision is refused and changes nothing; id-based edits have nothing to act on', () => {
  const { b } = setup();
  const old = b.projectDocument('p').revision;
  b.ownerMemory('p', { op: 'add', text: 'First.' });
  assert.throws(() => b.ownerMemory('p', { op: 'add', text: 'Second.', expected: old }), /changed since you loaded/);
  assert.doesNotMatch(b.projectDocument('p').text, /Second\./);
  assert.throws(() => b.ownerMemory('p', { op: 'remove', id: 'N-1' }), /no rule or note ids/);
});

test('An agent\'s id-based legacy memory block is explained, and the saved document is kept', () => {
  const { b } = setup();
  const doc = b.projectDocument('p');
  (b as any).canEdit = () => true;
  assert.throws(() => b.updateDocument('c', 'p', 'claude', doc.revision, '```memory\n{"op":"remove","id":"N-1"}\n```'), /no item ids/);
});

test('Memory items are limited by what can be sent, not by a short fixed length, and nothing is cut silently', () => {
  const m = emptyMemory();
  assert.doesNotThrow(() => addItem(m, 'note', 'claude', { text: 'x'.repeat(3000) }));
  assert.throws(() => addItem(m, 'note', 'claude', { text: 'x'.repeat(9000) }), /too long/);
  assert.throws(() => addItem(m, 'note', 'claude', { text: 'ok', title: 't'.repeat(200) }), /too long/);
});
