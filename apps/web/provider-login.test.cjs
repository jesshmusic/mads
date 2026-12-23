'use strict';
// Isolated tests for the desktop login helper apps/desktop/provider-login.cjs (MADS-020 / MADS-026).
// Everything is mocked: a disposable synthetic temp folder stands in for installed CLIs, and a fake runner replaces spawn.
// No real provider, shell, PowerShell, interactive window, account, credential or user data is ever touched. The helper's
// injectable seams (env + run) make this possible without launching anything.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { login, resolveLogin } = require('../desktop/provider-login.cjs');

// ---- disposable synthetic workspace ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mads-login-test-'));
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });
const mkdir = p => { fs.mkdirSync(p, { recursive: true }); return p; };
const touch = (p, c = '') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); return p; };

// A fake runner: it records the invocation and hands back a controllable child. It never spawns a process.
function runner() {
  const calls = [];
  const run = (file, args, opts) => { const child = new EventEmitter(); calls.push({ file, args, opts, child }); return child; };
  return { run, calls };
}
// An env with just enough for the success path, plus secrets that must be filtered out of any child.
const okEnv = extra => ({ SystemRoot: 'C:\\Windows', PATH: '', APPDATA: path.join(tmp, 'no-appdata'),
  GITHUB_TOKEN: 'ghp_secret', OPENAI_API_KEY: 'sk-secret', ...extra });

test('allowlist: only the known provider IDs resolve; everything else is rejected', () => {
  const names = { codex: 'codex', antigravity: 'agy' };
  for (const [id, name] of Object.entries(names)) {
    const d = mkdir(path.join(tmp, 'allow-' + id));
    const exe = touch(path.join(d, name + '.exe'));
    const r = resolveLogin(id, [d], undefined);
    assert.ok(Array.isArray(r), id + ' is in the allowlist');
    assert.equal(r[0], exe, id + ' resolves its own executable');
  }
  // Case, aliases, other adapters' agents, and path-like junk are all outside this helper's allowlist.
  for (const bogus of ['claude', '../codex', 'notreal'])
    assert.equal(resolveLogin(bogus, [mkdir(path.join(tmp, 'x'))], undefined), undefined, JSON.stringify(bogus) + ' rejected');
});

test('result exit: a clean PowerShell exit reports finished, through a hidden, output-ignoring, shell-free launch', async () => {
  const bin = mkdir(path.join(tmp, 'bin-ok'));
  const exe = touch(path.join(bin, 'copilot.exe'));
  const { run, calls } = runner();
  const p = login('copilot', undefined, okEnv({ PATH: bin }), run);
  assert.equal(calls.length, 1, 'spawned exactly once');
  const c = calls[0];
  c.child.emit('exit', 0);
  assert.equal(await p, 'finished');

  // The launch is the fixed PowerShell wrapper; the renderer supplies no command, arguments, cwd or URL.
  assert.match(c.file, /powershell\.exe$/i);
  assert.deepEqual(c.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.match(c.args[3], /Start-Process/);
  assert.match(c.args[3], /\$env:MADS_LOGIN_EXE/);
  assert.doesNotMatch(c.args[3], /copilot\.exe/, 'the executable path is not interpolated into the script');
  assert.equal(c.opts.shell, false);
  assert.equal(c.opts.stdio, 'ignore', 'CLI output is never captured');
  assert.equal(c.opts.windowsHide, true);

  // The executable and its fixed args travel only through scrubbed environment variables.
  assert.equal(c.opts.env.MADS_LOGIN_EXE, exe);
  assert.equal(c.opts.env.MADS_LOGIN_ARGS, '"login" "--web-flow"');
  assert.equal(c.opts.env.PATH, bin, 'allowlisted vars survive');
  assert.equal(c.opts.env.SystemRoot, 'C:\\Windows');
  assert.ok(!('GITHUB_TOKEN' in c.opts.env), 'secrets never reach the child');
  assert.ok(!('OPENAI_API_KEY' in c.opts.env));
});

test('npm shim containment: shell shims are ignored; only an installed package\'s own JS entry runs under node', () => {
  const node = touch(path.join(tmp, 'node.exe'));   // absolute path; the resolver does not execute it here

  // (a) A .cmd / .ps1 shim is a shell script and must never be chosen.
  const shimDir = mkdir(path.join(tmp, 'shim'));
  touch(path.join(shimDir, 'copilot.cmd'), '@echo off');
  touch(path.join(shimDir, 'copilot.ps1'), '');
  assert.equal(resolveLogin('copilot', [shimDir], node), undefined, 'shell shims rejected');

  // (b) A properly installed official package resolves to [node, its JS entry, ...fixed args].
  const pkgDir = mkdir(path.join(tmp, 'pkg'));
  const base = mkdir(path.join(pkgDir, 'node_modules', '@github', 'copilot'));
  touch(path.join(base, 'package.json'), JSON.stringify({ name: '@github/copilot', bin: { copilot: 'dist/cli.js' } }));
  const entry = touch(path.join(base, 'dist', 'cli.js'));
  assert.deepEqual(resolveLogin('copilot', [pkgDir], node), [node, fs.realpathSync(entry), 'login', '--web-flow']);

  // (c) The package name must match the expected package.
  const bad = mkdir(path.join(tmp, 'pkgbad', 'node_modules', '@github', 'copilot'));
  touch(path.join(bad, 'package.json'), JSON.stringify({ name: 'evil', bin: { copilot: 'cli.js' } }));
  touch(path.join(bad, 'cli.js'));
  assert.equal(resolveLogin('copilot', [path.join(tmp, 'pkgbad')], node), undefined, 'name mismatch rejected');

  // (d) A bin entry pointing outside the package directory is rejected (no escape).
  const esc = mkdir(path.join(tmp, 'pkgesc', 'node_modules', '@github', 'copilot'));
  touch(path.join(esc, 'package.json'), JSON.stringify({ name: '@github/copilot', bin: { copilot: '../../../outside.js' } }));
  touch(path.join(tmp, 'pkgesc', 'outside.js'));
  assert.equal(resolveLogin('copilot', [path.join(tmp, 'pkgesc')], node), undefined, 'entry escaping the package rejected');

  // (e) A non-JS entry is rejected.
  const sh = mkdir(path.join(tmp, 'pkgsh', 'node_modules', '@github', 'copilot'));
  touch(path.join(sh, 'package.json'), JSON.stringify({ name: '@github/copilot', bin: { copilot: 'run.sh' } }));
  touch(path.join(sh, 'run.sh'));
  assert.equal(resolveLogin('copilot', [path.join(tmp, 'pkgsh')], node), undefined, 'non-JS entry rejected');

  // (f) Without a nodeExe the package path is never used (a shim dir alone yields nothing).
  assert.equal(resolveLogin('copilot', [pkgDir], undefined), undefined, 'no node, no package resolution');

  // (g) A shim dir is skipped and a later, properly installed package still resolves.
  assert.deepEqual(resolveLogin('copilot', [shimDir, pkgDir], node), [node, fs.realpathSync(entry), 'login', '--web-flow']);
});
