import assert from 'node:assert/strict';
import test from 'node:test';
import { ClaudeAdapter } from '../src/adapters/claude.ts';
import { decideClaudeBudget, meterClaudeAllowance, TRIAL_CLAUDE_LIMITS, validateClaudeRunBudget, type ClaudeAllowanceSnapshot } from '../src/allowance.ts';

const start = Date.parse('2026-12-15T14:00:00Z');
const minute = 60_000;
const shortReset = start + 120 * minute;
const weekReset = start + 5 * 24 * 60 * minute;
const budget = { limits: TRIAL_CLAUDE_LIMITS };

function snapshot(at: number, fiveHour: number, weekly: number, resetsAt = shortReset): ClaudeAllowanceSnapshot {
  return { at, windows: { fiveHour: { usedPercent: fiveHour, resetsAt }, weekly: { usedPercent: weekly, resetsAt: weekReset } } };
}

test('normalizes actual /usage fields from one observation and ignores model-specific limits', () => {
  const usage = ClaudeAdapter.parseUsage([
    'Current session: 51% used · resets Dec 15, 11am (America/New_York)',
    'Current week (all models): 58.5% used · resets Dec 20, 9am (America/New_York)',
    'Current week (Fable): 90% used',
  ].join('\n'))!;
  const reading = ClaudeAdapter.allowanceSnapshot({ ...usage, at: new Date(start).toISOString() });
  assert.deepEqual(reading, snapshot(start, 51, 58.5));
  assert.equal(ClaudeAdapter.allowanceSnapshot({ ...usage, at: 'invalid' }), undefined);
  assert.equal(ClaudeAdapter.allowanceSnapshot(undefined), undefined);
});

test('subtracts the starting utilization separately for each window and shows attribution uncertainty', () => {
  const readings = [snapshot(start, 61, 40), snapshot(start + minute, 91, 47)];
  const measured = meterClaudeAllowance(readings, 'isolated');
  assert.equal(measured.windows.fiveHour.points, 30);
  assert.equal(measured.windows.weekly.points, 7);
  assert.equal(measured.windows.weekly.kind, 'measured');
  assert.equal(meterClaudeAllowance(readings, 'shared').windows.weekly.kind, 'estimated');
  assert.equal(meterClaudeAllowance(readings).windows.weekly.kind, 'estimated');
});

test('allows a fresh baseline, warns near the cap, and holds at either cap', () => {
  const before = snapshot(start, 20, 11.6);
  assert.equal(decideClaudeBudget(meterClaudeAllowance([before]), budget, start).action, 'allow');
  const warning = snapshot(start + minute, 25, 14);
  assert.deepEqual(decideClaudeBudget(meterClaudeAllowance([before, warning]), budget, warning.at), {
    action: 'warn', signals: [{ window: 'weekly', reason: 'warning' }],
  });
  const capped = snapshot(start + minute, 60, 14.6);
  assert.deepEqual(decideClaudeBudget(meterClaudeAllowance([before, capped]), budget, capped.at), {
    action: 'hold', signals: [{ window: 'fiveHour', reason: 'cap' }, { window: 'weekly', reason: 'cap' }],
  });
});

test('holds with stale, expired, missing, or exhausted meters when their cap is configured', () => {
  const baseline = meterClaudeAllowance([snapshot(start, 20, 100)]);
  const weekly = { limits: { weekly: 3 } };
  assert.equal(decideClaudeBudget(baseline, weekly, start).signals[0]?.reason, 'plan-exhausted');
  assert.equal(decideClaudeBudget(baseline, weekly, start + 6 * minute).signals[0]?.reason, 'missing-reading');
  assert.equal(decideClaudeBudget(meterClaudeAllowance([]), weekly, start).signals[0]?.reason, 'missing-reading');
  const expired = decideClaudeBudget(baseline, { limits: { fiveHour: 40 }, maxAgeMs: 180 * minute }, shortReset);
  assert.equal(expired.signals[0]?.reason, 'incomplete-reading');
  assert.equal(decideClaudeBudget(baseline, { limits: {} }, start).action, 'allow');
  assert.equal(decideClaudeBudget(meterClaudeAllowance([]), { limits: { weekly: 0 } }, start).signals[0]?.reason, 'cap');
  assert.throws(() => validateClaudeRunBudget({ limits: { weekly: -1 } }), RangeError);
  const invalidWindows = { weekly: 3, session: 40 };
  assert.throws(() => validateClaudeRunBudget({ limits: invalidWindows }), RangeError);
  assert.throws(() => validateClaudeRunBudget({ limits: {}, warnAt: 1 }), RangeError);
});
