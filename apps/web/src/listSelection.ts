// Multi-select for the sidebar session list. Pure, so the web tests can check it. A selection is a
// list of conversation IDs in the order they were picked; the list's visible order decides ranges.

/** Ctrl/Cmd+click: add the ID, or remove it when already selected. */
export function toggle(selection: readonly string[], id: string): string[] {
  return selection.includes(id) ? selection.filter(s => s !== id) : [...selection, id];
}

/** Shift+click: add every visible row from the anchor to the clicked row (either direction). Without a usable anchor
 *  it behaves like a plain toggle of the clicked row. */
export function range(selection: readonly string[], visible: readonly string[], anchor: string | null, id: string): string[] {
  const a = anchor === null ? -1 : visible.indexOf(anchor), b = visible.indexOf(id);
  if (a < 0 || b < 0) return toggle(selection, id);
  const span = visible.slice(Math.min(a, b), Math.max(a, b) + 1);
  return [...selection, ...span.filter(s => !selection.includes(s))];
}

/** Drops selected IDs that are no longer visible (filter change, archived, moved away). Returns the same array when
 *  nothing changed so state does not re-render. */
export function prune(selection: readonly string[], visible: readonly string[]): readonly string[] {
  const keep = new Set(visible), next = selection.filter(s => keep.has(s));
  return next.length === selection.length ? selection : next;
}
