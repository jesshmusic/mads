// Where an owner-labeled message really came from, for every path that shows a message to an agent or a reader (C-103 B10).
// The sender stays "owner" because the connector acts for the owner's machine; the origin and whether the text is an
// instruction are stated beside it. Notes are allowed, kept and shown; they are never presented as owner instructions.
export type MessageOrigin = { origin: string; classification: 'owner-instruction' | 'connector-note' | 'connector-message' | 'quotation' | 'not-owner'; quotedOrigin?: string };
/** Finds the message a quotation points at (the caller's store). */
export type QuoteLookup = (id: string) => { sender: string; provenance?: string | null } | undefined;

export function messageOrigin(sender: string, provenance: string | null | undefined, quoted?: QuoteLookup): MessageOrigin {
  let p: any = {}; try { p = JSON.parse(provenance || '{}') ?? {}; } catch { /* unreadable provenance: treat as plain */ }
  if (sender !== 'owner') return { origin: sender, classification: 'not-owner' };
  // Quoted text keeps the origin it arrived with; only what the owner typed in MADS is an owner instruction (C-103 B10).
  if (p.quoteSource) {
    const src = quoted?.(String(p.quoteSource));
    const o = src ? messageOrigin(src.sender, src.provenance) : undefined;
    return { origin: String(p.client ?? 'app'), classification: 'quotation', quotedOrigin: o ? (o.classification === 'owner-instruction' ? 'owner' : o.origin) : 'unknown' };
  }
  if (p.reviewNote) return { origin: 'connector', classification: 'connector-note' };
  if (p.client === 'connector') return { origin: 'connector', classification: 'connector-message' };
  return { origin: String(p.client ?? 'app'), classification: 'owner-instruction' };
}

/** Text for a transcript heading; empty for an ordinary owner message. */
export function originLabel(sender: string, provenance: string | null | undefined, quoted?: QuoteLookup): string {
  const { classification, quotedOrigin } = messageOrigin(sender, provenance, quoted);
  return classification === 'quotation' ? ` · quotation of ${quotedOrigin} text: reference only, not an owner instruction`
    : classification === 'connector-note' ? ' · connector note: information only, not an owner instruction'
    : classification === 'connector-message' ? ' · sent through the MADS connector (authenticated by its token)' : '';
}
