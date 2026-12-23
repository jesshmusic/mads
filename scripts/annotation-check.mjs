// Annotation editor end-to-end check (spec section 18): real mouse events draw marks on a generated image, undo/redo works, the export is
// full-resolution with exact mark pixels and an untouched source, and unmount leaves no Konva stages. Mock-only: no network, no agents.
// Set MADS_REGRESSION_CHROME to an installed Chrome/Edge (e.g. C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe).
import { chromium } from 'playwright-core';
import { build } from 'esbuild';
import fs from 'node:fs';
const web = new URL('../apps/web/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const { outputFiles } = await build({ bundle: true, write: false, jsx: 'automatic', outfile: 'x.js', loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' }, absWorkingDir: web,
  stdin: { resolveDir: web + 'src/', loader: 'tsx', contents: `
  import {createRoot} from 'react-dom/client'; import Konva from 'konva'; import {AnnotationEditor} from './content/annotation/AnnotationEditor.tsx';
  window.Konva = Konva;
  window.mount = (source, initial) => { window.__att = []; window.__closed = []; window.__root = createRoot(document.getElementById('app'));
    window.__root.render(<AnnotationEditor source={source} initial={initial} onAttach={(b, n, a) => window.__att.push({ b, n, a })} onClose={m => window.__closed.push(m)} />); };
  window.unmount = () => window.__root.unmount();` } });
const css = fs.readFileSync(web + 'src/content/annotation/annotation.css', 'utf8');
const exe = process.env.MADS_REGRESSION_CHROME || undefined;
const b = await chromium.launch({ headless: true, executablePath: exe });
const page = await b.newPage({ viewport: { width: 1280, height: 800 } });
const errs = []; page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
let fails = 0; const check = (ok, what) => { if (!ok) { fails++; console.log('FAIL', what); } else console.log('ok  ', what); };
await page.setContent('<style>html,body{margin:0}:root{--bg:#171b22;--panel:#1f2530;--card:#262d39;--border:#3a4352;--text:#e6e9ee;--muted:#a3abb8;--primary:#2f6b5a;--danger:#e07a7a}#app{width:1280px;height:780px}' + css + '</style><div id="app"></div>');
await page.addScriptTag({ content: outputFiles[0].text });
const W = 1600, H = 900;
const url = await page.evaluate(([W, H]) => { const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#203060'); g.addColorStop(1, '#c0d0a0'); x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.fillStyle = '#ffffff'; for (let i = 0; i < 20; i++) x.fillRect(i * 80, 0, 4, H); return c.toDataURL('image/png'); }, [W, H]);
await page.evaluate(([u]) => window.mount({ url: u, name: 'Screenshot.png' }), [url]);
await page.waitForSelector('.ann-stage canvas', { timeout: 15000 });
const pt = (ix, iy) => page.evaluate(([ix, iy]) => { const st = window.Konva.stages[0], im = st.findOne('Image'), p = im.getAbsoluteTransform().point({ x: ix, y: iy }), r = st.container().getBoundingClientRect(); return { x: r.left + p.x, y: r.top + p.y }; }, [ix, iy]);
const drag = async (pts) => { const s = await pt(...pts[0]); await page.mouse.move(s.x, s.y); await page.mouse.down(); for (const q of pts.slice(1)) { const p = await pt(...q); await page.mouse.move(p.x, p.y, { steps: 4 }); } await page.mouse.up(); };
const click = async (ix, iy) => { const p = await pt(ix, iy); await page.mouse.click(p.x, p.y); };
const tool = async (key) => { await page.locator('.ann-root').focus(); await page.keyboard.press(key); };

await tool('p'); await drag([[200, 200], [300, 220], [400, 250], [500, 275], [600, 300]]);
await tool('a'); await drag([[800, 200], [1200, 200]]);
await tool('r'); await drag([[200, 500], [500, 700]]);
await tool('n'); await click(1000, 600);
await tool('n'); await click(1200, 600);
const attach = async () => { const n = await page.evaluate(() => window.__att.length); await page.click('[aria-label="Attach annotated image"]'); await page.waitForFunction(n => window.__att.length > n, n, { timeout: 15000 }); return page.evaluate(() => window.__att.at(-1).a.map(x => x.type)); };
let types = await attach();
check(types.join() === 'pen,arrow,rectangle,marker,marker', 'five marks drawn: ' + types.join());
check(await page.evaluate(() => window.__att.at(-1).a.filter(x => x.type === 'marker').map(x => x.markerNumber).join()) === '1,2', 'markers numbered 1,2');
await page.keyboard.press('Control+z'); types = await attach(); check(types.length === 4, 'undo removes the last marker (' + types.length + ')');
await page.keyboard.press('Control+Shift+z'); types = await attach(); check(types.length === 5, 'redo restores it (' + types.length + ')');

// Typing in a text label must not trigger tool shortcuts.
await tool('t'); await click(900, 800);
await page.waitForSelector('textarea.ann-edit'); await page.keyboard.type('pen note');
check(await page.getAttribute('[aria-label="Text"]', 'aria-pressed') === 'true' && await page.getAttribute('[aria-label="Pen"]', 'aria-pressed') === 'false', 'typing in a label does not switch tools');
await page.keyboard.press('Escape'); check(await page.locator('textarea.ann-edit').count() === 0, 'Escape cancels label editing');

// Export and pixel checks.
const r = await page.evaluate(async ([url]) => {
  const blob = window.__att.at(-1).b, bmp = await createImageBitmap(blob), c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const x = c.getContext('2d'); x.drawImage(bmp, 0, 0);
  const src = new Image(); src.src = url; await src.decode(); const s = document.createElement('canvas'); s.width = src.naturalWidth; s.height = src.naturalHeight; const sx = s.getContext('2d'); sx.drawImage(src, 0, 0);
  const px = (cx, X, Y) => Array.from(cx.getImageData(X, Y, 1, 1).data);
  const st = window.Konva.stages[0].findOne('Image').image();
  const sc = document.createElement('canvas'); sc.width = st.naturalWidth; sc.height = st.naturalHeight; const scx = sc.getContext('2d'); scx.drawImage(st, 0, 0);
  return { w: bmp.width, h: bmp.height, name: window.__att.at(-1).n, rectEdge: px(x, 200, 600), pen: px(x, 400, 250), arrow: px(x, 900, 200), marker: px(x, 986, 600), clean: px(x, 100, 450), cleanSrc: px(sx, 100, 450), shown: px(scx, 100, 450), srcSame: px(scx, 100, 450).join() === px(sx, 100, 450).join() };
}, [url]);
const red = [229, 49, 43, 255], near = (a, e) => a.every((v, i) => Math.abs(v - e[i]) <= 3);
check(r.w === W && r.h === H, `export is ${r.w}x${r.h} (source ${W}x${H})`);
check(r.name === 'Screenshot-annotated.png', 'export name ' + r.name);
check(near(r.rectEdge, red), 'rectangle edge pixel is the annotation color ' + r.rectEdge);
check(near(r.pen, red), 'pen stroke pixel is the annotation color ' + r.pen);
check(near(r.arrow, red), 'arrow pixel is the annotation color ' + r.arrow);
check(near(r.marker, red), 'marker fill pixel is the annotation color ' + r.marker);
check(r.clean.join() === r.cleanSrc.join(), 'untouched pixel equals the source pixel ' + r.clean);
check(r.srcSame, 'the editor\'s source image is unchanged after editing');
await page.evaluate(() => window.unmount());
check(await page.evaluate(() => window.Konva.stages.length) === 0, 'no Konva stages after unmount');
check(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs[0] : ''));
await b.close();
console.log(fails ? `FAIL: ${fails} check(s) failed` : 'PASS: annotation editor draws, undoes, exports at full resolution and cleans up');
process.exit(fails ? 1 : 0);
