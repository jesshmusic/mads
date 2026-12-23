// Which fenced-block identifiers get a specialized renderer. Anything not listed is ordinary code (syntax highlighting or plain source), so a
// generic fence can never hide or reinterpret MADS's own reserved blocks (board, conversation, question, review, submit, ...).
export type BlockKind = 'mermaid' | 'graphviz' | 'chart' | 'diff' | 'data' | 'music' | 'palette' | 'math' | 'code';

const ALIASES: Record<string, BlockKind> = {
  mermaid: 'mermaid', dot: 'graphviz', graphviz: 'graphviz', 'vega-lite': 'chart', vegalite: 'chart', diff: 'diff', patch: 'diff',
  json: 'data', jsonc: 'data', yaml: 'data', yml: 'data', toml: 'data', csv: 'data', tsv: 'data', abc: 'music', palette: 'palette',
  math: 'math', latex: 'math', tex: 'math',
};
export const blockKind = (lang: string): BlockKind => ALIASES[lang.toLowerCase()] ?? 'code';
export const BLOCK_LABEL: Record<BlockKind, string> = {
  mermaid: 'Diagram', graphviz: 'Graph', chart: 'Chart', diff: 'Diff', data: 'Data', music: 'Music', palette: 'Palette', math: 'Math', code: 'Code',
};

/** The identifier after ``` on the fence line (first word), lowercased; '' when none. */
export const fenceLanguage = (className?: string) => /\blanguage-([\w+#.-]+)/.exec(className ?? '')?.[1]?.toLowerCase() ?? '';

/** Character offset of the unclosed fenced block the text ends inside (a reply still streaming), else -1. Only the LAST fence can be open. */
export function openFenceOffset(body: string): number {
  let open: { fence: string; at: number } | undefined;
  for (const m of body.matchAll(/^ {0,3}(`{3,}|~{3,})/gm)) {
    if (!open) open = { fence: m[1], at: m.index! };
    else if (m[1][0] === open.fence[0] && m[1].length >= open.fence.length) open = undefined;
  }
  return open ? open.at : -1;
}
/** A fast, non-cryptographic fingerprint (cyrb53) for cache keys. */
export function fingerprint(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + ':' + s.length;
}
