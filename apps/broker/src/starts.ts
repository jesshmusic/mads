// Dispatcher phase 2A (docs/design/UNIFIED_DISPATCHER.md §6.1, §13; GPT's independent assessment, 2026-12-17):
// durable start ownership and recovery. Every agent run has one start record, written before it may take a session.
//
//   waiting → admitted → preparing → starting → running → settled
//                                       └──────────┴──→ uncertain → settled
//
// - waiting: the request is recorded and consumes nothing.
// - admitted: it holds its session slot. preparing: MADS prepares the turn; nothing has been sent to the provider, so a
//   restart resumes it like a waiting request.
// - starting: from here the provider call may have happened. A restart never replays it: the run becomes uncertain
//   until process evidence settles it.
// - Each owner (Broker.execute in this process, or a resume after a restart) bumps the generation; every transition is
//   conditional on it, so a stale owner can never move or release a newer one.
// - One live record per assignment (a production item or the run itself): an uncertain run keeps
//   its assignment until it settles, and a second run of the same assignment waits.
// 2B: admission is one transaction (admit): capacity and the assignment are checked and taken together, or nothing is taken.
// 2C: the origin class and the direct-owner exemption are recorded once, when the run is first owned, and never
// recomputed; the project slot limit counts live records that are not exempt (an uncertain one keeps its exemption).
import type { Store, RunRow } from './store.ts';
import type { Admission, SessionInfo } from './sessions.ts';

export const START_MIGRATION = `CREATE TABLE IF NOT EXISTS starts (run_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
     agent TEXT NOT NULL, assignment TEXT NOT NULL, engine TEXT, cls INTEGER, exempt INTEGER, ready_at TEXT NOT NULL, snapshot INTEGER,
     purpose TEXT, state TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 0, reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
   CREATE UNIQUE INDEX IF NOT EXISTS ux_starts_live ON starts(assignment) WHERE state IN ('admitted','preparing','starting','running','uncertain');
   CREATE INDEX IF NOT EXISTS ix_starts_state ON starts(state);`;

export type StartState = 'waiting' | 'admitted' | 'preparing' | 'starting' | 'running' | 'uncertain' | 'settled';
export type StartRow = { run_id: string; project_id: string; conversation_id: string; agent: string; assignment: string; engine: string | null; cls: number | null; exempt: number | null;
  ready_at: string; snapshot: number | null; purpose: string | null; state: StartState; generation: number; reason: string | null };
/** States that hold a session slot (and the assignment). */
const LIVE = "'admitted','preparing','starting','running','uncertain'";
/** States in which the provider has not been called: a restart resumes them. */
export const PRE_START: StartState[] = ['waiting', 'admitted', 'preparing'];
const now = () => new Date().toISOString();

export class Starts {
  private store: Store;
  constructor(store: Store) { this.store = store; }

  get(runId: string) { return this.store.get<StartRow>('SELECT * FROM starts WHERE run_id=?', runId); }

  /** The assignment a run executes, from its structured provenance (design §4.3). */
  assignment(run: RunRow): { assignment: string; engine: string } {
    const prov = JSON.parse(this.store.message(run.input_message_id)?.provenance || '{}');
    if (prov.workItem) return { assignment: 'item:' + prov.workItem, engine: 'production' };
    return { assignment: 'run:' + run.id, engine: prov.routing ? 'team' : prov.kind ? 'mads' : 'chat' };
  }

  /**
   * Takes ownership of a run that has not reached the provider: creates its record (waiting) or returns a pre-start record
   * to waiting under a new generation. Returns the generation, or undefined when the run is already past preparation.
   * The original ready time and saved snapshot/purpose are kept.
   */
  own(run: RunRow, projectId: string, snapshot: number | undefined, purpose: string | undefined, origin: { cls: number; exempt: boolean } = { cls: 2, exempt: false }): number | undefined {
    const t = now();
    return this.store.tx(() => {
      const prior = this.get(run.id);
      if (!prior) {
        const { assignment, engine } = this.assignment(run);
        this.store.run(`INSERT INTO starts (run_id,project_id,conversation_id,agent,assignment,engine,cls,exempt,ready_at,snapshot,purpose,state,generation,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,'waiting',1,?,?)`, run.id, projectId, run.conversation_id, run.agent, assignment, engine, origin.cls, origin.exempt ? 1 : 0, t, snapshot ?? null, purpose ?? null, t, t);
        return 1;
      }
      if (!PRE_START.includes(prior.state)) return undefined;
      this.store.run(`UPDATE starts SET state='waiting', generation=generation+1, snapshot=COALESCE(?,snapshot), purpose=COALESCE(?,purpose), reason=NULL, updated_at=? WHERE run_id=?`,
        snapshot ?? null, purpose ?? null, t, run.id);
      return prior.generation + 1;
    });
  }

  /**
   * Moves a record owned by `generation` from one of `from` to `to`. False when another owner took it, it moved on, or
   * (for a live state) another live record holds the same assignment.
   */
  move(runId: string, generation: number, from: StartState[], to: StartState, reason?: string): boolean {
    try {
      return Number(this.store.run(`UPDATE starts SET state=?, reason=COALESCE(?,reason), updated_at=? WHERE run_id=? AND generation=? AND state IN (${from.map(() => '?').join(',')})`,
        to, reason ?? null, now(), runId, generation, ...from).changes) === 1;
    } catch (e: any) {
      if (/UNIQUE/i.test(String(e?.message))) return false;
      throw e;
    }
  }

  /** Who holds this run's assignment live (another run), if anyone. */
  holder(runId: string): StartRow | undefined {
    const mine = this.get(runId);
    return mine ? this.store.get<StartRow>(`SELECT * FROM starts WHERE assignment=? AND run_id<>? AND state IN ('admitted','preparing','starting','running','uncertain')`,
      mine.assignment, runId) : undefined;
  }

  /** Settles the record of a run whose own execution ended (any state; idempotent) and releases its claims. */
  settle(runId: string, generation?: number) {
    this.store.tx(() => {
      const r = this.store.run(`UPDATE starts SET state='settled', updated_at=? WHERE run_id=? AND state<>'settled'${generation === undefined ? '' : ' AND generation=?'}`,
        now(), runId, ...(generation === undefined ? [] : [generation]));
      if (Number(r.changes)) this.store.run('UPDATE claims SET released_at=? WHERE holder=? AND released_at IS NULL', now(), runId);
    });
  }

  /** Sessions in use: live records, plus runs left unconfirmed by a version without start records. */
  used(): number {
    return this.store.get<{ n: number }>(`SELECT (SELECT count(*) FROM starts WHERE state IN (${LIVE}))
      + (SELECT count(*) FROM runs WHERE status='cancel_uncertain' AND id NOT IN (SELECT run_id FROM starts WHERE state='uncertain')) n`)!.n;
  }
  unconfirmed(): number {
    return this.store.get<{ n: number }>(`SELECT (SELECT count(*) FROM starts WHERE state='uncertain')
      + (SELECT count(*) FROM runs WHERE status='cancel_uncertain' AND id NOT IN (SELECT run_id FROM starts WHERE state='uncertain')) n`)!.n;
  }
  /** Runs holding a session now (not the unconfirmed ones). */
  live(): SessionInfo[] {
    return this.store.all<SessionInfo>(`SELECT run_id runId, agent, conversation_id conversationId, updated_at since FROM starts
      WHERE state IN ('admitted','preparing','starting','running') ORDER BY updated_at`);
  }

  /**
   * Admission (design §6.1): in one transaction, checks that this owner still holds the waiting record, that there is
   * room (limit 0 = no limit), and that no other live record holds the assignment; then admits the record.
   * Nothing is taken on refusal.
   * Returns 'ok', 'full' (wait for room in order), 'gone' (the run is no longer waiting) or the reason it must wait.
   */
  admit(runId: string, generation: number, limit: number, projectLimit = 0): Admission {
    return this.store.tx(() => {
      const me = this.get(runId);
      if (!me || me.generation !== generation || me.state !== 'waiting') return 'gone';
      if (this.store.run_(runId)?.status !== 'queued') { this.settle(runId, generation); return 'gone'; }
      if (limit > 0 && this.used() >= limit) return 'full';
      if (projectLimit > 0 && !me.exempt && this.store.get<{ n: number }>(`SELECT count(*) n FROM starts WHERE project_id=? AND COALESCE(exempt,0)=0 AND state IN (${LIVE})`, me.project_id)!.n >= projectLimit) return 'project';
      const holder = this.holder(runId);
      if (holder) return holder.state === 'uncertain' ? 'Waiting for an earlier attempt to be confirmed stopped' : 'Waiting for an earlier attempt of the same work';
      if (!this.move(runId, generation, ['waiting'], 'admitted')) return 'gone';
      return 'ok';
    });
  }

  /**
   * Brings every record in line with its run (idempotent; startup and after process evidence): a run MADS could not
   * confirm stopped is uncertain; a finished run is settled; a record whose run is gone is settled.
   */
  reconcile() {
    const t = now();
    this.store.tx(() => {
      this.store.run(`UPDATE starts SET state='uncertain', updated_at=? WHERE state<>'uncertain' AND state<>'settled'
        AND run_id IN (SELECT id FROM runs WHERE status='cancel_uncertain')`, t);
      this.store.run(`UPDATE starts SET state='settled', updated_at=? WHERE state<>'settled'
        AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.id=starts.run_id AND r.status IN ('queued','running','waiting_approval','cancel_uncertain'))`, t);
      // Claims follow their holder: released once it settles or is gone, even if a crash came between.
      this.store.run(`UPDATE claims SET released_at=? WHERE released_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM starts s WHERE s.run_id=claims.holder AND s.state<>'settled')`, t);
    });
  }

  /** Pre-start records of queued runs that never reached the provider, oldest first (restart recovery). */
  resumable(): StartRow[] {
    return this.store.all<StartRow>(`SELECT s.* FROM starts s JOIN runs r ON r.id=s.run_id
      WHERE s.state IN ('waiting','admitted','preparing') AND r.status='queued' AND r.started_at IS NULL ORDER BY s.ready_at, s.run_id`);
  }
}
