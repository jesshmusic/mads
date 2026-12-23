// Table cell text from the parsed Markdown tree, and Markdown / export forms of it.
export type Hast = { type: string; tagName?: string; value?: string; children?: Hast[] };
const text = (n: Hast): string => n.type === 'text' ? n.value ?? '' : (n.children ?? []).map(text).join('');
export function rowsOf(node: Hast): string[][] {
  const rows: string[][] = [];
  const walk = (n: Hast) => { if (n.tagName === 'tr') rows.push((n.children ?? []).filter(c => c.tagName === 'th' || c.tagName === 'td').map(c => text(c).trim())); else n.children?.forEach(walk); };
  walk(node); return rows;
}
export const toMarkdownTable = (rows: string[][]) => !rows.length ? '' :
  [rows[0], rows[0].map(() => '---'), ...rows.slice(1)].map(r => '| ' + r.map(c => c.replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ') + ' |').join('\n');
