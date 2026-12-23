// A small unified-diff reader: full patches (---/+++/@@ hunks) and loose fragments (lines starting + - or space). Display only; nothing here applies a patch.
export type DiffLine = { type: 'add' | 'del' | 'ctx' | 'meta'; text: string; oldNo?: number; newNo?: number };
export interface DiffFile { name: string; lines: DiffLine[]; added: number; removed: number }

export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = []; let cur: DiffFile | undefined; let o = 0, n = 0, inHunk = false;
  const start = (name: string) => { cur = { name, lines: [], added: 0, removed: 0 }; files.push(cur); inHunk = false; };
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw;
    const git = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (git) { start(git[2]); continue; }
    if (/^(index |new file mode|deleted file mode|old mode|new mode|similarity index|rename (from|to) |Binary files )/.test(line)) { cur ??= (start('(patch)'), cur!); cur.lines.push({ type: 'meta', text: line }); continue; }
    const minus = /^--- (?:a\/)?(.*)$/.exec(line), plus = /^\+\+\+ (?:b\/)?(.*)$/.exec(line);
    if (!inHunk && minus) { if (!cur || cur.lines.some(l => l.type !== 'meta')) start(minus[1] || '(patch)'); continue; }
    if (!inHunk && plus) { if (cur && /^\(patch\)$/.test(cur.name) || (cur && cur.name === '')) cur.name = plus[1]; else if (cur && plus[1] !== '/dev/null') cur.name = plus[1]; continue; }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (h) { cur ??= (start('(patch)'), cur!); o = +h[1]; n = +h[2]; inHunk = true; cur.lines.push({ type: 'meta', text: line }); continue; }
    cur ??= (start(''), cur!);
    const c = line[0];
    if (c === '+') { cur.lines.push({ type: 'add', text: line.slice(1), ...(inHunk && { newNo: n++ }) }); cur.added++; }
    else if (c === '-') { cur.lines.push({ type: 'del', text: line.slice(1), ...(inHunk && { oldNo: o++ }) }); cur.removed++; }
    else if (c === '\\') cur.lines.push({ type: 'meta', text: line });
    else if (line === '' && !inHunk) continue;
    else cur.lines.push({ type: 'ctx', text: line[0] === ' ' ? line.slice(1) : line, ...(inHunk && { oldNo: o++, newNo: n++ }) });
  }
  return files.filter(f => f.lines.length);
}
/** Pairs deletions with additions for the side-by-side view. */
export function sideBySide(lines: DiffLine[]): [DiffLine | undefined, DiffLine | undefined][] {
  const out: [DiffLine | undefined, DiffLine | undefined][] = []; let dels: DiffLine[] = [], adds: DiffLine[] = [];
  const flush = () => { for (let i = 0; i < Math.max(dels.length, adds.length); i++) out.push([dels[i], adds[i]]); dels = []; adds = []; };
  for (const l of lines) {
    if (l.type === 'del') dels.push(l); else if (l.type === 'add') adds.push(l);
    else { flush(); out.push(l.type === 'meta' ? [l, l] : [l, l]); }
  }
  flush(); return out;
}
