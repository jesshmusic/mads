// Export helpers shared by every visual block: copy, save, SVG -> PNG. Blob output only (no retained base64), URLs always revoked.
export async function copyText(text: string) { await navigator.clipboard.writeText(text); }

export function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
export const downloadText = (name: string, text: string, type = 'text/plain') => downloadBlob(name, new Blob([text], { type: type + ';charset=utf-8' }));

/** Natural size of an SVG string (viewBox, else width/height); null when it has neither. */
export function svgSize(svg: string): { w: number; h: number } | null {
  const vb = /viewBox=["']\s*[-\d.]+[ ,]+[-\d.]+[ ,]+([\d.]+)[ ,]+([\d.]+)/i.exec(svg);
  if (vb) return { w: +vb[1], h: +vb[2] };
  const w = /\swidth=["']([\d.]+)(?:px)?["']/i.exec(svg), h = /\sheight=["']([\d.]+)(?:px)?["']/i.exec(svg);
  return w && h ? { w: +w[1], h: +h[1] } : null;
}
const MAX_PIXELS = 64_000_000;   // 8000 x 8000: browsers refuse far less than this on some GPUs

/** Rasterize (already sanitized) SVG text to a PNG at `scale` times its natural size, clamped so the canvas stays within browser limits. */
export async function svgToPng(svg: string, opts: { scale?: number; background?: string } = {}): Promise<Blob> {
  const size = svgSize(svg) ?? { w: 800, h: 600 };
  let scale = opts.scale ?? 2;
  while (size.w * scale * size.h * scale > MAX_PIXELS && scale > 0.25) scale /= 1.5;
  const sized = /\swidth=/.test(svg) ? svg : svg.replace(/<svg\b/, `<svg width="${size.w}" height="${size.h}"`);
  const url = URL.createObjectURL(new Blob([sized], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image(); img.decoding = 'async';
    await new Promise<void>((ok, bad) => { img.onload = () => ok(); img.onerror = () => bad(new Error('The diagram could not be converted to an image.')); img.src = url; });
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(size.w * scale)); canvas.height = Math.max(1, Math.round(size.h * scale));
    const g = canvas.getContext('2d'); if (!g) throw new Error('Canvas is not available.');
    if (opts.background) { g.fillStyle = opts.background; g.fillRect(0, 0, canvas.width, canvas.height); }
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/png'));
    canvas.width = canvas.height = 0;   // release the pixel buffer now
    if (!blob) throw new Error('The image could not be created.');
    return blob;
  } finally { URL.revokeObjectURL(url); }
}
export async function copyImage(blob: Blob) { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); }

/** Spreadsheet-safe cell: a leading = + - @ tab or CR could run as a formula when the exported file is opened. Only exports are changed, never the source. */
export const spreadsheetSafe = (cell: string) => /^[=+\-@\t\r]/.test(cell) && !/^[+-]?\d+([.,]\d+)?([eE][+-]?\d+)?$/.test(cell) ? "'" + cell : cell;
export function toCsv(rows: string[][]): string {
  const q = (c: string) => /[",\r\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c;
  return rows.map(r => r.map(c => q(spreadsheetSafe(c))).join(',')).join('\r\n');
}
export const toTsv = (rows: string[][]) => rows.map(r => r.map(c => c.replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');
