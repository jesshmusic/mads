import type { Usage } from './contracts.ts';

/** Account-wide utilization in two independent plan windows. */
export const CLAUDE_WINDOWS = ['fiveHour', 'weekly'] as const;
export type ClaudeWindow = typeof CLAUDE_WINDOWS[number];
export const CLAUDE_WINDOW_LABEL: Record<ClaudeWindow, string> = { fiveHour: 'Five-hour', weekly: 'Weekly' };

export interface ClaudeAllowanceWindow {
  usedPercent: number;
  /** Provider reset time, as epoch milliseconds. */
  resetsAt?: number;
}
export interface AllowanceSnapshot {
  /** Time of observation, as epoch milliseconds. */
  at: number;
  windows: Partial<Record<ClaudeWindow, ClaudeAllowanceWindow>>;
}
export type ClaudeAllowanceSnapshot = AllowanceSnapshot;

export type AllowanceAttribution = 'isolated' | 'shared' | 'unknown';
type Observation = ClaudeAllowanceWindow & { at: number };
export interface AllowanceReading {
  kind: 'measured' | 'estimated' | 'unavailable';
  /** Percentage points of the window allowance. Partial estimates carry only the observed minimum. */
  points?: number;
  issue?: 'missing' | 'reset' | 'inconsistent';
  latest?: Observation;
}
export interface AllowanceMeter {
  attribution: AllowanceAttribution;
  windows: Record<ClaudeWindow, AllowanceReading>;
}
export type ClaudeAllowanceMeter = AllowanceMeter;

const validPercent = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;
const roundPoints = (n: number) => Math.round(n * 1e6) / 1e6;

function observation(snapshot: AllowanceSnapshot | undefined, window: ClaudeWindow): Observation | undefined {
  const value = snapshot?.windows[window];
  if (!snapshot || !value || !Number.isFinite(snapshot.at) || !validPercent(value.usedPercent)) return undefined;
  const resetsAt = value.resetsAt;
  return { ...value, at: snapshot.at, resetsAt: resetsAt !== undefined && Number.isFinite(resetsAt) && resetsAt > snapshot.at ? resetsAt : undefined };
}

function measureWindow(samples: readonly (AllowanceSnapshot | undefined)[], window: ClaudeWindow, attribution: AllowanceAttribution): AllowanceReading {
  const first = observation(samples[0], window);
  const latest = observation(samples.at(-1), window);
  let issue: AllowanceReading['issue'] = first && latest ? undefined : 'missing';
  let previous = first;
  let points = 0;
  let hasEvidence = samples.length === 1 && !!first?.resetsAt;
  for (let i = 1; i < samples.length; i++) {
    const current = observation(samples[i], window);
    if (!current) continue;
    // A partial intermediate sample does not invalidate two comparable boundary readings.
    if (!current.resetsAt && i < samples.length - 1) continue;
    if (previous) {
      if (current.at < previous.at) {
        issue = 'inconsistent';
        break;
      }
      if (current.at === previous.at) {
        if (current.resetsAt !== previous.resetsAt || current.usedPercent !== previous.usedPercent) {
          issue = 'inconsistent';
          break;
        }
        if (i === samples.length - 1) issue ??= 'missing';
      } else if (!previous.resetsAt || !current.resetsAt) {
        issue ??= 'missing';
      } else if (current.resetsAt === previous.resetsAt && current.usedPercent >= previous.usedPercent) {
        points += current.usedPercent - previous.usedPercent;
        hasEvidence = true;
      } else if (current.at >= previous.resetsAt && current.resetsAt > previous.resetsAt) {
        // Keep the known draw before reset and the observed draw in the new window. The gap may contain more usage.
        points += current.usedPercent;
        hasEvidence = true;
        issue ??= 'reset';
      } else {
        issue = 'inconsistent';
        break;
      }
    }
    previous = current;
  }
  if (!first?.resetsAt || !latest?.resetsAt) issue ??= 'missing';
  if (!hasEvidence) return { kind: 'unavailable', issue: issue ?? 'missing', latest };
  return { kind: issue || attribution !== 'isolated' ? 'estimated' : 'measured', points: roundPoints(points), issue, latest };
}

/**
 * Supply chronological readings for one account. Keep the start and end slots even when the capture failed.
 * A single reading is the zero-draw baseline for an upcoming dispatch. An ended interval takes two boundary readings.
 * Declare isolation only when other work on the same plan can be ruled out.
 */
export function meterClaudeAllowance(samples: readonly (ClaudeAllowanceSnapshot | undefined)[], attribution: AllowanceAttribution = 'unknown'): ClaudeAllowanceMeter {
  return { attribution, windows: { fiveHour: measureWindow(samples, 'fiveHour', attribution), weekly: measureWindow(samples, 'weekly', attribution) } };
}

/** Normalize the two matching durations from Codex's existing account rate-limit snapshot. */
export function codexAllowanceSnapshot(rateLimit: Usage['rateLimit'], observedAt: string): AllowanceSnapshot | undefined {
  const at = Date.parse(observedAt);
  if (!rateLimit || !Number.isFinite(at)) return undefined;
  const windows: AllowanceSnapshot['windows'] = {};
  for (const reading of [rateLimit, rateLimit.secondary]) {
    if (reading?.usedPercent === undefined || !validPercent(reading.usedPercent)) continue;
    const window = reading.windowMins === 300 ? 'fiveHour' : reading.windowMins === 10_080 ? 'weekly' : undefined;
    if (!window || windows[window]) continue;
    const resetsAt = reading.resetsAt;
    windows[window] = { usedPercent: reading.usedPercent, resetsAt: resetsAt !== undefined && resetsAt < 1e12 ? resetsAt * 1_000 : resetsAt };
  }
  return Object.keys(windows).length ? { at, windows } : undefined;
}

export interface EngineerAllowanceSamples {
  attribution?: AllowanceAttribution;
  /** Chronological samples with explicit start and end slots for the completed interval. */
  samples: readonly (AllowanceSnapshot | undefined)[];
}

export function meterEngineerAllowance({ samples, attribution }: EngineerAllowanceSamples): AllowanceMeter {
  const completed = samples.length === 1 ? [samples[0], undefined] : samples;
  return meterClaudeAllowance(completed, attribution);
}

/** Compare a caller-selected comparable Claude baseline with the current run. */
export function summarizeClaudeSavings(baseline: EngineerAllowanceSamples, claude: EngineerAllowanceSamples, codex: EngineerAllowanceSamples) {
  const before = meterEngineerAllowance(baseline);
  const after = meterEngineerAllowance(claude);
  const codexMeter = meterEngineerAllowance(codex);
  const savingsFor = (window: ClaudeWindow) => {
    const previous = before.windows[window];
    const current = after.windows[window];
    return previous.kind === 'measured' && current.kind === 'measured' && previous.points !== undefined && current.points !== undefined
      ? { kind: 'measured' as const, points: roundPoints(previous.points - current.points) }
      : { kind: 'unavailable' as const };
  };
  return { baseline: before, claude: after, codex: codexMeter, savings: { fiveHour: savingsFor('fiveHour'), weekly: savingsFor('weekly') } };
}

export interface ClaudeRunBudget {
  /** Per-run draw caps in percentage points. Omit a window to leave its cap off. */
  limits: Partial<Record<ClaudeWindow, number>>;
  /** Fraction of the cap at which to warn. Defaults to 0.8. */
  warnAt?: number;
  /** Age of an acceptable boundary reading. Defaults to five minutes. */
  maxAgeMs?: number;
}
export const TRIAL_CLAUDE_LIMITS = { fiveHour: 40, weekly: 3 } as const;
export interface ClaudeBudgetSignal {
  window: ClaudeWindow;
  reason: 'warning' | 'cap' | 'missing-reading' | 'incomplete-reading' | 'plan-exhausted';
}
export interface ClaudeBudgetDecision {
  action: 'allow' | 'warn' | 'hold';
  signals: ClaudeBudgetSignal[];
}

export function validateClaudeRunBudget(budget: ClaudeRunBudget): void {
  for (const [window, limit] of Object.entries(budget.limits)) {
    if (window !== 'fiveHour' && window !== 'weekly') throw new RangeError(`Unknown Claude run budget window: ${window}.`);
    if (limit !== undefined && !validPercent(limit)) throw new RangeError('Claude run budget limits must be between 0 and 100 percentage points.');
  }
  const { warnAt = 0.8, maxAgeMs = 5 * 60_000 } = budget;
  if (!Number.isFinite(warnAt) || warnAt <= 0 || warnAt >= 1) throw new RangeError('Claude run budget warning fraction must be between 0 and 1.');
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) throw new RangeError('Claude run budget reading age must be positive.');
}

/** Evaluate only before dispatch; a hold applies to future Claude turns and does not interrupt live work. */
export function decideClaudeBudget(meter: ClaudeAllowanceMeter, budget: ClaudeRunBudget, now = Date.now()): ClaudeBudgetDecision {
  validateClaudeRunBudget(budget);
  const signals: ClaudeBudgetSignal[] = [];
  for (const window of CLAUDE_WINDOWS) {
    const limit = budget.limits[window];
    if (limit === undefined) continue;
    const reading = meter.windows[window];
    const latest = reading.latest;
    let reason: ClaudeBudgetSignal['reason'] | undefined;
    if (limit === 0 || (reading.points !== undefined && reading.points >= limit)) reason = 'cap';
    else if (!latest || latest.at > now || now - latest.at > (budget.maxAgeMs ?? 5 * 60_000)) reason = 'missing-reading';
    else if (!latest.resetsAt || latest.resetsAt <= now || reading.issue) reason = 'incomplete-reading';
    else if (latest.usedPercent === 100) reason = 'plan-exhausted';
    else if (reading.points !== undefined && reading.points >= roundPoints(limit * (budget.warnAt ?? 0.8))) reason = 'warning';
    if (reason) signals.push({ window, reason });
  }
  return { action: signals.some(signal => signal.reason !== 'warning') ? 'hold' : signals.length ? 'warn' : 'allow', signals };
}
