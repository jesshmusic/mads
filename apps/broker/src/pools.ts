// Subscription pools and failure classification (docs/MADS_Autonomous_Production_System.md §17-19).
// Claude runs on the owner's Claude plan; Codex and GPT share the ChatGPT plan. A usage-limit failure suspends the whole
// pool until its reported reset, so MADS does not call it again before then. Nothing here bypasses a provider limit.
import type { AgentId } from './contracts.ts';

export type PoolId = 'claude' | 'chatgpt';
export const POOL_OF: Record<AgentId, PoolId> = { claude: 'claude', codex: 'chatgpt', gpt: 'chatgpt' } as Record<AgentId, PoolId>;
export const POOL_LABEL: Record<PoolId, string> = { claude: 'Claude plan', chatgpt: 'ChatGPT plan (GPT and Codex)' };
export const POOL_AGENTS: Record<PoolId, AgentId[]> = { claude: ['claude'] as AgentId[], chatgpt: ['codex', 'gpt'] as AgentId[] };

export type FailKind = 'quota' | 'rate' | 'network' | 'auth' | 'other';
export interface Failure { kind: FailKind; /** epoch ms when the pool may be used again (quota, rate) */ until?: number; /** the reset came from the provider's message */ known?: boolean }

/** After a reset, wait this much longer: provider clocks and rounding ("resets 5pm") are not exact. */
export const RESET_GRACE_MS = 2 * 60_000;
/** A usage limit with no readable reset time: try again after this long. */
export const UNKNOWN_RESET_MS = 60 * 60_000;

const QUOTA = /(session|weekly|daily|usage|plan|5-hour|message|monthly) limit|hit your .{0,20}limit|out of (extra )?usage|usage_limit|limit reached|exceeded your (current )?quota|insufficient_quota|rateLimitReached|no more (messages|usage)/i;
const AUTH = /\b401\b|unauthori[sz]ed|not (logged|signed) in|log ?in (again|required)|authentication (failed|required|error)|invalid (api key|token|credentials)|session expired|please (sign|log) in/i;
const RATE = /\b429\b|rate.?limit|too many requests|\b529\b|overloaded|try again later|retry after/i;
const NETWORK = /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|fetch failed|timed? ?out|connection (closed|reset|error)|\b50[234]\b/i;

/** Offset (ms) of a time zone from UTC at an instant: local wall clock minus UTC. */
function tzOffset(at: number, tz: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(new Date(at)).filter(x => x.type !== 'literal').map(x => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000;
}
/** Epoch ms of a wall-clock time in a time zone (undefined zone = this computer's). */
function zoned(y: number, mo: number, d: number, h: number, mi: number, tz?: string): number {
  if (!tz) return new Date(y, mo, d, h, mi, 0, 0).getTime();
  const guess = Date.UTC(y, mo, d, h, mi);
  let t = guess - tzOffset(guess, tz); t = guess - tzOffset(t, tz);
  return t;
}
/** Today's date in a zone (or local), as [y, m, d]. */
function today(now: number, tz?: string): [number, number, number] {
  if (!tz) { const d = new Date(now); return [d.getFullYear(), d.getMonth(), d.getDate()]; }
  const d = new Date(now + tzOffset(now, tz)); return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * The reset time in a provider message, as epoch ms. Understands "resets 5pm (America/New_York)", "resets 5:30 pm",
 * "resets Dec 15, 5pm (Europe/London)", "try again at 5:12 PM", "try again in 2 hours 13 minutes", "in 45 min",
 * "retry after 30 seconds", and ISO or epoch-seconds "resets_at" values.
 */
export function parseReset(text: string, now = Date.now()): number | undefined {
  const iso = /(?:reset|until|retry|again)\w*["':\s=]+(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2}))/i.exec(text);
  if (iso) { const t = Date.parse(iso[1]); if (!isNaN(t)) return t; }
  const epoch = /resets?_?at["':\s=]+(\d{10})\b/i.exec(text);
  if (epoch) return Number(epoch[1]) * 1000;
  const rel = /(?:in|after)\s+((?:\d+\s*(?:d|days?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?)[\s,and]*)+)/i.exec(text);
  if (rel && /(again|retry|reset|available|wait)/i.test(text)) {
    let ms = 0;
    for (const [, n, u] of rel[1].matchAll(/(\d+)\s*(d|h|m|s)/gi)) ms += Number(n) * ({ d: 86400_000, h: 3600_000, m: 60_000, s: 1000 } as any)[u.toLowerCase()];
    if (ms > 0) return now + ms;
  }
  const abs = /(?:resets?|again at|available at|until)\s+(?:on\s+)?(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([A-Za-z_]+\/[A-Za-z_\/]+|UTC)\))?/i.exec(text);
  if (abs && (abs[5] || abs[4])) {
    let h = Number(abs[3]) % 12; const mi = Number(abs[4] ?? 0);
    if (!abs[5]) h = Number(abs[3]); else if (abs[5].toLowerCase() === 'pm') h += 12;
    const tz = abs[6]; let zone: string | undefined;
    try { if (tz) { new Intl.DateTimeFormat('en-US', { timeZone: tz }); zone = tz; } } catch { zone = undefined; }
    let [y, mo, d] = today(now, zone);
    if (abs[1]) { mo = MONTHS.indexOf(abs[1].toLowerCase()); d = Number(abs[2]); }
    let t = zoned(y, mo, d, h, mi, zone);
    if (abs[1] && t < now - 86400_000) t = zoned(y + 1, mo, d, h, mi, zone);
    if (!abs[1] && t <= now) t = zoned(y, mo, d + 1, h, mi, zone);
    return t;
  }
  return undefined;
}

/** What a failed run's error means for scheduling. */
export function classifyFailure(error: string, now = Date.now()): Failure {
  const e = String(error ?? '');
  if (QUOTA.test(e)) { const t = parseReset(e, now); return t ? { kind: 'quota', until: t + RESET_GRACE_MS, known: true } : { kind: 'quota', until: now + UNKNOWN_RESET_MS }; }
  if (AUTH.test(e)) return { kind: 'auth' };
  if (RATE.test(e)) { const t = parseReset(e, now); return { kind: 'rate', until: t ? Math.max(t, now + 30_000) : now + 2 * 60_000, known: !!t }; }
  if (NETWORK.test(e)) return { kind: 'network', until: now + 60_000 };
  return { kind: 'other' };
}

/** unreachable: a network failure. MADS waits until `until` before starting automatic work again; owner messages still go. */
export interface PoolState { status: 'available' | 'exhausted' | 'rate_limited' | 'unreachable' | 'auth'; until?: number; known?: boolean; reason?: string; at?: string }
/** 12-hour local time for notices, e.g. "5:02 PM". */
export const clock = (t: number) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
