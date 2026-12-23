// Untrusted chart specifications: embedded data only, bounded size.
import { LIMITS } from '../contentSecurity.ts';

/** Throws a plain sentence when the spec could reach outside the message or is too big. */
export function checkChartSpec(spec: unknown): void {
  let rows = 0, nodes = 0;
  const walk = (v: unknown, depth: number, key?: string) => {
    if (++nodes > 50_000 || depth > 30) throw new Error('This chart specification is too complex to draw here.');
    if (Array.isArray(v)) { if (key === 'values') rows += v.length; v.forEach(x => walk(x, depth + 1)); return; }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      if (k === 'url' || k === 'loader' || k === 'href') throw new Error('Charts can only use data written in the block. "' + k + '" would load something from outside, so it is not allowed.');
      walk(x, depth + 1, k);
    } else if (typeof v === 'string' && /^\s*(https?:|file:|\/\/|[a-z]:\\)/i.test(v) && !['description', 'title', 'text', '$schema', 'name', 'content'].includes(key ?? '')) {
      throw new Error('Charts cannot reference external locations (' + v.slice(0, 40) + ').');
    }
    if (rows > LIMITS.dataRows) throw new Error(`Too many data rows (limit ${LIMITS.dataRows.toLocaleString()}).`);
  };
  if (!spec || typeof spec !== 'object') throw new Error('A chart specification must be a JSON object.');
  walk(spec, 0);
}
