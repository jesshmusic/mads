// The `## Team guidance` section of a project's shared document, as pure text functions with no node dependencies so the
// broker (what a turn carries) and the web editor (restore, clear, suggestions) read and change exactly the same range.
// The section includes its subordinate (###) headings and ends at the next level-one or level-two heading or the end of
// the document. Heading-like lines inside a fenced code block are not boundaries. Nothing here knows about storage.

/** A Markdown ATX heading line outside any fenced code block. `line` indexes the LF-normalized lines. */
export interface Heading { line: number; level: number; title: string }
export function markdownHeadings(lines: string[]): Heading[] {
  const out: Heading[] = [];
  let fence: { ch: string; len: number } | undefined;
  lines.forEach((text, line) => {
    const f = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
    if (fence) {
      if (f && f[1][0] === fence.ch && f[1].length >= fence.len && !f[2].trim()) fence = undefined;
    } else if (f && !(f[1][0] === '`' && f[2].includes('`'))) fence = { ch: f[1][0], len: f[1].length };
    else {
      const h = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(text);
      if (h) out.push({ line, level: h[1].length, title: h[2].trim() });
    }
  });
  return out;
}

/** Line range of the Team guidance section: `start` is its heading line, `end` the first line after it. */
export function guidanceRange(lines: string[]): { start: number; end: number } | undefined {
  const heads = markdownHeadings(lines);
  const at = heads.findIndex(h => h.level === 2 && /^team guidance$/i.test(h.title));
  if (at < 0) return undefined;
  return { start: heads[at].line, end: heads.slice(at + 1).find(h => h.level <= 2)?.line ?? lines.length };
}

/** The text of the Team guidance section without its heading, trimmed. Empty when there is none. */
export function teamGuidance(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const r = guidanceRange(lines);
  return r ? lines.slice(r.start + 1, r.end).join('\n').trim() : '';
}

const split = (text: string) => ({ eol: text.includes('\r\n') ? '\r\n' : '\n', lines: text.replace(/\r\n?/g, '\n').split('\n') });
const trimBlank = (lines: string[]) => {
  let a = 0, b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b);
};
const join = (parts: string[][], eol: string) => {
  const kept = parts.map(trimBlank).filter(p => p.length);
  return kept.length ? kept.map(p => p.join('\n')).join('\n\n').replace(/\n/g, eol) + eol : '';
};

/**
 * Replace only the Team guidance section (heading and body) with `section`, which includes its own `## Team guidance`
 * heading. Notes and every other section are kept as written. A document without the section gets it before `## Notes`
 * when there is one, otherwise at the end.
 */
export function replaceGuidance(text: string, section: string): string {
  const { eol, lines } = split(text);
  const mine = section.replace(/\r\n?/g, '\n').split('\n');
  const r = guidanceRange(lines);
  if (r) return join([lines.slice(0, r.start), mine, lines.slice(r.end)], eol);
  const notes = markdownHeadings(lines).find(h => h.level === 2 && /^notes$/i.test(h.title))?.line ?? lines.length;
  return join([lines.slice(0, notes), mine, lines.slice(notes)], eol);
}

/** Remove the Team guidance section, heading included. Notes and the rest stay; an empty document stays empty. */
export function clearGuidance(text: string): string {
  const { eol, lines } = split(text);
  const r = guidanceRange(lines);
  if (!r) return text;
  return join([lines.slice(0, r.start), lines.slice(r.end)], eol);
}

/** Change only the guidance body (the text under the heading); the section is created when it is missing. */
export function editGuidance(text: string, change: (body: string) => string): string {
  const body = change(teamGuidance(text));
  return replaceGuidance(text, '## Team guidance\n\n' + body.replace(/^\s+|\s+$/g, ''));
}
