// Who can implement in a project now, with allowance and availability: facts for the lead's planning. Dispatch still checks
// live eligibility and paths.
import { POOL_OF, type PoolId, type PoolState } from './pools.ts';
import { capacity, type Live, type Routing } from './routing.ts';

export function buildEngineers({ routing, approved, pools, now }: { routing: Routing; approved: readonly Live[]; pools: Readonly<Record<PoolId, PoolState>>; now: number }) {
  return routing.candidates.filter(c => c.files && c.edit && approved.includes(c.id) &&
    routing.options.assignments.implementation.includes(c.id)).map(c => {
    const pool = POOL_OF[c.id];
    const state = pools[pool];
    const suspended = !!state && (state.status === 'exhausted' || state.status === 'rate_limited') &&
      (state.until === undefined || state.until > now);
    const block = c.block ?? (suspended ? (state.status === 'rate_limited' ? 'Pool rate limited' : 'Pool allowance exhausted') :
      (capacity(c, routing.options, now).reserved ? 'Implementation allowance reserved' : null));
    return {
      id: c.id, points: c.points, accepted: c.accepted ?? 0, pending: c.pending ?? 0,
      short: c.short && (!c.short.reset || c.short.reset > now) ? c.short.remaining : null,
      week: c.week && (!c.week.reset || c.week.reset > now) ? c.week.remaining : null,
      ready: c.ready && !block, busy: c.busy, pool, suspendedUntil: suspended ? state.until ?? null : null, block,
    };
  });
}
