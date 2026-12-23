// MADS-046/047: a run that MADS could not confirm stopped (cancel_uncertain) stays live, holding its
// task and its session slot, until process evidence shows its provider processes are gone. Time alone
// never confirms a stop.
//
// Evidence, recorded in the database so it survives restarts:
//  - every provider process spawned through proc.spawnAgent, with its creation time (pid reuse safe)
//    and the run it was spawned for (runProcs:<runId>, or runProcs:broker when spawned outside a run,
//    such as a long-lived app-server);
//  - while a run is live, its processes' descendants, refreshed on every check, so a grandchild that
//    outlives its parent is still covered;
//  - every broker process with its lifetime (brokers), for runs recorded before this evidence existed.
// The broker rechecks on a timer and resolves a run only when none of its evidence is still running.
import { execFile } from 'node:child_process';
import type { Store } from './store.ts';

export type Proc = { pid: number; ppid: number; created: number; cmd: string };
export type Table = () => Promise<Proc[] | undefined>;
type Rec = { pid: number; created: number; at: number; approx?: boolean };
type BrokerLife = { pid: number; at: string; until?: string };

const TOL = 5000;
const AGENT = /claude|codex|copilot/i;

/** All processes on this machine. Undefined when the query fails (which never confirms anything). */
export const processTable: Table = () => new Promise(resolve => {
  const parse = (out: string, row: (cols: string[]) => Proc | undefined) =>
    out.split(/\r?\n/).filter(Boolean).map(l => row(l.split('\t'))).filter((p): p is Proc => !!p);
  if (process.platform === 'win32') {
    const script = "$ErrorActionPreference='Stop';$e=[datetime]'1970-01-01';Get-CimInstance Win32_Process|ForEach-Object{$c=if($_.CreationDate){[int64]($_.CreationDate.ToUniversalTime()-$e).TotalMilliseconds}else{0};\"$($_.ProcessId)`t$($_.ParentProcessId)`t$c`t$($_.Name) $($_.CommandLine)\"}";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 30_000, maxBuffer: 64 << 20 },
      (err, out) => resolve(err ? undefined : parse(out, c => c.length >= 3 ? { pid: +c[0], ppid: +c[1], created: +c[2], cmd: c.slice(3).join('\t') } : undefined)));
  } else {
    execFile('ps', ['-A', '-o', 'pid=,ppid=,etimes=,args='], { timeout: 30_000, maxBuffer: 64 << 20 }, (err, out) => {
      const now = Date.now();
      resolve(err ? undefined : out.split('\n').filter(Boolean).map(l => {
        const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s*(.*)$/);
        return m ? { pid: +m[1], ppid: +m[2], created: now - +m[3] * 1000, cmd: m[4] } : undefined;
      }).filter((p): p is Proc => !!p));
    });
  }
});

const read = (store: Store, key: string): Rec[] => JSON.parse(store.getSetting('runProcs:' + key) ?? '[]');
const write = (store: Store, key: string, recs: Rec[]) => recs.length ? store.setSetting('runProcs:' + key, JSON.stringify(recs)) : store.run('DELETE FROM settings WHERE key=?', 'runProcs:' + key);
const same = (p: Proc, r: { pid: number; created: number }) => p.pid === r.pid && Math.abs(p.created - r.created) < TOL;

/** proc.spawnAgent hook: remember the provider process for the run it serves (or for the broker). */
export function recordSpawn(store: Store, runId: string | undefined, pid: number, now = Date.now()) {
  const key = runId ?? 'broker';
  write(store, key, [...read(store, key), { pid, created: now, at: now, approx: true }]);
}

/** Startup: remember this broker's lifetime. The previous broker's lifetime ends now. */
export function recordBroker(store: Store, pid = process.pid, now = new Date().toISOString()) {
  const lives: BrokerLife[] = JSON.parse(store.getSetting('brokers') ?? '[]');
  const last = lives.at(-1);
  if (last && !last.until) last.until = now;
  lives.push({ pid, at: now });
  store.setSetting('brokers', JSON.stringify(lives.slice(-50)));
}

/** Processes alive now that belong to these records: the same process, or one it started. */
function alive(table: Proc[], recs: Rec[]) {
  return table.some(p => recs.some(r => same(p, r) || p.ppid === r.pid && p.created >= r.created - TOL));
}

/** Live runs: pin exact creation times and add descendants, so evidence outlives intermediate parents. */
function refresh(store: Store, key: string, table: Proc[]) {
  const recs = read(store, key);
  if (!recs.length) return;
  for (const r of recs) if (r.approx) {
    const p = table.find(p => p.pid === r.pid && Math.abs(p.created - r.created) < TOL);
    if (p) { r.created = p.created; delete r.approx; }
  }
  const known = new Set(recs.map(r => r.pid));
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of table) if (!known.has(p.pid) && recs.some(r => r.pid === p.ppid && p.created >= r.created - TOL)) {
      recs.push({ pid: p.pid, created: p.created, at: Date.now() }); known.add(p.pid); grew = true;
    }
  }
  write(store, key, recs);
}

type RunRow = { id: string; status: string; started_at: string | null; ended_at: string | null };

/** Evidence that a run's providers stopped. False = not confirmed (yet). */
function stopped(store: Store, run: RunRow, table: Proc[]): boolean {
  const own = read(store, run.id);
  if (own.length) return !alive(table, own);
  // Nothing spawned for this run itself: it used a shared process (such as an app-server) started
  // outside a run before it ended. Those must be gone, or replaced (a new one starts after the run ended).
  const ended = Date.parse(run.ended_at ?? '') || Date.now();
  if (alive(table, read(store, 'broker').filter(r => r.at <= ended))) return false;
  // Every broker in this list records its spawns, so the checks above are complete for its runs.
  const started = run.started_at ?? run.ended_at ?? '';
  const lives: BrokerLife[] = JSON.parse(store.getSetting('brokers') ?? '[]');
  if (lives.some(l => started >= l.at && (!l.until || started < l.until))) return true;
  // Older runs, from before spawns were recorded: no orphaned agent process (its parent exited) may
  // exist on this machine.
  const pids = new Set(table.map(p => p.pid));
  return !table.some(p => !pids.has(p.ppid) && AGENT.test(p.cmd) && p.created <= ended + TOL);
}

/**
 * One reconciliation pass: refresh evidence for live runs and resolve uncertain runs whose providers
 * are confirmed gone (status → interrupted). Returns the resolved run IDs.
 */
export async function reconcileProcesses(store: Store, table: Table = processTable): Promise<string[]> {
  const live = store.all<RunRow>("SELECT id,status,started_at,ended_at FROM runs WHERE status IN ('running','waiting_approval','waiting_handoff')");
  const uncertain = store.all<RunRow>("SELECT id,status,started_at,ended_at FROM runs WHERE status='cancel_uncertain'");
  if (!live.length && !uncertain.length) return [];
  const t = await table();
  if (!t) return [];
  for (const r of live) refresh(store, r.id, t);
  refresh(store, 'broker', t);
  const resolved: string[] = [];
  for (const r of uncertain) if (stopped(store, r, t)) {
    store.run("UPDATE runs SET status='interrupted', error=coalesce(error,'')||' · provider processes confirmed stopped' WHERE id=? AND status='cancel_uncertain'", r.id);
    write(store, r.id, []);
    resolved.push(r.id);
  }
  // Shared records whose processes are gone, once no uncertain run can still need them.
  if (!store.get("SELECT id FROM runs WHERE status='cancel_uncertain'")) write(store, 'broker', read(store, 'broker').filter(r => alive(t, [r])));
  return resolved;
}

/** A finished run hands its processes to the shared list: a long-lived one (such as an app-server
 * started during this run) may serve later runs. Dead entries are pruned by reconcileProcesses. */
export function forgetRun(store: Store, runId: string) {
  const own = read(store, runId);
  if (!own.length) return;
  write(store, 'broker', [...read(store, 'broker'), ...own]);
  write(store, runId, []);
}
