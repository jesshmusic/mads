// The chat transcript's state and its live-event feed (split out of App.tsx; owner review, 2026-12-19). Pure and DOM-free so it can be
// unit-tested: the reducer, copy-once batch application, a bounded history trim, and the feed that batches events and recovers
// from a resync without ever leaving the stream stalled.
export interface Msg { id: string; conversation_id: string; seq: number; sender: string; status: string; body: string; provenance: string; recipients?: string; created_at: string; completed_at: string | null; run_id: string | null; reply_to?: string | null }
/** `ceiling`: set while an old window is open (a search result or checkpoint). Live messages newer than it are not added, so the window never
 *  gains a gap; reading forward to the newest message, or jumping to latest, clears it. */
export type S = { msgs: Record<string, Msg>; live: Record<string, string>; tool: Record<string, string>; lastSeq: number; ceiling?: number };
export type A = { t: 'older'; msgs: Msg[] } | { t: 'snapshot'; msgs: Msg[]; live?: Record<string, string>; lastSeq: number } | { t: 'event'; e: any } | { t: 'events'; es: any[] } | { t: 'trim'; keep: number } | { t: 'window'; msgs: Msg[]; live?: Record<string, string>; ceiling?: number } | { t: 'newer'; msgs: Msg[]; ceiling?: number } | { t: 'reset' };
export const emptyState = (): S => ({ msgs: {}, live: {}, tool: {}, lastSeq: 0 });

/** What an agent is doing right now, from its tool events (shown next to the spinner). */
export function toolText(name: string, status: string): string {
  const v: Record<string, string> = { list_files: 'Listing', find_files: 'Finding', read_file: 'Reading', search_files: 'Searching for', view_image: 'Looking at', request_access: 'Waiting for your answer on' };
  return v[name] ? `${v[name]} ${status}`.trim() : status && status !== 'started' ? `${name}: ${status}` : name;
}

/** Applies events in order. Each map is copied at most once per call, and the same state comes back when nothing changed. */
export function applyEvents(s: S, es: any[]): S {
  let { msgs, live, tool, lastSeq } = s;
  let ownMsgs = false, ownLive = false, ownTool = false, changed = false;
  const m_ = () => { if (!ownMsgs) { msgs = { ...msgs }; ownMsgs = true; } };
  const l_ = () => { if (!ownLive) { live = { ...live }; ownLive = true; } };
  const t_ = () => { if (!ownTool) { tool = { ...tool }; ownTool = true; } };
  const put = (m?: Msg) => {
    if (!m || (s.ceiling !== undefined && m.seq > s.ceiling)) return;
    m_(); msgs[m.id] = m; changed = true;
    if (m.status !== 'streaming' && m.status !== 'queued' && m.id in live) { l_(); delete live[m.id]; }
  };
  for (const e of es) {
    if (e.seq && e.seq <= lastSeq) continue;     // replayed duplicate
    if (e.seq) { lastSeq = e.seq; changed = true; }   // seq 0: a live-only event
    const p = e.payload ?? {};
    switch (e.type) {
      case 'message.committed': case 'message.updated': case 'handoff.imported': case 'handoff.ready': case 'run.queued': case 'run.provider': put(p.message); break;
      case 'run.completed': case 'run.failed': case 'run.interrupted': {
        put(p.message);
        const run = p.runId ?? p.message?.run_id;
        if (run && run in tool) { t_(); delete tool[run]; changed = true; }   // a finished run's activity text is not needed again
        break;
      }
      case 'run.started':
        if (p.message) put(p.message);
        else if (msgs[p.messageId]) { m_(); msgs[p.messageId] = { ...msgs[p.messageId], status: 'streaming' }; changed = true; }
        break;
      // A reply continued below something newer: the text so far stays as `segment`, the reply moves down.
      case 'message.split': {
        put(p.segment); put(p.message);
        if (s.ceiling !== undefined && p.message.seq > s.ceiling && p.message.id in msgs) { m_(); delete msgs[p.message.id]; changed = true; }
        l_(); live[p.message.id] = p.live; changed = true; break;
      }
      case 'message.removed': if (p.messageId in msgs) { m_(); delete msgs[p.messageId]; changed = true; } break;
      case 'message.live': l_(); live[p.messageId] = p.live; changed = true; break;
      case 'message.delta': l_(); live[p.messageId] = (live[p.messageId] ?? '') + p.text; changed = true; break;
      case 'tool.status': t_(); tool[p.runId] = toolText(p.name, p.status); changed = true; break;
    }
  }
  return changed ? { msgs, live, tool, lastSeq, ...(s.ceiling !== undefined && { ceiling: s.ceiling }) } : s;
}

export function reducer(s: S, a: A): S {
  switch (a.t) {
    case 'older': return { ...s, msgs: { ...Object.fromEntries(a.msgs.map(m => [m.id, m])), ...s.msgs } };
    case 'reset': return emptyState();
    case 'snapshot': return { msgs: Object.fromEntries(a.msgs.map(m => [m.id, m])), live: { ...(a.live ?? {}) }, tool: {}, lastSeq: a.lastSeq };   // live: text streamed so far, kept by the broker
    case 'event': return applyEvents(s, [a.e]);
    case 'events': return applyEvents(s, a.es);
    case 'window': return { msgs: Object.fromEntries(a.msgs.map(m => [m.id, m])), live: { ...(a.live ?? {}) }, tool: s.tool, lastSeq: s.lastSeq, ...(a.ceiling !== undefined && { ceiling: a.ceiling }) };
    case 'newer': { const { ceiling: _drop, ...rest } = s; return { ...rest, msgs: { ...s.msgs, ...Object.fromEntries(a.msgs.map(m => [m.id, m])) }, ...(a.ceiling !== undefined && { ceiling: a.ceiling }) }; }
    case 'trim': {
      // Bounded history: keep the newest `keep` messages and anything still streaming or queued; older pages reload on demand.
      const all = Object.values(s.msgs);
      if (all.length <= a.keep) return s;
      const keepIds = new Set(all.sort((x, y) => y.seq - x.seq).slice(0, a.keep).map(m => m.id));
      const msgs: Record<string, Msg> = {};
      for (const m of Object.values(s.msgs)) if (keepIds.has(m.id) || m.status === 'streaming' || m.status === 'queued') msgs[m.id] = m;
      return { ...s, msgs };
    }
  }
}

export type Snapshot = { messages: Msg[]; live?: Record<string, string>; lastEventSeq: number; more: boolean };
export type FeedOptions = {
  dispatch: (a: A) => void;
  fetchSnapshot: () => Promise<Snapshot>;
  /** The newest sequence the transcript holds, so a snapshot older than it is refused. */
  seq: () => number;
  onSnapshot?: (sn: Snapshot) => void;
  onError?: (message: string) => void;
  intervalMs?: number; maxHeld?: number; retries?: number; retryMs?: number;
};

/**
 * Batches live events into one publication per interval, and recovers from a resync: events arriving while the replacement
 * snapshot loads are held, then replayed after it (the reducer drops the ones the snapshot already covers). A failed snapshot is
 * retried, and the feed always returns to ordinary batching, so a resync can never leave the stream stalled.
 */
export class LiveFeed {
  private pending: any[] = [];
  private held: any[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private resyncing = false;
  private overflowed = false;
  private disposed = false;
  private o: FeedOptions;
  constructor(o: FeedOptions) { this.o = o; }

  push(e: any) {
    if (this.disposed) return;
    if (this.resyncing) {
      if (this.held.length >= (this.o.maxHeld ?? 5000)) { this.overflowed = true; return; }   // the next snapshot will cover these
      this.held.push(e); return;
    }
    this.pending.push(e);
    if (this.timer === undefined) this.timer = setTimeout(() => this.flush(), this.o.intervalMs ?? 33);
  }
  /** Publishes what is buffered now, in order. */
  flush() {
    if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined; }
    if (this.disposed || !this.pending.length) return;
    const es = this.pending; this.pending = [];
    this.o.dispatch({ t: 'events', es });
  }
  async resync() {
    if (this.disposed || this.resyncing) return;
    this.flush();                       // events before the gap are valid: apply them first
    this.resyncing = true;
    const retries = this.o.retries ?? 3;
    for (let attempt = 0; attempt <= retries && !this.disposed; attempt++) {
      try {
        this.overflowed = false;
        const sn = await this.o.fetchSnapshot();
        if (this.disposed) return;
        if (sn.lastEventSeq < this.o.seq()) throw Error('stale snapshot');
        this.o.onSnapshot?.(sn);
        this.o.dispatch({ t: 'snapshot', msgs: sn.messages, live: sn.live, lastSeq: sn.lastEventSeq });
        if (this.overflowed) { this.held = []; continue; }   // events were dropped while loading: load a newer snapshot
        const replay = this.held.filter(e => !e.seq || e.seq > sn.lastEventSeq); this.held = [];
        this.resyncing = false;
        if (replay.length) { this.pending.push(...replay); this.flush(); }
        return;
      } catch (e: any) {
        if (attempt === retries) { this.o.onError?.(e?.message ?? 'Could not reload the chat'); break; }
        await new Promise(r => setTimeout(r, (this.o.retryMs ?? 500) * (attempt + 1)));
      }
    }
    // Give up on the snapshot but keep the stream alive: held events are applied so the chat continues from here.
    this.resyncing = false;
    this.pending.push(...this.held); this.held = [];
    this.flush();
  }
  dispose() { this.disposed = true; if (this.timer !== undefined) clearTimeout(this.timer); this.timer = undefined; this.pending = []; this.held = []; }
}
