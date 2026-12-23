// SQLite persistence (node:sqlite, WAL, single writer = the broker). No credentials are stored here.
import { DatabaseSync } from 'node:sqlite';
import { PRODUCTION_MIGRATION, WORKFLOW_MIGRATION } from './schema.ts';
import { START_MIGRATION } from './starts.ts';
import { randomBytes } from 'node:crypto';
import type { RunStatus, MessageStatus, Sender } from './contracts.ts';

export const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${randomBytes(6).toString('hex')}`;
export const nowIso = () => new Date().toISOString();

const MIGRATIONS: string[] = [
  `CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE TABLE conversations (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL,
     mode TEXT NOT NULL DEFAULT 'direct', created_at TEXT NOT NULL);
   CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id), seq INTEGER NOT NULL,
     sender TEXT NOT NULL, recipients TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
     reply_to TEXT, run_id TEXT, provenance TEXT NOT NULL DEFAULT '{}', idempotency_key TEXT UNIQUE,
     created_at TEXT NOT NULL, completed_at TEXT, UNIQUE(conversation_id, seq));
   CREATE TABLE runs (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, agent TEXT NOT NULL, status TEXT NOT NULL,
     input_message_id TEXT NOT NULL, output_message_id TEXT NOT NULL, mode TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1,
     model TEXT, effort TEXT, provider_session TEXT, usage TEXT, error TEXT, created_at TEXT NOT NULL, started_at TEXT,
     ended_at TEXT, lease_until TEXT);
   CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT, run_id TEXT, type TEXT NOT NULL,
     payload TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE TABLE agent_sessions (conversation_id TEXT NOT NULL, agent TEXT NOT NULL, provider_session TEXT NOT NULL,
     project_root TEXT NOT NULL, agent_cwd TEXT NOT NULL, adapter_version TEXT, last_message_seq INTEGER NOT NULL DEFAULT 0,
     updated_at TEXT NOT NULL, PRIMARY KEY (conversation_id, agent));
   CREATE TABLE exchanges (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, status TEXT NOT NULL, folder TEXT NOT NULL,
     request_sha TEXT NOT NULL, message_id TEXT, response_message_id TEXT, response_sha TEXT, detail TEXT,
     created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE INDEX ix_messages_conv ON messages(conversation_id, seq);
   CREATE INDEX ix_events_conv ON events(conversation_id, seq);
   CREATE INDEX ix_runs_conv ON runs(conversation_id, status);`,
  // 2 (MAS-ARCH-R001 F01/F02/F07): a per-message forwarding ledger replaces the single sequence cursor, so a message that
  // becomes eligible late (an earlier run finishing after a later one, an owner confirming an import) is never skipped.
  // Rounds group the runs of one owner message; independent rounds record the hash of the identical input each agent got.
  `CREATE TABLE forwarded (conversation_id TEXT NOT NULL, agent TEXT NOT NULL, message_id TEXT NOT NULL, run_id TEXT,
     forwarded_at TEXT NOT NULL, PRIMARY KEY (agent, message_id));
   INSERT OR IGNORE INTO forwarded (conversation_id, agent, message_id, run_id, forwarded_at)
     SELECT s.conversation_id, s.agent, m.id, NULL, s.updated_at FROM agent_sessions s JOIN messages m
       ON m.conversation_id = s.conversation_id AND m.seq <= s.last_message_seq AND m.sender != s.agent;
   ALTER TABLE runs ADD COLUMN round_id TEXT;
   ALTER TABLE runs ADD COLUMN input_sha TEXT;
   ALTER TABLE exchanges ADD COLUMN allow_revision INTEGER NOT NULL DEFAULT 0;
   CREATE INDEX ix_runs_round ON runs(round_id);`,
  // 3 (C-056): a session holds its own replies, so the ledger records them (backfilled for every reply not made in an
  // independent round's fresh session); a revised Work response is accepted by its exact digest.
  `INSERT OR IGNORE INTO forwarded (conversation_id, agent, message_id, run_id, forwarded_at)
     SELECT m.conversation_id, m.sender, m.id, m.run_id, m.created_at FROM messages m JOIN runs r ON r.id = m.run_id
       WHERE m.sender IN ('claude','codex') AND m.status = 'completed' AND NOT (r.mode = 'independent' AND r.round_id IS NOT NULL);
   ALTER TABLE exchanges ADD COLUMN candidate_sha TEXT;`,
  // 4 (C-057): backfilled ledger rows are inferred history, not observed delivery. Mark them, and drop any that point at
  // output that never completed (an earlier migration 3 also backfilled failed or queued rows).
  `ALTER TABLE forwarded ADD COLUMN inferred INTEGER NOT NULL DEFAULT 0;
   UPDATE forwarded SET inferred = 1 WHERE run_id IS NULL;
   UPDATE forwarded SET inferred = 1 WHERE EXISTS (SELECT 1 FROM messages m WHERE m.id = forwarded.message_id AND m.sender = forwarded.agent AND m.created_at = forwarded.forwarded_at);
   DELETE FROM forwarded WHERE inferred = 1 AND message_id IN (SELECT id FROM messages WHERE status NOT IN ('completed','imported'));`,
  // 5: files the owner attaches to a message (stored under the Studio's data folder, never in the project).
  `CREATE TABLE attachments (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, kind TEXT NOT NULL,
     size INTEGER NOT NULL, path TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE INDEX ix_attachments_conv ON attachments(conversation_id);`,
  // 6: the project task board (one per project; a new project starts empty) and its change history.
  `CREATE TABLE tasks (project_id TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, priority TEXT NOT NULL DEFAULT 'P2',
     tags TEXT NOT NULL DEFAULT '[]', flag9am INTEGER NOT NULL DEFAULT 0, blocked_by TEXT, depends_on TEXT NOT NULL DEFAULT '[]', notes TEXT NOT NULL DEFAULT '',
     source TEXT, created_at TEXT NOT NULL, changed_at INTEGER NOT NULL, extra TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (project_id, id));
   CREATE TABLE task_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, task_id TEXT NOT NULL, actor TEXT NOT NULL,
     op TEXT NOT NULL, detail TEXT NOT NULL, at TEXT NOT NULL);
   CREATE INDEX ix_task_events ON task_events(project_id, task_id);`,
  // 7: production runs (owner-away work MADS manages) and their event log (production.ts).
  PRODUCTION_MIGRATION,
  // 8: file reservations for Codex's implementation work in its own Perforce workspace (workspaces.ts).
  `CREATE TABLE reservations (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT NOT NULL, agent TEXT NOT NULL, task_id TEXT,
     paths TEXT NOT NULL, brief TEXT NOT NULL, status TEXT NOT NULL, changelist TEXT, diff_sha TEXT, submitted_change TEXT, created_at TEXT NOT NULL, released_at TEXT);
   CREATE INDEX ix_reservations ON reservations(project_id, status);`,
  // 9: approved jobs, evidence and acceptance checklists (jobs.ts); combined verification of Codex changelists.
  `CREATE TABLE job_runs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT, task_id TEXT, job_id TEXT NOT NULL, job_name TEXT NOT NULL,
     where_ws TEXT NOT NULL, args TEXT NOT NULL, status TEXT NOT NULL, exit_code INTEGER, detail TEXT, log TEXT, tail TEXT, requested_by TEXT NOT NULL,
     reservation_id TEXT, item INTEGER, created_at TEXT NOT NULL, started_at TEXT, ended_at TEXT);
   CREATE INDEX ix_job_runs ON job_runs(status, created_at);
   CREATE TABLE evidence (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT, root_kind TEXT NOT NULL,
     files TEXT NOT NULL, note TEXT, item INTEGER, created_by TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE INDEX ix_evidence ON evidence(project_id, task_id);
   CREATE TABLE acceptance (project_id TEXT NOT NULL, task_id TEXT NOT NULL, items TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (project_id, task_id));
   ALTER TABLE reservations ADD COLUMN verify_at TEXT;
   ALTER TABLE reservations ADD COLUMN verify_fails INTEGER NOT NULL DEFAULT 0;`,
  // 10: the work queue (spec §14-16): work items per task, dispatched by MADS to an agent.
  `CREATE TABLE work_items (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT NOT NULL, conversation_id TEXT, title TEXT NOT NULL, agent TEXT NOT NULL,
     paths TEXT NOT NULL, brief TEXT NOT NULL, after TEXT NOT NULL, status TEXT NOT NULL, reservation_id TEXT, result TEXT, attempts INTEGER NOT NULL DEFAULT 0,
     created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
   CREATE INDEX ix_work_items ON work_items(project_id, task_id, status);`,
  // 11: files already changed in Codex's workspace when a reservation starts (not Codex's work for it).
  `ALTER TABLE reservations ADD COLUMN baseline TEXT;`,
  // 12: work items v2 (docs/production/WORKFLOW.md): kind, class, effort, review binding, correction rounds, run.
  `ALTER TABLE work_items ADD COLUMN kind TEXT;
   ALTER TABLE work_items ADD COLUMN cls TEXT;
   ALTER TABLE work_items ADD COLUMN effort INTEGER NOT NULL DEFAULT 3;
   ALTER TABLE work_items ADD COLUMN resources TEXT NOT NULL DEFAULT '[]';
   ALTER TABLE work_items ADD COLUMN deliverable TEXT;
   ALTER TABLE work_items ADD COLUMN acceptance TEXT;
   ALTER TABLE work_items ADD COLUMN evidence TEXT;
   ALTER TABLE work_items ADD COLUMN suggested TEXT;
   ALTER TABLE work_items ADD COLUMN reason TEXT;
   ALTER TABLE work_items ADD COLUMN review_of TEXT;
   ALTER TABLE work_items ADD COLUMN diff_sha TEXT;
   ALTER TABLE work_items ADD COLUMN findings TEXT;
   ALTER TABLE work_items ADD COLUMN rounds INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE work_items ADD COLUMN stuck INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE work_items ADD COLUMN base TEXT;
   ALTER TABLE work_items ADD COLUMN v INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE work_items ADD COLUMN run_id TEXT;
   ALTER TABLE work_items ADD COLUMN dispatched_at TEXT;
   ALTER TABLE work_items ADD COLUMN finished_at TEXT;
   CREATE INDEX ix_work_items_review ON work_items(review_of);`,
  // MADS-053: unanswered-question indicators read only question-bearing messages and the owner's replies to them.
  `CREATE INDEX ix_messages_question ON messages(conversation_id, seq) WHERE instr(body, '\`\`\`question') > 0;
   CREATE INDEX ix_messages_reply ON messages(reply_to) WHERE reply_to IS NOT NULL;`,
  // Retire direct local-model configuration while preserving message, run and review history.
  `INSERT OR IGNORE INTO settings (key, value)
     SELECT 'historicalAgentName:' || json_extract(agent.value, '$.id'), json_extract(agent.value, '$.name')
     FROM settings AS registry, json_each(registry.value) AS agent
     WHERE registry.key = 'registeredAgents' AND json_type(agent.value, '$.id') = 'text'
       AND json_type(agent.value, '$.name') = 'text';
   INSERT OR IGNORE INTO settings (key, value)
     SELECT 'historicalAgentName:' || sender, json_extract(provenance, '$.agentName') FROM messages
     WHERE sender GLOB 'agent_*' AND json_type(provenance, '$.agentName') = 'text'
     ORDER BY created_at DESC, seq DESC;
   UPDATE messages SET provenance = json_set(provenance, '$.agentName',
      (SELECT value FROM settings WHERE key = 'historicalAgentName:' || sender))
     WHERE sender GLOB 'agent_*' AND json_extract(provenance, '$.agentName') IS NULL
       AND EXISTS (SELECT 1 FROM settings WHERE key = 'historicalAgentName:' || sender);
   UPDATE messages SET status = 'interrupted', completed_at = datetime('now')
     WHERE status IN ('queued', 'streaming') AND run_id IN
       (SELECT id FROM runs WHERE agent GLOB 'agent_*' AND status IN ('queued', 'running'));
   UPDATE runs SET status = 'interrupted', error = 'The local agent was removed.', ended_at = datetime('now'), lease_until = NULL
     WHERE agent GLOB 'agent_*' AND status IN ('queued', 'running');
   UPDATE messages SET provenance = json_set(provenance, '$.routing.status', 'held')
     WHERE json_extract(provenance, '$.routing.status') = 'active'
       AND json_extract(provenance, '$.routing.next') GLOB 'agent_*';
   UPDATE settings SET value = (
     SELECT json_group_array(json(CASE WHEN json_type(draft.value, '$.req.local') = 'object'
         OR json_type(draft.value, '$.req.registeredTeam') = 'object'
       THEN json_set(json_remove(draft.value, '$.offering'), '$.held', json('true'), '$.reason',
         'The local agent was removed. Choose recipients and resend this message.')
       ELSE draft.value END))
     FROM json_each(settings.value) AS draft
   ) WHERE key = 'ownerQueue';
   UPDATE work_items AS review SET status = 'ready', agent = (
      SELECT CASE author.agent WHEN 'codex' THEN 'claude' ELSE 'codex' END FROM work_items AS author
      WHERE author.id = review.review_of
   ), reason = 'Reassigned because the local reviewer was removed.'
     WHERE kind = 'review' AND status IN ('ready', 'running') AND agent GLOB 'agent_*'
       AND EXISTS (SELECT 1 FROM work_items AS author WHERE author.id = review.review_of);
   DELETE FROM settings WHERE key = 'registeredAgents' OR key GLOB 'registeredReviewer:*'
     OR key GLOB 'registeredTeamLead:*' OR key GLOB 'itemReview:*';`,
  // Unified dispatcher store (docs/design/UNIFIED_DISPATCHER.md §4): workflows, assignments, attempts, deliveries, outputs, revisions, claims.
  WORKFLOW_MIGRATION,
  // Dispatcher 2A: one durable start record per run (starts.ts).
  START_MIGRATION,
  // UC32: the Git commit a job ran on and whether the working tree had changes (null: not Git, or older runs).
  `ALTER TABLE job_runs ADD COLUMN git_head TEXT;
   ALTER TABLE job_runs ADD COLUMN git_dirty INTEGER;`,
];

export interface MessageRow {
  id: string; conversation_id: string; seq: number; sender: Sender | `agent_${string}`; recipients: string; status: MessageStatus; body: string;
  reply_to: string | null; run_id: string | null; provenance: string; idempotency_key: string | null; created_at: string; completed_at: string | null;
}
export interface RunRow {
  id: string; conversation_id: string; agent: string; status: RunStatus; input_message_id: string; output_message_id: string;
  mode: string; attempt: number; model: string | null; effort: string | null; provider_session: string | null; usage: string | null;
  error: string | null; created_at: string; started_at: string | null; ended_at: string | null; lease_until: string | null;
  round_id: string | null; input_sha: string | null;
}

export const SCHEMA_VERSION = MIGRATIONS.length;

export class Store {
  readonly db: DatabaseSync;
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)');
    const row = this.db.prepare('SELECT v FROM schema_version').get() as { v: number } | undefined;
    let v = row?.v ?? 0;
    if (v > MIGRATIONS.length) {
      this.db.close();
      throw Error('This database was created by a newer version of MADS. Open it with that version or later.');
    }
    if (!row) this.db.prepare('INSERT INTO schema_version (v) VALUES (0)').run();
    // All pending steps in one transaction: an update either completes or leaves the database exactly as it was.
    // A failed migration closes the database: the error leaves no open handle on the file (rolled back, unchanged).
    if (v < MIGRATIONS.length) try {
      this.tx(() => {
        for (; v < MIGRATIONS.length; v++) { this.db.exec(MIGRATIONS[v]); this.db.prepare('UPDATE schema_version SET v = ?').run(v + 1); }
      });
    } catch (e) { this.db.close(); throw e; }
  }
  tx<T>(f: () => T): T {
    if (this.db.isTransaction) return f();   // inside an outer transaction: join it, commit or roll back with it
    this.db.exec('BEGIN IMMEDIATE');
    try { const r = f(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  get<T>(sql: string, ...p: any[]): T | undefined { return this.db.prepare(sql).get(...p) as T | undefined; }
  all<T>(sql: string, ...p: any[]): T[] { return this.db.prepare(sql).all(...p) as T[]; }
  run(sql: string, ...p: any[]) { return this.db.prepare(sql).run(...p); }

  ensureProject(id: string, name: string) {
    this.run('INSERT OR IGNORE INTO projects (id, name, created_at) VALUES (?, ?, ?)', id, name, nowIso());
  }
  createConversation(projectId: string, title: string): string {
    const id = newId('conv');
    this.run('INSERT INTO conversations (id, project_id, title, created_at) VALUES (?, ?, ?, ?)', id, projectId, title, nowIso());
    return id;
  }
  nextSeq(conversationId: string): number {
    const r = this.get<{ m: number | null }>('SELECT MAX(seq) AS m FROM messages WHERE conversation_id = ?', conversationId);
    return (r?.m ?? 0) + 1;
  }
  insertMessage(m: { conversationId: string; sender: MessageRow['sender']; recipients: string[]; status: MessageStatus; body: string;
    replyTo?: string; runId?: string; provenance?: object; idempotencyKey?: string }): MessageRow {
    const id = newId('msg'); const seq = this.nextSeq(m.conversationId); const t = nowIso();
    const done = m.status === 'completed' || m.status === 'imported' ? t : null;
    this.run(`INSERT INTO messages (id, conversation_id, seq, sender, recipients, status, body, reply_to, run_id, provenance, idempotency_key, created_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, m.conversationId, seq, m.sender, JSON.stringify(m.recipients), m.status, m.body,
      m.replyTo ?? null, m.runId ?? null, JSON.stringify(m.provenance ?? {}), m.idempotencyKey ?? null, t, done);
    return this.get<MessageRow>('SELECT * FROM messages WHERE id = ?', id)!;
  }
  message(id: string) { return this.get<MessageRow>('SELECT * FROM messages WHERE id = ?', id); }
  run_(id: string) { return this.get<RunRow>('SELECT * FROM runs WHERE id = ?', id); }

  appendEvent(conversationId: string | null, runId: string | null, type: string, payload: unknown): number {
    const r = this.run('INSERT INTO events (conversation_id, run_id, type, payload, created_at) VALUES (?, ?, ?, ?, ?)',
      conversationId, runId, type, JSON.stringify(payload), nowIso());
    return Number(r.lastInsertRowid);
  }
  eventsSince(conversationId: string, afterSeq: number, limit = 2000) {
    return this.all<{ seq: number; run_id: string | null; type: string; payload: string; created_at: string }>(
      'SELECT seq, run_id, type, payload, created_at FROM events WHERE conversation_id = ? AND seq > ? ORDER BY seq LIMIT ?', conversationId, afterSeq, limit);
  }
  getSetting(key: string) { return this.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key)?.value; }
  setSetting(key: string, value: string) { this.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value); }
  historicalAgentName(id: string) { return id.startsWith('agent_') ? this.getSetting('historicalAgentName:' + id) : undefined; }
}
