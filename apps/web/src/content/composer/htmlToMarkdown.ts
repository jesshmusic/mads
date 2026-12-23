// Clipboard HTML -> Markdown for the composer, used only when the clipboard has text/html and NO text/plain.
// A tiny tolerant tokenizer builds a tree and only an allowlist of tags is converted; everything else contributes just
// its text. No DOM is used (so it runs in Node tests) and HTML is never inserted: the output is plain Markdown text.

interface El { tag: string; attrs: Record<string, string>; kids: (El | string)[] }

const VOID = new Set(['br', 'hr', 'img', 'meta', 'link', 'input', 'col', 'wbr']);
const DROP = new Set(['script', 'style', 'head', 'title', 'template', 'noscript']);
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '\u2013', mdash: '\u2014', hellip: '\u2026', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201C', rdquo: '\u201D', copy: '\u00A9' };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function parse(html: string): El {
  const root: El = { tag: '#root', attrs: {}, kids: [] };
  const stack: El[] = [root];
  const tok = /<!--[\s\S]*?-->|<![^>]*>|<\/([a-z][a-z0-9]*)\s*>|<([a-z][a-z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+|</gi;
  let skip = 0;   // depth inside a dropped element
  for (let m = tok.exec(html); m; m = tok.exec(html)) {
    const [raw, closeTag, openTag, attrText] = m;
    if (closeTag) {
      const t = closeTag.toLowerCase();
      if (skip && DROP.has(t)) { skip--; continue; }
      if (skip) continue;
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === t) { stack.length = i; break; }
    } else if (openTag) {
      const t = openTag.toLowerCase();
      if (skip) { if (DROP.has(t)) skip++; continue; }
      if (DROP.has(t)) { skip++; continue; }
      const attrs: Record<string, string> = {};
      (attrText ?? '').replace(/([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g, (_a, k: string, v1?: string, v2?: string, v3?: string) => { attrs[k.toLowerCase()] = decode(v1 ?? v2 ?? v3 ?? ''); return ''; });
      const el: El = { tag: t, attrs, kids: [] };
      stack[stack.length - 1].kids.push(el);
      if (!VOID.has(t) && !/\/\s*$/.test(attrText ?? '')) stack.push(el);
    } else if (raw[0] !== '<' && !skip) {
      stack[stack.length - 1].kids.push(decode(raw));
    }
  }
  return root;
}

const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'ul', 'ol', 'li', 'pre', 'blockquote', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'thead', 'tbody', 'tr']);

function inline(kids: (El | string)[], pre = false): string {
  let out = '';
  for (const k of kids) {
    if (typeof k === 'string') { out += pre ? k : k.replace(/[ \t\r\n\f]+/g, ' '); continue; }
    const t = k.tag;
    if (t === 'br') out += '\n';
    else if (t === 'strong' || t === 'b') out += wrapInline(inline(k.kids), '**');
    else if (t === 'em' || t === 'i') out += wrapInline(inline(k.kids), '*');
    else if (t === 'code') { const c = inline(k.kids, true); out += c ? '`' + c.replace(/`/g, "'") + '`' : ''; }
    else if (t === 'a') {
      const text = inline(k.kids).trim(), href = k.attrs.href ?? '';
      out += /^https?:\/\//i.test(href) && text ? `[${text.replace(/[\[\]]/g, '')}](${href.replace(/[()\s]/g, encodeURIComponent)})` : inline(k.kids);
    } else if (BLOCK.has(t)) out += '\n' + inline(k.kids) + '\n';
    else out += inline(k.kids, pre);
  }
  return out;
}
// Keep leading/trailing spaces outside the markers so `** a **` does not appear.
function wrapInline(s: string, mark: string): string {
  const t = s.trim();
  if (!t) return s;
  return s.slice(0, s.length - s.trimStart().length) + mark + t + mark + s.slice(s.trimEnd().length);
}

function textOf(el: El | string): string { return typeof el === 'string' ? el : el.kids.map(textOf).join(''); }

function cell(el: El): string { return inline(el.kids).replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim(); }

function tableMd(el: El): string {
  const rows: El[] = [];
  const walk = (e: El) => { for (const k of e.kids) if (typeof k !== 'string') { if (k.tag === 'tr') rows.push(k); else if (k.tag !== 'table') walk(k); } };
  walk(el);
  const grid = rows.map(r => r.kids.filter((c): c is El => typeof c !== 'string' && (c.tag === 'td' || c.tag === 'th')).map(cell)).filter(r => r.length);
  if (!grid.length) return '';
  const width = Math.max(...grid.map(r => r.length));
  const pad = (r: string[]) => Array.from({ length: width }, (_, i) => r[i] ?? '');
  const widths = Array.from({ length: width }, (_, i) => Math.max(3, ...grid.map(r => (pad(r)[i]).length)));
  const line = (r: string[]) => '| ' + pad(r).map((c, i) => c.padEnd(widths[i])).join(' | ') + ' |';
  return [line(grid[0]), '|' + widths.map(w => '-'.repeat(w + 2)).join('|') + '|', ...grid.slice(1).map(line)].join('\n');
}

function listMd(el: El, depth: number): string {
  const ordered = el.tag === 'ol';
  let n = Number(el.attrs.start) || 1;
  const items: string[] = [];
  for (const k of el.kids) {
    if (typeof k === 'string' || k.tag !== 'li') continue;
    const marker = ordered ? `${n++}. ` : '- ';
    const pad = ' '.repeat(depth * (ordered ? 3 : 2));
    const head: (El | string)[] = [], nested: string[] = [];
    for (const c of k.kids) {
      if (typeof c !== 'string' && (c.tag === 'ul' || c.tag === 'ol')) nested.push(listMd(c, depth + 1));
      else head.push(c);
    }
    const text = blocks(head, depth).join(' ').replace(/\s*\n\s*/g, ' ').trim();
    items.push(pad + marker + text + (nested.length ? '\n' + nested.join('\n') : ''));
  }
  return items.join('\n');
}

function blocks(kids: (El | string)[], depth = 0): string[] {
  const out: string[] = [];
  let run: (El | string)[] = [];
  const flush = () => {
    if (!run.length) return;
    const text = inline(run).replace(/[ \t]*\n[ \t]*/g, '\n').trim();
    if (text) out.push(text);
    run = [];
  };
  for (const k of kids) {
    if (typeof k === 'string') { run.push(k); continue; }
    const t = k.tag;
    if (/^h[1-3]$/.test(t)) { flush(); const h = inline(k.kids).replace(/\s+/g, ' ').trim(); if (h) out.push('#'.repeat(Number(t[1])) + ' ' + h); }
    else if (t === 'ul' || t === 'ol') { flush(); const l = listMd(k, depth); if (l) out.push(l); }
    else if (t === 'blockquote') { flush(); const q = blocks(k.kids).join('\n\n'); if (q) out.push(q.split('\n').map(l => '> ' + l).join('\n').replace(/^> $/gm, '>')); }
    else if (t === 'pre') {
      flush();
      const codeEl = k.kids.find((c): c is El => typeof c !== 'string' && c.tag === 'code');
      const lang = /(?:^|\s)(?:language|lang)-([\w+#-]+)/.exec(codeEl?.attrs.class ?? '')?.[1] ?? '';
      const body = textOf(k).replace(/\r\n?/g, '\n').replace(/\n$/, '');
      const fence = '`'.repeat(Math.max(3, ...(body.match(/`+/g) ?? []).map(s => s.length + 1)));
      out.push(fence + lang + '\n' + body + '\n' + fence);
    }
    else if (t === 'table') { flush(); const tb = tableMd(k); if (tb) out.push(tb); }
    else if (t === 'hr') { flush(); out.push('---'); }
    else if (t === 'p' || t === 'div' || t === 'section' || t === 'article' || t === 'header' || t === 'footer' || t === 'main' || /^h[4-6]$/.test(t)) {
      flush();
      // A div or section may hold blocks or just inline text; recurse so both work.
      if (k.kids.some(c => typeof c !== 'string' && BLOCK.has(c.tag))) out.push(...blocks(k.kids, depth));
      else { const text = inline(k.kids).replace(/[ \t]*\n[ \t]*/g, '\n').trim(); if (text) out.push(text); }
    }
    else run.push(k);
  }
  flush();
  return out;
}

/** Convert clipboard HTML to Markdown using the allowlisted subset; returns '' when nothing usable is found. */
export function htmlToMarkdown(html: string): string {
  const body = html.replace(/<!--(?:Start|End)Fragment-->/g, '');
  return blocks(parse(body).kids).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}
