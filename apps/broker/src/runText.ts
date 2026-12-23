// Small pure text helpers for run records: an agents-panel line for a tool event, a one-line reply summary and a unified
// diff of one text file. Moved out of core.ts so run launch, the dispatcher and review do not import the broker for them.

/** A short, plain description of a tool event for the agents panel. */
export function activity(name: string, status: string): string {
  const s = String(status ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const verbs: Record<string, string> = { read_file: 'Reading', Read: 'Reading', list_files: 'Listing', find_files: 'Finding', Glob: 'Finding', Grep: 'Searching', search_files: 'Searching',
    view_image: 'Looking at', web_search: 'Searching the web for', request_access: 'Waiting for your answer on', Edit: 'Editing', Write: 'Writing', Bash: 'Running a command', Skill: 'Using a skill',
    commandExecution: 'Running a command', fileChange: 'Changing files', webSearch: 'Searching the web', mcpToolCall: 'Using a tool', progress: '' };
  if (name in verbs) return `${verbs[name]}${s && s !== 'started' ? (verbs[name] ? ' ' : '') + s : ''}`.trim() || 'Working';
  return s && s !== 'started' ? `${name}: ${s}` : name;
}

/** A unified diff of one text file (line LCS on the changed middle; large rewrites show the new text). */
export function unifiedDiff(name: string, before: string | undefined, after: string | undefined): string {
  const A = before === undefined ? [] : before.replace(/\r\n/g, '\n').split('\n'), B = after === undefined ? [] : after.replace(/\r\n/g, '\n').split('\n');
  const head = `--- a/${before === undefined ? '/dev/null' : name}\n+++ b/${after === undefined ? '/dev/null' : name}`;
  let s = 0; while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let e = 0; while (e < A.length - s && e < B.length - s && A[A.length - 1 - e] === B[B.length - 1 - e]) e++;
  const a = A.slice(s, A.length - e), b = B.slice(s, B.length - e);
  if (!a.length && !b.length) return `${head}\n(no text change)`;
  const ctx = 3, from = Math.max(0, s - ctx);
  const pre = A.slice(from, s).map(l => ` ${l}`), post = A.slice(A.length - e, Math.min(A.length, A.length - e + ctx)).map(l => ` ${l}`);
  let body: string[];
  if (a.length * b.length > 4_000_000) body = [...a.map(l => `-${l}`), ...b.map(l => `+${l}`)];
  else {
    const n = a.length, m = b.length; const L: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    body = []; let i = 0, j = 0;
    while (i < n || j < m) { if (i < n && j < m && a[i] === b[j]) { body.push(` ${a[i]}`); i++; j++; } else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) body.push(`+${b[j++]}`); else body.push(`-${a[i++]}`); }
  }
  const lines = [...pre, ...body, ...post];
  return `${head}\n@@ -${from + 1},${pre.length + a.length + post.length} +${from + 1},${pre.length + b.length + post.length} @@\n${lines.join('\n')}`;
}
/** A reply's first prose line, for work-item results. */
export function summaryLine(text: string): string {
  const line = text.split('\n').map(l => l.replace(/[#*_`>]/g, '').trim()).find(l => l && !l.startsWith('```')) ?? '';
  return (line.length > 400 ? line.slice(0, 400) + '…' : line) || '(no text)';
}

/** What the owner wrote themself: without quoted lines or the connector label. */
export function unquotedText(body:string){
  return body.replace(/^\*Sent through the MADS connector\.\*\s*/, '').split('\n').filter(line=>!/^\s*>/.test(line)).join('\n').trim();
}
