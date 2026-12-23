// node:fs/promises for tests: the in-memory file system's promise API (see memfs.mjs).
import { promises } from './memfs.mjs';
export default promises;
export { promises as 'module.exports' };
export const { constants, readFile, writeFile, appendFile, mkdir, mkdtemp, readdir, rm, rmdir, unlink, rename, copyFile, cp, stat, lstat,
  realpath, readlink, link, symlink, chmod, utimes, access, open } = promises;
