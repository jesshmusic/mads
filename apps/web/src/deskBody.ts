// Lead workstation content. Keep questions and access requests in the chat message only.
// The owner can open recorded changes for files touched during a live turn.
export type Thumb = { key: string; path: string; alt: string };
export type Change = { file: string; snippet: string };
type Extras = { notice?: string; images?: Thumb[] };
export type DeskBody = Extras & (
  | { kind: 'task' }
  | { kind: 'reply'; reply: string }
  | { kind: 'files'; files: string[]; more: number; withSnippet?: string[]; changes?: Change[] }
  | { kind: 'files+reply'; files: string[]; more: number; reply: string; withSnippet?: string[]; changes?: Change[] });

export function deskBody(o: {
  live: boolean; files: string[]; reply?: string; hasTask?: boolean; maxFiles?: number; maxReply?: number;
  notice?: string; images?: Thumb[];
  /** Recorded code samples by file path, and the files whose sample the owner opened with "Show change". */
  snippets?: Record<string, string>; open?: string[];
}): DeskBody {
  const extras: Extras = {};
  if (o.notice) extras.notice = o.notice;
  if (o.images?.length) extras.images = o.images;
  return { ...plain(o), ...extras };
}

function plain(o: Parameters<typeof deskBody>[0]): DeskBody {
  if (!o.live) {
    // An idle agent shows its task; with no task at all, its latest reply is more useful than an empty line.
    const last = o.hasTask === false ? excerpt(o.reply ?? '', o.maxReply ?? 220) : '';
    return last ? { kind: 'reply', reply: last } : { kind: 'task' };
  }
  const unique = [...new Set(o.files.filter(f => typeof f === 'string' && f))];
  if (!unique.length) {
    // Files are not always reported (or not yet): a live turn's reply still shows once it exists.
    const only = excerpt(o.reply ?? '', o.maxReply ?? 220);
    return only ? { kind: 'reply', reply: only } : { kind: 'task' };
  }
  const max = o.maxFiles ?? 4;
  const shown = unique.slice(-max).reverse();   // newest first
  const snippets = o.snippets ?? {};
  const withSnippet = shown.filter(f => snippets[f]);
  const open = withSnippet.filter(f => o.open?.includes(f));
  const base = { files: shown, more: unique.length - shown.length, ...(withSnippet.length ? { withSnippet } : {}), ...(open.length ? { changes: open.map(file => ({ file, snippet: snippets[file] })) } : {}) };
  const reply = excerpt(o.reply ?? '', o.maxReply ?? 220);
  return reply ? { kind: 'files+reply', ...base, reply } : { kind: 'files', ...base };
}

/** Code samples the broker recorded next to a reply's changedPaths (path to capped -/+ text). */
export function changeSnippets(provenance: unknown): Record<string, string> {
  try {
    const p = typeof provenance === 'string' ? JSON.parse(provenance || '{}') : provenance as any;
    const raw = p?.changeSnippets;
    return raw && typeof raw === 'object' ? Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string' && v)) as Record<string, string> : {};
  } catch { return {}; }
}

type Msg = { id: string; sender: string; body: string; created_at: string; provenance?: unknown };
const prov = (m: Msg | undefined): any => { try { return typeof m?.provenance === 'string' ? JSON.parse(m.provenance || '{}') : (m?.provenance ?? {}); } catch { return {}; } };

/**
 * The agent's current MADS notice: the newest system note tagged with it (provenance.agent), as one plain line. It is
 * dropped once the agent has started a turn after it (that turn supersedes it) or after maxAgeMs. Untagged older notes never show here.
 */
export function agentNoticeLine(messages: Msg[], agent: string, o: { since?: string; now?: number; maxAgeMs?: number } = {}): string | undefined {
  let best: Msg | undefined;
  for (const m of messages) if (m.sender === 'system' && prov(m).agent === agent && prov(m).kind === 'studio-notice' && (!best || m.created_at >= best.created_at)) best = m;
  if (!best) return undefined;
  const at = Date.parse(best.created_at);
  if (o.since && at < Date.parse(o.since)) return undefined;
  if (o.now !== undefined && o.now - at > (o.maxAgeMs ?? 30 * 60_000)) return undefined;
  return best.body.replace(/[*`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 240) || undefined;
}

const IMAGE_MARKDOWN = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
/** Thumbnails for the images a turn attached (provenance.attachments of kind image) and project images the reply embeds. */
export function turnImages(messages: Array<Msg | undefined>, projectId?: string, max = 4): Thumb[] {
  const out = new Map<string, Thumb>();
  for (const m of messages) {
    if (!m) continue;
    const att = prov(m).attachments;
    if (Array.isArray(att)) for (const a of att) if (a?.kind === 'image' && typeof a.id === 'string') out.set('a' + a.id, { key: 'a' + a.id, path: '/api/attachments/' + a.id, alt: String(a.name ?? 'image') });
    if (projectId && m.sender !== 'owner' && m.sender !== 'system') for (const x of m.body.matchAll(IMAGE_MARKDOWN)) {
      const src = x[2];
      if (!/^[a-z][a-z0-9+.-]*:/i.test(src)) out.set('p' + src, { key: 'p' + src, path: '/api/projects/' + encodeURIComponent(projectId) + '/image?path=' + encodeURIComponent(src), alt: x[1] || baseName(src) });
    }
  }
  return [...out.values()].slice(0, max);
}

/** A short plain-text excerpt of a chat reply: code blocks and markup dropped, whitespace collapsed, cut at a word. */
export function excerpt(text: string, max: number): string {
  const plain = text.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/[`*_>#]/g, '').replace(/\s+/g, ' ').trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), max * 0.6)).trimEnd() + '…';
}

/** Files the run's reply message recorded as touched (the broker keeps them in its provenance as the turn goes). */
export function touchedFiles(provenance: unknown): string[] {
  try {
    const p = typeof provenance === 'string' ? JSON.parse(provenance || '{}') : provenance as any;
    return Array.isArray(p?.changedPaths) ? p.changedPaths.filter((f: unknown) => typeof f === 'string') : [];
  } catch { return []; }
}

export const baseName = (file: string) => file.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || file;

/** The task a card shows when its run has no linked task: the agent's In progress board task, else its first To do one. */
export function assignedTask<T extends { id: string; status: string; assignee?: string }>(tasks: T[], agent: string): T | undefined {
  const norm = (t: T) => t.status.toUpperCase().replace(/[_-]/g, ' ');
  const mine = tasks.filter(t => t.assignee === agent);
  return mine.find(t => norm(t) === 'IN PROGRESS') ?? mine.find(t => ['TODO', 'TO DO', 'READY', 'QUEUED'].includes(norm(t)));
}

const compact = (n: number) => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'k' : String(Math.round(n));
const spanText = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? s + 's' : s < 3600 ? Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's' : Math.floor(s / 3600) + 'h ' + String(Math.floor(s % 3600 / 60)).padStart(2, '0') + 'm'; };
/**
 * What a finished turn used, for the foot of its card: time taken, tokens in (with the cached share) and out as the
 * agent reported them, and the files it changed. Parts the turn did not report are left out; no turn, or nothing to report, gives undefined.
 */
export function turnReport(o: { startedAt?: string | null; endedAt?: string | null; provenance?: unknown; files?: number }): string | undefined {
  const p = prov({ provenance: o.provenance } as Msg);
  const u = p.usage, num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
  const parts: string[] = [];
  const start = o.startedAt ? Date.parse(o.startedAt) : NaN, end = o.endedAt ? Date.parse(o.endedAt) : NaN;
  if (end >= start) parts.push(spanText(end - start));
  const input = num(u?.inputTokens), cached = num(u?.cachedInputTokens), out = num(u?.outputTokens);
  if (input !== undefined) parts.push(compact(input) + ' in' + (cached ? ' (' + compact(cached) + ' cached)' : ''));
  if (out !== undefined) parts.push(compact(out) + ' out');
  if (o.files) parts.push(o.files + (o.files === 1 ? ' file' : ' files') + ' changed');
  return parts.length ? 'Last turn · ' + parts.join(' · ') : undefined;
}
