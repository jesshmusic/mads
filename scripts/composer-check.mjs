// Live-Markdown composer in a real browser (owner spec section 19): bundles MarkdownComposer + FormattingToolbar with esbuild
// and drives them with real keyboard input in Edge/Chrome. Nothing touches MADS data or a live agent.
//   node scripts/composer-check.mjs [--shots <dir>]        (set MADS_REGRESSION_CHROME to the browser; defaults to Edge)
import { chromium } from 'playwright-core';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const web = path.resolve(here, '../apps/web'), src = path.join(web, 'src');
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
const exe = process.env.MADS_REGRESSION_CHROME || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const { outputFiles } = await build({ bundle: true, write: false, jsx: 'automatic', outfile: 'composer.js', absWorkingDir: web, define: { 'process.env.NODE_ENV': '"production"' },
  stdin: { resolveDir: src, loader: 'tsx', contents: `
  import {createRoot} from 'react-dom/client'; import {useRef,useState} from 'react';
  import {MarkdownComposer} from './content/composer/MarkdownComposer.tsx';
  import {FormattingToolbar} from './content/composer/FormattingToolbar.tsx';
  const log = window.log = {submits:0, changes:0, intercepts:[], files:[], selections:0, last:''};
  function Host() {
    window.parentRenders = (window.parentRenders || 0) + 1;
    const ed = useRef(null); window.getEd = () => ed.current;
    const [cfg, setCfg] = useState({enterSends:true, readOnly:false});
    window.setCfg = (c) => setCfg(o => ({...o, ...c}));
    return <div>
      <div style={{display:'flex', alignItems:'flex-end', gap:8}}>
        <FormattingToolbar editor={ed}/>
        <MarkdownComposer ref={ed} placeholder="Message the team" ariaLabel="Message" enterSends={cfg.enterSends} readOnly={cfg.readOnly}
          onChange={m => { log.changes++; log.last = m; }} onSelectionChange={() => { log.selections++; }}
          onSubmit={() => { log.submits++; }} onPasteFiles={f => { log.files.push(f.map(x => x.name)); }}
          onKeyIntercept={e => { if (window.interceptKeys && window.interceptKeys.includes(e.key)) { log.intercepts.push(e.key); return true; } return false; }}/>
      </div>
      <input id="after" aria-label="after"/>
    </div>;
  }
  createRoot(document.getElementById('app')).render(<Host/>);
` } });
const js = outputFiles.find(f => f.path.endsWith('.js')).text, css = outputFiles.find(f => f.path.endsWith('.css'))?.text ?? '';

const results = []; let failed = 0;
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); if (!ok) { failed++; console.error('FAIL', name, detail); } else console.log('ok  ', name, detail); };

const browser = await chromium.launch({ headless: true, executablePath: exe });
try {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 700 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  // Served from a fake https origin so navigator.clipboard is available; every other request is refused.
  await page.route('**/*', r => new URL(r.request().url()).hostname === 'fixture.test' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><html data-theme="dark"><body style="margin:0;padding:20px"><div id="app"></div></body></html>' }) : r.abort());
  await page.goto('https://fixture.test/');
  await page.addStyleTag({ content: fs.readFileSync(path.join(src, 'styles.css'), 'utf8') });
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: js });
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.waitFor();
  const md = () => page.evaluate(() => window.getEd().getMarkdown());
  const selection = () => page.evaluate(() => window.getEd().getSelection());
  const setDoc = (t, o) => page.evaluate(([t, o]) => window.getEd().setMarkdown(t, o), [t, o]);
  const domText = () => page.evaluate(() => document.querySelector('.cm-content').textContent);
  const reset = async () => { await setDoc(''); await page.evaluate(() => { Object.assign(window.log, { submits: 0, changes: 0, intercepts: [], files: [], selections: 0 }); window.interceptKeys = null; window.setCfg({ enterSends: true, readOnly: false }); }); await box.click(); };

  // 1. ARIA and basics
  const attrs = await page.evaluate(() => { const c = document.querySelector('.cm-content'); return { role: c.getAttribute('role'), label: c.getAttribute('aria-label'), multi: c.getAttribute('aria-multiline'), ce: c.getAttribute('contenteditable') }; });
  check('content has textbox role, label, multiline', attrs.role === 'textbox' && attrs.label === 'Message' && attrs.multi === 'true' && attrs.ce === 'true', JSON.stringify(attrs));

  // 1b. Text inserted without key events (Playwright fill, dictation, an on-screen keyboard) is still a user edit and reaches onChange
  await reset();
  await page.locator('.cm-content').fill('inserted by fill');
  const filled = await page.evaluate(() => ({ doc: window.getEd().getMarkdown(), changes: window.log.changes }));
  check('fill() text is in the document and reported through onChange', filled.doc === 'inserted by fill' && filled.changes > 0, JSON.stringify(filled));

  // 2. Bold formatting with delimiters revealed only near the caret
  await reset();
  await page.keyboard.type('**bold** tail');
  const awayText = await domText();
  const strong = await page.evaluate(() => { const s = document.querySelector('.cm-md-strong'); return s && { text: s.textContent, weight: getComputedStyle(s).fontWeight }; });
  check('typed **bold**: delimiters hidden with caret elsewhere', awayText === 'bold tail', JSON.stringify(awayText));
  check('typed **bold**: bold span is bold', !!strong && strong.text === 'bold' && +strong.weight >= 600, JSON.stringify(strong));
  await page.evaluate(() => window.getEd().setSelection(4));
  check('caret inside shows the delimiters', (await domText()) === '**bold** tail', JSON.stringify(await domText()));
  await page.evaluate(() => window.getEd().setSelection(12));
  check('caret leaving restores the formatting', (await domText()) === 'bold tail');
  check('getMarkdown stays raw', (await md()) === '**bold** tail');

  // 3. Arrow keys across hidden delimiters: a hidden mark is crossed in one press (at most its length), never stalls, never lands inside it
  await setDoc('a **b** c ~~s~~ `k` [t](http://u) end'); await page.evaluate(() => { window.getEd().setSelection(0); window.getEd().focus(); });
  const len = (await md()).length; let moves = [], prev = 0, jumpFree = true;
  for (let i = 0; i < len; i++) { await page.keyboard.press('ArrowRight'); const p = (await selection()).from; if (p <= prev && prev !== len) jumpFree = false; moves.push(p); prev = p; if (p === len) break; }
  check('ArrowRight crosses hidden delimiters without stalling', jumpFree && prev === len, 'end ' + prev + '/' + len);
  jumpFree = true;
  for (let i = 0; i < len; i++) { await page.keyboard.press('ArrowLeft'); const p = (await selection()).from; if (p >= prev || p < 0) jumpFree = false; prev = p; if (p === 0) break; }
  check('ArrowLeft crosses hidden delimiters back to the start', jumpFree && prev === 0);
  await setDoc('x **y** z'); await page.evaluate(() => { window.getEd().setSelection(9); });
  await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace');
  check('Backspace removes a hidden closing mark whole, then real characters', (await md()) === 'x **y', JSON.stringify(await md()));

  // 4. Ctrl+B on a selection
  await reset(); await page.keyboard.type('important decision');
  await page.keyboard.press('Control+a'); await page.keyboard.press('Control+b');
  check('Ctrl+B wraps the selection', (await md()) === '**important decision**', await md());
  await page.keyboard.press('Control+b');
  check('Ctrl+B again removes it', (await md()) === 'important decision', await md());
  await page.keyboard.press('Control+i');
  check('Ctrl+I italic', (await md()) === '*important decision*', await md());
  await page.keyboard.press('Control+Shift+8');
  check('Ctrl+Shift+8 bullets', (await md()) === '- *important decision*', await md());

  // 5. Lists: Shift+Enter continues, an empty item exits, Tab indents only in lists
  await reset(); await page.keyboard.type('- one'); await page.keyboard.press('Shift+Enter'); await page.keyboard.type('two');
  await page.keyboard.press('Shift+Enter');
  check('Shift+Enter continues a bullet', (await md()) === '- one\n- two\n- ', JSON.stringify(await md()));
  await page.keyboard.press('Shift+Enter');
  check('empty item + newline ends the list', (await md()) === '- one\n- two\n', JSON.stringify(await md()));
  await reset(); await page.keyboard.type('1. a'); await page.keyboard.press('Shift+Enter'); await page.keyboard.type('b'); await page.keyboard.press('Shift+Enter');
  check('numbers increment', (await md()) === '1. a\n2. b\n3. ', JSON.stringify(await md()));
  await reset(); await page.keyboard.type('- [ ] t'); await page.keyboard.press('Shift+Enter');
  check('task continues unchecked', (await md()) === '- [ ] t\n- [ ] ', JSON.stringify(await md()));
  await reset(); await page.keyboard.type('- a'); await page.keyboard.press('Tab');
  check('Tab indents inside a list and keeps focus', (await md()) === '  - a' && (await page.evaluate(() => !!document.activeElement.closest('.cm-editor'))));
  await page.keyboard.press('Shift+Tab');
  check('Shift+Tab outdents', (await md()) === '- a');
  await reset(); await page.keyboard.type('plain'); await page.keyboard.press('Tab');
  check('Tab outside a list moves focus to the next control (no trap)', (await page.evaluate(() => document.activeElement.id)) === 'after' && (await md()) === 'plain');

  // 6. Send vs newline, IME, host intercept
  await reset(); await page.keyboard.type('hello'); await page.keyboard.press('Enter');
  check('Enter sends when enterSends', (await page.evaluate(() => window.log.submits)) === 1 && (await md()) === 'hello');
  await page.keyboard.press('Shift+Enter');
  check('Shift+Enter is a newline when Enter sends', (await md()) === 'hello\n' && (await page.evaluate(() => window.log.submits)) === 1);
  await reset(); await page.evaluate(() => window.setCfg({ enterSends: false })); await page.waitForTimeout(50);
  await page.keyboard.type('a'); await page.keyboard.press('Enter'); await page.keyboard.type('b');
  check('Enter is a newline when Ctrl+Enter sends', (await md()) === 'a\nb' && (await page.evaluate(() => window.log.submits)) === 0);
  await page.keyboard.press('Control+Enter');
  check('Ctrl+Enter sends in that mode', (await page.evaluate(() => window.log.submits)) === 1 && (await md()) === 'a\nb');
  await reset(); await page.keyboard.type('x');
  const ime = await page.evaluate(() => {
    const c = document.querySelector('.cm-content'); const before = window.log.submits;
    c.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const e1 = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }); c.dispatchEvent(e1);
    const e2 = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }); c.dispatchEvent(e2);
    const duringComposition = window.log.submits - before;
    c.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    return { duringComposition, prevented: e1.defaultPrevented || e2.defaultPrevented, doc: window.getEd().getMarkdown() };
  });
  check('IME composition Enter never submits', ime.duringComposition === 0 && !ime.prevented && ime.doc === 'x', JSON.stringify(ime));
  await reset(); await page.evaluate(() => { window.interceptKeys = ['Tab', 'Enter', 'ArrowDown', 'Escape']; });
  await page.keyboard.type('@C'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Escape');
  const ic = await page.evaluate(() => ({ i: window.log.intercepts, s: window.log.submits }));
  check('onKeyIntercept gets first refusal (Tab/Enter/arrows/Escape) and blocks Send', ic.i.join() === 'Tab,Enter,ArrowDown,Escape' && ic.s === 0 && (await md()) === '@C', JSON.stringify(ic));
  await reset(); await page.evaluate(() => window.setCfg({ readOnly: true })); await page.waitForTimeout(50); await page.keyboard.type('zzz');
  check('readOnly blocks typing', (await md()) === '');
  await page.evaluate(() => window.setCfg({ readOnly: false }));

  // 7. Source mode keeps text and selection
  await reset(); await setDoc('**x** y _z_');
  await page.evaluate(() => { const e = window.getEd(); e.setSelection(2, 3); e.toggleSource(); }); await page.waitForTimeout(50);
  const src1 = { mode: await page.evaluate(() => document.querySelector('.mads-composer').dataset.mode), text: await domText(), sel: await selection(), md: await md(), strong: await page.locator('.cm-md-strong').count() };
  check('source mode shows all literal syntax with no decorations and keeps the selection', src1.mode === 'source' && src1.text === '**x** y _z_' && src1.sel.from === 2 && src1.sel.to === 3 && src1.md === '**x** y _z_' && src1.strong === 0, JSON.stringify(src1));
  await page.keyboard.press('Control+Shift+U'); await page.waitForTimeout(50);
  check('Ctrl+Shift+U returns to live and keeps the text', (await page.evaluate(() => document.querySelector('.mads-composer').dataset.mode)) === 'live' && (await md()) === '**x** y _z_');

  // 8. Copy yields raw Markdown, including a selection that spans hidden delimiters
  await setDoc('before **bold** and `code` after'); await page.evaluate(() => { window.getEd().setSelection(0); window.getEd().focus(); });
  await page.keyboard.press('Control+a'); await page.keyboard.press('Control+c');
  const clip1 = await page.evaluate(() => navigator.clipboard.readText());
  check('copy of everything is the raw Markdown', clip1 === 'before **bold** and `code` after', JSON.stringify(clip1));
  await page.evaluate(() => window.getEd().setSelection(7, 19)); await page.keyboard.press('Control+c');
  const clip2 = await page.evaluate(() => navigator.clipboard.readText());
  check('copy of a partial selection is the raw source slice', clip2 === '**bold** and', JSON.stringify(clip2));

  // 9. Paste: files delegate, plain text is exact, html-only converts
  await reset();
  const paste = (kind) => page.evaluate(kind => {
    const dt = new DataTransfer();
    if (kind === 'file') dt.items.add(new File(['x'], 'shot.png', { type: 'image/png' }));
    if (kind === 'text') { dt.setData('text/plain', '**raw** | a |\n- x'); dt.setData('text/html', '<b>different</b>'); }
    if (kind === 'html') dt.setData('text/html', '<p>See <strong>this</strong></p><ul><li>a</li><li>b</li></ul>');
    const e = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    document.querySelector('.cm-content').dispatchEvent(e);
    return e.defaultPrevented;
  }, kind);
  const pf = await paste('file');
  check('pasted file goes to onPasteFiles and the paste is cancelled', pf && (await page.evaluate(() => window.log.files.join())) === 'shot.png' && (await md()) === '');
  await paste('text'); await page.waitForTimeout(30);
  check('text/plain is pasted exactly (html ignored)', (await md()) === '**raw** | a |\n- x', JSON.stringify(await md()));
  await reset(); await paste('html'); await page.waitForTimeout(30);
  check('html-only paste converts to Markdown', (await md()) === 'See **this**\n\n- a\n- b', JSON.stringify(await md()));

  // 10. Literal technical text typed by hand survives byte for byte in both modes
  const LITERALS = ['Please update `App.tsx` and preserve **all existing behavior**.', 'C:\\Users\\Sam\\Documents', 'D:\\Projects\\Shop', '$HOME', '$env:PATH', 'SELECT * FROM messages;', 'snake_case_identifier', '__dirname', 'user@example.com', '@Claude', '@Codex', '@GPT', '/help', '/review', 'npm run build', '**/*.tsx', '#123', 'C#', 'C++', 'a * b', '5 < 10', '$39.99'];
  for (const mode of ['live', 'source']) {
    await reset(); if (mode === 'source') await page.evaluate(() => window.getEd().toggleSource());
    let bad = [];
    for (const lit of LITERALS) { await setDoc(''); await box.click(); await page.keyboard.type(lit); if ((await md()) !== lit) bad.push(lit); }
    // And restoring through setMarkdown/getMarkdown
    for (const lit of LITERALS) { await setDoc(lit); if ((await md()) !== lit) bad.push('set:' + lit); }
    check(`literal technical strings round-trip in ${mode} mode`, bad.length === 0, JSON.stringify(bad));
    if (mode === 'source') await page.evaluate(() => window.getEd().toggleSource());
  }
  for (const lit of ['**/*.tsx', 'a * b', '#123', 'snake_case_identifier', '__dirname', 'C++', '5 < 10']) {
    await setDoc(lit); await page.evaluate(() => window.getEd().setSelection(0));
    const styled = await page.evaluate(() => document.querySelectorAll('.cm-md-strong,.cm-md-em,.cm-md-h1,.cm-md-h2,.cm-md-listmark,.cm-md-bullet').length);
    if (styled) check('no formatting artifacts for ' + lit, false, 'styled nodes ' + styled);
  }
  check('no formatting artifacts on literal text', true);

  // 11. Handle behaviors
  await reset(); await setDoc('abc'); await page.keyboard.press('Control+z');
  check('setMarkdown clears undo history by default', (await md()) === 'abc');
  await setDoc('abcdef', { preserveHistory: true }); await page.evaluate(() => window.getEd().focus()); await page.keyboard.press('Control+z');
  check('preserveHistory keeps the change undoable', (await md()) === 'abc', await md());
  await setDoc('hello world'); await page.evaluate(() => window.getEd().setSelection(5)); await page.evaluate(() => window.getEd().insertText('!')); await page.evaluate(() => window.getEd().replaceRange(0, 5, 'HI'));
  check('insertText and replaceRange', (await md()) === 'HI! world', await md());
  const co = await page.evaluate(() => { const c = window.getEd().getCaretCoordinates(); const r = document.querySelector('.cm-editor').getBoundingClientRect(); return { c, inside: c && c.left >= r.left && c.left <= r.right && c.top >= r.top - 2 && c.bottom <= r.bottom + 2 }; });
  check('getCaretCoordinates returns viewport coordinates inside the editor', !!co.inside, JSON.stringify(co.c));
  await reset(); await page.evaluate(() => { window.__sets = 0; });
  const r0 = await page.evaluate(() => window.parentRenders); await page.keyboard.type('twenty characters ok!', { delay: 5 });
  check('typing never re-renders the parent', (await page.evaluate(() => window.parentRenders)) === r0, `renders ${r0}`);
  check('onChange fires per edit with raw Markdown', (await page.evaluate(() => window.log.last)) === 'twenty characters ok!');

  // 12. Formatting toolbar
  await reset(); await setDoc('word'); await page.evaluate(() => { window.getEd().setSelection(0, 4); });
  await page.getByRole('button', { name: 'Formatting' }).click();
  const item = page.getByRole('button', { name: /^Bold Ctrl\+B/ });
  await item.waitFor({ timeout: 5000 });
  const labelled = await page.locator('.composer-format-pop button').count();
  await item.click(); await page.waitForTimeout(50);
  check('formatting action (visible name and shortcut) applies bold through the handle', (await md()) === '**word**' && labelled >= 12, `items ${labelled} md ${await md()}`);
  check('focus returns to the editor after a toolbar command', await page.evaluate(() => !!document.activeElement.closest('.cm-editor')));

  // 13. Typing latency in a 650-line document
  await reset();
  const doc650 = Array.from({ length: 650 }, (_, i) => i % 25 === 0 ? `## Section ${i / 25}` : i % 7 === 0 ? `- item **${i}** with \`code\` and [link](http://x.io/${i})` : i % 11 === 0 ? `> quoted line ${i}` : `Line ${i}: some ordinary text with @Claude and a path C:\\Users\\x\\file${i}.ts`).join('\n');
  await setDoc(doc650); await page.evaluate(() => { const e = window.getEd(); e.setSelection(e.getMarkdown().length >> 1); e.focus(); });
  await page.evaluate(() => {
    window.__lat = []; let t0 = 0;
    addEventListener('keydown', () => { t0 = performance.now(); }, true);
    addEventListener('input', () => { const s = t0; requestAnimationFrame(() => requestAnimationFrame(() => window.__lat.push(performance.now() - s))); }, true);
  });
  await page.keyboard.type('abcdefghij'.repeat(15), { delay: 40 }); await page.waitForTimeout(300);
  const lat = (await page.evaluate(() => window.__lat)).sort((a, b) => a - b), q = p => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))];
  const med = +q(0.5).toFixed(1), p95 = +q(0.95).toFixed(1);
  console.log(JSON.stringify({ keystrokes: lat.length, lines: 650, medianMs: med, p95Ms: p95, maxMs: +lat.at(-1).toFixed(1) }));
  check('typing latency in a 650-line draft (median < 20 ms, p95 < 50 ms)', lat.length >= 140 && med < 20 && p95 < 50, `median ${med} ms, p95 ${p95} ms over ${lat.length} keystrokes`);
  const big = await page.evaluate(() => { const e = window.getEd(); const t0 = performance.now(); e.setMarkdown('word **bold** `c` '.repeat(1100)); return performance.now() - t0; });
  check('20,000-character setMarkdown stays fast', big < 250, big.toFixed(0) + ' ms');

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  if (shots) {
    fs.mkdirSync(shots, { recursive: true });
    await reset(); await setDoc('# Heading\n\nSome **bold**, *italic*, ~~strike~~, `code` and a [link](http://x.io).\n\n> a quote\n\n- [ ] open task\n- [x] done task\n- bullet\n\n1. one\n2. two\n\n```ts\nconst a = 1;\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n---');
    await page.evaluate(() => { window.getEd().setSelection(0); document.querySelector('.cm-scroller').style.maxHeight = 'none'; document.activeElement.blur(); });
    for (const theme of ['dark', 'light']) { await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme); await page.screenshot({ path: path.join(shots, `composer-${theme}.png`), clip: { x: 0, y: 0, width: 900, height: 520 } }); }
  }
} finally { await browser.close(); }

console.log(failed ? `FAILED ${failed} of ${results.length} checks` : `PASS: ${results.length} composer checks`);
process.exit(failed ? 1 : 0);
