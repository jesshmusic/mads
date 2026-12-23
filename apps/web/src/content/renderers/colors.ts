// Color parsing for swatches and palettes. Only genuine CSS colors (#hex, rgb(), hsl()) count; commit IDs and record IDs do not.
export type RGBA = { r: number; g: number; b: number; a: number };
export const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
export function parseColor(s: string): RGBA | undefined {
  const t = s.trim();
  if (HEX.test(t)) {
    let h = t.slice(1); if (h.length <= 4) h = [...h].map(c => c + c).join('');
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/i.exec(t);
  if (rgb) { const [r, g, b] = [+rgb[1], +rgb[2], +rgb[3]]; if (r > 255 || g > 255 || b > 255) return; const a = rgb[4] ? (rgb[4].endsWith('%') ? parseFloat(rgb[4]) / 100 : +rgb[4]) : 1; return { r, g, b, a }; }
  const hsl = /^hsla?\(\s*(-?[\d.]+)(?:deg)?\s*[, ]\s*([\d.]+)%\s*[, ]\s*([\d.]+)%\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/i.exec(t);
  if (hsl) {
    const h = (((+hsl[1] % 360) + 360) % 360) / 360, s = Math.min(1, +hsl[2] / 100), l = Math.min(1, +hsl[3] / 100);
    const f = (n: number) => { const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
    return { r: Math.round(f(0) * 255), g: Math.round(f(8) * 255), b: Math.round(f(4) * 255), a: hsl[4] ? (hsl[4].endsWith('%') ? parseFloat(hsl[4]) / 100 : +hsl[4]) : 1 };
  }
}
const hx = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
export const toHex = (c: RGBA) => '#' + hx(c.r) + hx(c.g) + hx(c.b) + (c.a < 1 ? hx(Math.round(c.a * 255)) : '');
export const toRgb = (c: RGBA) => c.a < 1 ? `rgba(${c.r}, ${c.g}, ${c.b}, ${+c.a.toFixed(3)})` : `rgb(${c.r}, ${c.g}, ${c.b})`;
export function toHsl(c: RGBA) {
  const r = c.r / 255, g = c.g / 255, b = c.b / 255, max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const h = d === 0 ? 0 : max === r ? ((g - b) / d + (g < b ? 6 : 0)) * 60 : max === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60;
  return c.a < 1 ? `hsla(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%, ${+c.a.toFixed(3)})` : `hsl(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
}
const lin = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
export const luminance = (c: RGBA) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
export function contrast(a: RGBA, b: RGBA) { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }
