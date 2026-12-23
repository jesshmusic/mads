// Shared, editable project memory in MADS.md (MADS-024). Storage layer only: the broker wires this into the API and the
// web app provides the Markdown editor/preview. One document per project, source of truth at <root>/MADS.md when the
// project has a folder, or in the sqlite settings table when it is folderless. Until the owner's first explicit save the
// read is a *migration preview* built from the legacy Rules/Notes memory (and the existing file, if any) so nothing is
// lost and nothing is written until accepted. Every save is revision-checked so a concurrent or external edit is never
// silently overwritten, and the prior text is kept in a history the store persists for recovery.
//
// This module stores project instruction documents and their recovery versions. It never follows a symlink or
// reparse point out of the project root.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Store } from './store.ts';
import type { Memory, MemItem } from './memory.ts';
import { markdownHeadings } from './guidanceSection.ts';

export const MD_FILENAME = 'MADS.md';
export const MAX_DOC = 500_000;   // characters of document text we will store
export const MAX_HISTORY = 50;    // revisions shown in document history
type HistoryEntry = { at: string; by: string; text: string };

export interface MemoryDoc {
  text: string;                                   // the current document (saved text, or the migration preview)
  revision: string;                               // opaque token; pass it back as `expected` on the next save
  history: HistoryEntry[];                         // recoverable versions, newest first
  pending: boolean;                               // true while this is an unsaved migration preview
}

/** Thrown by saveDocument when `expected` no longer matches the current document (a concurrent or external edit). */
export class StaleError extends Error {
  readonly current: MemoryDoc;
  constructor(current: MemoryDoc) {
    super('The project memory changed since you loaded it. Review the current version, then save again.');
    this.name = 'StaleError';
    this.current = current;
  }
}

const docKey = (pid: string) => `projectMemory:${pid}:doc`;
const histKey = (pid: string) => `projectMemory:${pid}:history`;
const intentKey=(pid:string)=>`projectMemory:${pid}:pending`;
const versionKey = (pid: string) => `projectMemory:${pid}:version`;

const nowIso = () => new Date().toISOString();

export function getVersion(store: Store, pid: string): number {
  const v = Number(store.getSetting(versionKey(pid)) ?? '0');
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}
function getHistory(store: Store, pid: string): { at: string; by: string; text: string }[] {
  try {
    const v = JSON.parse(store.getSetting(histKey(pid)) ?? '[]');
    if (!Array.isArray(v)) return [];
    return v
      .filter((h: any) => h && typeof h.at === 'string' && typeof h.by === 'string' && typeof h.text === 'string')
      .map((h: any) => ({ at: h.at, by: h.by, text: h.text }));
  } catch { return []; }
}

/** version + text determine the revision, so a save bump and an external text change both invalidate a stale token. */
function revisionOf(version: number, text: string): string {
  return `${version}:${createHash('sha256').update(`${version}\x00${text}`).digest('hex').slice(0, 16)}`;
}

const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const mdPath = (root: string, name = MD_FILENAME) => path.join(root, name);

// Refuse a MADS.md that is a symlink or whose real path leaves the project root (an NTFS junction/reparse point), so a
// read or write can never escape the project the owner authorized.
function assertSafe(root: string, p: string): boolean {
  let st: fs.Stats | undefined;
  try { st = fs.lstatSync(p); } catch (e:any) { if(e.code==='ENOENT')return false; throw e; }
  const name = path.basename(p).replace(/^\.MADS\..*$/, MD_FILENAME);
  if (st.isSymbolicLink()) throw new Error(`${name} is a symbolic link; refusing to follow it`);
  if(!st.isFile() || st.nlink!==1 || st.size>MAX_DOC*4)throw new Error(name+' must be a regular project file within the size limit.');
  const realFile = fs.realpathSync.native(p);
  const relative = path.relative(root, p);
  const expected = path.join(fs.realpathSync.native(root), relative);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || norm(realFile) !== norm(expected))
    throw new Error(`${name} resolves outside the project root`);
  return true;
}

/** Read MADS.md (or another root file), returning undefined when the file does not exist. */
function readFileIfExists(root: string, name = MD_FILENAME): string | undefined {
  const p = mdPath(root, name);
  if (!assertSafe(root, p)) return undefined;
  return fs.readFileSync(p, 'utf8');
}

function localFolder(folder: string, create: boolean): string | undefined {
  if (create) {
    try { fs.mkdirSync(folder, { mode: 0o700 }); }
    catch (error: any) { if (error.code !== 'EEXIST') throw error; }
  }
  let stat: fs.Stats;
  try { stat = fs.lstatSync(folder); }
  catch (error: any) { if (error.code === 'ENOENT' && !create) return; throw error; }
  if (!stat.isDirectory() || stat.isSymbolicLink() || norm(fs.realpathSync.native(folder)) !== norm(folder))
    throw new Error('The instruction recovery folder must be a directory inside the project folder.');
  return folder;
}

function recoveryFolder(root: string, create: boolean): string | undefined {
  const data = localFolder(path.join(root, '.studio-data'), create);
  const folder = data && localFolder(path.join(data, 'instruction-recovery'), create);
  if (folder && fs.statSync(folder).dev !== fs.statSync(root).dev)
    throw new Error('The instruction recovery folder must be on the same filesystem as the project.');
  if (folder && create) {
    // Keep recovery out of Git without changing the project's own ignore rules.
    try { fs.writeFileSync(path.join(folder, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 }); }
    catch (error: any) { if (error.code !== 'EEXIST') throw error; }
  }
  return folder;
}

function sameFile(first: fs.BigIntStats, second: fs.BigIntStats): boolean {
  return first.dev === second.dev && first.ino === second.ino;
}

function withRecoveredHistory(root: string | undefined, name: string, current: string, history: HistoryEntry[]): HistoryEntry[] {
  if (!root) return history;
  // Only the recent history is displayed. Retain the displaced files until deliberate cleanup: an outside editor
  // can still write through an old handle, so an age or count alone cannot tell us which inode may safely be deleted.
  let folder: string | undefined;
  let files: string[];
  try {
    folder = recoveryFolder(root, false);
    if (!folder) return history;
    files = fs.readdirSync(folder).sort().reverse();
  } catch { return history; }
  const seen = new Set([current, ...history.map(entry => entry.text)]);
  const recovered: HistoryEntry[] = [];
  let recent = 0;
  for (const file of files) {
    if (!file.startsWith(name + '.')) continue;
    const match = /^(\d{13})_(-?\d+)_[0-9a-f-]{36}\.original$/.exec(file.slice(name.length + 1));
    if (!match) continue;
    const version = path.join(folder, file);
    try {
      const stat = fs.lstatSync(version, { bigint: true });
      const changed = stat.mtimeNs !== BigInt(match[2]);
      if (++recent > MAX_HISTORY && !changed) continue;
      if (!assertSafe(root, version)) continue;
      const text = fs.readFileSync(version, 'utf8');
      if (seen.has(text)) continue;
      seen.add(text);
      recovered.push({ at: new Date(changed ? Number(stat.mtimeMs) : Number(match[1])).toISOString(), by: 'Recovered project file', text });
    } catch { /* Unreadable entries stay on disk. */ }
  }
  if (!recovered.length) return history;
  return [...recovered, ...history].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_HISTORY);
}

function restoreDisplaced(root: string, backup: string, live: string, staging: string): void {
  if (!assertSafe(root, backup)) throw new Error('The displaced instruction file is unavailable.');
  // Publish a copy exclusively. The recovery name must keep the original inode, on which another editor may still write.
  fs.copyFileSync(backup, staging, fs.constants.COPYFILE_EXCL);
  try { fs.linkSync(staging, live); }
  finally { fs.unlinkSync(staging); }
}

function writeFile(root: string, text: string, original:string|undefined, validate:()=>void, name = MD_FILENAME): void {
  const live = mdPath(root, name);
  const folder = original === undefined ? root : recoveryFolder(root, true)!;
  const id = randomUUID();
  const staging = path.join(folder, `.MADS.${id}.tmp`);
  const fd = fs.openSync(staging, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, text, 'utf8'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    validate();
    let backup: string | undefined;
    if (original !== undefined) {
      if (!assertSafe(root, live)) throw new Error(name + ' changed during save.');
      const stat = fs.statSync(live, { bigint: true });
      if (!(stat.mode & 0o222n)) throw new Error(name + ' is read only.');
      fs.chmodSync(staging, Number(stat.mode & 0o777n));
      backup = path.join(folder, `${name}.${Date.now()}_${stat.mtimeNs}_${id}.original`);
      fs.renameSync(live, backup);
    }

    const displacedText = () => backup && assertSafe(root, backup) ? fs.readFileSync(backup, 'utf8') : undefined;
    try {
      if (backup && displacedText() !== original) throw new Error(name + ' changed during save.');
      fs.linkSync(staging, live);
    } catch (error) {
      if (backup) {
        try { restoreDisplaced(root, backup, live, staging + '.restore'); }
        catch { throw new Error(name + ' could not be published. The displaced file was retained at ' + backup); }
      }
      throw error;
    }

    // Publication succeeded. Detect races where possible without deleting the live name or the displaced inode.
    // Another editor may still be writing through an open handle, even after this function returns.
    const liveStat = fs.lstatSync(live, { bigint: true, throwIfNoEntry: false });
    if (!liveStat || !sameFile(liveStat, fs.lstatSync(staging, { bigint: true })) ||
        fs.readFileSync(staging, 'utf8') !== text || (backup && displacedText() !== original)) {
      throw new Error(name + ' changed during save. The live file was left in place.' +
        (backup ? ' The displaced file was retained at ' + backup : ''));
    }
  } finally { fs.unlinkSync(staging); }
}

function normalizeText(text: string): string {
  if (text.length + Number(!!text && !text.endsWith('\n')) > MAX_DOC) throw new Error('Project memory is too large.');
  return text && !text.endsWith('\n') ? text+'\n' : text;
}

function renderItem(i: MemItem): string {
  const title = i.title ? `**${i.title}** — ` : '';
  const body = i.text.replace(/\r?\n/g, '\n  ');
  const file = i.file ? ` _(details: ${i.file})_` : '';
  const by = i.by && i.by !== 'owner' ? ` _(— ${i.by})_` : '';
  return `- ${title}${body}${file}${by}`;
}

/** Build the one-time migration preview from the legacy Rules/Notes, keeping any existing MADS.md content alongside. */
function migrationPreview(legacy: Memory, existing: string | undefined): string {
  const rules = legacy.items.filter(i => i.kind === 'rule');
  const notes = legacy.items.filter(i => i.kind === 'note');
  const migrated: string[] = [];
  if (rules.length) migrated.push('## Rules', '', ...rules.map(renderItem));
  if (notes.length) { if (migrated.length) migrated.push(''); migrated.push('## Notes', '', ...notes.map(renderItem)); }

  const parts: string[] = [];
  const keep = existing ?? '';
  if (keep) parts.push(keep);
  if (migrated.length) {
    if (keep) parts.push(''); else parts.push('# Project memory', '');
    parts.push(...migrated);
  }
  return normalizeText(parts.join('\n'));
}

/**
 * The current project memory document and its revision.
 * - A saved document (version > 0) is read from MADS.md (folder projects) or sqlite settings (folderless).
 * - Before the first save, if the legacy memory has any items, the result is a migration preview (pending: true) built
 *   from those items plus any existing MADS.md content; it is not written anywhere.
 * - An existing MADS.md with no legacy items to migrate is returned as-is (pending: false).
 */
export function readDocument(store: Store, pid: string, root: string | undefined, legacy: Memory, withHistory=true, includeRecovery=withHistory): MemoryDoc {
  const versions = (text: string, history: HistoryEntry[]) => includeRecovery ? withRecoveredHistory(root, MD_FILENAME, text, history) : history;
  const intent=store.getSetting(intentKey(pid));
  if(root && intent){
    const next=JSON.parse(intent);
    const raw=readFileIfExists(root);
    if(next.text===raw || (raw===undefined && next.original!==undefined)){
      const text=raw??next.original;
      return {text,revision:revisionOf(next.version,text),history:versions(text,withHistory?next.history:[]),pending:false};
    }
  }
  const version = getVersion(store, pid);
  const history = withHistory ? getHistory(store, pid) : [];

  if (version > 0) {
    const text = root === undefined ? (store.getSetting(docKey(pid)) ?? '') : (readFileIfExists(root) ?? '');
    return { text, revision: revisionOf(version, text), history: versions(text, history), pending: false };
  }

  const existing = root === undefined ? undefined : readFileIfExists(root);
  if (legacy.items.length > 0) {
    const text = migrationPreview(legacy, existing);
    return { text, revision: revisionOf(0, JSON.stringify([existing,legacy.items])), history: versions(text, history), pending: true };
  }
  const text = existing ?? '';
  return { text, revision: revisionOf(0, text), history: versions(text, history), pending: false };
}

/**
 * Save the document after confirming `expected` still matches the current revision; otherwise throw StaleError so the
 * caller can show the current version instead of silently overwriting a concurrent or external edit. Records the prior
 * state in history (newest first) and returns the new document.
 */
export function saveDocument(
  store: Store, pid: string, root: string | undefined, legacy: Memory,
  actor: string, expected: string, text: string,
): MemoryDoc {
  const current = readDocument(store, pid, root, legacy, true, false);
  if (String(expected ?? '') !== current.revision) throw new StaleError(current);

  const clean = normalizeText(text);
  const version = Number(current.revision.split(':')[0]) + 1;
  const at = nowIso();
  const by = String(actor || 'owner');
  const entry = { at, by, text: clean };
  const previous = [...current.history];
  const original = root === undefined ? undefined : readFileIfExists(root);
  if (original !== undefined && original !== previous[0]?.text && (current.pending || original !== clean))
    previous.unshift({at,by:'Existing MADS.md',text:original});
  if(current.pending && current.text !== clean)
    previous.unshift({at,by:'Migration preview',text:current.text});
  const history = [entry, ...previous].slice(0, MAX_HISTORY);

  const validate=()=>{
    const latest=readDocument(store,pid,root,legacy,false);
    if(latest.revision!==expected)throw new StaleError(latest);
  };
  const record=()=>{
    store.setSetting(histKey(pid),JSON.stringify(history));
    store.setSetting(versionKey(pid),String(version));
  };
  if(root===undefined){
    store.tx(()=>{validate();store.setSetting(docKey(pid),clean);record()});
  }else{
    // Keep recovery data durable before changing either disk entry. On restart a
    // matching file uses this revision and cannot re-import the legacy notes.
    store.tx(()=>{
      validate();
      store.setSetting(intentKey(pid),JSON.stringify({version,text:clean,original,history}));
    });
    if(clean!==original)writeFile(root,clean,original,()=>{
      if(readFileIfExists(root)!==original)throw new Error('Project memory changed during save.');
    });
    store.tx(()=>{record();store.run('DELETE FROM settings WHERE key=?',intentKey(pid))});
  }

  return { text: clean, revision: revisionOf(version, clean), history: withRecoveredHistory(root, MD_FILENAME, clean, history), pending: false };
}

/** Return one bounded part of the current revision. An empty heading starts at the beginning. */
export function memorySection(text:string,heading:string,offset=0){
  const part=sectionPart(text,heading);
  if(part===undefined)return 'Heading not found.';
  const from=Number.isSafeInteger(offset)&&offset>=0?offset:0;
  return part.slice(from,from+12000)+(part.length>from+12000?'\n[Continues at offset '+(from+12000)+']':'');
}

/** The Markdown of one section (its heading, body and subordinate headings), or undefined when no such heading exists. */
export function sectionPart(text:string,heading:string):string|undefined{
  const lines=text.replace(/\r\n?/g,'\n').split('\n');
  const name=heading.trim().toLowerCase();
  const heads=markdownHeadings(lines);
  const first=name?heads.find(h=>h.title.toLowerCase()===name):undefined;
  if(name && !first)return undefined;
  // A section includes its subordinate headings and ends at the next heading of the same or a higher level; the
  // introduction (no heading named) ends at the first heading.
  const start=first?.line??0;
  const end=(first?heads.find(h=>h.line>start && h.level<=first.level):heads.find(h=>h.line>start))?.line??lines.length;
  return lines.slice(start,end).join('\n');
}

// ---------- Agent instruction files (MADS-067) ----------
// AGENTS.md and CLAUDE.md at the project root, edited from Settings > Agent Instructions & Memory. The file on disk is
// the only source of truth: the revision is a hash of its current text, so an edit made outside MADS (an agent, an
// editor, version control) is detected and never overwritten. MADS keeps a short history of its own saves and of the
// outside versions it replaced, for recovery. Only these fixed names are accepted, so no other path can be reached.
export const INSTRUCTION_NAMES = ['AGENTS.md', 'CLAUDE.md'] as const;
export type InstructionName = typeof INSTRUCTION_NAMES[number];
export interface InstructionDoc { text: string; revision: string; exists: boolean; history: HistoryEntry[]; pending: false }
const fileHistKey = (pid: string, name: string) => `instructionFile:${pid}:${name}:history`;
const contentRevision = (text: string | undefined) => text === undefined ? 'none' : createHash('sha256').update(text).digest('hex').slice(0, 16);
function fileHistory(store: Store, pid: string, name: string) {
  try { const v = JSON.parse(store.getSetting(fileHistKey(pid, name)) ?? '[]'); return Array.isArray(v) ? v.filter((h: any) => typeof h?.text === 'string') : []; }
  catch { return []; }
}
export function instructionName(name: string): InstructionName {
  const hit = INSTRUCTION_NAMES.find(n => n.toLowerCase() === String(name).toLowerCase());
  if (!hit) throw new Error('Choose AGENTS.md or CLAUDE.md.');
  return hit;
}
export function readInstruction(store: Store, pid: string, root: string, name: InstructionName, withHistory = true): InstructionDoc {
  const text = readFileIfExists(root, name);
  const history = withHistory ? withRecoveredHistory(root, name, text ?? '', fileHistory(store, pid, name)) : [];
  return { text: text ?? '', revision: contentRevision(text), exists: text !== undefined, history, pending: false };
}
export function saveInstruction(store: Store, pid: string, root: string, name: InstructionName, actor: string, expected: string, text: string): InstructionDoc {
  const original = readFileIfExists(root, name);
  if (String(expected ?? '') !== contentRevision(original)) throw new Error(name + ' changed since you opened it. Review the current version, then save again.');
  const clean = normalizeText(text);
  if (clean === (original ?? '') && original !== undefined) return readInstruction(store, pid, root, name);
  const at = nowIso();
  const previous = fileHistory(store, pid, name);
  if (original !== undefined && original !== previous[0]?.text) previous.unshift({ at, by: 'Changed outside MADS', text: original });
  writeFile(root, clean, original, () => {
    if (readFileIfExists(root, name) !== original) throw new Error(name + ' changed during save.');
  }, name);
  const history = [{ at, by: String(actor || 'owner'), text: clean }, ...previous].slice(0, MAX_HISTORY);
  store.setSetting(fileHistKey(pid, name), JSON.stringify(history));
  return { text: clean, revision: contentRevision(clean), exists: true, history: withRecoveredHistory(root, name, clean, history), pending: false };
}

// The section and heading functions live in guidanceSection.ts (pure, shared with the web editor).
export { markdownHeadings, teamGuidance, type Heading } from './guidanceSection.ts';

/**
 * The `## Team guidance` section of MADS.md that MADS sends with an authorized turn, and its per-turn limit. The section
 * includes its subordinate (###) headings and ends at the next level-one or level-two heading or the end of the
 * document. Heading-like lines inside a fenced code block are not boundaries.
 */
export const GUIDANCE_LIMIT = 8192;
