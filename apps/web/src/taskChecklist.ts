// A task's checklist is Markdown task-list lines in its detail: "- [ ] step" and "- [x] step". Agents already edit the detail
// (a `board` update), so the checklist needs no separate storage or tool; the Checklist tab only reads it.
export interface CheckItem { text: string; done: boolean }
const LINE = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(\S.*?)\s*$/;
export function parseChecklist(notes: string | undefined, max = 200): CheckItem[] {
  const out: CheckItem[] = [];
  let fence = false;
  for (const line of (notes ?? '').split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const m = LINE.exec(line);
    if (m) { out.push({ text: m[2], done: m[1] !== ' ' }); if (out.length >= max) break; }
  }
  return out;
}
/** In-progress tasks that have a checklist, this session's own tasks first, then the board order. A task with no checklist is not listed, and with none the Checklist tab is not shown. */
export function inProgressChecklists<T extends { id: string; status: string; notes?: string }>(tasks: T[], linked: Set<string>) {
  const open = tasks.filter(t => t.status === 'IN PROGRESS').map(t => ({ task: t, items: parseChecklist(t.notes), linked: linked.has(t.id) }));
  const withList = open.filter(x => x.items.length);
  return [...withList.filter(x => x.linked), ...withList.filter(x => !x.linked)];
}

const FENCE = /^\s*(```|~~~)/;
/**
 * Write a checklist into a task's detail: the existing task-list lines (outside code fences) are replaced by `items` at the place of the first one,
 * or appended after the text when there were none. Everything else in the detail is kept as written.
 */
export function withChecklist(notes: string | undefined, items: CheckItem[]): string {
  const block = items.filter(i => i.text.trim()).map(i => `- [${i.done ? 'x' : ' '}] ${i.text.trim()}`);
  const out: string[] = []; let fence = false, placed = false;
  for (const line of (notes ?? '').split(/\r?\n/)) {
    if (FENCE.test(line)) { fence = !fence; out.push(line); continue; }
    if (!fence && LINE.test(line)) { if (!placed) { out.push(...block); placed = true; } continue; }
    out.push(line);
  }
  if (!placed && block.length) { while (out.length && !out[out.length - 1].trim()) out.pop(); if (out.length) out.push(''); out.push(...block); }
  return out.join('\n');
}
