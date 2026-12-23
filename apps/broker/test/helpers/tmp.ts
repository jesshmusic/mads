// Temp folders for tests. Every folder made here is removed when the test file finishes, failed tests included
// (one node:test `after` hook for the file). What holds files open goes first: Windows refuses to delete an open
// SQLite database, so pass Stores and databases to closeLater and anything else (servers, processes) to atCleanup.
// This file is not a test: npm test's glob is apps/broker/test/*.test.ts, one level deep.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';

type Db = { isOpen: boolean; close(): void };
const dirs: string[] = [];
const closers: (() => unknown)[] = [];

after(async () => {
  const failed: string[] = [];
  // A test can end while its Broker still finishes a step (a run's last writes, the 200 ms delta flush).
  // Let that settle before the database closes under it.
  if (closers.length) await new Promise(r => setTimeout(r, 500));
  for (const close of closers.splice(0).reverse()) {
    try { await close(); } catch (e: any) { failed.push(`close: ${e?.message ?? e}`); }
  }
  for (const dir of dirs.splice(0)) {
    // maxRetries: Windows answers EBUSY/EPERM while a file is still being released.
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e: any) { failed.push(`${dir}: ${e?.message ?? e}`); }
  }
  if (failed.length) throw new Error('Test temp cleanup failed (close the handle that keeps it open):\n' + failed.join('\n'));
});

/** A new folder in the OS temp folder, named prefix + random suffix, canonical (no 8.3 short names), removed after this file's tests. */
export function tempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** Run fn before the temp folders are removed (last registered runs first). */
export function atCleanup(fn: () => unknown): void { closers.push(fn); }

/** Close a Store (or a node:sqlite database) before the temp folders are removed, unless it was closed already. */
export function closeLater<T extends { db: Db } | Db>(handle: T): T {
  const db: Db = 'db' in handle ? handle.db : handle;
  atCleanup(() => { if (db.isOpen) db.close(); });
  return handle;
}
