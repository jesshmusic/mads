// Cross-platform process helpers: executable discovery, scrubbed environments, scoped process-tree termination.
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const IS_WIN = process.platform === 'win32';

/** Find an executable on PATH (plus extra candidate paths); never runs a shell. */
export function findExecutable(name: string, extra: string[] = []): string | undefined {
  const exts = IS_WIN ? ['.exe', '.cmd', '.bat', ''] : [''];
  const dirs = [...extra, ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean)];
  for (const d of dirs) for (const e of exts) {
    const p = path.join(d, name + e);
    try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
  }
  return undefined;
}

/** For an npm `.cmd` shim, resolve the JS entry so we can spawn node directly (no cmd.exe, no shell parsing). */
export function npmShimToNode(shim: string, pkgRel: string): string[] | undefined {
  const js = path.join(path.dirname(shim), 'node_modules', ...pkgRel.split('/'));
  return fs.existsSync(js) ? [process.execPath, js] : undefined;
}

/** The JS file an npm shim runs, from the package's own `bin` field (entry names change between releases). */
export function npmBinToNode(shim: string, pkg: string, bin: string): string[] | undefined {
  const dir = path.join(path.dirname(shim), 'node_modules', ...pkg.split('/'));
  try {
    const p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const rel = typeof p.bin === 'string' ? p.bin : p.bin?.[bin];
    const js = typeof rel === 'string' ? path.resolve(dir, rel) : undefined;
    return js && js.startsWith(dir + path.sep) && fs.existsSync(js) ? [process.execPath, js] : undefined;
  } catch { return undefined; }
}

/**
 * Environment for agent children: no API keys (no separately billed usage), no host-session variables
 * (e.g. when the broker itself is started from inside a Claude Code session), plus the recursion guard.
 */
export function scrubbedEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(OPENAI_API_KEY|CODEX_API_KEY|ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK|CLAUDE_PID$|CLAUDE_EFFORT$|AWS_|GOOGLE_APPLICATION_CREDENTIALS|AZURE_)/i.test(k)) continue;
    env[k] = v;
  }
  return { ...env, STUDIO_AGENT_DEPTH: '1', RV_CODEX_CONSULT_DEPTH: '1', ...extra };
}

/** The agent run on whose behalf code is executing (set by Broker.execute). Spawned providers are attributed to it. */
export const runContext = new AsyncLocalStorage<string>();
/** Called for each provider process an agent run spawns, so MADS can later prove it stopped (MADS-046). */
export const spawnHooks: ((runId: string | undefined, pid: number) => void)[] = [];

/** Test seam: a fake child in place of a real process. Unset in production. */
export const spawnOverride: { fn?: (cmd: string[], cwd: string, env: NodeJS.ProcessEnv) => ChildProcess } = {};

export function spawnAgent(cmd: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  if (spawnOverride.fn) return spawnOverride.fn(cmd, cwd, env);
  const child = spawn(cmd[0], cmd.slice(1), {
    cwd, env, shell: false, windowsHide: true,
    detached: !IS_WIN,               // own process group on macOS/Linux, so we can signal the whole tree
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const runId = runContext.getStore();
  if (child.pid) for (const hook of spawnHooks) try { hook(runId, child.pid); } catch { /* evidence is best effort; absence keeps the run unconfirmed */ }
  return child;
}

/**
 * Terminate exactly this child and its descendants.
 * Windows: `taskkill /PID <pid> /T` (scoped to our child's tree, never by image name), escalating to /F.
 * POSIX: SIGTERM to the child's process group, then SIGKILL.
 * Returns true if the child is confirmed gone.
 */
export async function killTree(child: ChildProcess, graceMs = 3000): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return true;
  const gone = new Promise<boolean>(r => child.once('exit', () => r(true)));
  const wait = (ms: number) => Promise.race([gone, new Promise<boolean>(r => setTimeout(() => r(false), ms))]);
  if (IS_WIN) {
    await new Promise<void>(r => execFile('taskkill', ['/PID', String(child.pid), '/T'], { windowsHide: true }, () => r()));
    if (await wait(graceMs)) return true;
    await new Promise<void>(r => execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => r()));
  } else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
    if (await wait(graceMs)) return true;
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
  }
  return wait(graceMs);
}

/** Run a short command and capture output (probes only). */
export function capture(cmd: string[], cwd = os.tmpdir(), env = scrubbedEnv(), timeoutMs = 60_000, stdin?: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise(resolve => {
    const c = execFile(cmd[0], cmd.slice(1), { cwd, env, timeout: timeoutMs, windowsHide: true, maxBuffer: 64 << 20 }, (e, out, err) =>
      resolve({ code: e ? ((e as any).code ?? 1) : 0, out: String(out), err: String(err) }));
    if (stdin !== undefined) { c.stdin?.end(stdin); }
  });
}

/** Line splitter for JSONL streams. */
export function onLines(stream: NodeJS.ReadableStream, f: (line: string) => void) {
  let buf = '';
  stream.setEncoding?.('utf8');
  stream.on('data', (d: string) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) f(l); }
  });
  stream.on('end', () => { const l = buf.trim(); if (l) f(l); });
}
