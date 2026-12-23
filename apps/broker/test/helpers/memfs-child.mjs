// node:child_process for tests: the Windows folder-permission script (make-private.ps1, via PowerShell), icacls and
// tasklist don't run, because they would act on real folders the in-memory file system never created. Everything else
// runs as usual.
import * as real from 'node:child_process';
import path from 'node:path';
const skipped = (exe, args = []) => { const n = path.basename(String(exe)).toLowerCase();
  return n === 'icacls.exe' || n === 'tasklist.exe' || (n === 'powershell.exe' && args.some(a => /make-private\.ps1$/i.test(String(a)))); };
export const spawnSync = (exe, args, o) => skipped(exe, args) ? { status: 0, stdout: '', stderr: '', output: ['', '', ''], pid: 0, signal: null } : real.spawnSync(exe, args, o);
export const execFileSync = (exe, args, o) => skipped(exe, args) ? '' : real.execFileSync(exe, args, o);
export const { spawn, exec, execFile, execSync, fork, ChildProcess } = real;
const all = { ...real, spawnSync, execFileSync };
export default all;
export { all as 'module.exports' };
