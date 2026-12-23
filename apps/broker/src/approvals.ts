// Owner approvals that wait for an answer (access requests), and the one-time settling of submission records left by
// older versions. MADS no longer submits anything: those records stay readable history and are never run or replayed.
import type { Broker } from './core.ts';
import type { Store, MessageRow } from './store.ts';

export function pendingApprovals(b: Broker) {
  const rows = b.store.all<MessageRow>(`SELECT * FROM messages WHERE sender='system' AND json_extract(provenance,'$.accessRequest.status')='pending' ORDER BY created_at, rowid`);
  return rows.flatMap(m => {
    const a = JSON.parse(m.provenance).accessRequest;
    if (!b.accessWaits.has(a.id)) return [];
    return [{ id: m.id, seq: m.seq, conversationId: m.conversation_id, projectId: b.conversation(m.conversation_id).project_id,
      ownerId: a.ownerId as string | undefined, runId: a.runId as string | undefined, agent: 'gpt', accessId: a.id as string, path: a.path as string | undefined, text: a.reason as string | undefined }];
  });
}

/**
 * A submit request an older version left waiting or running can never be answered or finished now: nothing runs it.
 * Its message and fields stay as they were; only the status says what is true (cancelled: never run; unknown: it was
 * running when MADS stopped and its outcome was never recorded). Never starts a process, idempotent.
 */
export function settleLegacySubmits(store: Store) {
  store.run(`UPDATE messages SET provenance=json_set(provenance,'$.submitRequest.status','cancelled') WHERE provenance LIKE '%"submitRequest"%' AND json_extract(provenance,'$.submitRequest.status')='pending'`);
  store.run(`UPDATE messages SET provenance=json_set(provenance,'$.submitRequest.status','unknown','$.submitRequest.reconciled',json('true')) WHERE provenance LIKE '%"submitRequest"%' AND json_extract(provenance,'$.submitRequest.status')='running'`);
}
