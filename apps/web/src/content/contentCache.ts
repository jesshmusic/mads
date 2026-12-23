// Bounded caches for derived, safe data (SVG text, highlighted HTML). Keyed by source fingerprint + renderer + theme + options; evicts the
// least recently used entries past a byte budget. Never holds DOM nodes, editors or canvases.
export class ByteLru<V> {
  private map = new Map<string, { v: V; bytes: number }>(); private total = 0;
  private maxBytes: number; private size: (v: V) => number;
  constructor(maxBytes: number, size: (v: V) => number) { this.maxBytes = maxBytes; this.size = size; }
  get(key: string): V | undefined { const e = this.map.get(key); if (!e) return undefined; this.map.delete(key); this.map.set(key, e); return e.v; }
  set(key: string, v: V) {
    const bytes = this.size(v); if (bytes > this.maxBytes) return;
    const old = this.map.get(key); if (old) this.total -= old.bytes;
    this.map.delete(key); this.map.set(key, { v, bytes }); this.total += bytes;
    for (const [k, e] of this.map) { if (this.total <= this.maxBytes) break; this.map.delete(k); this.total -= e.bytes; }
  }
  clear() { this.map.clear(); this.total = 0; }
  get bytes() { return this.total; }
  get count() { return this.map.size; }
}
const str = (s: string) => s.length * 2;
export const svgCache = new ByteLru<string>(12 << 20, str);
export const htmlCache = new ByteLru<string>(6 << 20, str);
