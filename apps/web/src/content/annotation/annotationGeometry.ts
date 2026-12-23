// Pure geometry for the annotation editor. View space = CSS pixels inside the stage; image space = source pixels.
import type { Annotation } from './annotationTypes.ts';

export interface View { zoom: number; offsetX: number; offsetY: number; }
export interface Pt { x: number; y: number; }
export const MIN_ZOOM = 0.05, MAX_ZOOM = 16;
export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

export const viewToImage = (v: View, px: number, py: number): Pt => ({ x: (px - v.offsetX) / v.zoom, y: (py - v.offsetY) / v.zoom });
export const imageToView = (v: View, ix: number, iy: number): Pt => ({ x: ix * v.zoom + v.offsetX, y: iy * v.zoom + v.offsetY });

/** Largest zoom (<= 1 unless allowUpscale) that shows the whole image, centered, with a small margin. */
export function fitView(imgW: number, imgH: number, viewW: number, viewH: number, margin = 16, allowUpscale = false): View {
  const aw = Math.max(1, viewW - margin * 2), ah = Math.max(1, viewH - margin * 2);
  let zoom = Math.min(aw / imgW, ah / imgH);
  if (!allowUpscale) zoom = Math.min(1, zoom);
  zoom = clampZoom(zoom);
  return { zoom, offsetX: (viewW - imgW * zoom) / 2, offsetY: (viewH - imgH * zoom) / 2 };
}
/** 100% zoom, image centered. */
export const actualSizeView = (imgW: number, imgH: number, viewW: number, viewH: number): View => ({ zoom: 1, offsetX: (viewW - imgW) / 2, offsetY: (viewH - imgH) / 2 });

/** Zoom so the image point under the pointer stays under the pointer. */
export function zoomAt(v: View, px: number, py: number, nextZoom: number): View {
  const z = clampZoom(nextZoom);
  const ix = (px - v.offsetX) / v.zoom, iy = (py - v.offsetY) / v.zoom;
  return { zoom: z, offsetX: px - ix * z, offsetY: py - iy * z };
}
/** Wheel delta -> zoom factor (smooth for trackpads, steady for wheels). */
export const wheelFactor = (deltaY: number) => Math.exp(-Math.max(-200, Math.min(200, deltaY)) * 0.0015);

/** Shift on a line/arrow snaps to the nearest 45 degrees. */
export function constrainLine(x0: number, y0: number, x1: number, y1: number): Pt {
  const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
  if (len === 0) return { x: x1, y: y1 };
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: x0 + Math.cos(a) * len, y: y0 + Math.sin(a) * len };
}
/** Shift on a rectangle/ellipse drag makes a square/circle, keeping the drag's quadrant. */
export function constrainSquare(x0: number, y0: number, x1: number, y1: number): Pt {
  const dx = x1 - x0, dy = y1 - y0, s = Math.max(Math.abs(dx), Math.abs(dy));
  return { x: x0 + (dx < 0 ? -s : s), y: y0 + (dy < 0 ? -s : s) };
}
/** Normalized box (positive width/height) between two corners. */
export function boxFrom(x0: number, y0: number, x1: number, y1: number) {
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
}

/** Next marker number = highest existing + 1, so deleting a middle marker never duplicates a number. */
export function nextMarkerNumber(list: readonly Annotation[]): number {
  let m = 0;
  for (const a of list) if (a.type === 'marker' && (a.markerNumber ?? 0) > m) m = a.markerNumber ?? 0;
  return m + 1;
}
/** Renumber markers 1..n in their current order of number (explicit tidy action; never automatic). */
export function renumberMarkers(list: readonly Annotation[]): Annotation[] {
  const order = list.filter(a => a.type === 'marker').sort((a, b) => (a.markerNumber ?? 0) - (b.markerNumber ?? 0)).map(a => a.id);
  return list.map(a => (a.type === 'marker' ? { ...a, markerNumber: order.indexOf(a.id) + 1 } : a));
}

/** Arrow head as two wing points plus the tip; size scales with stroke width. */
export function arrowHead(x0: number, y0: number, x1: number, y1: number, strokeWidth: number) {
  const a = Math.atan2(y1 - y0, x1 - x0), len = Math.max(10, strokeWidth * 4), spread = Math.PI / 7;
  const shaft = Math.hypot(x1 - x0, y1 - y0);
  const size = Math.min(len, shaft * 0.6);   // a tiny arrow must not be all head
  return {
    tip: { x: x1, y: y1 },
    left: { x: x1 - size * Math.cos(a - spread), y: y1 - size * Math.sin(a - spread) },
    right: { x: x1 - size * Math.cos(a + spread), y: y1 - size * Math.sin(a + spread) },
  };
}

/** Drops points closer than `minDist` to the previous kept point; always keeps first and last. */
export function simplifyPoints(pts: readonly number[], minDist: number): number[] {
  if (pts.length <= 4) return pts.slice();
  const out = [pts[0], pts[1]];
  for (let i = 2; i < pts.length - 2; i += 2) {
    if (Math.hypot(pts[i] - out[out.length - 2], pts[i + 1] - out[out.length - 1]) >= minDist) out.push(pts[i], pts[i + 1]);
  }
  out.push(pts[pts.length - 2], pts[pts.length - 1]);
  return out;
}
/** One Chaikin corner-cutting pass; gives smooth freehand without a heavy spline dependency. */
export function smoothPoints(pts: readonly number[], passes = 1): number[] {
  let p = pts.slice();
  for (let k = 0; k < passes && p.length >= 6; k++) {
    const o = [p[0], p[1]];
    for (let i = 0; i + 3 < p.length; i += 2) {
      o.push(0.75 * p[i] + 0.25 * p[i + 2], 0.75 * p[i + 1] + 0.25 * p[i + 3], 0.25 * p[i] + 0.75 * p[i + 2], 0.25 * p[i + 1] + 0.75 * p[i + 3]);
    }
    o.push(p[p.length - 2], p[p.length - 1]);
    p = o;
  }
  return p;
}

/** Hit test in image space, used by the eraser. Tolerance is in image pixels. */
export function hitsAnnotation(a: Annotation, x: number, y: number, tol: number): boolean {
  const t = tol + a.strokeWidth / 2;
  switch (a.type) {
    case 'pen': case 'highlighter': case 'arrow': case 'line': {
      const p = a.points ?? [];
      if (p.length < 4) return p.length >= 2 && Math.hypot(x - p[0], y - p[1]) <= t;
      for (let i = 0; i + 3 < p.length; i += 2) if (distToSegment(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= t) return true;
      return false;
    }
    case 'marker': return Math.hypot(x - a.x, y - a.y) <= a.width / 2 + tol;
    case 'ellipse': {
      const rx = a.width / 2 + t, ry = a.height / 2 + t;
      if (rx <= 0 || ry <= 0) return false;
      const nx = (x - (a.x + a.width / 2)) / rx, ny = (y - (a.y + a.height / 2)) / ry;
      const inside = nx * nx + ny * ny <= 1;
      if (a.fill) return inside;
      const rx2 = Math.max(0, a.width / 2 - t), ry2 = Math.max(0, a.height / 2 - t);
      if (rx2 <= 0 || ry2 <= 0) return inside;
      const ix = (x - (a.x + a.width / 2)) / rx2, iy = (y - (a.y + a.height / 2)) / ry2;
      return inside && ix * ix + iy * iy >= 1;
    }
    default: { // rectangle, text
      const inBox = x >= a.x - t && x <= a.x + a.width + t && y >= a.y - t && y <= a.y + a.height + t;
      if (!inBox) return false;
      if (a.type === 'text' || a.fill) return true;
      return x <= a.x + t || x >= a.x + a.width - t || y <= a.y + t || y >= a.y + a.height - t;
    }
  }
}
export function distToSegment(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / l2));
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

export interface Box { x: number; y: number; width: number; height: number; }
/** Bounding box in image space, including stroke/arrow-head padding. */
export function annotationBox(a: Annotation): Box {
  if (a.type === 'marker') return { x: a.x - a.width / 2, y: a.y - a.width / 2, width: a.width, height: a.width };
  if (a.points && a.points.length >= 2 && a.type !== 'rectangle' && a.type !== 'ellipse' && a.type !== 'text') {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i + 1 < a.points.length; i += 2) { x0 = Math.min(x0, a.points[i]); x1 = Math.max(x1, a.points[i]); y0 = Math.min(y0, a.points[i + 1]); y1 = Math.max(y1, a.points[i + 1]); }
    const pad = a.strokeWidth * (a.type === 'arrow' ? 2.5 : 1) + 2;
    return { x: x0 - pad, y: y0 - pad, width: x1 - x0 + pad * 2, height: y1 - y0 + pad * 2 };
  }
  return { x: a.x, y: a.y, width: Math.max(1, a.width), height: Math.max(1, a.height) };
}
export function translateAnnotation(a: Annotation, dx: number, dy: number): Annotation {
  if (!dx && !dy) return a;
  return { ...a, x: a.x + dx, y: a.y + dy, points: a.points && a.points.map((v, i) => v + (i % 2 ? dy : dx)) };
}
/** Maps an annotation from its old box into a resized box (Transformer result). Text scales its font. */
export function fitAnnotationToBox(a: Annotation, from: Box, to: Box): Annotation {
  const sx = to.width / Math.max(1e-6, from.width), sy = to.height / Math.max(1e-6, from.height);
  if (a.type === 'marker') { const w = Math.max(12, Math.min(to.width, to.height)); return { ...a, x: to.x + to.width / 2, y: to.y + to.height / 2, width: w, height: w, fontSize: (a.fontSize ?? 20) * (w / a.width) }; }
  if (a.type === 'text') { const f = Math.max(0.1, sy); return { ...a, x: to.x, y: to.y, width: a.width * f, height: a.height * f, fontSize: Math.max(6, (a.fontSize ?? 28) * f) }; }
  if (a.points) return { ...a, points: a.points.map((v, i) => (i % 2 ? to.y + (v - from.y) * sy : to.x + (v - from.x) * sx)) };
  return { ...a, x: to.x, y: to.y, width: to.width, height: to.height };
}
