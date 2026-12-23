// Parsing for the structured-data viewer: JSON, JSONC, YAML, TOML, CSV, TSV. Display only, bounded, and never constructs custom objects
// (YAML uses the core schema with an alias cap; no tags, no functions). The caller keeps the exact source and falls back to it on any error.
import { LIMITS } from '../contentSecurity.ts';

export type Parsed = { kind: 'tree'; value: unknown } | { kind: 'table'; rows: string[][] };

/** JSON with comments and trailing commas removed, outside strings. */
export function stripJsonc(s: string): string {
  let out = '', i = 0, str = false;
  while (i < s.length) {
    const c = s[i], d = s[i + 1];
    if (str) { out += c; if (c === '\\') { out += d ?? ''; i += 2; continue; } if (c === '"') str = false; i++; continue; }
    if (c === '"') { str = true; out += c; i++; continue; }
    if (c === '/' && d === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++; i += 2; continue; }
    out += c; i++;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}
export function parseCsv(text: string, delim: ',' | '\t'): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; if (rows.length > LIMITS.dataRows) throw new Error('Too many rows to show here.'); }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
export async function parseData(lang: string, source: string): Promise<Parsed> {
  if (source.length > LIMITS.sourceChars) throw new Error('This data is too large to show as a tree.');
  switch (lang) {
    case 'json': return { kind: 'tree', value: JSON.parse(source) };
    case 'jsonc': return { kind: 'tree', value: JSON.parse(stripJsonc(source)) };
    case 'yaml': case 'yml': { const { parse } = await import('yaml'); return { kind: 'tree', value: parse(source, { schema: 'core', maxAliasCount: 50, uniqueKeys: true, prettyErrors: false, strict: true }) }; }
    case 'toml': { const { parse } = await import('smol-toml'); return { kind: 'tree', value: parse(source) }; }
    case 'csv': return { kind: 'table', rows: parseCsv(source, ',') };
    case 'tsv': return { kind: 'table', rows: parseCsv(source, '\t') };
    default: throw new Error('Unsupported format.');
  }
}
/** Nodes that would be drawn (for the allocation bound). */
export function countNodes(v: unknown, depth = 0): number {
  if (depth > LIMITS.treeDepth) throw new Error('This data is nested too deeply to show as a tree.');
  if (!v || typeof v !== 'object') return 1;
  let n = 1; for (const x of Object.values(v)) { n += countNodes(x, depth + 1); if (n > LIMITS.treeNodes) throw new Error('This data has too many values to show as a tree.'); }
  return n;
}
