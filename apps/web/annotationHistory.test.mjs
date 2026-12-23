// Annotation undo/redo: one step per action, bounded, redo dropped by a new action, vectors only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHistory, commit, undo, redo, canUndo, canRedo, amend } from './src/content/annotation/annotationHistory.ts';

test('one commit is one undo step and redo restores it', () => {
  let h = createHistory([]);
  const a = [{ id: 'a' }], ab = [{ id: 'a' }, { id: 'b' }];
  h = commit(h, a); h = commit(h, ab);
  assert.equal(h.past.length, 2);
  h = undo(h); assert.deepEqual(h.present, a);
  h = redo(h); assert.equal(h.present, ab);
  assert.equal(canRedo(h), false);
});
test('a new action after undo clears redo', () => {
  let h = commit(commit(createHistory([]), [1]), [1, 2]);
  h = undo(h); assert.equal(canRedo(h), true);
  h = commit(h, [1, 3]); assert.equal(canRedo(h), false); assert.deepEqual(h.present, [1, 3]);
});
test('history is bounded and keeps the newest steps', () => {
  let h = createHistory([]);
  for (let i = 1; i <= 250; i++) h = commit(h, [i]);
  assert.equal(h.past.length, 200);
  for (let i = 0; i < 500; i++) h = undo(h);
  assert.deepEqual(h.present, [50]);   // 250 commits, 200 kept past states: oldest is 50
  assert.equal(canUndo(h), false);
});
test('no-op commits and empty undo/redo change nothing; unchanged objects are shared', () => {
  const h0 = createHistory([{ id: 'a' }]);
  assert.equal(commit(h0, h0.present), h0); assert.equal(undo(h0), h0); assert.equal(redo(h0), h0);
  const obj = h0.present[0];
  const h1 = commit(h0, [obj, { id: 'b' }]);
  assert.equal(h1.past[0][0], h1.present[0]);   // structural sharing, no copies
});
test('amend folds a burst into one step', () => {
  let h = commit(createHistory([]), [1]);
  h = amend(h, [2]); h = amend(h, [3]);
  assert.equal(h.past.length, 1); assert.deepEqual(h.present, [3]);
});
