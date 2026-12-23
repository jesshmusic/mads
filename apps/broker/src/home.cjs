'use strict';
// MADS keeps everything in one folder and nothing in AppData: <MADS>\app holds the program,
// <MADS>\data the profile, <MADS>\backups the startup backups and <MADS>\temp the temporary files. The installer always
// installs into a folder named app (apps/desktop/build/installer.nsh), because uninstalling removes that folder and
// everything in it. Plain CommonJS so that the Electron host (main.cjs), the MCP server (mcp.ts) and the one-time move
// (scripts/move-to-mads-folder.mjs) share this one rule.
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const inside = (child, parent) => {
  if (!parent) return false;
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** The MADS folder of a packaged install, from its resources folder (<MADS>\app\resources). Null for any other layout,
 * including one inside AppData. */
function madsHome(resources, env = process.env) {
  const res = path.resolve(resources);
  const app = path.dirname(res);
  const root = path.dirname(app);
  if (path.basename(res).toLowerCase() !== 'resources' || path.basename(app).toLowerCase() !== 'app' || path.dirname(root) === root) return null;
  if (inside(root, env.APPDATA) || inside(root, env.LOCALAPPDATA)) return null;
  return { root, app, data: path.join(root, 'data'), backups: path.join(root, 'backups'), temp: path.join(root, 'temp') };
}

/** The MADS folder and everything in it belong to this Windows account only (plus SYSTEM and Administrators), whatever
 * the parent folder allows: AppData gave that for free, and a folder such as C:\MADS lets other accounts read and change
 * it. The rule and its repair are one script, make-private.ps1 beside this file, which the installer also runs before it
 * copies any file: it reads every access entry through Windows' own API, fails closed on anything it cannot read, and
 * never leaves the folder more open than it was. Checked on every start. Windows PowerShell keeps its caches in
 * LocalAppData (found from USERPROFILE), so its profile, AppData and temp folders point into <MADS>\temp. */
function makePrivate(root, subfolders = [], { platform = process.platform, exec = run } = {}) {
  fs.mkdirSync(root, { recursive: true });
  for (const d of subfolders) fs.mkdirSync(d, { recursive: true });
  if (platform !== 'win32') { fs.chmodSync(root, 0o700); return; }
  const temp = path.join(root, 'temp');
  fs.mkdirSync(temp, { recursive: true });
  exec(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'make-private.ps1'), '-Root', root],
    { ...process.env, USERPROFILE: temp, TEMP: temp, TMP: temp, LOCALAPPDATA: temp, APPDATA: temp, PSModuleAnalysisCachePath: path.join(temp, 'ps-modules.cache') });
}
function run(exe, args, env) {
  const r = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, env });
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || '').trim() || `${path.basename(exe)} failed (${r.status ?? r.error?.message})`);
  return r.stdout;
}

module.exports = { madsHome, makePrivate };
