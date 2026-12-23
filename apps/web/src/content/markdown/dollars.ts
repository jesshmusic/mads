// Inline math uses $...$, but prose is full of dollars. A "$" stays literal text unless it belongs to a pair that really looks like math,
// so "$39.99", "$HOME", "$env:PATH", "$variable" and "The price is $20 and shipping is $5." survive. Code spans and fences are never touched.
const MATHY = /[\\^_{}=+*/<>]|^[A-Za-z]$|^\d*[A-Za-z]$/;
const PLAIN_NUMBER = /^[\d.,]+$/;
/** Escapes every single "$" that is not part of a likely math pair or a "$$" display delimiter. */
export function protectDollars(body: string): string {
  if (!body.includes('$')) return body;
  const out: string[] = []; let fence: string | undefined;
  for (const line of body.split('\n')) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) { if (!fence) fence = f[1]; else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = undefined; out.push(line); continue; }
    if (fence || !line.includes('$')) { out.push(line); continue; }
    if (/^\s*\$\$/.test(line) || line.includes('$$')) { out.push(line); continue; }   // display math: left to the parser
    // Split off inline code spans; handle the rest.
    out.push(line.split(/(`+[^`]*`+)/).map((part, i) => i % 2 ? part : protectInline(part)).join(''));
  }
  return out.join('\n');
}
function protectInline(s: string): string {
  if (!s.includes('$')) return s;
  const keep = new Set<number>();   // positions of "$" that stay math delimiters
  const re = /(?<!\\)\$(?![\s$])([^$\n]*?[^\s$\\])\$/g;
  for (let m; (m = re.exec(s));) {
    const inner = m[1];
    if (MATHY.test(inner) && !PLAIN_NUMBER.test(inner) && !/^[\w.-]+:[\w\\/.-]+$/.test(inner) && !/\s(?:and|or|is|to|for)\s/.test(inner)) { keep.add(m.index); keep.add(m.index + m[0].length - 1); }
    else re.lastIndex = m.index + 1;   // not math: let the closing "$" try to open a later pair
  }
  let out = '';
  for (let i = 0; i < s.length; i++) out += s[i] === '$' && s[i - 1] !== '\\' && !keep.has(i) ? '\\$' : s[i];
  return out;
}
