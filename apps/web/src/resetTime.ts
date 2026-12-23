/** Allowance reset times for the usage bars (MADS-054). Provider-reported times only; nothing is estimated. */

/** A provider timestamp in epoch seconds or milliseconds, as milliseconds. */
export function epochMs(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n < 1e12 ? n * 1000 : n;
}

/** "2h 15m", "3d 4h", "12m", "under a minute". */
export function countdown(ms: number): string {
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return 'under a minute';
  const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
  return d ? `${d}d${h ? ` ${h}h` : ''}` : h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`;
}

/**
 * "Resets today at 4:30 PM (in 2h 15m)" in the owner's local time zone, or "Reset time unavailable"
 * when the provider reported no reset or the reported one has already passed.
 */
export function resetLabel(at: number | undefined, now = Date.now()): string {
  if (!at || !Number.isFinite(at) || at <= now) return 'Reset time unavailable';
  const when = new Date(at), today = new Date(now);
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayStart(when) - dayStart(today)) / 86400000);
  const time = when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const day = days === 0 ? 'today' : days === 1 ? 'tomorrow'
    : when.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return `Resets ${day} at ${time} (in ${countdown(at - now)})`;
}
