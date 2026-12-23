import test from 'node:test';
import assert from 'node:assert/strict';
import { addSnippet, capSnippet, claudeEditSnippet, codexChangeSnippet, SNIPPET_FILES, SNIPPET_LINES } from '../src/changeSnippets.ts';

test('snippets are capped by lines and say so', () => {
  const long = capSnippet(Array.from({ length: 100 }, (_, i) => 'l' + i).join('\n'));
  assert.equal(long.split('\n').length, SNIPPET_LINES + 1);
  assert.ok(long.endsWith('(cut)'));
  assert.equal(capSnippet('a\nb\n'), 'a\nb');
});

test('Claude Edit, MultiEdit and Write inputs become -/+ lines', () => {
  assert.equal(claudeEditSnippet('Edit', { old_string: 'a', new_string: 'b\nc' }), '- a\n+ b\n+ c');
  assert.equal(claudeEditSnippet('Write', { content: 'x\ny' }), '+ x\n+ y');
  assert.equal(claudeEditSnippet('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] }), '- a\n+ b\n@@\n- c\n+ d');
  assert.equal(claudeEditSnippet('Edit', {}), undefined);
  assert.equal(claudeEditSnippet('Bash', { command: 'ls' }), undefined);
});

test('Codex fileChange diffs are kept; added files without a diff header get + marks', () => {
  assert.equal(codexChangeSnippet({ path: 'a', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b\n' }), '@@ -1 +1 @@\n-a\n+b');
  assert.equal(codexChangeSnippet({ path: 'a', kind: { type: 'add' }, diff: 'hello' }), '+ hello');
  assert.equal(codexChangeSnippet({ path: 'a' }), undefined);
});

test('only the newest few files keep a snippet, and a re-edit replaces the old one', () => {
  const m: Record<string, string> = {};
  for (let i = 0; i < SNIPPET_FILES + 3; i++) addSnippet(m, 'f' + i, 's' + i);
  assert.equal(Object.keys(m).length, SNIPPET_FILES);
  assert.ok(!('f0' in m) && 'f14' in m);
  addSnippet(m, 'f5', 'new'); assert.equal(m.f5, 'new');
  addSnippet(m, 'g', undefined); assert.ok(!('g' in m));
});
