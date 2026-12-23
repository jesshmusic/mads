// Initial shared guidance for a new project. The factory text is ordinary editable content written
// once into the project's existing instruction storage. It is never a runtime fallback, and it is never written over
// anything the customer has: an existing MADS.md, an intentionally empty or cleared document, or legacy memory that is
// waiting to be migrated all stay exactly as they are.
import fs from 'node:fs';
import path from 'node:path';
import type { Broker } from './core.ts';
import { factoryGuidance } from './defaultGuidance.ts';
import { MD_FILENAME, getVersion, readDocument, saveDocument } from './projectMemory.ts';
import { memory, memoryRoot } from './memoryOps.ts';

export type InitialGuidance = 'standard' | 'none';

/**
 * Write the standard guidance into a project that has no shared document yet. Folderless projects store it in project
 * storage; a project with a folder gets a MADS.md only when it has none. Returns whether anything was written.
 */
export function initializeGuidance(b: Broker, id: string): boolean {
  try {
    const root = memoryRoot(b, id);
    if (getVersion(b.store, id) > 0) return false;                          // already saved once (even if emptied)
    if (root && fs.existsSync(path.join(root, MD_FILENAME))) return false;  // never touch an existing file
    const legacy = memory(b, id);
    const doc = readDocument(b.store, id, root, legacy, false);
    if (doc.text || doc.pending) return false;
    saveDocument(b.store, id, root, legacy, 'MADS', doc.revision, factoryGuidance(b.features.board !== 'off'));
    return true;
  } catch (e: any) {
    b.log(`project ${id}: standard guidance was not added (${e.message})`);
    return false;
  }
}
