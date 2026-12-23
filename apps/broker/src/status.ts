// The answer to /status, from MADS's own records: no agent turn is used.
import type { Broker } from './core.ts';
import { POOL_LABEL, clock, type PoolId } from './pools.ts';

export function agentsWorking(b: Broker, projectId: string): string {
  const running = b.store.all<{ agent: string; created_at: string; title: string }>(`SELECT r.agent, r.created_at, c.title FROM runs r JOIN conversations c ON c.id = r.conversation_id WHERE c.project_id = ? AND r.status IN ('queued','running')`, projectId);
  return running.length ? `**Agents working:** ${running.map(x => `${b.labelOf(x.agent).split(' ')[0]} (since ${clock(Date.parse(x.created_at))}, "${x.title}")`).join('; ')}` : '**Agents working:** none';
}
export function plans(b: Broker, now = Date.now()): string {
  const pools = (['claude', 'chatgpt'] as PoolId[]).map(p => { const s = b.poolState(p, now); return `${POOL_LABEL[p]}: ${s.status === 'available' ? 'available' : `out${s.until ? ` until ${clock(s.until)}` : ''}`}`; });
  return `**Plans:** ${pools.join(' · ')}`;
}
export const statusReport = (b: Broker, convId: string) => ['**MADS status**', agentsWorking(b, b.conversation(convId).project_id), plans(b)].join('\n');
