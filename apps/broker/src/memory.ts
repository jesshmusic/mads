// Project memory (owner decision, 2026-12-13): the owner's standing rules and notes the agents keep, stored by MADS
// (settings key `memory:<projectId>`) and given to every agent on every turn, in every conversation. Agents cannot keep
// memory themselves (Codex is read-only, GPT is stateless), so MADS keeps it for them.
// Rules are the owner's: only the owner adds or changes them (Settings > Memory). Notes may come from the owner or from
// an agent's fenced `memory` block; agents may change only notes.

export type MemKind = 'rule' | 'note';
export interface MemItem { id: string; kind: MemKind; text: string; title?: string; file?: string; by: string; at: string; pinned?: boolean }
export interface Memory { items: MemItem[]; next: { rule: number; note: number } }

export const MAX_ITEMS = 600;
export const RULES_BUDGET = 8_000;     // characters of rules sent each turn (about 2,000 tokens; keep rules concise)
export const NOTES_BUDGET = 8_000;     // characters of notes sent each turn (pinned, recent agent notes, then those on topic)
// One item can never be sent if it is larger than its budget, so the budget is also its limit (owner or agent alike).
const itemMax = (kind: MemKind) => (kind === 'rule' ? RULES_BUDGET : NOTES_BUDGET);

export const emptyMemory = (): Memory => ({ items: [], next: { rule: 1, note: 1 } });

export function parseMemory(raw: string | null | undefined): Memory {
  if (!raw) return emptyMemory();
  try {
    const v = JSON.parse(raw);
    const items: MemItem[] = Array.isArray(v?.items) ? v.items.filter((i: any) => i && typeof i.id === 'string' && (i.kind === 'rule' || i.kind === 'note') && typeof i.text === 'string') : [];
    const max = (k: MemKind) => Math.max(0, ...items.filter(i => i.kind === k).map(i => Number(i.id.split('-')[1]) || 0));
    return { items, next: { rule: Math.max(Number(v?.next?.rule) || 1, max('rule') + 1), note: Math.max(Number(v?.next?.note) || 1, max('note') + 1) } };
  } catch { return emptyMemory(); }
}

const clean = (s: unknown, max: number) => {
  const t = String(s ?? '').replace(/\r\n/g, '\n').trim();
  if (!t) throw new Error('the text is empty');
  if (t.length > max) throw new Error(`the text is too long (${t.length} characters; at most ${max})`);
  return t;
};
const cleanOpt = (s: unknown, max: number) => {
  const t = s == null || s === '' ? '' : String(s).trim();
  if (t.length > max) throw new Error(`the text is too long (${t.length} characters; at most ${max})`);
  return t || undefined;
};

/** Add an item. Agents add notes only. */
export function addItem(m: Memory, kind: MemKind, by: string, f: { text: unknown; title?: unknown; file?: unknown; pinned?: unknown }, at = new Date().toISOString()): MemItem {
  const agent = by !== 'owner';
  if (agent && kind !== 'note') throw new Error('rules are the owner\'s; agents add notes');
  if (m.items.length >= MAX_ITEMS) throw new Error(`memory is full (${MAX_ITEMS} items); remove some first`);
  const item: MemItem = { id: `${kind === 'rule' ? 'R' : 'N'}-${m.next[kind]++}`, kind, text: clean(f.text, itemMax(kind)), by, at };
  const title = cleanOpt(f.title, 120); if (title) item.title = title;
  const file = cleanOpt(f.file, 300); if (file) { if (/^[a-z]+:\/\//i.test(file) || file.includes('..')) throw new Error('file must be a path inside the project'); item.file = file; }
  if (f.pinned === true && !agent) item.pinned = true;
  m.items.push(item);
  return item;
}

/** Change or remove an item. Agents may touch notes only. */
export function changeItem(m: Memory, by: string, id: string, f: { text?: unknown; title?: unknown; pinned?: unknown } | null): MemItem {
  const i = m.items.findIndex(x => x.id === String(id).toUpperCase());
  if (i < 0) throw new Error(`no memory item ${id}`);
  const item = m.items[i];
  const agent = by !== 'owner';
  if (agent && item.kind !== 'note') throw new Error(`${item.id} is the owner's rule; agents cannot change it`);
  if (f === null) { m.items.splice(i, 1); return item; }
  if (f.text !== undefined) item.text = clean(f.text, itemMax(item.kind));
  if (f.title !== undefined) { const t = cleanOpt(f.title, 120); if (t) item.title = t; else delete item.title; }
  if (f.pinned !== undefined && !agent) { if (f.pinned === true) item.pinned = true; else delete item.pinned; }
  item.by = by; item.at = new Date().toISOString();
  return item;
}

/** Fenced `memory` blocks in an agent's reply: one change or a list. */
export function parseMemoryBlocks(reply: string): any[] {
  const out: any[] = [];
  for (const b of reply.matchAll(/^```memory[ \t]*\r?\n([\s\S]*?)^```/gm)) {
    try { const v = JSON.parse(b[1]); out.push(...(Array.isArray(v) ? v : [v])); } catch { out.push({ invalid: true }); }
  }
  return out;
}

/** Apply an agent's memory blocks. Returns what changed and what was refused. */
export function applyAgentOps(m: Memory, by: string, ops: any[]): { done: string[]; refused: string[] } {
  const done: string[] = [], refused: string[] = [];
  for (const o of ops) {
    try {
      if (!o || o.invalid) throw new Error('a memory block is not valid JSON');
      if (o.op === 'add') { const it = addItem(m, 'note', by, { text: o.text, title: o.title }); done.push(`added ${it.id}: ${short(it.text)}`); }
      else if (o.op === 'update') { const it = changeItem(m, by, o.id, { text: o.text, title: o.title }); done.push(`changed ${it.id}: ${short(it.text)}`); }
      else if (o.op === 'remove') { const it = changeItem(m, by, o.id, null); done.push(`removed ${it.id}: ${short(it.text)}`); }
      else throw new Error(`unknown op: ${o.op}`);
    } catch (e: any) { refused.push(e.message); }
  }
  return { done, refused };
}
const short = (s: string) => (s.length > 90 ? s.slice(0, 87) + '…' : s).replace(/\n/g, ' ');

const words = (s: string) => new Set((s.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).filter(w => !STOP.has(w)));
const STOP = new Set(['this', 'that', 'with', 'from', 'have', 'will', 'when', 'what', 'then', 'them', 'they', 'into', 'only', 'also', 'more', 'than', 'your', 'about', 'should', 'would', 'could', 'there', 'their', 'which', 'after', 'before', 'never', 'always', 'owner', 'claude', 'codex', 'task', 'tasks', 'make', 'need', 'needs', 'does', 'done', 'just', 'like', 'each', 'every', 'here', 'some', 'other', 'first', 'last', 'over', 'same', 'were', 'been', 'being', 'because']);
const line = (i: MemItem) => `- ${i.id}${i.title ? ` ${i.title}:` : ''} ${i.text.replace(/\n+/g, ' ')}${i.file ? ` (details: ${i.file})` : ''}`;

/**
 * The PROJECT MEMORY section of an agent's instructions: every rule (up to RULES_BUDGET), then notes: pinned, the 8 most
 * recent agent notes, then the notes most on topic for the new messages, up to NOTES_BUDGET.
 */
export function renderMemory(m: Memory, topic: string, canRead: boolean): string {
  const rules = m.items.filter(i => i.kind === 'rule');
  const notes = m.items.filter(i => i.kind === 'note');
  const guide = [
    'To keep something for later conversations (a fact you learned, a decision, a pitfall), end your reply with a fenced block whose language is `memory` and whose content is JSON: {"op": "add", "title": "short title", "text": "one or two sentences"}; also {"op": "update", "id": "N-12", "text": "…"} and {"op": "remove", "id": "N-12"}. MADS saves it and posts what changed. Keep notes short and lasting; never store secrets. Rules are the owner\'s and cannot be changed by agents.',
  ];
  if (!rules.length && !notes.length) return `\n\nPROJECT MEMORY (kept by MADS)\nNothing saved yet.\n${guide.join('\n')}`;
  const out: string[] = [];
  let used = 0;
  const ruleLines: string[] = [];
  for (const r of rules) { const l = line(r); if (used + l.length > RULES_BUDGET) { ruleLines.push(`- (${rules.length - ruleLines.length} more rules not shown: the owner's memory is over its size limit)`); break; } ruleLines.push(l); used += l.length; }
  if (ruleLines.length) out.push('Owner\'s standing rules (follow them in every conversation, as if the owner had just said them):', ...ruleLines);
  if (notes.length) {
    const t = words(topic);
    const scored = notes.map((n, idx) => {
      const w = words(`${n.title ?? ''} ${n.text} ${n.file ?? ''}`); let s = 0; for (const x of w) if (t.has(x)) s++;
      return { n, s, idx };
    });
    const pick: MemItem[] = []; const seen = new Set<string>(); let nb = 0;
    const take = (n: MemItem) => { if (seen.has(n.id)) return; const l = line(n); if (nb + l.length > NOTES_BUDGET) return; seen.add(n.id); pick.push(n); nb += l.length; };
    notes.filter(n => n.pinned).forEach(take);
    notes.filter(n => n.by !== 'owner').slice(-8).forEach(take);
    scored.filter(x => x.s >= 2).sort((a, b) => b.s - a.s || b.idx - a.idx).forEach(x => take(x.n));
    const left = notes.length - pick.length;
    out.push('', `Notes (${pick.length} of ${notes.length}: pinned, recent, and those on this topic; written by the owner and agents, so check them against the code):`, ...pick.map(line));
    if (left > 0) out.push(`- ${left} more notes are not shown.${canRead && notes.some(n => n.file) ? ' Notes with a details path are files in the project: search or read them when a topic comes up.' : ''}`);
  }
  return `\n\nPROJECT MEMORY (kept by MADS; you have no memory of your own between conversations)\n${out.join('\n')}\n${guide.join('\n')}`;
}
