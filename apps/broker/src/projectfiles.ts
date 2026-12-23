// Read-only project file tools for GPT (owner decision, 2026-12-12: GPT may read the project's files, in every project).
// GPT never writes, runs or browses. Paths stay inside the project root (symlinks are resolved first); secrets files,
// .git and the app's own data are refused. Every result is size-capped so one call cannot flood the context.
import fs from 'node:fs';
import path from 'node:path';

/** Folders that searches and listings skip: generated, huge or private. (They can still be read file by file, except DENY_DIRS.) */
const SKIP_DIRS = new Set(['node_modules', 'Intermediate', 'Binaries', 'Saved', 'DerivedDataCache', '.vs', '.idea', '__pycache__', '.venv', 'venv', '.cache']);
/** Never readable. */
const DENY_DIRS = new Set(['.git', '.svn', '.p4', '.studio-data']);
export const DENY_FILE = /^(\.env(\..*)?|.*\.(pem|key|pfx|p12|keystore|jks)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|credentials(\..*)?|\.npmrc|\.netrc|\.pypirc|\.p4tickets|\.p4enviro|settings\.local\.json|auth\.json|.*\.kdbx)$/i;

export const READ_MAX = 100_000;          // bytes returned by one read
export const LIST_MAX = 400;              // entries per listing
export const SEARCH_MAX = 80;             // matches per search
const SEARCH_FILES = 8000, SEARCH_FILE_BYTES = 2_000_000, IMAGE_MAX = 8 << 20;

const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

function globRe(glob: string): RegExp {
  const s = glob.replace(/\\/g, '/').replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*\*\/?/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '(.*/)?');
  return new RegExp(glob.includes('/') ? `^${s}$` : `(^|/)${s}$`, 'i');
}

export class ProjectFiles {
  readonly root: string; readonly extra: string[];
  /** extra: folders or files outside the project that the owner allowed in this conversation (absolute). */
  constructor(root: string, extra: string[] = []) {
    this.root = fs.realpathSync.native(root);
    this.extra = extra.flatMap(p => { try { return [fs.realpathSync.native(p)]; } catch { return []; } });
  }
  private within(real: string, base: string) { return real.toLowerCase() === base.toLowerCase() || real.toLowerCase().startsWith((base.endsWith(path.sep) ? base : base + path.sep).toLowerCase()); }

  /** A path inside the project, symlinks resolved; throws a readable error otherwise. */
  resolve(rel: string): string {
    const raw = String(rel ?? '.').trim() || '.';
    const abs = path.resolve(this.root, raw);
    let real: string;
    try { real = fs.realpathSync.native(abs); } catch { throw new Error(`not found: ${raw}`); }
    const base = this.within(real, this.root) ? this.root : this.extra.find(b => this.within(real, b));
    if (!base) throw new Error(`outside the project: ${raw}. Use request_access to ask the owner for it.`);
    const parts = path.relative(base, real).split(path.sep);
    if (parts.some(p => DENY_DIRS.has(p))) throw new Error(`not readable: ${raw} (version control or app data)`);
    if (DENY_FILE.test(path.basename(real))) throw new Error(`not readable: ${raw} (may hold secrets)`);
    return real;
  }
  rel(abs: string): string { return this.within(abs, this.root) ? path.relative(this.root, abs).split(path.sep).join('/') || '.' : abs; }

  list(rel = '.', depth = 1): string {
    const dir = this.resolve(rel);
    if (!fs.statSync(dir).isDirectory()) throw new Error(`not a folder: ${rel}`);
    const out: string[] = []; let more = false;
    const walk = (d: string, level: number) => {
      let ents: fs.Dirent[]; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      ents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      for (const e of ents) {
        if (out.length >= LIST_MAX) { more = true; return; }
        const p = path.join(d, e.name); const indent = '  '.repeat(level);
        if (e.isDirectory()) {
          if (DENY_DIRS.has(e.name)) continue;
          const skip = SKIP_DIRS.has(e.name);
          out.push(`${indent}${e.name}/${skip ? ' (generated; not expanded)' : ''}`);
          if (!skip && level + 1 < depth) walk(p, level + 1);
        } else if (e.isFile()) {
          if (DENY_FILE.test(e.name)) continue;
          let size = 0; try { size = fs.statSync(p).size; } catch { /* gone */ }
          out.push(`${indent}${e.name}  (${size < 1024 ? `${size} B` : `${Math.round(size / 1024)} KB`})`);
        }
      }
    };
    walk(dir, 0);
    return `${this.rel(dir)}/\n${out.join('\n') || '(empty)'}${more ? `\n… more entries not shown (limit ${LIST_MAX}); list a subfolder` : ''}`;
  }

  read(rel: string, startLine = 1, maxLines = 600): string {
    const f = this.resolve(rel);
    const st = fs.statSync(f);
    if (!st.isFile()) throw new Error(`not a file: ${rel}`);
    if (IMAGE_MIME[path.extname(f).toLowerCase()]) return `${this.rel(f)} is an image: use view_image to see it.`;
    const fd = fs.openSync(f, 'r');
    try {
      const head = Buffer.alloc(Math.min(st.size, 8192)); fs.readSync(fd, head, 0, head.length, 0);
      if (head.includes(0)) return `${this.rel(f)} is a binary file (${Math.round(st.size / 1024)} KB); it cannot be shown as text.`;
    } finally { fs.closeSync(fd); }
    const text = fs.readFileSync(f, 'utf8'); const lines = text.split(/\r?\n/);
    const from = Math.max(1, Math.floor(startLine) || 1); let to = Math.min(lines.length, from + Math.max(1, Math.min(2000, Math.floor(maxLines) || 600)) - 1);
    let body = ''; let i = from;
    for (; i <= to; i++) { const l = `${i}\t${lines[i - 1]}\n`; if (body.length + l.length > READ_MAX) break; body += l; }
    to = i - 1;
    return `${this.rel(f)} (lines ${from}–${to} of ${lines.length})\n${body}${to < lines.length ? `… continue with start_line ${to + 1}` : ''}`;
  }

  find(glob: string, rel = '.'): string {
    const re = globRe(glob); const base = this.resolve(rel); const out: string[] = []; let seen = 0;
    const walk = (d: string) => {
      let ents: fs.Dirent[]; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (out.length >= LIST_MAX || seen++ > 50_000) return;
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (!DENY_DIRS.has(e.name) && !SKIP_DIRS.has(e.name)) walk(p); }
        else if (e.isFile() && !DENY_FILE.test(e.name) && re.test(this.rel(p))) out.push(this.rel(p));
      }
    };
    walk(base);
    return out.length ? out.join('\n') + (out.length >= LIST_MAX ? `\n… more not shown (limit ${LIST_MAX})` : '') : `no files match ${glob}`;
  }

  search(pattern: string, rel = '.', glob?: string): string {
    let re: RegExp; try { re = new RegExp(pattern, 'i'); } catch { re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
    const only = glob ? globRe(glob) : undefined; const base = this.resolve(rel);
    const out: string[] = []; let files = 0;
    const scan = (f: string) => {
      let st; try { st = fs.statSync(f); } catch { return; }
      if (st.size > SEARCH_FILE_BYTES || IMAGE_MIME[path.extname(f).toLowerCase()]) return;
      let buf: Buffer; try { buf = fs.readFileSync(f); } catch { return; }
      if (buf.subarray(0, 8192).includes(0)) return;
      const lines = buf.toString('utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length && out.length < SEARCH_MAX; i++) if (re.test(lines[i])) out.push(`${this.rel(f)}:${i + 1}: ${lines[i].trim().slice(0, 240)}`);
    };
    const walk = (d: string) => {
      let ents: fs.Dirent[]; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (out.length >= SEARCH_MAX || files >= SEARCH_FILES) return;
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (!DENY_DIRS.has(e.name) && !SKIP_DIRS.has(e.name)) walk(p); }
        else if (e.isFile() && !DENY_FILE.test(e.name) && (!only || only.test(this.rel(p)))) { files++; scan(p); }
      }
    };
    if (fs.statSync(base).isFile()) scan(base); else walk(base);
    const capped = out.length >= SEARCH_MAX ? `\n… more matches not shown (limit ${SEARCH_MAX}); narrow the path or glob` : files >= SEARCH_FILES ? `\n… stopped after ${SEARCH_FILES} files; narrow the path or glob` : '';
    return out.length ? out.join('\n') + capped : `no matches for /${pattern}/ (${files} files searched)${capped}`;
  }

  image(rel: string): { mime: string; data: string; name: string } {
    const f = this.resolve(rel); const mime = IMAGE_MIME[path.extname(f).toLowerCase()];
    if (!mime) throw new Error(`not an image (png, jpg, gif or webp): ${rel}`);
    const st = fs.statSync(f); if (st.size > IMAGE_MAX) throw new Error(`image too large (${Math.round(st.size / 1048576)} MB; limit 8 MB): ${rel}`);
    return { mime, data: fs.readFileSync(f).toString('base64'), name: this.rel(f) };
  }
}

/** The function tools GPT is given (Responses API format). */
export const GPT_FILE_TOOLS = [
  { type: 'function', name: 'list_files', description: 'List a folder of the project (read-only). Paths are relative to the project root.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'Folder, relative to the project root. Default "."' }, depth: { type: 'integer', description: 'Levels to expand, 1–4. Default 1' } }, additionalProperties: false } },
  { type: 'function', name: 'find_files', description: 'Find files by name or glob, e.g. "*.md", "Docs/**/*.json", "CAVES_HANDOFF*".',
    parameters: { type: 'object', properties: { glob: { type: 'string' }, path: { type: 'string', description: 'Folder to search in. Default "."' } }, required: ['glob'], additionalProperties: false } },
  { type: 'function', name: 'read_file', description: 'Read a text file with line numbers (about 100 KB per call; continue with start_line).',
    parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'integer' }, max_lines: { type: 'integer' } }, required: ['path'], additionalProperties: false } },
  { type: 'function', name: 'search_files', description: 'Search file contents for a regular expression (case-insensitive). Generated folders are skipped.',
    parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string', description: 'Folder or file. Default "."' }, glob: { type: 'string', description: 'Only files matching this glob' } }, required: ['pattern'], additionalProperties: false } },
  { type: 'function', name: 'request_access', description: 'Ask the owner to let you read a file or folder outside the project (for example in Downloads). The owner sees your reason and allows or denies it; this call waits for the answer. Ask only when you need it.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'Absolute path of the file or folder' }, reason: { type: 'string', description: 'One sentence: why you need it' } }, required: ['path', 'reason'], additionalProperties: false } },
  { type: 'function', name: 'view_image', description: 'Look at an image file in the project (png, jpg, gif or webp; up to 8 MB).',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } },
];

/** Run one tool call. Returns text, plus an image to show the model when view_image succeeds. */
export function runFileTool(files: ProjectFiles, name: string, argsJson: string): { text: string; image?: { mime: string; data: string; name: string } } {
  let a: any; try { a = JSON.parse(argsJson || '{}'); } catch { return { text: 'error: arguments were not valid JSON' }; }
  try {
    switch (name) {
      case 'list_files': return { text: files.list(a.path ?? '.', Math.min(4, Math.max(1, Number(a.depth) || 1))) };
      case 'find_files': return { text: files.find(String(a.glob ?? '*'), a.path ?? '.') };
      case 'read_file': return { text: files.read(String(a.path ?? ''), Number(a.start_line) || 1, Number(a.max_lines) || 600) };
      case 'search_files': return { text: files.search(String(a.pattern ?? ''), a.path ?? '.', a.glob ? String(a.glob) : undefined) };
      case 'view_image': { const img = files.image(String(a.path ?? '')); return { text: `Image ${img.name} is attached below.`, image: img }; }
      default: return { text: `error: unknown tool ${name}` };
    }
  } catch (e: any) { return { text: `error: ${e.message}` }; }
}
