// An in-memory file system for tests (tests use mocks, never the disk). Everything a test or MADS
// writes stays in memory and disappears with the test process, even when the run is killed. Reads of paths the tests
// never wrote fall through to the real disk, read-only, so tests can still read the repository's own files.
// Covers what MADS uses: sync and promise calls, file handles, streams, hard links and symlinks, bigint stats.
import realFs from 'node:fs';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const win = process.platform === 'win32';
const P = win ? path.win32 : path.posix;
const C = realFs.constants;
let nextIno = 1000n;
const nodes = new Map();      // key -> { name, inode }
const deleted = new Set();    // keys removed in memory that may still exist on the real disk
const fds = new Map(); let nextFd = 9000;

const str = p => p instanceof URL ? fileURLToPath(p) : Buffer.isBuffer(p) ? p.toString() : String(p);
const abs = p => P.resolve(str(p));
const keyOf = a => win ? a.toLowerCase() : a;
const err = (code, syscall, p, msg) => Object.assign(new Error(`${code}: ${msg}, ${syscall} '${p}'`),
  { code, syscall, path: p, errno: -({ ENOENT: 2, EEXIST: 17, ENOTDIR: 20, EISDIR: 21, ENOTEMPTY: 39, EACCES: 13, EBADF: 9, EINVAL: 22, ELOOP: 40, EPERM: 1 }[code] ?? 1) });
const now = () => { const t = Date.now(); return t; };
const inode = (type, extra = {}) => { const t = now(); return { type, data: Buffer.alloc(0), mode: type === 'dir' ? 0o40777 : type === 'link' ? 0o120777 : 0o100666, ino: nextIno++, nlink: 1, atimeMs: t, mtimeMs: t, ctimeMs: t, birthtimeMs: t, ...extra }; };

function realLstat(a) { try { return realFs.lstatSync(a); } catch { return undefined; } }
/** The entry at an absolute path, without following a final symlink: memory first, then the real disk (read-only). */
function entry(a) {
  const k = keyOf(a);
  const n = nodes.get(k); if (n) return n;
  if (deleted.has(k) || [...ancestors(a)].some(x => deleted.has(keyOf(x)))) return undefined;
  const st = realLstat(a); if (!st) return undefined;
  return { name: P.basename(a), real: st, path: a };
}
function* ancestors(a) { let d = P.dirname(a); while (d !== a) { yield d; a = d; d = P.dirname(d); } }
const typeOf = e => e.inode ? e.inode.type : e.real.isDirectory() ? 'dir' : e.real.isSymbolicLink() ? 'link' : 'file';
const isRoot = a => P.dirname(a) === a;

/** Resolve symlinks in every component (and the last unless lstat). Returns the canonical absolute path. */
function resolve(p, followLast = true, depth = 0) {
  const a = abs(p);
  if (depth > 40) throw err('ELOOP', 'stat', a, 'too many symbolic links');
  const root = P.parse(a).root; const parts = a.slice(root.length).split(P.sep).filter(Boolean);
  let cur = win ? root.toUpperCase() : root;
  for (let i = 0; i < parts.length; i++) {
    const next = P.join(cur, parts[i]); const e = entry(next);
    if (!e) return P.join(next, ...parts.slice(i + 1));
    const name = e.inode ? e.name : (realBase(next) ?? parts[i]);
    const named = P.join(cur, name);
    if (typeOf(e) === 'link' && (followLast || i < parts.length - 1)) {
      const target = e.inode ? e.inode.target : realFs.readlinkSync(next);
      return resolve(P.resolve(cur, target, ...parts.slice(i + 1)), followLast, depth + 1);
    }
    cur = named;
  }
  return cur;
}
function realBase(a) { try { return P.basename(realFs.realpathSync.native(a)); } catch { return undefined; } }

function get(p, syscall, follow = true) {
  const a = resolve(p, follow); const e = entry(a);
  if (!e) throw err('ENOENT', syscall, str(p), 'no such file or directory');
  return { a, e };
}
/** The in-memory inode for a path, copying a real-disk file or folder into memory first (copy on write). */
function own(a) {
  const k = keyOf(a); const n = nodes.get(k); if (n) return n.inode;
  const e = entry(a); if (!e) return undefined;
  const st = e.real;
  const ino = inode(st.isDirectory() ? 'dir' : st.isSymbolicLink() ? 'link' : 'file', { mode: st.mode, mtimeMs: st.mtimeMs });
  if (ino.type === 'file') ino.data = realFs.readFileSync(a);
  if (ino.type === 'link') ino.target = realFs.readlinkSync(a);
  nodes.set(k, { name: P.basename(a), inode: ino }); deleted.delete(k);
  return ino;
}
function parentDir(a, syscall) {
  if (isRoot(a)) return;
  const d = P.dirname(a); const e = entry(d);
  if (!e) throw err('ENOENT', syscall, a, 'no such file or directory');
  if (typeOf(e) !== 'dir') throw err('ENOTDIR', syscall, a, 'not a directory');
}
function put(a, ino) { const k = keyOf(a); nodes.set(k, { name: P.basename(a), inode: ino }); deleted.delete(k); }
function drop(a) {
  const k = keyOf(a); const n = nodes.get(k); nodes.delete(k);
  if (n) n.inode.nlink = Math.max(0, n.inode.nlink - 1);
  if (realLstat(a)) deleted.add(k);
}
function children(a) {
  const k = keyOf(a), pre = k.endsWith(P.sep) ? k : k + P.sep; const names = new Map();
  try { for (const n of realFs.readdirSync(a)) if (!deleted.has(keyOf(P.join(a, n)))) names.set(keyOf(n), n); } catch { /* not on disk */ }
  for (const [ck, n] of nodes) if (ck.startsWith(pre) && !ck.slice(pre.length).includes(P.sep)) names.set(keyOf(n.name), n.name);
  return [...names.values()].sort();
}

class MemStats {
  constructor(e, big, at) {
    const i = e.inode; const s = i ? undefined : e.real;
    const n = (v) => big ? BigInt(Math.trunc(v)) : v;
    this._type = typeOf(e);
    this.dev = n(i ? driveDev(at) : s.dev); this.ino = big ? (i ? i.ino : BigInt(s.ino)) : Number(i ? i.ino : s.ino);
    this.mode = n(i ? i.mode : s.mode); this.nlink = n(i ? i.nlink : s.nlink); this.uid = n(0); this.gid = n(0); this.rdev = n(0);
    this.size = n(i ? (i.type === 'file' ? i.data.length || (at && dbs.has(keyOf(at)) ? 4096 : 0) : 0) : s.size); this.blksize = n(4096); this.blocks = n(0);
    for (const f of ['atime', 'mtime', 'ctime', 'birthtime']) {
      const ms = i ? i[f + 'Ms'] : s[f + 'Ms'];
      this[f + 'Ms'] = n(ms); this[f] = new Date(ms);
      if (big) this[f + 'Ns'] = BigInt(Math.trunc(ms * 1e6));
    }
  }
  isFile() { return this._type === 'file'; } isDirectory() { return this._type === 'dir'; } isSymbolicLink() { return this._type === 'link'; }
  isFIFO() { return false; } isSocket() { return false; } isBlockDevice() { return false; } isCharacterDevice() { return false; }
}
class MemDirent {
  constructor(dir, name, type) { this.name = name; this.parentPath = dir; this.path = dir; this._type = type; }
  isFile() { return this._type === 'file'; } isDirectory() { return this._type === 'dir'; } isSymbolicLink() { return this._type === 'link'; }
  isFIFO() { return false; } isSocket() { return false; } isBlockDevice() { return false; } isCharacterDevice() { return false; }
}
const devs = new Map();
function driveDev(at) { const r = at ? P.parse(at).root : ''; if (!devs.has(r)) { try { devs.set(r, realFs.statSync(r || process.cwd()).dev); } catch { devs.set(r, 77); } } return devs.get(r); }
const enc = o => typeof o === 'string' ? o : o?.encoding;
const out = (buf, o) => { const e = enc(o); return e && e !== 'buffer' ? buf.toString(e) : Buffer.from(buf); };
const bytes = (d, o) => Buffer.isBuffer(d) ? Buffer.from(d) : ArrayBuffer.isView(d) ? Buffer.from(d.buffer, d.byteOffset, d.byteLength) : Buffer.from(String(d), enc(o) || 'utf8');

const fs = {
  constants: C, Stats: realFs.Stats, Dirent: realFs.Dirent, F_OK: C.F_OK, R_OK: C.R_OK, W_OK: C.W_OK, X_OK: C.X_OK,
  existsSync(p) { try { return !!entry(resolve(p)); } catch { return false; } },
  statSync(p, o = {}) { try { const { a, e } = get(p, 'stat'); return new MemStats(e, o.bigint, a); } catch (x) { if (o.throwIfNoEntry === false && x.code === 'ENOENT') return undefined; throw x; } },
  lstatSync(p, o = {}) { try { const { a, e } = get(p, 'lstat', false); return new MemStats(e, o.bigint, a); } catch (x) { if (o.throwIfNoEntry === false && x.code === 'ENOENT') return undefined; throw x; } },
  fstatSync(fd, o = {}) { const f = fds.get(fd); if (!f) throw err('EBADF', 'fstat', fd, 'bad file descriptor'); return new MemStats({ inode: f.inode }, o.bigint, f.at); },
  readFileSync(p, o) {
    if (typeof p === 'number') { const f = fds.get(p); if (!f) throw err('EBADF', 'read', p, 'bad file descriptor'); return out(f.inode.data, o); }
    const { a, e } = get(p, 'open'); if (typeOf(e) === 'dir') throw err('EISDIR', 'read', str(p), 'illegal operation on a directory');
    return out(e.inode ? e.inode.data : realFs.readFileSync(a), o);
  },
  writeFileSync(p, d, o) {
    if (typeof p === 'number') { const f = fds.get(p); if (!f) throw err('EBADF', 'write', p, 'bad file descriptor'); const b = bytes(d, o); f.inode.data = f.append ? Buffer.concat([f.inode.data, b]) : Buffer.concat([f.inode.data.subarray(0, f.pos), b, f.inode.data.subarray(f.pos + b.length)]); f.pos += b.length; f.inode.mtimeMs = f.inode.ctimeMs = now(); return; }
    const flag = (typeof o === 'object' && o?.flag) || 'w'; const a = resolve(p);
    const e = entry(a);
    if (e && flag.includes('x')) throw err('EEXIST', 'open', str(p), 'file already exists');
    if (e && typeOf(e) === 'dir') throw err('EISDIR', 'open', str(p), 'illegal operation on a directory');
    if (!e) { parentDir(a, 'open'); put(a, inode('file', typeof o === 'object' && o?.mode ? { mode: 0o100000 | o.mode } : {})); }
    const i = own(a); const b = bytes(d, o);
    if (e && i.mode !== undefined && !(i.mode & 0o222) && !flag.includes('x')) throw err('EPERM', 'open', str(p), 'operation not permitted');
    i.data = flag.startsWith('a') ? Buffer.concat([i.data, b]) : b; i.mtimeMs = i.ctimeMs = now();
  },
  appendFileSync(p, d, o) { fs.writeFileSync(p, d, { ...(typeof o === 'object' ? o : { encoding: o }), flag: 'a' }); },
  mkdirSync(p, o) {
    const rec = typeof o === 'object' && o?.recursive; const a = resolve(p); const e = entry(a);
    if (e) { if (rec && typeOf(e) === 'dir') return undefined; throw err('EEXIST', 'mkdir', str(p), 'file already exists'); }
    if (!rec) { parentDir(a, 'mkdir'); put(a, inode('dir')); return undefined; }
    const made = []; let d = a; while (!entry(d) && !isRoot(d)) { made.unshift(d); d = P.dirname(d); }
    if (entry(d) && typeOf(entry(d)) !== 'dir') throw err('ENOTDIR', 'mkdir', str(p), 'not a directory');
    for (const m of made) put(m, inode('dir'));
    return made[0];
  },
  mkdtempSync(prefix) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (;;) { const a = abs(prefix + Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('')); if (!entry(a)) { fs.mkdirSync(a, { recursive: true }); return a; } }
  },
  readdirSync(p, o) {
    const { a, e } = get(p, 'scandir'); if (typeOf(e) !== 'dir') throw err('ENOTDIR', 'scandir', str(p), 'not a directory');
    const names = children(a);
    if (o?.recursive) {
      const all = []; const walk = (d, rel) => { for (const n of children(d)) { const c = P.join(d, n), r = rel ? P.join(rel, n) : n; const t = typeOf(entry(c)); all.push(o.withFileTypes ? new MemDirent(d, n, t) : r); if (t === 'dir') walk(c, r); } };
      walk(a, ''); return all;
    }
    return o?.withFileTypes ? names.map(n => new MemDirent(a, n, typeOf(entry(P.join(a, n))))) : names;
  },
  rmSync(p, o = {}) {
    let a; try { a = resolve(p, false); } catch (x) { if (o.force) return; throw x; }
    const e = entry(a); if (!e) { if (o.force) return; throw err('ENOENT', 'rm', str(p), 'no such file or directory'); }
    if (typeOf(e) === 'dir') {
      const kids = children(a);
      if (kids.length && !o.recursive) throw err('ENOTEMPTY', 'rm', str(p), 'directory not empty');
      if (!o.recursive && !kids.length) { drop(a); return; }
      if (!o.recursive) throw err('EISDIR', 'rm', str(p), 'is a directory');
      for (const n of kids) fs.rmSync(P.join(a, n), { recursive: true, force: true });
    }
    sqliteDrop(a); drop(a);
  },
  rmdirSync(p, o = {}) { const { a, e } = get(p, 'rmdir', false); if (typeOf(e) !== 'dir') throw err('ENOTDIR', 'rmdir', str(p), 'not a directory'); if (children(a).length && !o.recursive) throw err('ENOTEMPTY', 'rmdir', str(p), 'directory not empty'); fs.rmSync(a, { recursive: true }); },
  unlinkSync(p) { const { a, e } = get(p, 'unlink', false); if (typeOf(e) === 'dir') throw err('EPERM', 'unlink', str(p), 'operation not permitted'); sqliteDrop(a); drop(a); },
  renameSync(from, to) {
    const { a } = get(from, 'rename', false); const b = resolve(to, false);
    if (keyOf(a) === keyOf(b)) { const n = nodes.get(keyOf(a)); if (n) n.name = P.basename(b); return; }
    parentDir(b, 'rename');
    const target = entry(b);
    if (target && typeOf(target) === 'dir' && children(b).length) throw err('ENOTEMPTY', 'rename', str(to), 'directory not empty');
    const move = (x, y) => {
      const i = own(x); const t = i.type;
      if (t === 'dir') { const kids = children(x); put(y, i); for (const n of kids) move(P.join(x, n), P.join(y, n)); }
      else put(y, i);
      const k = keyOf(x); nodes.delete(k); if (realLstat(x)) deleted.add(k);
    };
    if (target) drop(b);
    move(a, b); sqliteRename(a, b);
  },
  copyFileSync(from, to, mode = 0) {
    const src = fs.readFileSync(from); const b = resolve(to);
    if ((mode & C.COPYFILE_EXCL) && entry(b)) throw err('EEXIST', 'copyfile', str(to), 'file already exists');
    fs.writeFileSync(b, src); sqliteCopy(resolve(from), b);
  },
  cpSync(from, to, o = {}) {
    const { a, e } = get(from, 'cp'); const b = abs(to);
    if (typeOf(e) === 'dir') { if (!o.recursive) throw err('EISDIR', 'cp', str(from), 'is a directory'); fs.mkdirSync(b, { recursive: true }); for (const n of children(a)) fs.cpSync(P.join(a, n), P.join(b, n), o); }
    else { if (o.errorOnExist && o.force === false && entry(b)) throw err('EEXIST', 'cp', str(to), 'file already exists'); fs.copyFileSync(a, b); }
  },
  linkSync(existing, link) { const { a, e } = get(existing, 'link', false); if (typeOf(e) === 'dir') throw err('EPERM', 'link', str(existing), 'operation not permitted'); const b = resolve(link, false); if (entry(b)) throw err('EEXIST', 'link', str(link), 'file already exists'); parentDir(b, 'link'); const i = own(a); i.nlink++; i.ctimeMs = now(); put(b, i); },
  symlinkSync(target, link) { const b = resolve(link, false); if (entry(b)) throw err('EEXIST', 'symlink', str(link), 'file already exists'); parentDir(b, 'symlink'); put(b, inode('link', { target: str(target) })); },
  readlinkSync(p, o) { const { a, e } = get(p, 'readlink', false); if (typeOf(e) !== 'link') throw err('EINVAL', 'readlink', str(p), 'invalid argument'); const t = e.inode ? e.inode.target : realFs.readlinkSync(a); return o === 'buffer' ? Buffer.from(t) : t; },
  chmodSync(p, mode) { const { a } = get(p, 'chmod'); const i = own(a); i.mode = (i.mode & ~0o7777) | (Number(mode) & 0o7777); i.ctimeMs = now(); },
  utimesSync(p, at, mt) { const { a } = get(p, 'utime'); const i = own(a); const ms = v => v instanceof Date ? v.getTime() : Number(v) * 1000; i.atimeMs = ms(at); i.mtimeMs = ms(mt); },
  accessSync(p, mode = C.F_OK) { const { e } = get(p, 'access'); const m = e.inode ? e.inode.mode : e.real.mode; if ((mode & C.W_OK) && !(m & 0o222)) throw err('EACCES', 'access', str(p), 'permission denied'); },
  openSync(p, flags = 'r', mode) {
    const fl = typeof flags === 'number' ? (flags & (C.O_WRONLY | C.O_RDWR) ? ((flags & C.O_EXCL) ? 'wx' : (flags & C.O_APPEND) ? 'a' : 'w') : 'r') : flags;
    const a = resolve(p, !(typeof flags === 'number' && C.O_NOFOLLOW && (flags & C.O_NOFOLLOW)));
    let e = entry(a);
    if (fl.startsWith('r')) { if (!e) throw err('ENOENT', 'open', str(p), 'no such file or directory'); }
    else {
      if (e && fl.includes('x')) throw err('EEXIST', 'open', str(p), 'file already exists');
      if (!e) { parentDir(a, 'open'); put(a, inode('file', mode ? { mode: 0o100000 | mode } : {})); e = entry(a); }
    }
    const i = fl === 'r' && !e.inode ? (() => { const st = e.real; const x = inode(st.isDirectory() ? 'dir' : 'file', { mode: st.mode, mtimeMs: st.mtimeMs, ino: BigInt(st.ino) }); if (x.type === 'file') x.data = realFs.readFileSync(a); return x; })() : own(a);
    if (fl.startsWith('w') && !fl.includes('x')) i.data = Buffer.alloc(0);
    const fd = nextFd++; fds.set(fd, { inode: i, at: a, pos: 0, append: fl.startsWith('a') }); return fd;
  },
  closeSync(fd) { if (!fds.delete(fd)) throw err('EBADF', 'close', fd, 'bad file descriptor'); },
  fsyncSync(fd) { if (!fds.has(fd)) throw err('EBADF', 'fsync', fd, 'bad file descriptor'); },
  ftruncateSync(fd, len = 0) { const f = fds.get(fd); const d = f.inode.data; f.inode.data = len <= d.length ? d.subarray(0, len) : Buffer.concat([d, Buffer.alloc(len - d.length)]); },
  writeSync(fd, d, a, b, c) {
    const f = fds.get(fd); if (!f) throw err('EBADF', 'write', fd, 'bad file descriptor');
    let buf, pos;
    if (typeof d === 'string') { buf = Buffer.from(d, typeof b === 'string' ? b : 'utf8'); pos = typeof a === 'number' ? a : null; }
    else { const off = a ?? 0, len = b ?? d.byteLength - off; buf = Buffer.from(d.buffer, d.byteOffset + off, len); pos = c ?? null; }
    const at = f.append ? f.inode.data.length : pos ?? f.pos; const data = f.inode.data;
    const end = at + buf.length; const next = Buffer.alloc(Math.max(data.length, end)); data.copy(next); buf.copy(next, at);
    f.inode.data = next; f.inode.mtimeMs = f.inode.ctimeMs = now(); if (pos === null) f.pos = end; return buf.length;
  },
  readSync(fd, buffer, off = 0, len = buffer.byteLength - off, pos = null) {
    if (typeof off === 'object' && off) ({ offset: off = 0, length: len = buffer.byteLength - off, position: pos = null } = off);
    const f = fds.get(fd); if (!f) throw err('EBADF', 'read', fd, 'bad file descriptor');
    const at = pos ?? f.pos; const n = Math.max(0, Math.min(len, f.inode.data.length - at));
    f.inode.data.copy(buffer, off, at, at + n); if (pos === null || pos === undefined) f.pos = at + n; return n;
  },
  realpathSync(p) { const { a } = get(p, 'realpath'); return a; },
  createReadStream(p, o = {}) {
    try { const d = fs.readFileSync(p); const start = o.start ?? 0, end = o.end === undefined ? d.length : o.end + 1; return Readable.from([d.subarray(start, end)], { objectMode: false }); }
    catch (x) { const r = new Readable({ read() {} }); process.nextTick(() => r.destroy(x)); return r; }
  },
  createWriteStream(p, o = {}) {
    const flags = (typeof o === 'object' && o.flags) || 'w';
    fs.writeFileSync(p, '', { flag: flags.startsWith('a') ? 'a' : 'w' });
    const w = new Writable({ write(chunk, e, cb) { try { fs.appendFileSync(p, chunk); cb(); } catch (x) { cb(x); } } });
    w.path = str(p); w.bytesWritten = 0; return w;
  },
  watch() { return Object.assign(new (class extends (Readable) {})({ read() {} }), { close() {} }); },
  watchFile() {}, unwatchFile() {},
};
fs.realpathSync.native = fs.realpathSync;

// Promise versions and file handles.
const later = f => (...a) => new Promise((res, rej) => { try { res(f(...a)); } catch (x) { rej(x); } });
class FileHandle {
  constructor(fd) { this.fd = fd; }
  async stat(o) { return fs.fstatSync(this.fd, o); }
  async read(buf, off, len, pos) { if (!Buffer.isBuffer(buf) && buf && typeof buf === 'object') ({ buffer: buf = Buffer.alloc(16384), offset: off, length: len, position: pos } = buf); buf ??= Buffer.alloc(16384); const bytesRead = fs.readSync(this.fd, buf, off ?? 0, len ?? buf.length - (off ?? 0), pos ?? null); return { bytesRead, buffer: buf }; }
  async readFile(o) { return fs.readFileSync(this.fd, o); }
  async write(d, a, b, c) { const bytesWritten = fs.writeSync(this.fd, d, a, b, c); return { bytesWritten, buffer: d }; }
  async writeFile(d, o) { fs.writeFileSync(this.fd, d, o); }
  async truncate(len) { fs.ftruncateSync(this.fd, len); }
  async sync() {} async datasync() {}
  async close() { if (fds.has(this.fd)) fs.closeSync(this.fd); }
}
const promises = {
  constants: C,
  readFile: later(fs.readFileSync), writeFile: later(fs.writeFileSync), appendFile: later(fs.appendFileSync),
  mkdir: later(fs.mkdirSync), mkdtemp: later(fs.mkdtempSync), readdir: later(fs.readdirSync), rm: later(fs.rmSync), rmdir: later(fs.rmdirSync),
  unlink: later(fs.unlinkSync), rename: later(fs.renameSync), copyFile: later(fs.copyFileSync), cp: later(fs.cpSync),
  stat: later(fs.statSync), lstat: later(fs.lstatSync), realpath: later(fs.realpathSync), readlink: later(fs.readlinkSync),
  link: later(fs.linkSync), symlink: later(fs.symlinkSync), chmod: later(fs.chmodSync), utimes: later(fs.utimesSync), access: later(fs.accessSync),
  open: later((p, f, m) => new FileHandle(fs.openSync(p, f, m))),
};
fs.promises = promises;
// Callback forms, for the few libraries that use them.
for (const [name, f] of Object.entries(promises)) if (typeof f === 'function' && !fs[name]) fs[name] = (...a) => { const cb = a.pop(); f(...a).then(v => cb(null, v), cb); };

// SQLite opens files itself, below the fs module. A database path maps to a named in-memory database that stays alive
// (one keeper connection) until its file is deleted; renaming or copying the file carries the data along.
const dbs = new Map();   // key -> { uri, keeper }
let dbSeq = 0;
let RealDb;
export function sqliteFor(RealDatabaseSync) { RealDb = RealDatabaseSync; }
function memUri(a, create) {
  const k = keyOf(abs(a)); let d = dbs.get(k);
  if (!d && create) {
    const uri = `file:memdb${process.pid}_${++dbSeq}?mode=memory&cache=shared`;
    d = { uri, keeper: new RealDb(uri) }; dbs.set(k, d);
  }
  return d?.uri;
}
function sqliteDrop(a) { const k = keyOf(a); const d = dbs.get(k); if (d) { try { d.keeper.close(); } catch {} dbs.delete(k); } }
function sqliteRename(a, b) { const d = dbs.get(keyOf(a)); if (d) { dbs.delete(keyOf(a)); sqliteDrop(b); dbs.set(keyOf(b), d); } }
function sqliteCopy(a, b) {
  const d = dbs.get(keyOf(a)); if (!d) return; sqliteDrop(b);
  const src = new RealDb(d.uri); try { copyRows(src, b); } finally { src.close(); }
}
function copyRows(src, b) {
  const dst = new RealDb(memUri(b, true));
  try {
    const tables = src.prepare(`SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'table' DESC`).all();
    for (const t of tables) dst.exec(t.sql);
    for (const t of tables.filter(x => /^CREATE TABLE/i.test(x.sql))) {
      const rows = src.prepare(`SELECT * FROM "${t.name}"`).all();
      for (const r of rows) { const cols = Object.keys(r); dst.prepare(`INSERT INTO "${t.name}" (${cols.map(c => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map(c => r[c])); }
    }
  } finally { dst.close(); }
}
/** node:sqlite backup(): copy the open database into the in-memory database for the destination path. */
export async function backupTo(source, dest) {
  const b = resolve(dest); if (!entry(b)) { parentDir(b, 'open'); put(b, inode('file')); }
  sqliteDrop(b); copyRows(source, b);
}
/** The SQLite location for a path: in memory, with an empty placeholder file so the path exists for fs checks. */
export function databasePath(file, readOnly) {
  if (typeof file !== 'string' || file === ':memory:' || file.startsWith('file:')) return file;
  const a = resolve(file); const e = entry(a);
  if (!e && readOnly) throw Object.assign(new Error('unable to open database file'), { code: 'ERR_SQLITE_ERROR', errcode: 14 });
  if (!e) { parentDir(a, 'open'); put(a, inode('file')); }
  return memUri(a, true);
}

export default fs;
export { fs, promises, fs as 'module.exports' };
export const { constants, existsSync, statSync, lstatSync, fstatSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, mkdtempSync,
  readdirSync, rmSync, rmdirSync, unlinkSync, renameSync, copyFileSync, cpSync, linkSync, symlinkSync, readlinkSync, chmodSync, utimesSync,
  accessSync, openSync, closeSync, fsyncSync, ftruncateSync, writeSync, readSync, realpathSync, createReadStream, createWriteStream,
  watch, watchFile, unwatchFile, Stats, Dirent } = fs;
