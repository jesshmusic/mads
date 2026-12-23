// Long-conversation management: continue in a new chat with an editable summary, and optional named
// checkpoints. Nothing here calls an agent: the draft summary is assembled from what is already recorded, the owner edits it,
// and the original chat stays intact, searchable and linked. Checkpoints are owner-made bookmarks kept in settings.
import type { Broker } from './core.ts';
import { BadRequest } from './contracts.ts';
import { nowIso } from './store.ts';
import { setArchived } from './conversationList.ts';

export type Checkpoint = { id: string; name: string; seq: number; summary: string; at: string };
const CP = 'convCheckpoints:', FROM = 'convContinuedFrom:';
/** The most a continuation summary may hold. The draft is built to fit; the dialog shows the length. */
export const SUMMARY_LIMIT = 20000;
const clip = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

export function checkpoints(b: Broker, conv: string): Checkpoint[] {
  try { const v = JSON.parse(b.store.getSetting(CP + conv) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
export function addCheckpoint(b: Broker, conv: string, input: { name?: unknown; summary?: unknown; seq?: unknown }): Checkpoint {
  b.conversation(conv);
  const name = clip(String(input.name ?? ''), 80);
  if (!name) throw new BadRequest('Give the checkpoint a name.');
  const last = b.store.get<{ s: number | null }>('SELECT MAX(seq) s FROM messages WHERE conversation_id = ?', conv)?.s ?? 0;
  if (!last) throw new BadRequest('This chat has no messages to mark yet.');
  const seq = input.seq === undefined ? last : Number(input.seq);
  if (!Number.isSafeInteger(seq) || seq < 1 || !b.store.get('SELECT 1 FROM messages WHERE conversation_id = ? AND seq = ?', conv, seq)) throw new BadRequest('That message is not in this chat.');
  const list = checkpoints(b, conv);
  if (list.length >= 100) throw new BadRequest('This chat already has 100 checkpoints.');
  const cp: Checkpoint = { id: 'cp_' + Math.random().toString(36).slice(2, 10), name, seq, summary: String(input.summary ?? '').slice(0, 4000), at: nowIso() };
  b.store.setSetting(CP + conv, JSON.stringify([...list, cp].sort((a, c) => a.seq - c.seq)));
  return cp;
}
export function removeCheckpoint(b: Broker, conv: string, id: string) {
  b.conversation(conv);
  b.store.setSetting(CP + conv, JSON.stringify(checkpoints(b, conv).filter(c => c.id !== id)));
}

/**
 * A starting summary the owner edits before anything is created. Built from the record, never from an agent. It states what is
 * recorded (requests, checkpoints, pinned decisions, open questions, run outcomes) and never infers that work succeeded because a
 * reply said so. It is trimmed to SUMMARY_LIMIT, newest-first within each section, and says what it left out.
 */
export function draftSummary(b: Broker, conv: string): { title: string; summary: string; messages: number; omitted: number; limit: number } {
  const c = b.conversation(conv);
  const rows = b.store.all<{ seq: number; sender: string; body: string; provenance: string; created_at: string }>(
    "SELECT seq, sender, body, provenance, created_at FROM messages WHERE conversation_id = ? AND status = 'completed' ORDER BY seq", conv);
  const owner = rows.filter(r => r.sender === 'owner');
  const pinned = rows.filter(r => { try { return !!JSON.parse(r.provenance || '{}').pinned; } catch { return false; } });
  const cps = checkpoints(b, conv);
  const runs = b.store.all<{ status: string; n: number }>('SELECT status, COUNT(*) n FROM runs WHERE conversation_id = ? GROUP BY status', conv);
  const open = b.pendingQuestions().filter((q: { conversationId: string }) => q.conversationId === conv).length;
  const head = `Continuing from "${c.title}" (${rows.length} messages, ${rows[0]?.created_at.slice(0, 10) ?? 'no messages'} to ${rows.at(-1)?.created_at.slice(0, 10) ?? ''}). The original chat is kept and searchable.`;
  const sections: { title: string; lines: string[] }[] = [];
  if (owner[0]) sections.push({ title: 'Original request', lines: ['- ' + clip(owner[0].body, 400)] });
  if (cps.length) sections.push({ title: 'Checkpoints', lines: cps.map(p => `- ${p.name} (message ${p.seq})${p.summary ? ': ' + clip(p.summary, 300) : ''}`) });
  if (pinned.length) sections.push({ title: 'Pinned decisions', lines: pinned.map(r => `- ${clip(r.body, 400)}`).reverse() });
  if (owner.length > 1) sections.push({ title: 'Most recent requests', lines: owner.slice(1).map(r => `- ${clip(r.body, 300)}`).reverse() });
  const recorded = [...(open ? [`- ${open} question${open === 1 ? '' : 's'} waiting for the owner in the original chat`] : []),
    ...runs.filter(r => r.status !== 'completed').map(r => `- ${r.n} run${r.n === 1 ? '' : 's'} ${r.status.replace('_', ' ')}`)];
  if (recorded.length) sections.push({ title: 'Recorded open items (not carried over)', lines: recorded });
  const last = rows.filter(r => r.sender !== 'owner' && r.sender !== 'system').at(-1);
  if (last) sections.push({ title: `Last reply (${last.sender}), not verified by this summary`, lines: [clip(last.body, 800)] });
  // Fit the limit: drop the oldest lines of the longest sections first, then say how many lines were left out.
  let omitted = 0;
  const text = () => [head, ...sections.filter(x => x.lines.length).flatMap(x => ['', x.title + ':', ...x.lines]), ...(omitted ? ['', `(${omitted} older line${omitted === 1 ? '' : 's'} left out to fit the size limit; the original chat has them.)`] : [])].join('\n');
  while (text().length > SUMMARY_LIMIT - 200) {
    const longest = sections.filter(x => x.lines.length > 1).sort((a, c) => c.lines.length - a.lines.length)[0];
    if (!longest) break;
    longest.lines.pop(); omitted++;
  }
  return { title: `${c.title} (continued)`.slice(0, 120), summary: text().slice(0, SUMMARY_LIMIT), messages: rows.length, omitted, limit: SUMMARY_LIMIT };
}

/**
 * Creates the new chat in the same project and records the link and the owner's edited summary together, so a failure leaves
 * nothing half made. The summary is an agent-visible context record (kind continuation-summary), labeled as background, never as
 * an instruction. Archiving the original is last and optional; active work stays where it is.
 */
export function continueConversation(b: Broker, conv: string, input: { summary?: unknown; title?: unknown; archiveOriginal?: unknown }): { id: string } {
  const c = b.conversation(conv);
  const summary = String(input.summary ?? '').trim();
  if (!summary) throw new BadRequest('The summary is empty.');
  if (summary.length > SUMMARY_LIMIT) throw new BadRequest(`The summary is too long (${summary.length} of ${SUMMARY_LIMIT} characters). Shorten it.`);
  const { id, message } = b.store.tx(() => {
    const id = b.createConversation(c.project_id, String(input.title ?? '').trim() || `${c.title} (continued)`);
    b.store.setSetting(FROM + id, conv);
    const message = b.store.insertMessage({ conversationId: id, sender: 'system', recipients: ['owner'], status: 'completed', body: summary,
      provenance: { kind: 'continuation-summary', continuedFrom: conv } });
    return { id, message };
  });
  b.emit(id, null, 'message.committed', { message });
  if (input.archiveOriginal === true) setArchived(b, conv, true);
  return { id };
}
export function continuedFrom(b: Broker, id: string): string | undefined { return b.store.getSetting(FROM + id) ?? undefined; }
