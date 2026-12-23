// Annotation geometry, markers, export size math and settings tolerance.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from './src/content/annotation/annotationGeometry.ts';
import { exportSize, exportPixelRatio, annotatedName } from './src/content/annotation/annotationExport.ts';
import { parseSettings, DEFAULT_SETTINGS, rememberCustom } from './src/content/annotation/annotationTypes.ts';

const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);

test('view/image round trip at several zooms, offsets and DPR', () => {
  for (const dpr of [1, 1.25, 1.5, 2]) for (const zoom of [0.25, 0.5, 1, 2.5, 8]) for (const [ox, oy] of [[0, 0], [37.5, -120], [-400, 90]]) {
    const v = { zoom, offsetX: ox, offsetY: oy };
    const px = 333.3 / dpr, py = 71.7 / dpr;   // CSS pixels: DPR never enters image math
    const i = G.viewToImage(v, px, py), b = G.imageToView(v, i.x, i.y);
    near(b.x, px, 1e-9); near(b.y, py, 1e-9);
    near(i.x, (px - ox) / zoom);
  }
});
test('fit, actual size and zoom at pointer keep the point under the cursor', () => {
  const f = G.fitView(3840, 2160, 960, 540, 0);
  near(f.zoom, 0.25); near(f.offsetX, 0);
  const small = G.fitView(100, 100, 800, 600); assert.equal(small.zoom, 1);   // no upscaling by default
  const a = G.actualSizeView(200, 100, 400, 300); assert.deepEqual(a, { zoom: 1, offsetX: 100, offsetY: 100 });
  const v = { zoom: 0.5, offsetX: 10, offsetY: 20 }, before = G.viewToImage(v, 300, 200);
  const z = G.zoomAt(v, 300, 200, 2), after = G.viewToImage(z, 300, 200);
  near(after.x, before.x); near(after.y, before.y);
  assert.equal(G.clampZoom(1000), G.MAX_ZOOM);
});
test('shift constraints', () => {
  const l = G.constrainLine(0, 0, 100, 10); near(l.y, 0, 1e-9); near(l.x, Math.hypot(100, 10));
  const d = G.constrainLine(0, 0, 50, 60); near(d.x, d.y, 1e-9);
  assert.deepEqual(G.constrainSquare(10, 10, 60, 30), { x: 60, y: 60 });
  assert.deepEqual(G.constrainSquare(10, 10, -20, 15), { x: -20, y: 40 });
  assert.deepEqual(G.boxFrom(50, 50, 10, 20), { x: 10, y: 20, width: 40, height: 30 });
});
test('marker numbering is max+1 and survives deletions', () => {
  const m = (n) => ({ id: 'm' + n, type: 'marker', markerNumber: n, x: 0, y: 0, width: 28, height: 28, color: '#f00', strokeWidth: 2, opacity: 1 });
  assert.equal(G.nextMarkerNumber([]), 1);
  assert.equal(G.nextMarkerNumber([m(1), m(2), { ...m(9), type: 'pen' }]), 3);
  assert.equal(G.nextMarkerNumber([m(1), m(3)]), 4);   // deleting 2 does not reuse a lower number
  assert.deepEqual(G.renumberMarkers([m(1), m(3), m(7)]).map(a => a.markerNumber), [1, 2, 3]);
});
test('arrow head and freehand helpers', () => {
  const h = G.arrowHead(0, 0, 100, 0, 4);
  assert.deepEqual(h.tip, { x: 100, y: 0 }); near(h.left.y, -h.right.y); assert.ok(h.left.x < 100);
  const tiny = G.arrowHead(0, 0, 5, 0, 8); assert.ok(100 - 0 > 0 && 5 - tiny.left.x <= 5 * 0.6 + 1e-9);
  const pts = [0, 0, 0.1, 0, 0.2, 0, 5, 0, 5.05, 0, 10, 0];
  assert.deepEqual(G.simplifyPoints(pts, 1), [0, 0, 5, 0, 10, 0]);
  const s = G.smoothPoints([0, 0, 10, 10, 20, 0]); assert.deepEqual([s[0], s[1], s[s.length - 2], s[s.length - 1]], [0, 0, 20, 0]); assert.ok(s.length > 6);
});
test('annotation box, move and resize', () => {
  const rect = { id: 'r', type: 'rectangle', x: 10, y: 20, width: 100, height: 50, color: '#f00', strokeWidth: 4, opacity: 1 };
  const moved = G.translateAnnotation(rect, 5, -5); assert.equal(moved.x, 15); assert.equal(moved.y, 15);
  const fitted = G.fitAnnotationToBox(rect, G.annotationBox(rect), { x: 0, y: 0, width: 200, height: 100 }); assert.equal(fitted.width, 200);
  const line = { id: 'l', type: 'line', x: 0, y: 0, width: 0, height: 0, points: [0, 0, 100, 0], color: '#f00', strokeWidth: 2, opacity: 1 };
  const lb = G.annotationBox(line), l2 = G.fitAnnotationToBox(line, lb, { x: lb.x, y: lb.y, width: lb.width * 2, height: lb.height });
  near(l2.points[2] - l2.points[0], 200 * (104 / 104) - 0, 5);   // doubling the box roughly doubles the span
  assert.ok(G.hitsAnnotation(line, 50, 1, 2)); assert.equal(G.hitsAnnotation(line, 50, 30, 2), false);
  assert.ok(G.hitsAnnotation(rect, 10, 40, 2)); assert.equal(G.hitsAnnotation(rect, 60, 45, 2), false);   // outline only
});
test('export size: a 3840x2160 image shown at 960x540 exports at full size', () => {
  const s = exportSize(3840, 2160);
  assert.deepEqual([s.width, s.height, s.clamped], [3840, 2160, false]);
  assert.equal(exportPixelRatio(3840, 960), 4);
  assert.equal(exportPixelRatio(10, 0), 1);
});
test('oversized exports are clamped, not crashed', () => {
  const side = exportSize(40000, 1000); assert.equal(side.clamped, true); assert.ok(side.width <= 16384 && side.height >= 1);
  const area = exportSize(16384, 16384); assert.equal(area.clamped, true); assert.ok(area.width * area.height <= 268_000_000);
  assert.equal(exportSize(0, 0).width, 1);
});
test('names and tolerant settings', () => {
  assert.equal(annotatedName('Screenshot.png'), 'Screenshot-annotated.png');
  assert.equal(annotatedName('a/b:c.jpeg'), 'a_b_c-annotated.png');
  assert.equal(annotatedName(''), 'image-annotated.png');
  assert.deepEqual(parseSettings('{not json'), DEFAULT_SETTINGS);
  assert.deepEqual(parseSettings(null), DEFAULT_SETTINGS);
  const s = parseSettings(JSON.stringify({ color: 'red', strokeWidth: 9999, opacity: 'x', custom: ['#123456', 7, 'bad'], fill: true }));
  assert.equal(s.color, DEFAULT_SETTINGS.color); assert.equal(s.strokeWidth, 64); assert.equal(s.opacity, 1); assert.deepEqual(s.custom, ['#123456']); assert.equal(s.fill, true);
  assert.deepEqual(rememberCustom(DEFAULT_SETTINGS, '#ABCDEF').custom, ['#abcdef']);
  assert.deepEqual(rememberCustom(DEFAULT_SETTINGS, '#ffffff').custom, []);
});
