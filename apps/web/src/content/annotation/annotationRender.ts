// One 2D-canvas renderer shared by the editor (inside Konva Shapes) and the export, so the saved
// PNG is exactly what the owner saw. Draws in image coordinates.
import type { Annotation } from './annotationTypes.ts';
import { arrowHead, smoothPoints } from './annotationGeometry.ts';

export const FONT = (size: number) => `600 ${size}px "Nunito Sans", sans-serif`;
let measureCtx: CanvasRenderingContext2D | null = null;
/** Size of a text label's box, padding included. Falls back to a rough estimate without a DOM. */
export function measureText(text: string, fontSize: number): { width: number; height: number } {
  const lines = (text || ' ').split('\n'), pad = fontSize * 0.3, lh = fontSize * 1.25;
  let w = 0;
  try {
    measureCtx ??= document.createElement('canvas').getContext('2d');
    if (measureCtx) { measureCtx.font = FONT(fontSize); for (const l of lines) w = Math.max(w, measureCtx.measureText(l).width); }
  } catch { /* no DOM */ }
  if (!w) w = Math.max(...lines.map(l => l.length)) * fontSize * 0.55;
  return { width: Math.ceil(w + pad * 2), height: Math.ceil(lines.length * lh + pad * 2) };
}
/** Black or white, whichever reads better on the given hex color. */
export function contrastColor(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex); if (!m) return '#000000';
  const n = parseInt(m[1], 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? '#000000' : '#ffffff';
}

export function drawAnnotation(ctx: CanvasRenderingContext2D, a: Annotation): void {
  ctx.save();
  ctx.globalAlpha = a.opacity; ctx.strokeStyle = a.color; ctx.fillStyle = a.color; ctx.lineWidth = a.strokeWidth;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const p = a.points ?? [];
  switch (a.type) {
    case 'pen': case 'highlighter': {
      if (a.type === 'highlighter') ctx.lineCap = 'butt';
      if (p.length < 4) { ctx.beginPath(); ctx.arc(p[0] ?? a.x, p[1] ?? a.y, a.strokeWidth / 2, 0, Math.PI * 2); ctx.fill(); break; }
      const s = smoothPoints(p, 1);
      ctx.beginPath(); ctx.moveTo(s[0], s[1]);
      for (let i = 2; i + 1 < s.length; i += 2) ctx.lineTo(s[i], s[i + 1]);   // one path: no darker self-overlap when translucent
      ctx.stroke(); break;
    }
    case 'line': case 'arrow': {
      if (p.length < 4) break;
      const [x0, y0, x1, y1] = p;
      if (a.type === 'arrow') {
        const h = arrowHead(x0, y0, x1, y1, a.strokeWidth);
        const bx = (h.left.x + h.right.x) / 2, by = (h.left.y + h.right.y) / 2;   // stop the shaft at the head base so it does not poke past the tip
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(bx, by); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(h.tip.x, h.tip.y); ctx.lineTo(h.left.x, h.left.y); ctx.lineTo(h.right.x, h.right.y); ctx.closePath(); ctx.fill(); ctx.stroke();
      } else { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); }
      break;
    }
    case 'rectangle': case 'ellipse': {
      const path = () => { ctx.beginPath(); if (a.type === 'rectangle') ctx.rect(a.x, a.y, a.width, a.height); else ctx.ellipse(a.x + a.width / 2, a.y + a.height / 2, Math.abs(a.width / 2), Math.abs(a.height / 2), 0, 0, Math.PI * 2); };
      if (a.fill) { ctx.globalAlpha = a.opacity * 0.3; ctx.fillStyle = a.fill; path(); ctx.fill(); ctx.globalAlpha = a.opacity; }
      path(); ctx.stroke(); break;
    }
    case 'text': {
      const fs = a.fontSize ?? 28, pad = fs * 0.3, lh = fs * 1.25;
      if (a.textBackground) { ctx.globalAlpha = a.opacity * 0.9; ctx.fillStyle = a.textBackground; ctx.fillRect(a.x, a.y, a.width, a.height); ctx.globalAlpha = a.opacity; }
      ctx.fillStyle = a.color; ctx.font = FONT(fs); ctx.textBaseline = 'top';
      (a.text ?? '').split('\n').forEach((l, i) => ctx.fillText(l, a.x + pad, a.y + pad + i * lh + (lh - fs) / 2));
      break;
    }
    case 'marker': {
      const r = a.width / 2, ink = contrastColor(a.color);
      ctx.beginPath(); ctx.arc(a.x, a.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = Math.max(2, r * 0.12); ctx.strokeStyle = ink; ctx.stroke();   // ring in the opposite tone keeps it legible on light and dark pixels
      ctx.fillStyle = ink; ctx.font = FONT(a.fontSize ?? r * 1.1); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(a.markerNumber ?? ''), a.x, a.y + r * 0.04);
      break;
    }
  }
  ctx.restore();
}
export const drawAll = (ctx: CanvasRenderingContext2D, list: readonly Annotation[]) => { for (const a of list) drawAnnotation(ctx, a); };
