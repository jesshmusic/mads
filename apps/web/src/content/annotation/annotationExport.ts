// Flatten source + marks into a PNG at ORIGINAL resolution. The editor's display zoom never
// touches this: the canvas is sized from the source's natural pixels.
import type { Annotation } from './annotationTypes.ts';
import { drawAll } from './annotationRender.ts';

/** Browser canvas limits (Chrome/Edge: 16384 per side, ~268M pixels). Stay a little under. */
export const MAX_SIDE = 16384, MAX_AREA = 268_000_000;

export interface ExportSize { width: number; height: number; scale: number; clamped: boolean; }
export function exportSize(w: number, h: number, maxSide = MAX_SIDE, maxArea = MAX_AREA): ExportSize {
  const nw = Math.max(1, Math.round(w)), nh = Math.max(1, Math.round(h));
  const scale = Math.min(1, maxSide / nw, maxSide / nh, Math.sqrt(maxArea / (nw * nh)));
  if (scale >= 1) return { width: nw, height: nh, scale: 1, clamped: false };
  return { width: Math.max(1, Math.floor(nw * scale)), height: Math.max(1, Math.floor(nh * scale)), scale, clamped: true };
}
/** pixelRatio that turns a node shown at displayWidth into naturalWidth pixels (3840 shown at 960 -> 4). */
export const exportPixelRatio = (naturalWidth: number, displayWidth: number) => (displayWidth > 0 ? naturalWidth / displayWidth : 1);

export interface ExportResult { blob: Blob; width: number; height: number; clamped: boolean; warning?: string; }
export class ExportError extends Error {}

export async function exportAnnotated(img: HTMLImageElement, annotations: readonly Annotation[]): Promise<ExportResult> {
  const nw = img.naturalWidth, nh = img.naturalHeight;
  if (!nw || !nh) throw new ExportError('The image has no pixels to export.');
  const size = exportSize(nw, nh);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = size.width; canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new ExportError('This browser could not create a canvas large enough for this image.');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, size.width, size.height);   // canvas starts transparent, so source alpha survives
    ctx.scale(size.scale, size.scale);
    drawAll(ctx, annotations);
    const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/png'));
    if (!blob) throw new ExportError('The browser could not encode the image. It may be too large; try a smaller one.');
    return { blob, width: size.width, height: size.height, clamped: size.clamped,
      warning: size.clamped ? `The image is larger than this browser can export (${nw}x${nh}); the copy was scaled to ${size.width}x${size.height}.` : undefined };
  } finally { canvas.width = 0; canvas.height = 0; }   // release the backing store now rather than at GC
}

export async function copyImageToClipboard(blob: Blob): Promise<void> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) throw new ExportError('Copying images is not available here. Use Save a copy instead.');
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}
export const annotatedName = (name: string) => `${(name || 'image').replace(/\.[^./\\]+$/, '').replace(/[\\/:*?"<>|]+/g, '_') || 'image'}-annotated.png`;

export function saveBlobAs(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name; a.style.display = 'none';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);   // after the download has started
}
