// MADS-047: one app-wide ceiling on agent sessions that execute at the same time, across all projects, conversations,
// agents and execution paths. A slot is a ceiling, not a target: idle chats, queued work and waiting hand-offs hold none.
//
// Dispatcher 2B (docs/design/UNIFIED_DISPATCHER.md §6.1, §13; GPT's assessment 2026-12-17): the gate no longer owns
// capacity. Each start's admission is one database transaction (Starts.admit) that checks capacity, the assignment and
// resource claims and records the result; the gate only orders requests and runs their admission synchronously when
// room appears, so two waiters can never take the same slot. A run MADS
// could not confirm stopped keeps its slot (its start record stays uncertain) until process evidence resolves it.

//
// Dispatcher 2C (design §6.3): waiters are served by priority, not arrival. Class 1 (the owner's own message) first;
// then any waiter older than GUARANTEE_MS, oldest first; then by effective class (a waiter rises one class per AGING_MS
// waited, never above class 2), then original ready time, then arrival. Running work is never preempted.
export type SessionInfo = { runId: string; agent: string; conversationId: string; since: string; cls?: number; readyAt?: number };
/**
 * 'ok' = admitted; 'full' = no room yet (keep waiting; stop serving others); 'project' = no room in this waiter's
 * project (keep waiting; others may go); anything else = refused for that reason (stop waiting).
 */
export type Admission = 'ok' | 'full' | 'project' | (string & {});
export const AGING_MS = 20 * 60_000, GUARANTEE_MS = 60 * 60_000;

export class SessionGate {
  private queue: { info: SessionInfo; take: () => Admission; done: (r: Admission) => void; seq: number }[] = [];
  private seq = 0;
  private clock: () => number;
  private limit: () => number;
  private usedNow: () => number;
  private live: () => SessionInfo[];
  private unconfirmedNow: () => number;
  constructor(limit: () => number, used: () => number, live: () => SessionInfo[] = () => [], unconfirmed: () => number = () => 0, clock: () => number = Date.now) {
    this.limit = limit; this.usedNow = used; this.live = live; this.unconfirmedNow = unconfirmed; this.clock = clock;
  }
  /** Sort key for a waiter (lower goes first). */
  private key(info: SessionInfo, seq: number, now: number): number[] {
    const cls = info.cls ?? 2, ready = info.readyAt ?? now, waited = now - ready;
    if (cls <= 1) return [0, 1, ready, seq];
    if (waited >= GUARANTEE_MS) return [1, 0, ready, seq];
    return [2, Math.max(2, cls - Math.floor(waited / AGING_MS)), ready, seq];
  }
  private ordered() {
    const now = this.clock();
    return this.queue.map(q => ({ q, k: this.key(q.info, q.seq, now) }))
      .sort((a, b) => { for (let i = 0; i < a.k.length; i++) if (a.k[i] !== b.k[i]) return a.k[i] - b.k[i]; return 0; }).map(x => x.q);
  }

  /** 0 means no limit. */
  max() { const n = this.limit(); return Number.isInteger(n) && n > 0 ? n : 0; }
  holds(runId: string) { return this.live().some(x => x.runId === runId); }

  /**
   * Admits now (returns the admission result), or, when there is no room or others are already waiting, returns a
   * promise of the result, settled in order as room appears. `take` is the admission transaction.
   */
  acquire(info: SessionInfo, take: () => Admission): Admission | Promise<Admission> {
    // Every request joins the queue and the queue is served in priority order at once: a request admitted (or refused)
    // now returns its result directly; one that must wait returns a promise.
    let now: Admission | undefined, settle!: (r: Admission) => void;
    const later = new Promise<Admission>(r => { settle = r; });
    this.queue.push({ info, take, seq: this.seq++, done: r => { now = r; settle(r); } });
    this.drain();
    return now !== undefined ? now : later;
  }

  /** Serves waiters in priority order while there is room: on arrival, after a start settles, or when the limit rises. */
  drain() {
    for (let progress = true; progress && this.queue.length;) {
      progress = false;
      for (const next of this.ordered()) {
        const r = next.take();
        if (r === 'full') return;          // no room at all: nobody else can go either
        if (r === 'project') continue;     // its project is full: the next waiter may go
        this.queue.splice(this.queue.indexOf(next), 1);
        next.done(r);
        progress = true;
        break;                             // re-rank after every admission
      }
    }
  }

  state() {
    return { active: this.usedNow(), unconfirmed: this.unconfirmedNow(), max: this.max(), running: this.live(), waiting: this.queue.map(q => q.info) };
  }
}
