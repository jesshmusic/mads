// Conversation list helpers (2026-12-17), kept pure so the web tests can check them.

/** The reply the owner has now seen: of the messages actually rendered, the agent reply (not the owner, not a MADS
 *  notice) that finished most recently. Completion time, not seq: replies can finish out of seq order. */
export function seenReply<M extends { sender: string; status: string; completed_at?: string | null }>(rendered: readonly M[]): M | undefined {
  let best: M | undefined;
  for (const m of rendered)
    if (m.sender !== 'owner' && m.sender !== 'system' && (m.status === 'completed' || m.status === 'imported') && m.completed_at
      && (!best || m.completed_at > best.completed_at!)) best = m;
  return best;
}

/** While the list is held (pointer or focus inside), rows keep the order they had, and a chat that arrives meanwhile
 *  is appended after them and keeps that place, so nothing moves under the pointer. Returns the held order to keep. */
export function holdOrder(held: readonly string[], current: readonly string[]): string[] {
  const now = new Set(current);
  const kept = held.filter(id => now.has(id)), seen = new Set(kept);
  return [...kept, ...current.filter(id => !seen.has(id))];
}
