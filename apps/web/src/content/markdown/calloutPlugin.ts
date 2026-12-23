// GitHub-style callouts (> [!NOTE] ... ) as a tiny rehype step: marks the blockquote and removes the marker. Callouts are informational only.
type Hast = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Hast[] };
export const CALLOUTS = ['note', 'tip', 'important', 'warning', 'caution'] as const;
export type CalloutKind = typeof CALLOUTS[number];
export function rehypeCallouts() {
  const walk = (n: Hast) => {
    for (const c of n.children ?? []) walk(c);
    if (n.type !== 'element' || n.tagName !== 'blockquote') return;
    const p = n.children?.find(c => c.type === 'element'); if (!p || p.tagName !== 'p') return;
    const first = p.children?.[0]; if (!first || first.type !== 'text') return;
    const m = /^\s*\[!(note|tip|important|warning|caution)\][ \t]*\n?/i.exec(first.value ?? ''); if (!m) return;
    first.value = (first.value ?? '').slice(m[0].length);
    if (!first.value && p.children!.length === 1) n.children = n.children!.filter(c => c !== p);
    else if (!first.value) p.children!.shift();
    n.properties = { ...n.properties, 'data-callout': m[1].toLowerCase() };
  };
  return (tree: Hast) => walk(tree);
}
