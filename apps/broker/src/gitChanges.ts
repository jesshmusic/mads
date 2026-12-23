// UC07: uncommitted work in a Git project. Owner decision 2026-12-17: chat is never held for it. Each editing turn of
// Claude or Codex is told which changed files no agent reported editing; an agent about to implement that cannot account
// for them asks the owner with an ordinary question. MADS never reverts, discards or deletes the owner's files. The
// Changes list labels each changed file with what MADS observed: changed before an agent's turn started, and changed by
// an agent (paths it reported editing). Labels describe file activity only; no line authorship is inferred.
import path from 'node:path';
import { capture, scrubbedEnv } from './proc.ts';
import type { Store } from './store.ts';

export type Changed = { path: string; status: string; added: number | null; removed: number | null; labels: string[] };
type Run = (cmd: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<{ code: number | null; out: string; err: string }>;

const BEFORE = 'dirtyBefore:', CLEAN = 'seenClean:', EDITED = 'agentEdited:';
/** SQLite and ISO times as milliseconds (`datetime('now')` has no zone: it is UTC). */
const ms = (t: string) => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : t.replace(' ', 'T') + 'Z');
const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '');
const key = (p: string) => process.platform === 'win32' ? norm(p).toLowerCase() : norm(p);
/** An agent-reported path as a key relative to the checkout: Claude reports absolute paths, Git relative ones. */
const relKey = (root: string, p: string) => key(path.isAbsolute(p) ? path.relative(root, p) : p);

/** The working tree's changed files (tracked and untracked) with line counts where Git has them. Null outside Git. */
export async function workingTree(root: string, run: Run = capture, counts = true): Promise<{ path: string; status: string; added: number | null; removed: number | null }[] | null> {
  const env = scrubbedEnv({ GIT_TERMINAL_PROMPT: '0' });
  // NUL-separated output: names arrive exactly as stored (no quoting or escapes), and a rename's two names are separate
  // records, so a name containing " -> " is never mistaken for one.
  const st = await run(['git', '-C', root, 'status', '--porcelain=v1', '-z', '--untracked-files=all'], root, env, 60_000);
  if (st.code !== 0) return null;
  const files: { path: string; status: string }[] = [];
  const recs = st.out.split('\0');
  for (let i = 0; i < recs.length; i++) {
    const rec = recs[i]; if (rec.length < 4) continue;
    const xy = rec.slice(0, 2);
    files.push({ path: norm(rec.slice(3)), status: xy.trim() || 'M' });
    if (/[RC]/.test(xy)) i++;   // the next record is the rename's or copy's source name
  }
  const lines = new Map<string, [number | null, number | null]>();
  const ns = counts ? await run(['git', '-C', root, 'diff', '--numstat', '-z', 'HEAD'], root, env, 60_000) : null;
  if (ns?.code === 0) {
    const parts = ns.out.split('\0');
    for (let i = 0; i < parts.length; i++) {
      const m = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(parts[i]); if (!m) continue;
      let name = m[3];
      if (!name) { name = parts[i + 2] ?? ''; i += 2; }   // rename: "a\tr\t" then the old name, then the new one
      lines.set(key(name), [m[1] === '-' ? null : Number(m[1]), m[2] === '-' ? null : Number(m[2])]);
    }
  }
  return files.map(f => ({ ...f, added: lines.get(key(f.path))?.[0] ?? null, removed: lines.get(key(f.path))?.[1] ?? null }));
}

/** Paths agents reported editing in one checkout of this project (their latest 500 reports), with who edited each. The one
 *  source for both the Changes labels and which uncommitted files are an agent's own work. Reports from before 2026-12-17
 *  name no checkout: their absolute paths are exact, their relative ones may come from a branch checkout, so `strict`
 *  (attribution) skips those while the Changes labels read them as the project folder's. */
function agentEdits(store: Store, projectId: string, primary: string, root: string, names: Record<string, string> = {}, strict = false) {
  const by = new Map<string, Set<string>>(), last = new Map<string, number>(), here = key(root);
  const rows = store.all<{ sender: string; paths: string; checkout: string | null; done: string | null; created: string; ledger: number | null }>(`SELECT m.sender, json_extract(m.provenance, '$.changedPaths') paths,
    json_extract(m.provenance, '$.checkout') checkout, m.completed_at done, m.created_at created,
    json_extract(m.provenance, '$.ledger') ledger FROM messages m
    JOIN conversations c ON c.id = m.conversation_id WHERE c.project_id = ? AND m.sender <> 'owner'
      AND json_type(m.provenance, '$.changedPaths') = 'array' ORDER BY m.created_at DESC LIMIT 500`, projectId);
  for (const r of rows) if (!r.checkout || key(r.checkout) === here) for (const p of JSON.parse(r.paths) as string[]) {
    if (!r.checkout && !path.isAbsolute(p) && (strict || key(primary) !== here)) continue;
    const k = relKey(root, p);
    if (!by.has(k)) by.set(k, new Set());
    by.get(k)!.add(names[r.sender] ?? r.sender);
    if (!r.ledger) last.set(k, Math.max(last.get(k) ?? 0, ms(r.done ?? r.created)));   // reports from before the edit ledger only
  }
  return { by, last };
}

const ledgerKey = (projectId: string, root: string) => projectId + ':' + key(root);
const readMap = (store: Store, k: string): Record<string, number> => { try { return JSON.parse(store.getSetting(k) ?? '{}'); } catch { return {}; } };

/** UC07: an agent reported editing these paths in this checkout just now (each tool event). The one record of when an
 *  agent last touched a file; finishing a turn or running tests later never renews it. */
export function recordEdits(store: Store, projectId: string, root: string, paths: string[], now = Date.now()) {
  const at = EDITED + ledgerKey(projectId, root), edited = readMap(store, at);
  for (const p of paths) edited[relKey(root, p)] = now;
  const keep = Object.entries(edited).sort((a, b) => b[1] - a[1]).slice(0, 5000);   // newest 5,000 paths
  store.setSetting(at, JSON.stringify(Object.fromEntries(keep)));
}

/** Every read of a checkout's working tree (turn start, the Changes list) records which agent-edited files are clean
 *  now, and returns, for each changed file, whether an agent edited it after it was last seen clean. */
function observe(store: Store, projectId: string, primary: string, root: string, files: { path: string }[], now = Date.now()) {
  const edited = readMap(store, EDITED + ledgerKey(projectId, root));
  const { last: legacy } = agentEdits(store, projectId, primary, root, {}, true);
  const at = CLEAN + ledgerKey(projectId, root), seen = readMap(store, at), dirty = new Set(files.map(f => key(f.path)));
  const clean: Record<string, number> = {};
  // `now` is when the read started: an edit reported while Git was still reading is newer than this observation.
  for (const k of new Set([...Object.keys(edited), ...legacy.keys()])) { const t = dirty.has(k) ? seen[k] : Math.max(seen[k] ?? 0, now); if (t !== undefined) clean[k] = t; }
  store.setSetting(at, JSON.stringify(clean));
  return (f: { path: string }) => { const k = key(f.path), t = Math.max(edited[k] ?? 0, legacy.get(k) ?? 0); return t > 0 && t > (clean[k] ?? 0); };
}

/** Changed files no agent edited since the file was last seen clean: probably the owner's work in progress. */
export function unattributed(store: Store, projectId: string, primary: string, root: string, files: { path: string }[], readAt = Date.now()) {
  const agentMade = observe(store, projectId, primary, root, files, readAt);
  return files.filter(f => !agentMade(f));
}

/** Files found changed as an agent's turn starts are remembered as changed before agents started (Changes labels). */
export function rememberBefore(store: Store, projectId: string, primary: string, root: string, now: { path: string }[], unclaimed: { path: string }[]) {
  const at = BEFORE + projectId + (key(root) === key(primary) ? '' : ':' + key(root));   // one record per checkout
  const before = new Set<string>(JSON.parse(store.getSetting(at) ?? '[]'));
  for (const f of unclaimed) before.add(key(f.path));
  const current = new Set(now.map(f => key(f.path)));
  store.setSetting(at, JSON.stringify([...before].filter(p => current.has(p))));
}

/** The Changes list: each changed file with every label that applies (before agents started, changed by an agent). */
export async function changes(store: Store, projectId: string, root: string, names: Record<string, string>, run: Run = capture): Promise<Changed[] | null> {
  const readAt = Date.now();   // before Git starts reading
  const now = await workingTree(root, run);
  if (!now) return null;
  observe(store, projectId, root, root, now, readAt);   // the Changes list's read counts as a clean observation too
  const before = new Set<string>(JSON.parse(store.getSetting(BEFORE + projectId) ?? '[]'));
  const { by } = agentEdits(store, projectId, root, root, names);
  return now.map(f => ({ ...f, labels: [
    ...(before.has(key(f.path)) ? ['Changed before agents started'] : []),
    ...[...by.get(key(f.path)) ?? []].map(n => `Changed by ${n}`),
  ] }));
}
