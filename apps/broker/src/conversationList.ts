// Conversation list (option B of the conversation list research): last activity order, pins,
// reversible archive, an unread marker and search over titles, task IDs and message text. Everything except the three
// owner preferences below is derived from records MADS already keeps (messages, runs, scheduled production runs).
// Owner preferences live in settings: convPin:<id> (ISO time pinned), convArchived:<id> (ISO time archived) and
// convSeenAt:<id> (completion time of the newest agent reply the owner has seen at the bottom of the chat). Unread uses
// completion time, not message seq: seqs are allocated when a reply starts, so replies can finish out of seq order.
import type { Store } from './store.ts';
import { BadRequest } from './contracts.ts';

export type ListHost = {
  store: Store;
  conversation(id: string): { id: string; project_id: string; title: string };
  pendingQuestions(): { conversationId: string }[];
  pendingApprovals(): { conversationId: string }[];
  taskConversations(projectId: string): Record<string, string>;
  busyConversations(): Set<string>;
  unfinishedConversations(): string[];
  scheduledConversations(): Set<string>;
  tiedToProject(id: string): boolean;
};

export type ListFacts = { lastActivity: string; scheduled: boolean; pinnedAt: string | null; archivedAt: string | null;
  archived: boolean; unread: boolean; needsYou: boolean; active: boolean };

const PIN = 'convPin:', ARCHIVED = 'convArchived:', SEEN = 'convSeenAt:';
/** A reply delivered to the owner: an agent message (not the owner, not a routine MADS notice) that finished or was
 *  imported from ChatGPT Work. The same rule decides unread and the upgrade baseline. */
const DELIVERED = `m.sender NOT IN ('owner','system') AND m.status IN ('completed','imported')`;
const settingsWith = (store: Store, prefix: string) => new Map(store.all<{ key: string; value: string }>(
  'SELECT key, value FROM settings WHERE substr(key, 1, ?) = ?', prefix.length, prefix).map(r => [r.key.slice(prefix.length), r.value]));

/** Unread starts from the upgrade: every existing conversation counts as seen up to its latest agent message, once. */
export function baselineSeen(store: Store) {
  if (store.getSetting('convSeenAtBaseline')) return;
  for (const r of store.all<{ id: string; at: string | null }>(`SELECT c.id, (SELECT MAX(m.completed_at) FROM messages m WHERE m.conversation_id = c.id
      AND ${DELIVERED}) at FROM conversations c`))
    if (r.at && !store.getSetting(SEEN + r.id)) store.setSetting(SEEN + r.id, r.at);
  store.setSetting('convSeenAtBaseline', new Date().toISOString());
}

/** Outstanding work in a conversation: the broker's own definition (runs, waiting turns, jobs, verifications) plus a run
 *  whose cancel is unconfirmed and an unfinished production run. */
const activeIds = (b: ListHost) => new Set([...b.busyConversations(),
  ...b.store.all<{ id: string }>(`SELECT DISTINCT conversation_id id FROM runs WHERE status = 'cancel_uncertain'`).map(r => r.id),
  ...b.unfinishedConversations()]);
const needsOf = (b: ListHost, pending?: { conversationId: string }[]) =>
  new Set((pending ?? [...b.pendingQuestions(), ...b.pendingApprovals()]).map(x => x.conversationId));

/**
 * Per-conversation list facts. Last activity: the latest message (completed, else created), agent run start or finish,
 * or creation. Opening a chat or renaming it never counts. An archived chat shows as archived only while it has nothing
 * for the owner, no active work and no activity since it was archived; new actionable activity brings it back.
 */
export function listFacts(b: ListHost, pending?: { conversationId: string }[]): Map<string, ListFacts> {
  const rows = b.store.all<{ id: string; created_at: string; last_msg: string | null; last_run: string | null; latest_done: string | null }>(
    `SELECT c.id, c.created_at,
       (SELECT MAX(COALESCE(m.completed_at, m.created_at)) FROM messages m WHERE m.conversation_id = c.id) last_msg,
       (SELECT MAX(COALESCE(r.ended_at, r.started_at, r.created_at)) FROM runs r WHERE r.conversation_id = c.id) last_run,
       (SELECT MAX(m.completed_at) FROM messages m WHERE m.conversation_id = c.id AND ${DELIVERED}) latest_done
     FROM conversations c`);
  const pins = settingsWith(b.store, PIN), archived = settingsWith(b.store, ARCHIVED), seen = settingsWith(b.store, SEEN);
  const needs = needsOf(b, pending), active = activeIds(b), scheduled = b.scheduledConversations();
  return new Map(rows.map(r => {
    const lastActivity = [r.created_at, r.last_msg ?? '', r.last_run ?? ''].reduce((a, x) => x > a ? x : a);
    const archivedAt = archived.get(r.id) ?? null;
    return [r.id, { lastActivity, scheduled: scheduled.has(r.id), pinnedAt: pins.get(r.id) ?? null, archivedAt,
      archived: !!archivedAt && !active.has(r.id) && lastActivity <= archivedAt,
      unread: !!r.latest_done && r.latest_done > (seen.get(r.id) ?? ''), needsYou: needs.has(r.id), active: active.has(r.id) }];
  }));
}

export function setPinned(b: ListHost, id: string, pinned: boolean) {
  b.conversation(id);
  if (pinned) { if (!b.store.getSetting(PIN + id)) b.store.setSetting(PIN + id, new Date().toISOString()); }
  else b.store.run('DELETE FROM settings WHERE key = ?', PIN + id);
}

/** Archive hides a chat; it never cancels work. A chat with something waiting for the owner or active work shows again until that settles. */
export function setArchived(b: ListHost, id: string, archive: boolean) {
  b.conversation(id);
  if (!archive) { b.store.run('DELETE FROM settings WHERE key = ?', ARCHIVED + id); return; }
  b.store.setSetting(ARCHIVED + id, new Date().toISOString());
}

/** Move a chat to another project (UC12). Reorganizing a chat is the owner's; MADS protects only what a move would break:
 *  a live execution environment (running or waiting work started under this project's folder and access), an approval
 *  that authorizes an operation in this project, records that still act for this project (a board task's own chat,
 *  unfinished assignments, jobs, reservations or production runs, an open ChatGPT Work exchange), and files that would be
 *  stranded. A question waiting for the owner, finished runs and finished records carry no authority and do not block it.
 *  Agents continue in the new project's folder: a session started in another folder is not resumed (the session check in
 *  Broker compares the folder). */
export function moveConversation(b: ListHost, id: string, projectId: string) {
  const c = b.conversation(id);
  if (!b.store.get('SELECT id FROM projects WHERE id = ?', projectId)) throw new BadRequest('No such project.');
  if (c.project_id === projectId) return;
  if (needsOf(b, b.pendingApprovals()).has(id)) throw new BadRequest('This chat has an approval waiting for you. Resolve it before moving it.');
  if (activeIds(b).has(id)) throw new BadRequest('Work is still running in this chat. Move it when the work finishes.');
  if (Object.values(b.taskConversations(c.project_id)).includes(id))
    throw new BadRequest('This chat belongs to a task on this project\'s board, so it stays with that project.');
  const tied = b.tiedToProject(id) || [['reservations', 'released_at IS NULL']]
    .some(([t, live]) => b.store.get(`SELECT 1 FROM ${t} WHERE conversation_id = ? AND ${live} LIMIT 1`, id));
  const open = b.store.get(`SELECT 1 FROM exchanges WHERE conversation_id = ? AND status NOT IN ('imported','rejected','cancelled','canceled','expired','failed') LIMIT 1`, id);
  if (tied || open) throw new BadRequest('This chat has unfinished project work on record (assignments, jobs, production runs or a ChatGPT Work exchange), so it stays with its project.');
  // Files cross the project boundary with their chat only when nothing else depends on them: a file is available to the
  // chat that holds it or through its project's library, so a move must not strand one on either side.
  const borrowed = b.store.get(`SELECT 1 FROM messages m, json_each(m.provenance, '$.attachments') a JOIN attachments f ON f.id = json_extract(a.value, '$.id')
    WHERE m.conversation_id = ? AND f.conversation_id != ? LIMIT 1`, id, id);
  if (borrowed) throw new BadRequest('This chat uses files from other chats or the project library, which stay with this project. Attach them again in the other project instead.');
  const lent = b.store.get(`SELECT 1 FROM messages m, json_each(m.provenance, '$.attachments') a JOIN attachments f ON f.id = json_extract(a.value, '$.id')
    WHERE m.conversation_id != ? AND f.conversation_id = ? LIMIT 1`, id, id);
  if (lent) throw new BadRequest('Other chats in this project use files from this chat, so it stays with this project.');
  b.store.run('UPDATE conversations SET project_id = ? WHERE id = ?', projectId, id);
}

/** The owner saw this delivered reply at the bottom of the chat: raise the seen position to its completion time. It never
 *  moves back, so seeing an older reply (or a jump to an old match) cannot hide a newer one. */
export function markSeen(b: ListHost, id: string, messageId: string) {
  b.conversation(id);
  const m = b.store.get<{ at: string | null }>(`SELECT m.completed_at at FROM messages m WHERE m.id = ? AND m.conversation_id = ? AND ${DELIVERED}`, String(messageId), id);
  if (!m?.at) throw new BadRequest('messageId must name a delivered reply in this chat');
  if (m.at > (b.store.getSetting(SEEN + id) ?? '')) b.store.setSetting(SEEN + id, m.at);
}

export type SearchHit = { conversationId: string; projectId: string; title: string; match: 'task' | 'title' | 'message';
  taskId?: string; seq?: number; excerpt?: string };

export const like = (s: string) => '%' + s.replace(/[\\%_]/g, c => '\\' + c) + '%';
export function excerpt(body: string, q: string) {
  const flat = body.replace(/```[\w-]*|[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();   // plain text, not Markdown marks
  const at = flat.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return flat.slice(0, 140);
  const start = Math.max(0, at - 50);
  return (start ? '…' : '') + flat.slice(start, at + q.length + 80) + (at + q.length + 80 < flat.length ? '…' : '');
}

/**
 * Search one project (or all, only when asked) by linked task ID, title and message text. Ranked: exact task ID or
 * title, title prefix, other title matches, then message hits (newest first, one per chat, with an excerpt).
 */
export function searchConversations(b: ListHost, query: string, projectId: string | null, limit = 30): SearchHit[] {
  const q = query.trim().replace(/\s+/g, ' ').slice(0, 200);
  if (!q) return [];
  const lower = q.toLowerCase(), words = lower.split(' ');
  const convs = b.store.all<{ id: string; project_id: string; title: string }>(
    `SELECT id, project_id, title FROM conversations ${projectId ? 'WHERE project_id = ?' : ''}`, ...(projectId ? [projectId] : []));
  const byId = new Map(convs.map(c => [c.id, c]));
  const tasks = new Map<string, string>();   // conversation -> task ID
  for (const pid of new Set(convs.map(c => c.project_id)))
    for (const [task, chat] of Object.entries(b.taskConversations(pid))) tasks.set(chat, task);
  const ranked: { hit: SearchHit; rank: number }[] = [];
  for (const c of convs) {
    // An untitled session keeps the broker's sentinel (it is renamed after its first message) but shows, and is found, as "New session".
    const title = (c.title === 'New conversation' ? 'New session' : c.title).toLowerCase(), task = tasks.get(c.id);
    const rank = task?.toLowerCase() === lower || title === lower ? 0 : title.startsWith(lower) ? 1
      : words.every(w => title.includes(w) || task?.toLowerCase().includes(w)) ? 2 : -1;
    if (rank >= 0) ranked.push({ rank, hit: { conversationId: c.id, projectId: c.project_id, title: c.title,
      match: task && (task.toLowerCase() === lower || task.toLowerCase().includes(lower)) ? 'task' : 'title', ...(task && { taskId: task }) } });
  }
  ranked.sort((x, y) => x.rank - y.rank || x.hit.title.localeCompare(y.hit.title));
  const seen = new Set(ranked.map(r => r.hit.conversationId));
  // The newest matching delivered message per chat first, then the limit, so one busy chat cannot crowd out the rest.
  const bodies = b.store.all<{ conversation_id: string; seq: number; body: string }>(
    `SELECT conversation_id, seq, body FROM (SELECT m.conversation_id, m.seq, m.body, m.created_at,
        ROW_NUMBER() OVER (PARTITION BY m.conversation_id ORDER BY m.created_at DESC, m.seq DESC) n
      FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE m.status IN ('completed','imported') AND m.body LIKE ? ESCAPE '\\' ${projectId ? 'AND c.project_id = ?' : ''})
     WHERE n = 1 ORDER BY created_at DESC LIMIT ?`, like(q), ...(projectId ? [projectId] : []), limit);
  for (const m of bodies) {
    if (seen.has(m.conversation_id)) continue;
    const c = byId.get(m.conversation_id); if (!c) continue;
    seen.add(c.id);
    const task = tasks.get(c.id);
    ranked.push({ rank: 3, hit: { conversationId: c.id, projectId: c.project_id, title: c.title, match: 'message', seq: m.seq,
      excerpt: excerpt(m.body, q), ...(task && { taskId: task }) } });
  }
  return ranked.slice(0, limit).map(r => r.hit);
}
