// File references in messages (src/App.tsx, core.ts:1289): resolve a reference to a real path inside the project folder, and decide what MADS
// may do with it. Recognizing a path in text grants nothing: it must exist inside the project, a file only opens when its type is a plain
// document, image or source file (never a program or script), and "show in folder" works for anything inside the project.
import fs from 'node:fs';
import path from 'node:path';

export interface PathInfo { kind: 'file' | 'dir'; rel: string; openable: boolean }
const OPENABLE = new Set(['.txt', '.md', '.json', '.jsonc', '.yaml', '.yml', '.toml', '.csv', '.tsv', '.log', '.xml', '.css', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.cs', '.cpp', '.c', '.h', '.hpp', '.rs', '.go', '.java', '.kt', '.sql', '.ini', '.cfg', '.diff', '.patch', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.pdf', '.usf', '.ush']);

export function resolveInProject(root: string, ref: string): { abs: string; info: PathInfo } | undefined {
  const clean = ref.replace(/[:#]\d+(?:[:-]\d+)*$/, '').trim();
  if (!clean || clean.length > 400 || /[\0<>|?*]/.test(clean)) return undefined;
  let rootReal: string, abs: string;
  try { rootReal = fs.realpathSync.native(root); abs = fs.realpathSync.native(path.isAbsolute(clean) ? clean : path.join(rootReal, clean)); } catch { return undefined; }
  const inside = abs === rootReal || abs.toLowerCase().startsWith((rootReal + path.sep).toLowerCase());
  if (!inside) return undefined;
  const st = fs.statSync(abs), kind = st.isDirectory() ? 'dir' : 'file';
  return { abs, info: { kind, rel: path.relative(rootReal, abs).replace(/\\/g, '/') || '.', openable: kind === 'file' && OPENABLE.has(path.extname(abs).toLowerCase()) } };
}
