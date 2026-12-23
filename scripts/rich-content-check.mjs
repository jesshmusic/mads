// Draws the rich-content fixture in a real browser in both themes and checks each block kind. Set MADS_REGRESSION_CHROME to an installed Chrome/Edge.
// Usage: node scripts/rich-content-check.mjs [--shots <dir>]
import { chromium } from 'playwright-core';
import { build } from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
const web = path.resolve(import.meta.dirname, '../apps/web'), shotDir = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : '';
const res = await build({ bundle: true, write: false, jsx: 'automatic', format: 'iife', outdir: 'out', absWorkingDir: web, minify: true, logLevel: 'error', metafile: true, plugins: [{ name: 'public', setup: b => b.onResolve({ filter: /^\/[\w.-]+\.(svg|png|ico)$/ }, a => ({ path: a.path, external: true })) }],
  define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' }, publicPath: '/', nodePaths: [path.resolve(web, '../../node_modules')],
  stdin: { resolveDir: path.join(web, 'src'), loader: 'tsx', contents: `
    import './styles.css'; import './messages.css';
    import {createRoot} from 'react-dom/client'; import {RichContent} from './content/RichContent.tsx'; import {FULL} from './content/fixtures/richFixtures.mjs';
    window.FULL = FULL; let root;
    window.show = (body, project) => { root ??= createRoot(document.getElementById('app')); root.render(<article className="md"><RichContent body={body} projectId={project}/></article>); };` } });
const assets = new Map(res.outputFiles.filter(f => !/\.(js|css)$/.test(f.path)).map(f => ['/' + path.basename(f.path), f.contents]));   // fonts, served from the page's own origin like the real app
const js = res.outputFiles.find(f => f.path.endsWith('.js')).text, css = res.outputFiles.filter(f => f.path.endsWith('.css')).map(f => f.text).join('\n');
// The page is served under the broker's real Content-Security-Policy, so a renderer that needs more than the shipped policy allows fails here.
const CSP = /const CSP = "([^"]+)"/.exec(fs.readFileSync(path.resolve(web, '../broker/src/server.ts'), 'utf8'))?.[1];
if (!CSP) throw new Error('Could not read the CSP from apps/broker/src/server.ts');
const b = await chromium.launch({ headless: true, executablePath: process.env.MADS_REGRESSION_CHROME || undefined });
let failed = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) failed++; };
for (const theme of ['dark', 'light']) {
  const page = await b.newPage({ viewport: { width: 980, height: 900 } }); const errs = [];
  page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await page.route('https://fixture.test/**', r => { const u = new URL(r.request().url()).pathname;
    if (assets.has(u)) return r.fulfill({ body: Buffer.from(assets.get(u)), contentType: 'font/' + u.split('.').pop() });
    r.fulfill(u === '/app.js' ? { contentType: 'text/javascript; charset=utf-8', body: js } : u === '/app.css' ? { contentType: 'text/css; charset=utf-8', body: css }
      : { contentType: 'text/html; charset=utf-8', headers: { 'Content-Security-Policy': CSP }, body: '<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body><div id="app"></div><script src="/app.js"></script></body></html>' }); });
  await page.goto('https://fixture.test/'); await page.waitForFunction(() => typeof show === 'function');
  await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);   // after the bundle: view.ts applies the saved preference on load
  await page.evaluate(() => show(window.FULL, 'p1'));
  const sel = async (s, t = 20000) => page.waitForSelector(s, { timeout: t }).then(() => true, () => false);
  ok(await sel('.callout-warning'), theme + ': callouts');
  ok(await sel('.svg-host svg .node, .svg-host svg g.node'), theme + ': mermaid draws');
  ok(await page.locator('.cblock[aria-label="Graph"] svg').count() > 0 || await sel('.cblock[aria-label="Graph"] svg'), theme + ': graphviz draws');
  ok(await sel('.cblock[aria-label="Chart"] svg'), theme + ': vega-lite draws');
  ok(await sel('.cblock[aria-label="Music"] svg'), theme + ': abc draws');
  ok(await sel('.diff-table'), theme + ': diff');
  ok(await sel('.katex'), theme + ': math');
  ok(await sel('.palette-chip'), theme + ': palette');
  ok(await sel('.code-body .shiki, .code-body.code-plain'), theme + ': code block');
  ok(await sel('.cblock[aria-label="Data"]'), theme + ': data blocks');
  await page.locator('.cblock[aria-label="Diagram"]').last().scrollIntoViewIfNeeded(); await sel('.cblock-note:has-text("Could not draw this diagram")', 15000);
  ok(await page.locator('.cblock .cblock-note:has-text("Could not draw this diagram")').count() >= 1, theme + ': bad mermaid falls back to source with a local error');
  const text = await page.locator('#app').innerText();
  ok(/The price is \$20 and shipping is \$5\./.test(text) && /\$39\.99/.test(text) && /\$HOME/.test(text) && /\$env:PATH/.test(text) && /\$variable/.test(text), theme + ': dollar signs stay text');
  ok(await page.locator('code.fileref').count() === 1, theme + ': file reference recognized');
  ok(await page.locator('.swatch').count() === 1, theme + ': inline color swatch');
  ok(await page.locator('.mdtable').count() === 1, theme + ': table frame');
  ok(await page.locator('#app svg script, #app svg foreignObject, #app [onload], #app [onerror]').count() === 0, theme + ': no script or foreignObject in diagrams');
  ok(errs.length === 0, theme + ': no page errors' + (errs.length ? ' ' + errs.slice(0, 3).join(' | ') : ''));
  if (shotDir) { fs.mkdirSync(shotDir, { recursive: true }); await page.screenshot({ path: path.join(shotDir, `rich-${theme}.png`), fullPage: true }); }
  await page.close();
}
await b.close();
console.log(failed ? `FAILED ${failed}` : 'PASS'); process.exit(failed ? 1 : 0);
