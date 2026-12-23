// MADS-081: a line break typed in a message or task note shows as a line break. Markdown alone joins single
// newlines into one paragraph; this remark plugin turns each newline inside text into a hard break.
// Code blocks and inline code are separate node types, so their text is untouched.
type Node = { type: string; value?: string; children?: Node[] };
function splitBreaks(node: Node) {
  if (!Array.isArray(node.children)) return;
  const out: Node[] = [];
  for (const child of node.children) {
    if (child.type === 'text' && child.value?.includes('\n')) {
      child.value.split(/\r?\n/).forEach((part, i) => {
        if (i) out.push({ type: 'break' });
        if (part) out.push({ type: 'text', value: part });
      });
    } else { splitBreaks(child); out.push(child); }
  }
  node.children = out;
}
export function remarkBreaks() { return (tree: Node) => splitBreaks(tree); }

/**
 * MADS-074: chat messages show in the order they were sent. A message delivered into an agent's running turn
 * (provenance.steeredInto) stays where it was sent, below earlier messages, and is labeled instead of moved.
 */
export function chatOrder<M extends { seq: number }>(msgs: Iterable<M>): M[] {
  return [...msgs].sort((a, b) => a.seq - b.seq);
}
