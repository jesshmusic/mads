// A short, capped excerpt of what an edit changed, kept next to a reply's changedPaths so the workstation card can show
// "the change" on request. Pure helpers: nothing here reads or writes files.
export const SNIPPET_LINES = 40;
export const SNIPPET_CHARS = 4000;
export const SNIPPET_FILES = 12;

/** At most SNIPPET_LINES lines and SNIPPET_CHARS characters; says how much was cut. */
export function capSnippet(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\s+$/, '').split('\n');
  let out = lines.slice(0, SNIPPET_LINES).join('\n');
  let cut = lines.length - Math.min(lines.length, SNIPPET_LINES);
  if (out.length > SNIPPET_CHARS) { out = out.slice(0, SNIPPET_CHARS); cut = Math.max(cut, 1); }
  return cut > 0 ? out + '\n… (cut)' : out;
}

const prefixed = (text: unknown, mark: string) => typeof text === 'string' && text ? text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map(l => mark + l).join('\n') : '';

/** The change a Claude Edit, MultiEdit or Write tool call makes, as -/+ lines (from the call's own input). */
export function claudeEditSnippet(tool: string, input: any): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const pair = (e: any) => [prefixed(e?.old_string, '- '), prefixed(e?.new_string, '+ ')].filter(Boolean).join('\n');
  const text = tool === 'Write' ? prefixed(input.content, '+ ')
    : tool === 'Edit' ? pair(input)
    : tool === 'MultiEdit' && Array.isArray(input.edits) ? input.edits.slice(0, 5).map(pair).filter(Boolean).join('\n@@\n')
    : '';
  return text ? capSnippet(text) : undefined;
}

/** The diff Codex reports for one fileChange entry ({path, kind, diff}). */
export function codexChangeSnippet(change: any): string | undefined {
  const diff = change && typeof change.diff === 'string' ? change.diff : '';
  if (!diff.trim()) return undefined;
  return capSnippet(change.kind?.type === 'add' && !/^(@@|---|\+\+\+)/m.test(diff) ? prefixed(diff, '+ ') : diff);
}

/** Records a snippet for a path (a later edit of the same file replaces it), keeping at most SNIPPET_FILES files. */
export function addSnippet(into: Record<string, string>, file: string, snippet: string | undefined) {
  if (!snippet || typeof file !== 'string' || !file) return;
  delete into[file];
  into[file] = snippet;
  const keys = Object.keys(into);
  for (const k of keys.slice(0, Math.max(0, keys.length - SNIPPET_FILES))) delete into[k];
}
