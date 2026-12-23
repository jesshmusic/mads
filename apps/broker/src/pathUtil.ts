// Small path and Perforce helpers shared across the broker. Every p4 call names its client explicitly and nothing here
// goes through a shell.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { capture, scrubbedEnv } from './proc.ts';
import { findP4 } from './vcs.ts';

/** P4PORT, P4USER and P4CLIENT from the project's .p4config (the owner's settings), for calls that name a client. */
export function p4Settings(projectRoot: string): { port?: string; user?: string; client?: string } {
  try {
    const t = fs.readFileSync(path.join(projectRoot, '.p4config'), 'utf8');
    const get = (k: string) => t.match(new RegExp(`^\\s*${k}\\s*=\\s*(.+?)\\s*$`, 'm'))?.[1];
    return { port: get('P4PORT'), user: get('P4USER'), client: get('P4CLIENT') };
  } catch { return {}; }
}
/** Run p4 for a named client, rooted at `cwd`, with the owner's port and user (no shell; P4CONFIG off). */
export async function p4c(projectRoot: string, client: string, cwd: string, args: string[], timeoutMs = 120_000, stdin?: string) {
  const p4 = findP4(); if (!p4) throw new Error('p4 not found');
  const s = p4Settings(projectRoot);
  const env = scrubbedEnv({ P4CONFIG: '', P4CLIENT: client, PWD: cwd, ...(s.port ? { P4PORT: s.port } : {}), ...(s.user ? { P4USER: s.user } : {}) });
  const r = await capture([p4, '-c', client, ...args], cwd, env, timeoutMs, stdin);
  // p4 on Windows ends lines with CRLF: normalize, or every parsed file name keeps a trailing \r.
  return { ...r, out: r.out.replace(/\r\n/g, '\n'), err: r.err.replace(/\r\n/g, '\n') };
}

/** A project-relative path or pattern with * and ** wildcards; no '..', no absolute paths. */
export function validPath(p: string): string {
  const s = p.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!s || s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.split('/').some(x => x === '..' || x === '.git') || /[\s;|&<>"'`$]/.test(s)) throw new Error(`bad path: ${p}`);
  return s;
}
export function globToRe(p: string): RegExp {
  const esc = p.toLowerCase().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '.*');
  return new RegExp(`^${esc}$`);
}
export const sha = (t: string) => createHash('sha256').update(t).digest('hex');
