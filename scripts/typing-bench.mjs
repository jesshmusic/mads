// Typing latency in a long chat (owner review, 2026-12-19). Bundles the real Conversation component from a source tree, mounts it with a
// synthetic 80-message page (Markdown, code, 1-7 KB of metadata each), types with real keystrokes and reports keystroke-to-next-frame.
// Only synthetic HTTP responses and a temporary browser profile; nothing touches a live agent or the installed app.
//   node scripts/typing-bench.mjs [--src apps/web/src] [--messages 80] [--chars 150] [--saved-drafts 40] [--events 0]
// Set MADS_REGRESSION_CHROME to an installed Chrome/Edge when Playwright's Chromium is missing.
import { chromium } from 'playwright-core';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const src = path.resolve(arg('src', 'apps/web/src')) + path.sep, N = +arg('messages', 80), CHARS = +arg('chars', 150), DRAFTS = +arg('saved-drafts', 40), EVENTS = +arg('events', 0);
const exe = process.env.MADS_REGRESSION_CHROME || undefined;
const { outputFiles } = await build({ outfile: 'bench.js', write: false, bundle: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' },
  plugins: [{ name: 'bench', setup(b) {
    b.onLoad({ filter: /App\.tsx$/ }, ({ path: p }) => ({ loader: 'tsx', contents: fs.readFileSync(p, 'utf8').replace(/(  const forwardTo = useMemo\([^\n]*\n)/, l => l + '  window.__rowRenders = (window.__rowRenders ?? 0) + 1; (window.__rowLog ??= []).push(Math.round(performance.now()));\n') + '\nexport {Conversation};' }));
    b.onLoad({ filter: /api\.ts$/ }, ({ path: p }) => ({ loader: 'ts', contents: fs.readFileSync(p, 'utf8').replace('export function subscribe(', 'export function subscribe(_c,_a,event){window.benchEvent=event;return()=>{}}\nexport function _unused(') }));
  } }],
  stdin: { resolveDir: src, loader: 'tsx', contents: `
    import {createRoot} from 'react-dom/client';
    import {Conversation} from './App.tsx';
    import {savedDrafts} from './drafts.ts';
    const project={id:'p',name:'Example',access:{claude:{enabled:true,share:true,files:true}},teamPatch:{},routing:{options:{enabled:false},candidates:[]},editing:{holds:[]}};
    const state={appAccess:{info:{status:'owner'},canStart:true},owner:{name:'Test'},currentProject:'p',routingOptions:{enabled:false},projects:[project],
      conversations:[{id:'c',title:'Long chat',project_id:'p'}],exchanges:[],providers:[{id:'claude',ready:true}],capabilities:{claude:{available:true}},ownerQueue:[]};
    createRoot(document.getElementById('app')).render(<Conversation state={state} drafts={savedDrafts(x=>x)} convId="c" onError={e=>{throw Error(e)}} refresh={async()=>{}} onTask={()=>{}}/>);
  ` } });
const code = 'function add(a: number, b: number) {\n  return a + b;\n}\n'.repeat(6);
const messages = Array.from({ length: N }, (_, i) => ({ id: 'm' + i, conversation_id: 'c', seq: i + 1, sender: i % 2 ? 'claude' : 'owner', status: 'completed',
  body: i % 2 ? `## Result ${i}\n\nSome **bold** text and a list:\n\n- one\n- two\n- three\n\n\`\`\`ts\n${code}\`\`\`\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n${'More explanation. '.repeat(30)}` : `Please do step ${i}. ${'Details. '.repeat(20)}`,
  provenance: JSON.stringify({ model: 'claude-sonnet', note: 'x'.repeat(1000 + (i % 7) * 1000) }), recipients: '["claude"]', created_at: new Date(1.7e12 + i * 60000).toISOString(), completed_at: new Date(1.7e12 + i * 60000).toISOString(), run_id: null }));
const browser = await chromium.launch(exe ? { headless: true, executablePath: exe } : { headless: true, channel: 'chromium' });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  const errors = []; page.on('pageerror', e => errors.push(e.message + ' ' + String(e.stack).split('\n').slice(1, 3).join(' ')));
  await page.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname !== 'fixture.test') return r.abort();
    if (u.pathname === '/') return r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="app" style="height:100vh"></div>' });
    if (u.pathname === '/api/session') return r.fulfill({ json: { bearer: 't' } });
    if (/\/messages$/.test(u.pathname)) return r.fulfill({ json: { messages, runs: [], live: {}, lastEventSeq: 1, more: false } });
    if (/\/attachments$/.test(u.pathname)) return r.fulfill({ json: { attachments: [] } });
    const what = /^\/api\/projects\/[\w-]+\/(work|board|jobs|schedules)$/.exec(u.pathname)?.[1];
    if (what === 'work') return r.fulfill({ json: u.searchParams.has('task') ? { items: [] } : { workflows: [], working: [], waiting: [], forYou: [] } });
    if (what === 'board') return r.fulfill({ json: { tasks: [], conversations: {}, statuses: [], priorities: [], meta: {}, scheduleChoices: { revision: '0', items: [] } } });
    if (what === 'jobs' || u.pathname === '/api/production') return r.fulfill({ json: { runs: [] } });
    if (what === 'schedules') return r.fulfill({ json: { schedules: [] } });
    return r.fulfill({ json: {} });
  });
  await page.goto('https://fixture.test/');
  await page.evaluate(n => {   // many saved drafts, as in a long-lived workspace
    const d = {}; for (let i = 0; i < n; i++) d['conv_' + i] = { text: 'draft '.repeat(400), atts: [], recips: ['claude'], mode: 'direct' };
    localStorage.setItem('mads-drafts', JSON.stringify(d));
    window.__ls = 0; const set = Storage.prototype.setItem; Storage.prototype.setItem = function (...a) { window.__ls++; return set.apply(this, a); };
  }, DRAFTS);
  await page.addStyleTag({ content: outputFiles[1].text });
  for (const f of ['styles.css', 'sidebar.css', 'messages.css']) await page.addStyleTag({ path: src + f });
  await page.addScriptTag({ content: outputFiles[0].text });
  try { await page.locator('article').first().waitFor({ timeout: 8000 }); } catch (e) { console.error('no rows', errors, (await page.evaluate(() => document.body.innerText)).slice(0, 300)); throw e; }
  const rows = await page.locator('article').count(), nodes = await page.evaluate(() => document.getElementsByTagName('*').length);
  await page.evaluate(() => {
    window.__lat = []; window.__rowRenders = 0; window.__rowLog = []; window.__t00 = Math.round(performance.now()); let t0 = 0;
    addEventListener('keydown', () => { t0 = performance.now(); }, true);
    addEventListener('input', () => { const s = t0; requestAnimationFrame(() => requestAnimationFrame(() => window.__lat.push(performance.now() - s))); }, true);
  });
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.click();
  const stream = EVENTS > 0 ? (async () => { for (let i = 0; i < EVENTS; i++) { await page.evaluate(([k, n]) => window.benchEvent?.({ seq: 2 + k, type: 'message.delta', payload: { messageId: 'm' + (n - 1), text: 'x' } }), [i, N]); if (i % 50 === 0) await page.waitForTimeout(1); } })() : Promise.resolve();
  await page.keyboard.type('a'.repeat(CHARS), { delay: 60 });
  if (arg('shot', '')) { await page.keyboard.press('Control+A'); await page.keyboard.type('Please review **this** and `code`'); await page.keyboard.press('Shift+Enter'); await page.keyboard.type('- one'); await page.keyboard.press('Shift+Enter'); await page.keyboard.type('two'); await page.locator('.message-list, body').first().click({ position: { x: 5, y: 5 } }).catch(() => {}); await page.locator('.composer').first().screenshot({ path: arg('shot', '') }); }
  await stream; await page.waitForTimeout(300);
  // A burst with no delay between keys must not lose or reorder characters (React lags behind the editor under load).
  const latCut = await page.evaluate(() => window.__lat.length);   // the burst below is a correctness check, not part of the latency figures
  const burst = '0123456789'.repeat(12); await page.keyboard.type(burst, { delay: 0 }); await page.waitForTimeout(400);
  const typed = (await box.innerText()).replace(/\s+/g, ''); if (!typed.endsWith(burst)) { console.error('FAILED: fast typing lost characters: ...' + typed.slice(-40)); process.exitCode = 1; }
  if (process.argv.includes('--trace')) console.error('row render times', JSON.stringify(await page.evaluate(() => window.__rowLog)), 'typing began', await page.evaluate(() => window.__t00));
  const lat = (await page.evaluate(() => window.__lat)).slice(0, latCut).sort((a, b) => a - b), q = p => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))];
  const ls = await page.evaluate(() => window.__ls), rowRenders = await page.evaluate(() => window.__rowRenders);
  console.log(JSON.stringify({ src: path.relative(process.cwd(), src), messages: N, mountedRows: rows, domNodes: nodes, keystrokes: lat.length, medianMs: +q(0.5).toFixed(1), p95Ms: +q(0.95).toFixed(1), maxMs: +lat.at(-1).toFixed(1), localStorageWrites: ls, rowRendersWhileTyping: rowRenders, rowRendersPer100Keystrokes: +(rowRenders * 100 / Math.max(1, lat.length)).toFixed(2), errors }));
  if (process.argv.includes('--assert')) {   // acceptance gate: no historical row renders while typing, quick keystrokes
    const bad = [EVENTS === 0 && rowRenders > 0 && 'rows re-rendered while typing', q(0.5) > 20 && 'median over 20 ms', q(0.95) > (EVENTS ? 75 : 50) && 'p95 over ' + (EVENTS ? 75 : 50) + ' ms', errors.length && 'page errors'].filter(Boolean);
    if (bad.length) { console.error('FAILED: ' + bad.join(', ')); process.exitCode = 1; }
  }
} finally { await browser.close(); }
