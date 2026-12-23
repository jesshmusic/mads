// Table layouts of the features that may be absent from a build. Every edition creates every table, so one database works in
// Free and Pro (docs/distribution/FREE_PRO_SPLIT.md). The code that uses these tables lives with its feature. store.ts runs
// them in order; never change one that has shipped.
/** Migration 7 (store.ts). */
export const PRODUCTION_MIGRATION = `CREATE TABLE production_runs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
     schedule_id TEXT, title TEXT NOT NULL, status TEXT NOT NULL, tasks TEXT NOT NULL, agents TEXT NOT NULL DEFAULT '["claude","codex","gpt"]',
     start_snapshot TEXT NOT NULL DEFAULT '[]', ends_at TEXT, created_at TEXT NOT NULL, started_at TEXT, ended_at TEXT, end_reason TEXT,
     report TEXT, nudges INTEGER NOT NULL DEFAULT 0, stale INTEGER NOT NULL DEFAULT 0, snap TEXT);
   CREATE INDEX ix_production_conv ON production_runs(conversation_id);
   CREATE TABLE production_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, production_id TEXT NOT NULL, type TEXT NOT NULL,
     detail TEXT NOT NULL, at TEXT NOT NULL);
   CREATE INDEX ix_production_events ON production_events(production_id);`;

export const WORKFLOW_MIGRATION = `CREATE TABLE IF NOT EXISTS workflows (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT, origin TEXT NOT NULL,
     origin_message_id TEXT, authority TEXT, scope TEXT, lead TEXT, priority INTEGER NOT NULL DEFAULT 3, budget TEXT, used TEXT,
     extensions TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL, outcome TEXT, engine TEXT NOT NULL DEFAULT 'legacy', production_run_id TEXT,
     title TEXT, source TEXT NOT NULL DEFAULT 'projection', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS ix_workflows ON workflows(project_id, state);
   CREATE TABLE IF NOT EXISTS assignments (id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL, project_id TEXT NOT NULL, parent_id TEXT, kind TEXT NOT NULL,
     assignee TEXT, assigned_by TEXT, requires TEXT NOT NULL DEFAULT '[]', execution_conversation TEXT, packet TEXT, task_id TEXT,
     needs TEXT NOT NULL DEFAULT '[]', waits_for TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL, wait_reason TEXT, title TEXT, ready_at TEXT,
     run_id TEXT, source TEXT NOT NULL DEFAULT 'projection', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS ix_assignments ON assignments(project_id, state);
   CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, assignment_id TEXT, run_id TEXT, project_id TEXT NOT NULL, agent TEXT NOT NULL,
     counts INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL, failure_kind TEXT, retry_after TEXT, usage TEXT, claimed_at TEXT NOT NULL,
     started_at TEXT, ended_at TEXT);
   CREATE UNIQUE INDEX IF NOT EXISTS ux_attempts_run ON attempts(run_id) WHERE run_id IS NOT NULL AND status IN ('claimed','running');
   CREATE INDEX IF NOT EXISTS ix_attempts_run ON attempts(run_id);
   CREATE UNIQUE INDEX IF NOT EXISTS ux_attempts_live ON attempts(assignment_id) WHERE assignment_id IS NOT NULL AND status IN ('claimed','running');
   CREATE INDEX IF NOT EXISTS ix_attempts ON attempts(project_id, status);
   CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, kind TEXT NOT NULL, from_assignment TEXT, to_kind TEXT NOT NULL, to_id TEXT NOT NULL,
     offer_target TEXT, ack TEXT NOT NULL DEFAULT 'pending', result_output TEXT, created_at TEXT NOT NULL, consumed_at TEXT);
   CREATE TABLE IF NOT EXISTS outputs (id TEXT PRIMARY KEY, assignment_id TEXT, attempt_id TEXT, type TEXT NOT NULL, ref TEXT, hash TEXT, workspace TEXT,
     meta TEXT, created_at TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS revisions (id TEXT PRIMARY KEY, lineage TEXT NOT NULL, project_id TEXT NOT NULL, hash TEXT NOT NULL, files TEXT NOT NULL,
     authors TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS ix_revisions ON revisions(lineage, created_at);
   CREATE TABLE IF NOT EXISTS claims (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, resource TEXT NOT NULL, workspace TEXT, mode TEXT NOT NULL,
     holder TEXT NOT NULL, created_at TEXT NOT NULL, released_at TEXT);
   CREATE INDEX IF NOT EXISTS ix_claims ON claims(project_id, released_at);
   CREATE INDEX IF NOT EXISTS ix_runs_status ON runs(status);
   CREATE INDEX IF NOT EXISTS ix_messages_routing ON messages(json_extract(provenance, '$.routing.status'));
   CREATE INDEX IF NOT EXISTS ix_messages_access ON messages(json_extract(provenance, '$.accessRequest.status'));`;
