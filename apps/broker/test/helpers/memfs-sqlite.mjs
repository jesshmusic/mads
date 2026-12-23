// node:sqlite for tests: database files live in memory (see memfs.mjs), so tests never write to disk.
import * as real from 'node:sqlite';
import { sqliteFor, databasePath, backupTo } from './memfs.mjs';
sqliteFor(real.DatabaseSync);
export class DatabaseSync extends real.DatabaseSync {
  constructor(file, options = {}) { super(databasePath(file, options.readOnly), options); }
}
export const { StatementSync, constants } = real;
export const backup = (source, dest) => backupTo(source, dest);
export default { ...real, DatabaseSync, backup };
