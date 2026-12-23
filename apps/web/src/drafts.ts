// Unsent drafts survive a reload (UC13/UC25, workspace design 2026-12-17): the per-chat draft map is mirrored to
// localStorage on every change and read back at startup. Only what can be restored is kept: the text, recipients,
// mode, reply target and attachment references (not image previews, which are page-lifetime object URLs, and not an
// in-progress resend). A draft is removed when its message is sent, as before.
const KEY = 'mads-drafts';

export type SavedDrafts<D> = Map<string, D> & { /** Writes the current drafts now (page hide, and tests). */ flush(): void };

/**
 * The in-memory map is always current; the durable copy trails it. Serializing every saved draft into localStorage is synchronous
 * and grows with the number of drafts, so typing only schedules a write (quiet for `delayMs`, and never later than `maxWaitMs` after
 * the first unsaved change). A removal (sent or discarded) writes at once, and a hidden or closing page flushes. A pending write
 * always serializes the map as it is then, so it cannot bring back a draft that was removed.
 */
export function savedDrafts<D>(keep: (draft: D) => unknown, store: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage,
  { delayMs = 350, maxWaitMs = 2000, onChange }: { delayMs?: number; maxWaitMs?: number; onChange?: (old: D | undefined, next: D | undefined) => void } = {}): SavedDrafts<D> {
  const drafts = new Map<string, D>() as SavedDrafts<D>;
  try { for (const [id, d] of Object.entries(JSON.parse(store?.getItem(KEY) ?? '{}'))) drafts.set(id, d as D); } catch { /* unreadable: start empty */ }
  let timer: ReturnType<typeof setTimeout> | undefined, firstDirty = 0, dirty = false;
  const write = () => { try { store?.setItem(KEY, JSON.stringify(Object.fromEntries([...drafts].map(([id, d]) => [id, keep(d)])))); } catch { /* full or blocked */ } };
  const flush = () => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } if (!dirty) return; dirty = false; write(); };
  const schedule = () => {
    const now = Date.now();
    if (!dirty) { dirty = true; firstDirty = now; }
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(flush, Math.max(0, Math.min(delayMs, firstDirty + maxWaitMs - now)));
  };
  const set = drafts.set.bind(drafts), remove = drafts.delete.bind(drafts);
  drafts.set = (id, d) => { const prev = drafts.get(id); set(id, d); schedule(); onChange?.(prev, d); return drafts; };
  drafts.delete = id => { const prev = drafts.get(id), had = remove(id); if (had) { dirty = true; flush(); onChange?.(prev, undefined); } return had; };
  drafts.flush = flush;
  try {
    addEventListener?.('pagehide', flush);
    addEventListener?.('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  } catch { /* no window (tests) */ }
  return drafts;
}

/** "Ask in new chat" remembers which chat a side question came from, for the new chat's return link (this session). */
const ASKED = 'mads-asked-from';
export const askedFrom = {
  get(id: string): string | undefined { try { return JSON.parse(sessionStorage.getItem(ASKED) ?? '{}')[id]; } catch { return undefined; } },
  set(id: string, source: string) { try { sessionStorage.setItem(ASKED, JSON.stringify({ ...JSON.parse(sessionStorage.getItem(ASKED) ?? '{}'), [id]: source })); } catch { /* ignore */ } },
};
