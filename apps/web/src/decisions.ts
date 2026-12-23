/** UC27: a decision saved from a message becomes a dated section at the end of project memory (MADS.md). */
/** The entries under "## Decisions" (one line each), for choosing one a new decision replaces. */
export function decisionsIn(memory: string): string[] {
  const lines = memory.split('\n'); const at = lines.findIndex(l => /^##\s+Decisions\s*$/.test(l));
  if (at < 0) return [];
  const out: string[] = [];
  for (let i = at + 1; i < lines.length && !/^#{1,2}\s/.test(lines[i]); i++) if (lines[i].startsWith('- ')) out.push(lines[i]);
  return out;
}

/** A new decision, or (with `replaces`, an existing entry's exact line) the same entry rewritten in place, so a superseded
 *  rule never stays beside its replacement. The old wording remains in the document's history. */
export function appendDecision(memory: string, decision: string, day: string, source = '', replaces = ''): string {
  const entry = `- ${day}${source ? ` · from “${source}”` : ''}: ${decision.trim().replace(/\s*\n\s*/g, ' ')}`;
  const lines = memory.replace(/\s*$/, '').split('\n');
  if (replaces) {
    const i = lines.indexOf(replaces);
    if (i < 0) throw new Error('The decision it replaces changed meanwhile. Reopen Save decision and choose again.');
    lines[i] = entry;
    return lines.join('\n') + '\n';
  }
  const at = lines.findIndex(l => /^##\s+Decisions\s*$/.test(l));
  if (at < 0) return (lines.join('\n').trim() ? lines.join('\n') + '\n\n' : '') + `## Decisions\n${entry}\n`;
  let end = at + 1; while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end++;
  while (end > at + 1 && !lines[end - 1].trim()) end--;
  lines.splice(end, 0, entry);
  return lines.join('\n') + '\n';
}
