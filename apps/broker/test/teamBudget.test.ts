// Dispatcher phase 4 (design §6.3): the Team time budget counts active minutes, the union of running turns.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults } from '../src/routing.ts';
import { budgetStop } from '../src/team.ts';

const M = 60_000;
test('budgetStop uses active minutes when given, and wall time otherwise', () => {
  const r = { started: 0, calls: [], budget: { ...defaults, minutes: 30 } as any };
  assert.equal(budgetStop(r, 120 * M, 20 * M), false, 'two hours since the start, but only 20 active minutes');
  assert.equal(budgetStop(r, 120 * M, 30 * M), true);
  assert.equal(budgetStop(r, 120 * M), true, 'without turn data: the earlier wall-time rule');
});
