// A reply continues at the bottom: once something newer is posted below a reply that is still being
// written, its next text starts a new bubble. The run's output message (same id, so everything that refers to the reply
// still does) moves to the bottom; the text already shown stays behind, in its place, as an ordinary finished message.
import { nowIso, type MessageRow } from './store.ts';
import type { Broker } from './core.ts';

/** `sealed`: streamed text left behind in earlier bubbles. `prefix`: the fence reopened at the top of this bubble.
 *  `mark`: how much of this bubble was already shown when something newer arrived. */
export type Segment = { sealed: string; prefix: string; mark?: number; parts: { id: string; from: number; prefix: string }[] };

/** The whole reply of a run's output message; `body` alone is only its last bubble once it has been split. */
export function replyText(m: { body: string; provenance?: string }): string {
  const p = JSON.parse(m.provenance || '{}');
  return typeof p.reply === 'string' ? p.reply : m.body;
}

// Blocks MADS or the chat reads as a whole are never cut in two.
const WHOLE = /^(question|board|mads|submit|schedule|team|mermaid|svg|math|chart)/i;

/** The code fence still open at the end of `text`. */
function openFence(text: string): { marker: string; info: string } | undefined {
  let open: { marker: string; info: string } | undefined;
  for (const line of text.split(/\r?\n/)) {
    const f = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!f) continue;
    if (!open) open = { marker: f[1]!, info: f[2]!.trim() };
    else if (f[1]![0] === open.marker[0] && f[1]!.length >= open.marker.length && !f[2]!.trim()) open = undefined;
  }
  return open;
}

/** Where to cut `raw` at or after `from`: after a blank line outside code, or after a line inside ordinary code. */
function boundary(before: string, raw: string, from: number): { at: number; fence?: { marker: string; info: string } } | undefined {
  for (let i = raw.indexOf('\n', Math.max(0, from - 1)); i >= 0; i = raw.indexOf('\n', i + 1)) {
    const at = i + 1, rest = raw.slice(at);
    if (at < from || !rest.trim()) continue;   // never pull shown text down, never leave an empty bubble
    const head = before + raw.slice(0, at), fence = openFence(head);
    if (!fence) { if (/\n[ \t\r]*\n$/.test(head)) return { at }; continue; }
    const opened = openFence(head.slice(0, head.lastIndexOf('\n', head.length - 2) + 1));   // not on the opening line itself
    if (opened && !WHOLE.test(fence.info) && !rest.startsWith(fence.marker)) return { at, fence };
  }
}

/** Something visible sits below this reply: another message with something to show, not one of this run's own. */
function displaced(b: Broker, m: MessageRow): boolean {
  return b.store.all<MessageRow>('SELECT * FROM messages WHERE conversation_id=? AND seq>? AND coalesce(run_id,\'\')<>?', m.conversation_id, m.seq, m.run_id ?? '')
    .some(x => (x.status !== 'queued' && x.status !== 'streaming') || !!b.partials.get(x.id));
}

function toBottom(b: Broker, m: MessageRow) {
  b.store.run('UPDATE messages SET seq=?, created_at=? WHERE id=?', b.store.nextSeq(m.conversation_id), nowIso(), m.id);
}

/** Leaves `body` behind where the reply was and moves the reply to the bottom. */
function seal(b: Broker, m: MessageRow, body: string): MessageRow {
  const p = JSON.parse(m.provenance || '{}');
  const keep = { agent: p.agent, agentName: p.agentName, mode: p.mode, roundId: p.roundId, configuration: p.configuration, continued: p.continued, segmentOf: m.id };
  return b.store.tx(() => {
    const at = m.seq, created = m.created_at;
    toBottom(b, m);
    const part = b.store.insertMessage({ conversationId: m.conversation_id, sender: m.sender, recipients: JSON.parse(m.recipients || '["owner"]'),
      status: 'completed', body, replyTo: p.continued ? undefined : m.reply_to ?? undefined, runId: m.run_id ?? undefined, provenance: keep });
    b.store.run('UPDATE messages SET seq=?, created_at=?, completed_at=? WHERE id=?', at, created, nowIso(), part.id);
    b.store.run("UPDATE messages SET provenance=json_set(coalesce(provenance,'{}'),'$.continued',json('true')) WHERE id=?", m.id);
    return b.store.message(part.id)!;
  });
}

/**
 * Called before `fresh` (already part of the partial text) is published. Returns true when it published the split itself,
 * with the continuation's text so far; otherwise the caller publishes `fresh` as usual.
 */
export function continueBelow(b: Broker, runId: string, msgId: string, fresh: string): boolean {
  const m = b.store.message(msgId);
  if (!m || (m.status !== 'streaming' && m.status !== 'queued')) return false;
  const s = b.segments.get(msgId) ?? { sealed: '', prefix: '', parts: [] };
  const all = b.partials.get(msgId) ?? '';
  const raw = all.slice(s.prefix.length);
  const shown = Math.max(0, raw.length - fresh.length);
  if (s.mark === undefined) {
    if (!displaced(b, m)) return false;
    if (!s.sealed && !raw.slice(0, shown).trim()) {   // nothing written yet: the whole bubble moves
      toBottom(b, m);
      b.emit(m.conversation_id, runId, 'message.updated', { message: b.store.message(msgId) });
      return false;
    }
    s.mark = shown; b.segments.set(msgId, s);
  }
  const cut = boundary(s.sealed, raw, s.mark);
  if (!cut) return false;
  const head = raw.slice(0, cut.at), tail = raw.slice(cut.at);
  const body = (s.prefix + head).trimEnd() + (cut.fence ? '\n' + cut.fence.marker : '');
  const part = seal(b, m, body);
  s.parts.push({ id: part.id, from: s.sealed.length, prefix: s.prefix }); s.sealed += head; s.mark = undefined;
  s.prefix = cut.fence ? cut.fence.marker + cut.fence.info + '\n' : '';
  b.segments.set(msgId, s); b.partials.set(msgId, s.prefix + tail);
  b.emit(m.conversation_id, runId, 'message.split', { runId, segment: part, message: b.store.message(msgId), live: s.prefix + tail });
  return true;
}

function remove(b: Broker, id: string) {
  b.store.run('DELETE FROM forwarded WHERE message_id=?', id);
  b.store.run('DELETE FROM messages WHERE id=?', id);
}

/** Takes the last `length` streamed characters off the reply: a draft the provider abandoned, wherever its bubbles are. */
export function discardDraft(b: Broker, runId: string, msgId: string, length: number) {
  const m = b.store.message(msgId);
  if (!m) return;
  const s = b.segments.get(msgId) ?? { sealed: '', prefix: '', parts: [] };
  const whole = s.sealed + (b.partials.get(msgId) ?? '').slice(s.prefix.length);
  const cut = Math.max(0, whole.length - length);
  for (let part = s.parts.at(-1); part && s.sealed.length > cut; part = s.parts.at(-1)) {
    const kept = whole.slice(part.from, Math.max(part.from, cut));
    if (kept.trim()) {
      b.store.run('UPDATE messages SET body=? WHERE id=?', (part.prefix + kept).trimEnd(), part.id);
      b.emit(m.conversation_id, runId, 'message.updated', { message: b.store.message(part.id) });
      s.sealed = whole.slice(0, cut);
      break;
    }
    remove(b, part.id); s.parts.pop(); s.sealed = whole.slice(0, part.from);
    b.emit(m.conversation_id, runId, 'message.removed', { messageId: part.id });
  }
  const raw = whole.slice(s.sealed.length, Math.max(s.sealed.length, cut));
  if (!raw) s.prefix = '';
  s.mark = undefined;
  if (!s.parts.length) b.store.run("UPDATE messages SET provenance=json_remove(coalesce(provenance,'{}'),'$.continued') WHERE id=?", msgId);
  b.segments.set(msgId, s); b.partials.set(msgId, s.prefix + raw);
  b.emit(m.conversation_id, runId, 'message.updated', { message: b.store.message(msgId) });
  b.emit(m.conversation_id, runId, 'message.live', { messageId: msgId, live: s.prefix + raw });
}

/** How much of `full`'s start is already on screen, paragraph by paragraph (notes can sit between two parts of an answer). */
function alreadyShown(sealed: string, full: string): number {
  const blank = /(\r?\n[ \t\r]*\n)/;
  const shown = new Set(sealed.split(blank).map(p => p.trim()).filter(Boolean));
  let length = 0;
  for (const part of full.split(blank)) {
    if (part.trim() && !shown.has(part.trim())) break;
    length += part.length;
  }
  return length;
}

/**
 * The body of the last bubble of a finished reply `full` (all of it when never split). A provider's final text need not
 * equal what streamed (Codex keeps only its answer), so it is located in the streamed text rather than assumed.
 */
export function lastBubble(b: Broker, msgId: string, full: string): { body: string; split: boolean } {
  const m = b.store.message(msgId)!, s = b.segments.get(msgId);
  const streamed = b.partials.get(msgId) ?? '';
  if (!s?.parts.length) {
    if (full.trim() && !streamed.trim() && displaced(b, m)) toBottom(b, m);   // nothing streamed: the reply is new now
    return { body: full, split: false };
  }
  const whole = s.sealed + streamed.slice(s.prefix.length);
  const at = whole.lastIndexOf(full.trim());
  const skip = at >= 0 ? Math.max(0, s.sealed.length - at) : alreadyShown(s.sealed, full.trim());
  const rest = full.trim().slice(skip).trim();
  if (rest) return { body: (skip ? s.prefix : '') + rest, split: true };
  // Everything final is already on screen: the last part left behind becomes the reply again, so no bubble is empty.
  const part = b.store.message(s.parts.pop()!.id)!;
  b.store.tx(() => {
    remove(b, part.id);
    b.store.run('UPDATE messages SET seq=?, created_at=? WHERE id=?', part.seq, part.created_at, msgId);
  });
  b.emit(m.conversation_id, m.run_id, 'message.removed', { messageId: part.id });
  return { body: part.body, split: true };
}
