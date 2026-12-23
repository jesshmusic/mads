// Version-control status for the project header: the branch (git) or stream/workspace (Perforce), and how many files
// have changed. Read-only commands only. Perforce counts need a whole-workspace scan (`reconcile -n -m`, about 30 s on
// a large Unreal project), so results are cached and refreshed in the background.
import fs from 'node:fs';
import path from 'node:path';
import { capture, scrubbedEnv } from './proc.ts';

export interface VcsStatus { kind: 'git' | 'perforce' | 'none'; branch?: string; changes?: number | null; at?: string; error?: string; checking?: boolean }

/** p4.exe: on PATH, in Program Files, or in \Perforce\bin on any drive (a local server install). */
export function findP4(env: NodeJS.ProcessEnv = process.env): string | null {
  const exe = process.platform === 'win32' ? 'p4.exe' : 'p4';
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) { const p = dir && path.join(dir, exe); if (p && fs.existsSync(p)) return p; }
  if (process.platform !== 'win32') return null;
  const tries = [env.ProgramFiles && path.join(env.ProgramFiles, 'Perforce', exe), env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Perforce', exe)];
  for (const d of 'CDEFGHIJ') tries.push(`${d}:\\Perforce\\bin\\${exe}`, `${d}:\\Perforce\\${exe}`);
  for (const p of tries) if (p && fs.existsSync(p)) return p;
  return null;
}

/** Which kind of project this is: a git work tree, a Perforce workspace (.p4config), or neither. */
export function vcsKind(root: string): 'git' | 'perforce' | 'none' {
  if (fs.existsSync(path.join(root, '.git'))) return 'git';
  if (fs.existsSync(path.join(root, '.p4config'))) return 'perforce';
  return 'none';
}

export async function gitStatus(root: string): Promise<VcsStatus> {
  const env = scrubbedEnv();
  const b = await capture(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], root, env, 15_000);
  if (b.code !== 0) return { kind: 'git', error: (b.err || b.out).trim().split('\n')[0] || 'git failed' };
  const s = await capture(['git', 'status', '--porcelain'], root, env, 60_000);
  return { kind: 'git', branch: b.out.trim(), changes: s.code === 0 ? s.out.split('\n').filter(l => l.trim()).length : null, at: new Date().toISOString() };
}

/** p4 finds .p4config from PWD (not the process cwd) when PWD is set, so it must be the project root. */
export const p4Env = (root: string) => scrubbedEnv({ P4CONFIG: '.p4config', PWD: root });

export interface P4File { path: string; status: string }
type P4Run = (cmd: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<{ code: number | null; out: string; err: string }>;
export interface P4Deps { run?: P4Run; p4?: string | null }
/** The result of one Perforce check: the changed files (null when a read failed), and whether the reconcile preview ran. */
export interface P4Check { kind: 'perforce'; branch?: string; files: P4File[] | null; full: boolean; at: string; error?: string }

/**
 * Read-only Perforce check (p4 info, opened, diff -se, reconcile -n; nothing here opens, syncs, reverts or submits).
 * "quick" is opened plus diff -se (files edited without checkout) plus the adds and deletes found by the last full
 * check (carry); "full" adds the whole-workspace reconcile preview, which is slow on a large depot. The count shown
 * in the header and the list under it come from the same files.
 */
export async function p4Check(root: string, mode: 'quick' | 'full', carry: P4File[] = [], deps: P4Deps = {}): Promise<P4Check> {
  const at = new Date().toISOString();
  const p4 = deps.p4 === undefined ? findP4() : deps.p4, run = deps.run ?? capture;
  const fail = (error: string, branch?: string): P4Check => ({ kind: 'perforce', branch, files: null, full: false, at, error });
  const first = (r: { out: string; err: string }, d: string) => (r.err || r.out).trim().split('\n')[0] || d;
  if (!p4) return fail('p4 not found');
  const env = p4Env(root);
  const info = await run([p4, '-ztag', '-F', '%clientName%|%clientStream%', 'info'], root, env, 15_000);
  if (info.code !== 0) return fail(first(info, 'p4 failed'));
  const [client, stream] = info.out.trim().split('|');
  if (!client || client === '*unknown*') return fail(`no workspace (p4 found no client for ${root}: check .p4config or p4 set P4CLIENT)`);
  const branch = stream || client;
  const files = new Map<string, P4File>();
  const add = (path: string, status: string) => { const k = path.replace(/#\d+$/, '').trim(); if (k && !files.has(k)) files.set(k, { path: k, status }); };
  const opened = await run([p4, '-ztag', '-F', '%depotFile%|%action%', 'opened', '-C', client], root, env, 60_000);
  if (opened.code !== 0) return fail(first(opened, 'p4 opened failed'), branch);
  for (const l of opened.out.split(/\r?\n/)) { const [f, act] = l.split('|'); if (f?.trim()) add(f, act || 'opened'); }
  if (mode === 'full') {
    const recon = await run([p4, 'reconcile', '-n', '-m', `//${client}/...`], root, env, 5 * 60_000);
    if (recon.code !== 0) return fail(first(recon, 'p4 reconcile preview failed'), branch);
    for (const l of `${recon.out}\n${recon.err}`.split(/\r?\n/)) { const m = /^(.*?) - (?:opened for|reconcile to) (\w+)/.exec(l); if (m) add(m[1], m[2]); }
  } else {
    const diff = await run([p4, '-ztag', '-F', '%depotFile%', 'diff', '-se', `//${client}/...`], root, env, 3 * 60_000);
    if (diff.code !== 0) return fail(first(diff, 'p4 diff failed'), branch);
    for (const l of diff.out.split(/\r?\n/)) if (l.trim() && !l.startsWith('...')) add(l, 'edit');
    for (const f of carry) add(f.path, f.status);
  }
  return { kind: 'perforce', branch, files: [...files.values()], full: mode === 'full', at };
}

export async function p4Status(root: string, mode: 'quick' | 'full' = 'full', carry: P4File[] = [], deps: P4Deps = {}): Promise<VcsStatus & { files?: P4File[]; full?: boolean }> {
  const c = await p4Check(root, mode, carry, deps);
  if (c.error) return { kind: 'perforce', error: c.error, ...(c.branch ? { branch: c.branch } : {}) };
  return { kind: 'perforce', branch: c.branch, changes: c.files ? c.files.length : null, at: c.at, files: c.files ?? undefined, full: c.full };
}

/** UC26: how a Git branch stands against its upstream, after refreshing the upstream. MADS only reads here; pushing is the
 *  lead agent's job once the owner approves it. "pushed" means the tips match now, not who pushed. */
export type Upstream = { status: 'pushed' | 'ahead' | 'behind' | 'diverged' | 'no-upstream' | 'detached' | 'unknown';
  branch?: string; upstream?: string; ahead?: number; behind?: number; detail?: string; at: string };
type Run = (cmd: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<{ code: number | null; out: string; err: string }>;
export async function gitUpstream(root: string, run: Run = capture): Promise<Upstream> {
  const at = new Date().toISOString();
  // Never a prompt: a refresh that needs a sign-in fails and the status stays unknown.
  const env = scrubbedEnv({ GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' });
  const git = (args: string[], ms = 15_000) => run(['git', '-C', root, ...args], root, env, ms);
  const first = (r: { out: string; err: string }) => (r.err || r.out).trim().split('\n')[0];
  const b = await git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (b.code !== 0) return { status: 'unknown', detail: first(b) || 'git failed', at };
  const branch = b.out.trim();
  if (branch === 'HEAD') return { status: 'detached', detail: 'No branch is checked out.', at };
  const u = await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (u.code !== 0) return { status: 'no-upstream', branch, detail: 'This branch has no upstream to push to.', at };
  const upstream = u.out.trim();
  const remote = (await git(['config', '--get', `branch.${branch}.remote`])).out.trim();
  const f = remote ? await git(['fetch', '--quiet', '--no-tags', '--prune', remote], 60_000) : { code: 1, out: '', err: 'no remote' };
  if (f.code !== 0) return { status: 'unknown', branch, upstream, detail: `Could not refresh ${upstream}: ${first(f) || 'fetch failed'}`, at };
  const c = await git(['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
  const [ahead, behind] = c.out.trim().split(/\s+/).map(Number);
  if (c.code !== 0 || !Number.isFinite(ahead) || !Number.isFinite(behind)) return { status: 'unknown', branch, upstream, detail: first(c) || 'could not compare', at };
  const status = ahead && behind ? 'diverged' : ahead ? 'ahead' : behind ? 'behind' : 'pushed';
  return { status, branch, upstream, ahead, behind, at };
}

/** Cached status per project; a refresh runs at most one check at a time. Perforce checks are quick (opened plus
 *  diff -se) unless the last reconcile preview is older than fullMaxAgeMs. */
export class VcsCache {
  private cache = new Map<string, VcsStatus>(); private running = new Set<string>(); private dirty = new Set<string>();
  /** Per project: the adds and deletes from the last full Perforce check, and when it ran. */
  private full = new Map<string, { at: number; carry: P4File[] }>();
  private deps: P4Deps;
  constructor(deps: P4Deps = {}) { this.deps = deps; }
  get(id: string, root: string, maxAgeMs: number, fullMaxAgeMs = 5 * 60_000): VcsStatus {
    const kind = vcsKind(root); if (kind === 'none') return { kind };
    const cur = this.cache.get(id);
    const stale = !cur || !cur.at || Date.now() - Date.parse(cur.at) > maxAgeMs;
    if (stale && !this.running.has(id)) this.start(id, root, kind, fullMaxAgeMs);
    return { ...(cur ?? { kind }), checking: this.running.has(id) };
  }
  private start(id: string, root: string, kind: 'git' | 'perforce', fullMaxAgeMs: number) {
    this.running.add(id);
    const f = this.full.get(id), mode = !f || Date.now() - f.at > fullMaxAgeMs ? 'full' : 'quick';
    void (kind === 'git' ? gitStatus(root) : p4Status(root, mode, f?.carry ?? [], this.deps)).catch((e: any) => ({ kind, error: e.message } as VcsStatus))
      .then(s => {
        const { files, full, ...status } = s as VcsStatus & { files?: P4File[]; full?: boolean };
        if (full && files) this.full.set(id, { at: Date.now(), carry: files.filter(x => /add|delete/.test(x.status)) });
        this.cache.set(id, { ...status, at: status.at ?? new Date().toISOString() });
      }).finally(() => {
        this.running.delete(id);
        if (this.dirty.delete(id)) this.start(id, root, kind, fullMaxAgeMs);   // something changed while it ran: read again once
      });
  }
  /** Mark the status out of date. With the project's root, also re-read it now (a turn just finished). */
  invalidate(id: string, root?: string, forceFull = false) {
    if (forceFull) this.full.delete(id);   // the workspace changed under the last preview, so its adds and deletes may differ
    const c = this.cache.get(id); if (c) this.cache.set(id, { ...c, at: undefined });
    if (!root) return;
    const kind = vcsKind(root); if (kind === 'none') return;
    if (this.running.has(id)) this.dirty.add(id); else this.start(id, root, kind, 5 * 60_000);
  }
  /** A full check's result (the Changes list ran one): keep its adds and deletes for the quick checks, and its count. */
  record(id: string, files: P4File[], branch?: string) {
    this.full.set(id, { at: Date.now(), carry: files.filter(x => /add|delete/.test(x.status)) });
    this.cache.set(id, { kind: 'perforce', branch, changes: files.length, at: new Date().toISOString() });
  }
}
