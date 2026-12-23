import test from 'node:test';
import assert from 'node:assert/strict';
import { toggle, range, prune } from './src/listSelection.ts';

const rows = ['a', 'b', 'c', 'd', 'e'];

test('toggle adds and removes one ID', () => {
  assert.deepEqual(toggle([], 'a'), ['a']);
  assert.deepEqual(toggle(['a', 'c'], 'a'), ['c']);
});

test('range selects the visible rows between anchor and click in either direction, keeping earlier picks', () => {
  assert.deepEqual(range([], rows, 'b', 'd'), ['b', 'c', 'd']);
  assert.deepEqual(range([], rows, 'd', 'b'), ['b', 'c', 'd']);
  assert.deepEqual(range(['a'], rows, 'c', 'd'), ['a', 'c', 'd']);
  assert.deepEqual(range(['c'], rows, 'b', 'd'), ['c', 'b', 'd']);
});

test('range without a usable anchor toggles the clicked row', () => {
  assert.deepEqual(range([], rows, null, 'c'), ['c']);
  assert.deepEqual(range(['c'], rows, 'gone', 'c'), []);
  assert.deepEqual(range([], rows, 'a', 'missing'), ['missing']);
});

test('prune drops rows that are no longer visible and keeps identity when unchanged', () => {
  const sel = ['a', 'c'];
  assert.equal(prune(sel, rows), sel);
  assert.deepEqual(prune(sel, ['a', 'b']), ['a']);
  assert.deepEqual(prune(sel, []), []);
});
