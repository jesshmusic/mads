// Loaded before every test (npm test: --import). Owner, 2026-12-17: tests use mocks, never the disk. Every module in this
// repository that imports or requires node:fs, node:fs/promises or node:sqlite gets the in-memory versions instead
// (only the mock's own files and node_modules see the real ones). Folder-permission programs don't run (memfs-child.mjs).
import Module, { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import memfs, { promises } from './memfs.mjs';
import * as sqlite from './memfs-sqlite.mjs';
import child from './memfs-child.mjs';
const here = new URL('./', import.meta.url).href;
const files = { 'fs': 'memfs.mjs', 'node:fs': 'memfs.mjs', 'fs/promises': 'memfs-promises.mjs', 'node:fs/promises': 'memfs-promises.mjs', 'node:sqlite': 'memfs-sqlite.mjs', 'child_process': 'memfs-child.mjs', 'node:child_process': 'memfs-child.mjs' };
const mock = /[\\/]memfs[^\\/]*\.mjs$/;
const swapped = parent => parent && !mock.test(parent) && !/[\\/]node_modules[\\/]/.test(parent);
registerHooks({
  resolve(specifier, context, next) {
    const to = files[specifier]; const parent = context.parentURL ?? '';
    if (!to || !swapped(parent.startsWith('file:') ? fileURLToPath(parent) : parent)) return next(specifier, context);
    return { url: here + to, format: 'module', shortCircuit: true };
  },
});
// require(): Node doesn't let resolve hooks redirect a built-in for CommonJS, so swap it at the loader.
const modules = { 'fs': memfs, 'node:fs': memfs, 'fs/promises': promises, 'node:fs/promises': promises, 'node:sqlite': sqlite, 'child_process': child, 'node:child_process': child };
const load = Module._load;
Module._load = function (request, parent, isMain) {
  return Object.hasOwn(modules, request) && swapped(parent?.filename) ? modules[request] : load.call(this, request, parent, isMain);
};
