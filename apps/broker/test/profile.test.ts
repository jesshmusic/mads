// Upgrade safety: every case uses a disposable, populated profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.ts';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { tempDir } from './helpers/tmp.ts';
import { copyTree, ProfileError, protectProfile, recordIdentity, removeTree, treeSizes } from '../src/profileRecovery.ts';
const { madsHome, makePrivate } = createRequire(import.meta.url)('../src/home.cjs');

function populated(name = '') {
  const root = path.join(tempDir('mads-profile-'), name);
  const dir = path.join(root, 'data'), recovery = path.join(root, 'recovery');
  fs.mkdirSync(path.join(dir, 'attachments'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'siwc'));
  fs.writeFileSync(path.join(dir, 'attachments', 'att_one.txt'), 'attachment');
  fs.writeFileSync(path.join(dir, 'siwc', 'credentials.bin'), 'sealed');
  fs.writeFileSync(path.join(dir, 'connector.json'), '{"mode":"post"}');
  fs.writeFileSync(path.join(dir, 'studio.config.json'), JSON.stringify({ projects: [{ id: 'rv' }, { id: 'mas' }] }));
  const store = new Store(path.join(dir, 'studio.db'));
  store.ensureProject('rv', 'Example Game');
  for (let i = 0; i < 9; i++) store.run(`INSERT INTO conversations (id, project_id, title, created_at) VALUES (?,?,?,?)`, `conv_${i}`, 'rv', `c${i}`, 'x');
  store.setSetting('profileUid', 'uid-1');
  store.db.close();
  return { dir, recovery, db: path.join(dir, 'studio.db') };
}
const conversations = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return Number(db.prepare('SELECT count(*) n FROM conversations').get()!.n); } finally { db.close(); }
};
const snapshot = (recovery: string) => path.join(recovery, fs.readdirSync(recovery).filter(n => n.startsWith('snapshot-')).sort().at(-1)!);
const refused = (p: Promise<unknown>, text: RegExp, canRestore = true) => assert.rejects(p, (e: any) => e instanceof ProfileError && text.test(e.message) && e.canRestore === canRestore);

test('a second data folder is noticed, and a half-finished first start can finish', async () => {
  const p = populated();
  await protectProfile(p.dir, p.recovery, 'b1');
  recordIdentity(p.recovery, 'uid-1');
  const other = populated();
  await refused(protectProfile(other.dir, p.recovery, 'b1'), /different folder/, false);
  const fresh = tempDir('mads-fresh-');
  fs.writeFileSync(path.join(fresh, 'studio.config.json'), '{"projects":[]}');
  assert.equal(await protectProfile(fresh, path.join(fresh, 'recovery'), 'b1'), null);
});

test('a migration that fails part way leaves the data as it was', () => {   // reruns the agent-registry cleanup, 4 migrations back
  const p = populated();
  const db = new DatabaseSync(p.db);
  const latest = Number(db.prepare('SELECT v FROM schema_version').get()!.v);
  db.prepare('UPDATE schema_version SET v = ?').run(latest - 4);
  db.exec(`INSERT INTO settings (key, value) VALUES
      ('registeredAgents', '[{"id":"agent_old","name":"Old reviewer"}]');
    CREATE TRIGGER reject_registry_removal BEFORE DELETE ON settings
    WHEN OLD.key = 'registeredAgents'
    BEGIN SELECT RAISE(ABORT, 'fixture migration failure'); END;`);
  db.close();
  assert.throws(() => new Store(p.db), /fixture migration failure/);
  assert.equal(conversations(p.db), 9);
  const after = new DatabaseSync(p.db, { readOnly: true });
  assert.equal(Number(after.prepare('SELECT v FROM schema_version').get()!.v), latest - 4);
  assert.ok(after.prepare("SELECT value FROM settings WHERE key = 'registeredAgents'").get());
  assert.equal(after.prepare("SELECT value FROM settings WHERE key = 'historicalAgentName:agent_old'").get(), undefined);
  after.close();
});

test('an older MADS refuses a newer database', () => {
  const p = populated();
  const db = new DatabaseSync(p.db); db.exec('UPDATE schema_version SET v = 999'); db.close();
  assert.throws(() => new Store(p.db), /newer version/);
  assert.equal(conversations(p.db), 9);
});

test('an interrupted restore finishes before anything opens the database', async () => {
  const p = populated();
  const staging = path.join(p.dir, 'restore-staging');
  fs.mkdirSync(staging);
  for (const f of ['studio.db', 'studio.config.json']) fs.copyFileSync(path.join(p.dir, f), path.join(staging, f));
  const aside = path.join(p.dir, 'before-restore-x');
  fs.mkdirSync(aside);
  fs.renameSync(p.db, path.join(aside, 'studio.db'));   // stopped between moving the old file and placing the new one
  fs.writeFileSync(path.join(p.dir, 'restore-journal.json'), JSON.stringify({ aside }));
  await protectProfile(p.dir, p.recovery, 'b1');
  assert.equal(conversations(p.db), 9);
  assert.ok(!fs.existsSync(staging) && fs.existsSync(path.join(aside, 'studio.db')));
});

/** A profile with attachments, a job log and an exchange stored with full paths, and its backups. */
async function withPaths(name = '') {
  const p = populated(name);
  const store = new Store(p.db);
  store.run(`INSERT INTO attachments (id, conversation_id, name, mime, kind, size, path, created_at) VALUES ('att_one','conv_0','one.txt','text/plain','text',10,?,'x')`, path.join(p.dir, 'attachments', 'att_one.txt'));
  store.run(`INSERT INTO exchanges (id, conversation_id, status, folder, request_sha, created_at, updated_at) VALUES ('ex_1','conv_0','waiting',?,'sha','x','x')`, path.join(p.dir, 'handoff', 'EX1'));
  store.run(`INSERT INTO job_runs (id, project_id, job_id, job_name, where_ws, args, status, log, requested_by, created_at) VALUES ('job_1','rv','j','J','own','[]','done',?,'claude','x')`, path.join(p.dir, 'jobs', 'job_1.log'));
  store.db.close();
  fs.writeFileSync(path.join(p.dir, 'studio.config.json'), JSON.stringify({ projects: [{ id: 'rv', handoffDir: path.join(p.dir, 'handoff', 'rv') }, { id: 'mas' }] }));
  await protectProfile(p.dir, p.recovery, 'b1');
  recordIdentity(p.recovery, 'uid-1');
  return p;
}
const row = (file: string, sql: string) => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare(sql).get() as any; } finally { db.close(); } };

test('the MADS folder is the one around the program, never AppData', () => {
  const root = path.resolve('/x/MADS');
  assert.deepEqual(madsHome(path.join(root, 'app', 'resources')),
    { root, app: path.join(root, 'app'), data: path.join(root, 'data'), backups: path.join(root, 'backups'), temp: path.join(root, 'temp') });
  assert.equal(madsHome(path.resolve('/x/Programs/Multi-Agent Studio/resources')), null, 'an install outside an app folder is refused');
  assert.equal(madsHome(path.resolve('/app/resources')), null, 'a drive root is not a MADS folder');
  assert.equal(madsHome(path.resolve('/u/AppData/Local/Programs/MADS/app/resources'), { LOCALAPPDATA: path.resolve('/u/AppData/Local') }), null, 'never inside AppData');
});

test('copying and deleting work with Unicode paths and never follow a junction', () => {
  const root = path.join(tempDir('mads-tree-'), 'Sam 😀');
  const outside = path.join(root, 'outside'), src = path.join(root, 'src');
  fs.mkdirSync(path.join(src, 'sub'), { recursive: true }); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(src, 'sub', 'f.txt'), 'x'); fs.writeFileSync(path.join(outside, 'big.bin'), 'not copied');
  fs.symlinkSync(outside, path.join(src, 'link'), 'junction');
  copyTree(src, path.join(root, 'copy'));
  assert.deepEqual(treeSizes(path.join(root, 'copy')), treeSizes(src));
  assert.ok(!fs.existsSync(path.join(root, 'copy', 'link', 'big.bin')) || fs.lstatSync(path.join(root, 'copy', 'link')).isSymbolicLink());
  removeTree(path.join(root, 'copy'));
  removeTree(src);
  assert.ok(!fs.existsSync(src) && fs.existsSync(path.join(outside, 'big.bin')), 'the junction target is untouched');
});

const icaclsExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe');
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
/** A file's or folder's access list in SDDL, read with Windows' own API. */
const sddlOf = (p: string) => execFileSync(powershell, ['-NoProfile', '-Command',
  `(Get-Item -LiteralPath $env:P -Force).GetAccessControl('Access').GetSecurityDescriptorSddlForm('Access')`], { encoding: 'utf8', env: { ...process.env, P: p } }).trim();
/** Sets an access list exactly as given (entries icacls cannot write: object and conditional entries). */
const setSddl = (p: string, sddl: string) => execFileSync(powershell, ['-NoProfile', '-Command',
  `$i = Get-Item -LiteralPath $env:P -Force; $a = $i.GetAccessControl('Access'); $a.SetSecurityDescriptorSddlForm($env:S, 'Access'); $i.SetAccessControl($a)`],
  { encoding: 'utf8', env: { ...process.env, P: p, S: sddl } });
const mySid = () => /"(S-1-[\d-]+)"\s*$/.exec(execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).trim())![1];
const exact = (sid: string) => new RegExp(`^D:PAI?\\((A;OICI;FA;;;(SY|BA|${sid}))\\)\\((A;OICI;FA;;;(SY|BA|${sid}))\\)\\((A;OICI;FA;;;(SY|BA|${sid}))\\)$`);

test('the MADS folder list is replaced in one write: other accounts, conditional and object entries go', { skip: process.platform !== 'win32' }, () => {
  const sid = mySid();
  for (const extra of ['(XA;OICI;FA;;;WD;(Exists Debug))', '(OA;OICI;FR;bf967aba-0de6-11d0-a285-00aa003049e2;;WD)', '(A;OICI;FA;;;S-1-5-21-1-2-3-1001)']) {
    const root = path.join(tempDir('mads-acl-'), 'MADS');
    fs.mkdirSync(root);
    try { setSddl(root, `D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${sid})${extra}`); }
    catch { continue; }   // Windows refused to store this kind of entry on a folder: nothing to check
    makePrivate(root, []);
    assert.match(sddlOf(root), exact(sid), extra);
  }
});
