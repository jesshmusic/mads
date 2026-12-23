// No time limits by default; five agents at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults } from '../src/routing.ts';
import { budgetStop } from '../src/team.ts';
import { Broker } from './helpers/appBroker.ts';

test('team defaults: five agents at once and no minutes limit; a time limit still stops when set', () => {
  assert.equal(defaults.parallel, 5);
  assert.equal(defaults.minutes, 0);
  const r = { started: 0, calls: [], budget: { ...defaults } };
  assert.equal(budgetStop(r, 10 * 24 * 3600_000), false);
  assert.equal(budgetStop({ ...r, budget: { ...defaults, minutes: 30 } }, 31 * 60_000), true);
  assert.equal(budgetStop({ ...r, budget: { ...defaults, calls: 1 }, calls: [1] }, 1), true);
});

test('each project may run five agent turns at once unless the owner chose otherwise', () => {
  assert.equal(Broker.PROJECT_SLOTS_DEFAULT, 5);
});
