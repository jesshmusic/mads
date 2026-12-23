// Protects the owner's profile across updates (installed app only): refuses to start on a private, missing, replaced or
// damaged profile instead of creating an empty one, and keeps verified backups that the app can restore itself.
import { backup, DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { SCHEMA_VERSION } from './store.ts';

/** A problem the owner should read. `canRestore`: restoring the latest backup is a sensible next step. */
export class ProfileError extends Error {
  canRestore: boolean;
  constructor(message: string, canRestore = false) { super(message); this.canRestore = canRestore; }
}

const DAY = 24 * 60 * 60 * 1000;
/** Copied beside the database. The first group must copy; the second is best-effort (a running app can hold them). */
const REQUIRED = ['attachments', 'siwc', 'handoff', 'connector.json'];
const OPTIONAL = ['jobs', 'imports', 'Local State', 'Local Storage'];
/** A recursive copy. fs.cpSync is not used: in Node 24.11 it ends the process on Windows when a path has a character
 * outside the Basic Multilingual Plane, such as an emoji (2026-12-17). Links (and junctions) are copied as links, never
 * followed. `overwrite` false keeps files already there. */
export function copyTree(src: string, dst: string, overwrite = true) {
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink()) {
    if (!overwrite && fs.existsSync(dst)) return;
    removeTree(dst);
    const target = fs.readlinkSync(src);
    let dir = false; try { dir = fs.statSync(src).isDirectory(); } catch { /* dangling */ }
    fs.symlinkSync(target, dst, dir ? 'junction' : 'file');
  } else if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src)) copyTree(path.join(src, name), path.join(dst, name), overwrite);
  } else if (overwrite || !fs.existsSync(dst)) fs.copyFileSync(src, dst);
}
/** Deletes a file or folder tree; a missing one is fine. fs.rmSync is not used: in Node 24.11 it silently leaves a
 * Windows path with an emoji in place (2026-12-17). Links are removed, never followed. */
export function removeTree(p: string) {
  let st: fs.Stats;
  try { st = fs.lstatSync(p); } catch (e: any) { if (e.code === 'ENOENT') return; throw e; }
  if (st.isSymbolicLink()) { try { fs.unlinkSync(p); } catch { fs.rmdirSync(p); } }
  else if (st.isDirectory()) { for (const name of fs.readdirSync(p)) removeTree(path.join(p, name)); fs.rmdirSync(p); }
  else fs.unlinkSync(p);
}
/** Every entry under a folder: files with their size, links with their target (never followed). For checking a copy. */
export function treeSizes(root: string, skip: (name: string) => boolean = () => false) {
  const out = new Map<string, number | string>();
  const walk = (rel: string) => {
    for (const d of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (!rel && skip(d.name)) continue;
      const r = path.join(rel, d.name), abs = path.join(root, r);
      if (d.isSymbolicLink()) out.set(r.toLowerCase(), 'link:' + fs.readlinkSync(abs));
      else if (d.isDirectory()) walk(r);
      else out.set(r.toLowerCase(), fs.statSync(abs).size);
    }
  };
  walk('');
  return out;
}
const same = (a: string, b: string) => {
  const n = (x: string) => process.platform === 'win32' ? path.resolve(x).toLowerCase() : path.resolve(x);
  return n(a) === n(b);
};

/** Windows gives programs started by a packaged (Store-style) app a private copy of AppData. MADS keeps nothing in
 * AppData since 2026-12-17; this check stays as a guard, and scripts/move-to-mads-folder.mjs uses the test. */
export const isSandboxPath = (actual: string) => /[\\/]packages[\\/][^\\/]+[\\/]localcache[\\/]/i.test(actual + path.sep);

export function checkSandbox(dir: string) {
  const probe = path.join(dir, '.probe-' + randomUUID());
  fs.writeFileSync(probe, '');
  try {
    if (isSandboxPath(fs.realpathSync.native(probe)))
      throw new ProfileError('MADS was opened from inside another app, so Windows is showing it a separate, private copy of your data.\n\n'
        + 'Close this, then open MADS from the Start menu or the taskbar. Nothing was changed.');
  } finally { removeTree(probe); }
}

function inspect(db: DatabaseSync) {
  if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new ProfileError('Your MADS database is damaged.', true);
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
  const count = (name: string) => tables.has(name) ? Number(db.prepare('SELECT count(*) AS n FROM ' + name).get()?.n) : 0;
  return { projects: count('projects'), conversations: count('conversations'), messages: count('messages'), tasks: count('tasks') };
}
const identity = (db: DatabaseSync): string | undefined => {
  try { return db.prepare("SELECT value FROM settings WHERE key='profileUid'").get()?.value as string | undefined; }
  catch { return undefined; }
};

export function buildIdentity(web: string) {
  const hash = createHash('sha256');
  for (const name of fs.readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' }).filter(n => n.endsWith('.ts')).sort())
    hash.update(fs.readFileSync(path.join(import.meta.dirname, name)));
  return hash.update(fs.readFileSync(path.join(web, 'index.html'))).digest('hex');
}

interface Marker { dir: string; build: string; snapshot: string; at: number; uid?: string; counts: ReturnType<typeof inspect> }
const markerFile = (recovery: string) => path.join(recovery, 'profile.json');
function readMarker(recovery: string): Marker | null {
  try { return JSON.parse(fs.readFileSync(markerFile(recovery), 'utf8')); }
  catch (e: any) {
    if (e.code === 'ENOENT') return null;
    throw new ProfileError('The MADS backup record cannot be read.', true);
  }
}
function writeMarker(recovery: string, m: Marker) {
  const tmp = markerFile(recovery) + '.' + randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(m, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, markerFile(recovery));
}
const snapshots = (recovery: string) => fs.existsSync(recovery)
  ? fs.readdirSync(recovery).filter(n => n.startsWith('snapshot-')).sort().reverse() : [];

/** Remember which database this is, so a different (for example new and empty) one is noticed next time. */
export function recordIdentity(recovery: string, uid: string) {
  const m = readMarker(recovery);
  if (m && m.uid !== uid) writeMarker(recovery, { ...m, uid });
}

/** Projects that own conversations or tasks in the database but are absent from the project list. */
function unlisted(db: DatabaseSync, projects: any[]) {
  const listed = new Set(projects.map(p => p?.id));
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
  const owners = ['conversations', 'tasks'].filter(t => tables.has(t))
    .flatMap(t => db.prepare('SELECT DISTINCT project_id AS id FROM ' + t).all().map(r => r.id as string));
  return [...new Set(owners)].filter(id => !listed.has(id));
}

/** A backup is offered only if it is complete and belongs to this profile (also the move script's rule for a backup it can rely on). */
export function usable(folder: string, uid?: string) {
  try {
    const projects = JSON.parse(fs.readFileSync(path.join(folder, 'studio.config.json'), 'utf8')).projects;
    const db = new DatabaseSync(path.join(folder, 'studio.db'), { readOnly: true });
    try {
      const counts = inspect(db);
      const version = Number(db.prepare('SELECT v FROM schema_version').get()?.v);
      db.prepare('SELECT count(*) FROM conversations').get(); db.prepare('SELECT count(*) FROM messages').get();
      const own = identity(db);
      if (!Array.isArray(projects) || version > SCHEMA_VERSION || (uid && own && own !== uid) || unlisted(db, projects).length) return null;
      return { counts, at: fs.statSync(path.join(folder, 'studio.config.json')).mtime };
    } finally { db.close(); }
  } catch { return null; }
}

export function latestBackup(recovery: string) {
  let uid: string | undefined;
  try { uid = readMarker(recovery)?.uid; } catch { /* unreadable record: any complete backup will do */ }
  for (const name of snapshots(recovery)) {
    const u = fs.existsSync(path.join(recovery, name, 'manifest.json')) ? usable(path.join(recovery, name), uid) : null;
    if (u) return { name, ...u };
  }
  return null;
}

// Newest verified startup copies kept (20 filled C:; other apps keep the newest few).
const KEEP = 3;
const journal = (dir: string) => path.join(dir, 'restore-journal.json');

/** Completes a restore that was interrupted. Safe to run any number of times. */
export function finishRestore(dir: string) {
  if (!fs.existsSync(journal(dir))) return;
  const { aside, from } = JSON.parse(fs.readFileSync(journal(dir), 'utf8')) as { aside: string; from?: string };
  const staging = path.join(dir, 'restore-staging');
  fs.mkdirSync(aside, { recursive: true });
  const move = (name: string) => {
    const live = path.join(dir, name), kept = path.join(aside, name);
    if (fs.existsSync(live) && !fs.existsSync(kept)) fs.renameSync(live, kept);
  };
  if (fs.existsSync(path.join(staging, 'studio.db'))) { move('studio.db-wal'); move('studio.db-shm'); }
  for (const name of ['studio.db', 'studio.config.json']) {
    if (!fs.existsSync(path.join(staging, name))) continue;
    move(name);
    fs.renameSync(path.join(staging, name), path.join(dir, name));
  }
  // Anything still on disk is newer than the saved copy and is kept. Saved window storage is left out: it can hold unsent drafts.
  for (const name of from ? [...REQUIRED, ...OPTIONAL] : [])
    if (name !== 'Local Storage' && fs.existsSync(path.join(from!, name))) copyTree(path.join(from!, name), path.join(dir, name), false);
  removeTree(staging);
  removeTree(journal(dir));
}

/** Restored history must not act on its own: nothing queued is sent, and every permission to act is switched off. */
function makeInert(file: string, projects: { id: string }[]) {
  const db = new DatabaseSync(file);
  try {
    const set = (k: string, v: string) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
    set('automationHold', 'on'); set('connector:mode', 'off'); set('handoffWaiting', '[]'); set('turnsWaiting', '[]');
    db.exec("UPDATE settings SET value = 'off' WHERE key LIKE 'unattended:%'");
    const queue = db.prepare("SELECT value FROM settings WHERE key = 'ownerQueue'").get()?.value as string | undefined;
    if (queue) set('ownerQueue', JSON.stringify(JSON.parse(queue).map((q: any) => ({ ...q, held: true, reason: 'Restored from a backup. Review before sending.' }))));
    db.exec('PRAGMA journal_mode = DELETE');
  } finally { db.close(); }
}

/** Attachments and job logs are stored with full paths inside the data folder. A database from another folder gets them
 * moved to this one. */
export function rebasePaths(file: string, from: string, to: string) {
  const a = path.resolve(from) + path.sep, b = path.resolve(to) + path.sep;
  if (same(a, b)) return;
  const db = new DatabaseSync(file);
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
    // Lengths are SQLite's own (characters), so any Unicode in the path matches. Exchange folders elsewhere are left alone.
    const match = (c: string) => process.platform === 'win32' ? `lower(substr(${c}, 1, length(:a))) = lower(:a)` : `substr(${c}, 1, length(:a)) = :a`;
    for (const [table, column] of [['attachments', 'path'], ['job_runs', 'log'], ['exchanges', 'folder']])
      if (tables.has(table)) db.prepare(`UPDATE ${table} SET ${column} = :b || substr(${column}, length(:a) + 1) WHERE ${match(column)}`).run({ a, b });
  } finally { db.close(); }
}

/** A project's exchange folder (handoffDir) inside the data folder moves with it; any other stays where it is. */
export function rebaseProjectPaths(projects: { handoffDir?: string }[], from: string, to: string) {
  const a = path.resolve(from);
  for (const p of projects) {
    if (!p?.handoffDir || !path.isAbsolute(p.handoffDir)) continue;
    const rel = path.relative(a, path.resolve(p.handoffDir));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) p.handoffDir = path.join(path.resolve(to), rel);
  }
}

/** Put a saved profile back. The current files are moved into a folder, never deleted. */
export async function restoreFrom(dir: string, recovery: string, from: string) {
  checkSandbox(dir);
  finishRestore(dir);
  const staging = path.join(dir, 'restore-staging');
  removeTree(staging);
  fs.mkdirSync(staging, { recursive: true });
  const saved = JSON.parse(fs.readFileSync(path.join(from, 'studio.config.json'), 'utf8'));
  let current: any[] = [];
  try { current = JSON.parse(fs.readFileSync(path.join(dir, 'studio.config.json'), 'utf8')).projects ?? []; } catch { /* broken list */ }
  let listOnly = false, missing: string[] = [];
  try {
    const live = new DatabaseSync(path.join(dir, 'studio.db'), { readOnly: true });
    try {
      let uid: string | undefined; try { uid = readMarker(recovery)?.uid; } catch { /* none */ }
      inspect(live);
      if (uid && identity(live) === uid && (!current.length || unlisted(live, current).length)) {
        listOnly = true;
        saved.projects = [...current, ...saved.projects.filter((p: any) => !current.some(c => c?.id === p.id))];
        missing = unlisted(live, saved.projects);
      }
    } finally { live.close(); }
  } catch { /* the database is restored too */ }
  if (missing.length) throw new ProfileError('MADS cannot rebuild the project list for: ' + missing.join(', ') + '. Your conversations are unchanged.');
  let savedDir = from;
  try { savedDir = JSON.parse(fs.readFileSync(path.join(from, 'manifest.json'), 'utf8')).dir || from; } catch { /* a profile folder, not a backup */ }
  rebaseProjectPaths(saved.projects, savedDir, dir);
  for (const p of saved.projects) for (const a of Object.values<any>(p.permissions ?? {})) a.paidOverage = false;
  fs.writeFileSync(path.join(staging, 'studio.config.json'), JSON.stringify(saved, null, 2), { mode: 0o600 });
  if (listOnly) makeInert(path.join(dir, 'studio.db'), saved.projects);
  else {
    const source = new DatabaseSync(path.join(from, 'studio.db'), { readOnly: true });
    try { await backup(source, path.join(staging, 'studio.db')); } finally { source.close(); }
    rebasePaths(path.join(staging, 'studio.db'), savedDir, dir);
    makeInert(path.join(staging, 'studio.db'), saved.projects);
  }
  const aside = path.join(dir, 'before-restore-' + new Date().toISOString().replace(/:/g, '-'));
  fs.writeFileSync(journal(dir) + '.tmp', JSON.stringify({ aside, from }), { mode: 0o600 });
  fs.renameSync(journal(dir) + '.tmp', journal(dir));
  finishRestore(dir);
  const record = path.join(recovery, 'profile.json');
  if (fs.existsSync(record)) fs.renameSync(record, path.join(aside, 'profile.json'));
  return { from, aside, listOnly };
}

export async function restoreLatest(dir: string, recovery: string) {
  const found = latestBackup(recovery);
  if (!found) throw new ProfileError('There is no usable MADS backup.');
  return restoreFrom(dir, recovery, path.join(recovery, found.name));
}

/** Call before the database is opened for writing (and so before any migration). */
export async function protectProfile(dir: string, recovery: string, build: string) {
  fs.mkdirSync(recovery, { recursive: true, mode: 0o700 });
  checkSandbox(dir);
  finishRestore(dir);
  const config = path.join(dir, 'studio.config.json');
  const file = path.join(dir, 'studio.db');
  const known = readMarker(recovery);
  const had = !!known || snapshots(recovery).length > 0;
  const hasConfig = fs.existsSync(config);
  const hasDb = fs.existsSync(file);
  const parse = () => {
    try {
      const c = JSON.parse(fs.readFileSync(config, 'utf8'));
      if (Array.isArray(c.projects)) return c as { projects: unknown[] };
    } catch { /* reported below */ }
    throw new ProfileError('Your MADS project list cannot be read.', had);
  };
  if (known && !same(known.dir, dir))
    throw new ProfileError(`MADS last kept your data in a different folder:\n${known.dir}`);
  if (!hasDb) {
    // A first start that stopped half way leaves an empty project list; that is safe to finish.
    if (!had && !fs.existsSync(file + '-wal') && (!hasConfig || !parse().projects.length)) return null;
    throw new ProfileError('Your MADS conversations and tasks are missing. MADS stopped instead of starting over with an empty profile.', had);
  }
  if (!fs.statSync(file).size) throw new ProfileError('Your MADS database is empty.', had);
  if (!hasConfig) throw new ProfileError('Your MADS project list is missing.', had);
  parse();
  const raw = fs.readFileSync(config);
  let source: DatabaseSync;
  let counts: ReturnType<typeof inspect>;
  try { source = new DatabaseSync(file, { readOnly: true }); counts = inspect(source); }
  catch (e) { throw e instanceof ProfileError ? e : new ProfileError('Your MADS database is damaged.', had); }
  const id = randomUUID();
  const stage = path.join(recovery, 'pending-' + id);
  try {
    const uid = identity(source);
    if (known?.uid && uid !== known.uid)
      throw new ProfileError('The data in your MADS folder is not the data MADS used last time.', true);
    if (unlisted(source, parse().projects).length)
      throw new ProfileError('Your MADS project list is missing projects that still have conversations or tasks.', had);
    if (known && known.build === build && Date.now() - known.at < DAY && fs.existsSync(path.join(recovery, known.snapshot, 'studio.db'))) return null;
    fs.mkdirSync(stage, { mode: 0o700 });
    const copy = path.join(stage, 'studio.db');
    await backup(source, copy);
    const check = new DatabaseSync(copy, { readOnly: true });
    try {
      if (JSON.stringify(inspect(check)) !== JSON.stringify(counts) || !fs.readFileSync(config).equals(raw))
        throw new ProfileError('Your data changed while MADS was backing it up. Close any other MADS window and open it again.');
    } finally { check.close(); }
    fs.writeFileSync(path.join(stage, 'studio.config.json'), raw, { mode: 0o600 });
    for (const name of REQUIRED) if (fs.existsSync(path.join(dir, name))) copyTree(path.join(dir, name), path.join(stage, name));
    for (const name of OPTIONAL) {
      try { if (fs.existsSync(path.join(dir, name))) copyTree(path.join(dir, name), path.join(stage, name)); }
      catch { removeTree(path.join(stage, name)); }
    }
    const snapshot = 'snapshot-' + new Date().toISOString().replace(/:/g, '-') + '-' + id;
    const marker: Marker = { dir: path.resolve(dir), build, snapshot, at: Date.now(), uid: known?.uid ?? uid, counts };
    fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(marker, null, 2), { mode: 0o600 });
    fs.renameSync(stage, path.join(recovery, snapshot));
    writeMarker(recovery, marker);
    // Keep the newest copies; older ones are replaced only after this one is verified and recorded.
    for (const old of snapshots(recovery).slice(KEEP)) removeTree(path.join(recovery, old));
    fs.writeFileSync(path.join(recovery, 'README.txt'),
      'These are backups of your MADS data, one folder per update or day. MADS keeps the newest ' + KEEP + '.\r\n'
      + 'If MADS says your data is missing or damaged, choose "Restore latest backup" in that message.\r\n'
      + 'These folders contain your conversations and sign-ins. Do not share them.\r\n');
    return counts;
  } finally { source.close(); removeTree(stage); }
}


/** Points the backup record at a profile that was moved to another folder (scripts/move-to-mads-folder.mjs). */
export function moveProfileRecord(recovery: string, dir: string) {
  const m = readMarker(recovery);
  if (m) writeMarker(recovery, { ...m, dir: path.resolve(dir) });
}
