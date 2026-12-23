// Search inside one chat and windowed history reads (owner review, 2026-12-19): every match with its message position, and a page of
// messages around any position, so an old result or checkpoint opens without loading every page between it and the newest message.
import type { Broker } from './core.ts';
import { BadRequest } from './contracts.ts';
import { like, excerpt } from './conversationList.ts';
import type { MessageRow } from './store.ts';

export const PAGE = 80;
export type InChatHit = { seq: number; id: string; sender: string; at: string; excerpt: string };

/** Matches in message text, newest first, completed or imported messages only (what the chat shows). */
export function searchInChat(b: Broker, conv: string, query: string, limit = 100): { hits: InChatHit[]; truncated: boolean } {
  b.conversation(conv);
  const q = query.trim().replace(/\s+/g, ' ').slice(0, 200);
  if (!q) return { hits: [], truncated: false };
  const rows = b.store.all<{ id: string; seq: number; sender: string; body: string; created_at: string }>(
    `SELECT id, seq, sender, body, created_at FROM messages WHERE conversation_id = ? AND status IN ('completed','imported') AND body LIKE ? ESCAPE '\\'
     ORDER BY seq DESC LIMIT ?`, conv, like(q), limit + 1);
  return { hits: rows.slice(0, limit).map(r => ({ seq: r.seq, id: r.id, sender: r.sender, at: r.created_at, excerpt: excerpt(r.body, q) })), truncated: rows.length > limit };
}

/** A page of messages in order, centered on `seq`: the messages before and after it, and whether more exist on either side. */
export function messagesAround(b: Broker, conv: string, seq: number): { messages: MessageRow[]; older: boolean; newer: boolean } {
  b.conversation(conv);
  if (!Number.isSafeInteger(seq) || seq < 1) throw new BadRequest('Invalid message position');
  const half = PAGE / 2;
  const before = b.store.all<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? AND seq <= ? ORDER BY seq DESC LIMIT ?', conv, seq, half + 1);
  const after = b.store.all<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?', conv, seq, half + 1);
  return { messages: [...before.slice(0, half).reverse(), ...after.slice(0, half)], older: before.length > half, newer: after.length > half };
}

/** The page after a position, for reading forward from an old window until the newest message. */
export function messagesAfter(b: Broker, conv: string, seq: number): { messages: MessageRow[]; newer: boolean } {
  b.conversation(conv);
  if (!Number.isSafeInteger(seq) || seq < 0) throw new BadRequest('Invalid message position');
  const rows = b.store.all<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?', conv, seq, PAGE + 1);
  return { messages: rows.slice(0, PAGE), newer: rows.length > PAGE };
}
