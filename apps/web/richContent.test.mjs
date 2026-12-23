// Pure rich-content helpers: dollar-sign protection, fence detection, diff parsing, colors, data parsing, callouts, links, exports. No browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { protectDollars } from './src/content/markdown/dollars.ts';
import { openFenceOffset, blockKind, fenceLanguage, fingerprint } from './src/content/contentTypes.ts';
import { parseDiff, sideBySide } from './src/content/renderers/diffParse.ts';
import { parseColor, toHex, toHsl, contrast } from './src/content/renderers/colors.ts';
import { parseCsv, stripJsonc, parseData, countNodes } from './src/content/renderers/dataParse.ts';
import { rehypeCallouts } from './src/content/markdown/calloutPlugin.ts';
import { safeHref, tooLarge } from './src/content/contentSecurity.ts';
import { ByteLru } from './src/content/contentCache.ts';
import { spreadsheetSafe, toCsv, toTsv } from './src/content/viewer/exportContent.ts';
import { looksLikeFileRef } from './src/content/markdown/fileRefPattern.ts';
import { checkChartSpec } from './src/content/renderers/chartSpec.ts';
import { rowsOf, toMarkdownTable } from './src/content/markdown/tableRows.ts';
import * as F from './src/content/fixtures/richFixtures.mjs';

test('plain dollar amounts and shell variables are escaped, real math is kept', () => {
  for (const t of F.TEXT_DOLLARS) assert.equal(protectDollars(t).replace(/\\\$/g, '$'), t), assert.ok(!/(?<!\\)\$/.test(protectDollars(t)), t);
  assert.equal(protectDollars('Inline $x^2 + y^2$ here'), 'Inline $x^2 + y^2$ here');
  assert.equal(protectDollars('$$\nE=mc^2\n$$'), '$$\nE=mc^2\n$$');
  assert.equal(protectDollars('`$HOME` and $a$'), '`$HOME` and $a$');
  assert.equal(protectDollars('```\n$5 and $6\n```'), '```\n$5 and $6\n```');
  assert.equal(protectDollars('costs $5 or $x_1$'), 'costs \\$5 or $x_1$');
});
test('an unclosed final fence is detected (a reply still streaming)', () => {
  assert.equal(openFenceOffset('hello\n```mermaid\nA-->B\n```\n'), -1);
  assert.equal(openFenceOffset('hello\n```mermaid\nA-->'), 6);
  assert.equal(openFenceOffset('```js\na\n```\n~~~\nb'), 12);
  assert.equal(openFenceOffset('````\n```\nx\n```\n````'), -1);
});
test('block identifiers map to renderers; unknown ones are plain code', () => {
  assert.equal(blockKind('mermaid'), 'mermaid'); assert.equal(blockKind('DOT'), 'graphviz'); assert.equal(blockKind('vega-lite'), 'chart');
  assert.equal(blockKind('patch'), 'diff'); assert.equal(blockKind('tsv'), 'data'); assert.equal(blockKind('latex'), 'math');
  for (const reserved of ['board', 'question', 'submit', 'review', 'conversation', 'unknown', '']) assert.equal(blockKind(reserved), 'code');
  assert.equal(fenceLanguage('language-Vega-Lite'), 'vega-lite');
  assert.notEqual(fingerprint('a'), fingerprint('b'));
});
test('unified diffs parse with line numbers, counts and side-by-side pairing', () => {
  const files = parseDiff(F.DIFF); assert.equal(files.length, 1);
  assert.equal(files[0].name, 'src/a.ts'); assert.equal(files[0].added, 1); assert.equal(files[0].removed, 1);
  const del = files[0].lines.find(l => l.type === 'del'), add = files[0].lines.find(l => l.type === 'add');
  assert.equal(del.oldNo, 2); assert.equal(add.newNo, 2);
  const pairs = sideBySide(files[0].lines).filter(([a, b]) => a?.type === 'del' && b?.type === 'add'); assert.equal(pairs.length, 1);
  assert.equal(parseDiff('+one\n-two\n three').length, 1);   // a loose fragment
  assert.deepEqual(parseDiff(''), []);
});
test('colors parse, convert and score contrast; commit hashes are not colors', () => {
  assert.deepEqual(parseColor('#e87942'), { r: 232, g: 121, b: 66, a: 1 }); assert.equal(toHex(parseColor('rgb(232, 121, 66)')), '#E87942');
  assert.equal(toHex(parseColor('#fff')), '#FFFFFF'); assert.equal(toHsl(parseColor('#ff0000')), 'hsl(0, 100%, 50%)');
  assert.equal(parseColor('#12345'), undefined); assert.equal(parseColor('rgb(300,0,0)'), undefined); assert.equal(parseColor('nope'), undefined);
  assert.ok(contrast(parseColor('#000'), parseColor('#fff')) > 20);
});
test('structured data: CSV quoting, JSONC, YAML, TOML, bounds', async () => {
  assert.deepEqual(parseCsv('a,"b,c"\n"x ""y""",2\n', ','), [['a', 'b,c'], ['x "y"', '2']]);
  assert.deepEqual(JSON.parse(stripJsonc('{ // c\n "a": [1,], /* x */ "b": "//not" }')), { a: [1], b: '//not' });
  assert.equal((await parseData('json', F.JSON_OK)).value.name, 'mads'); assert.equal((await parseData('yaml', F.YAML_OK)).value.items.length, 2);
  assert.equal((await parseData('toml', F.TOML_OK)).value.owner.name, 'y'); assert.equal((await parseData('csv', F.CSV_OK)).rows.length, 3);
  await assert.rejects(parseData('json', '{bad')); await assert.rejects(parseData('yaml', 'a: *missing'));
  let deep = 1; for (let i = 0; i < 60; i++) deep = [deep]; assert.throws(() => countNodes(deep), /deeply/);
});
test('spreadsheet exports neutralize formulas without changing numbers', () => {
  assert.equal(spreadsheetSafe('=1+1'), "'=1+1"); assert.equal(spreadsheetSafe('@SUM(A1)'), "'@SUM(A1)"); assert.equal(spreadsheetSafe('-5'), '-5'); assert.equal(spreadsheetSafe('+3.5'), '+3.5'); assert.equal(spreadsheetSafe('ann'), 'ann');
  assert.equal(toCsv([['a', '=x'], ['b,c', '"q"']]), `a,'=x\r\n"b,c","""q"""`); assert.equal(toTsv([['a\tb', 'c']]), 'a b\tc');
});
test('links: only web, mail and relative; never script or data', () => {
  assert.equal(safeHref('https://a.b/c'), 'https://a.b/c'); assert.equal(safeHref('mailto:a@b.c'), 'mailto:a@b.c'); assert.equal(safeHref('docs/x.md'), 'docs/x.md');
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:x', 'data:text/html,x', 'file:///c:/x', 'vbscript:x', '//evil.test/x']) assert.equal(safeHref(bad), undefined, bad);
});
test('file references: paths and code files qualify, versions and words do not', () => {
  for (const ok of ['apps/web/src/App.tsx', 'core.ts:1289', 'D:\\Code\\x\\a.cs', 'src/a.test.mjs:12:3', 'MADS.md']) assert.ok(looksLikeFileRef(ok), ok);
  for (const no of ['v1.2.3', '1.5', 'e.g.', 'Node.js', 'hello', 'https://a.b/c.ts', 'a b.ts  c']) assert.ok(!looksLikeFileRef(no), no);
});
test('chart specs: embedded data only, bounded', () => {
  checkChartSpec(JSON.parse(F.VEGA));
  assert.throws(() => checkChartSpec(JSON.parse(F.VEGA_REMOTE)), /outside|not allowed/);
  assert.throws(() => checkChartSpec({ data: { values: [{ a: 'https://x.test/y' }] }, mark: 'bar', encoding: { x: { field: 'a', value: 'https://x.test' } } }), /external/);
  assert.throws(() => checkChartSpec({ data: { values: new Array(30000).fill({ a: 1 }) } }), /Too many|complex/);
  assert.throws(() => checkChartSpec('x'));
});
test('callouts mark a blockquote and strip the marker', () => {
  const tree = { type: 'root', children: [{ type: 'element', tagName: 'blockquote', properties: {}, children: [{ type: 'element', tagName: 'p', children: [{ type: 'text', value: '[!WARNING]\nCareful' }] }] }] };
  rehypeCallouts()(tree); const q = tree.children[0]; assert.equal(q.properties['data-callout'], 'warning'); assert.equal(q.children[0].children[0].value, 'Careful');
  const plain = { type: 'root', children: [{ type: 'element', tagName: 'blockquote', properties: {}, children: [{ type: 'element', tagName: 'p', children: [{ type: 'text', value: 'just a quote [!NOTE]' }] }] }] };
  rehypeCallouts()(plain); assert.equal(plain.children[0].properties['data-callout'], undefined);
});
test('byte-budgeted cache evicts least recently used and ignores oversize', () => {
  const c = new ByteLru(10, s => s.length); c.set('a', '1234'); c.set('b', '1234'); c.get('a'); c.set('c', '1234');
  assert.equal(c.get('b'), undefined); assert.equal(c.get('a'), '1234'); assert.equal(c.get('c'), '1234'); c.set('big', 'x'.repeat(11)); assert.equal(c.get('big'), undefined);
  assert.ok(tooLarge('x'.repeat(300000)) && !tooLarge('x'));
});
test('tables convert to Markdown from the parsed tree', () => {
  const cell = (tag, t) => ({ type: 'element', tagName: tag, children: [{ type: 'text', value: t }] }), row = (tag, ...c) => ({ type: 'element', tagName: 'tr', children: c.map(x => cell(tag, x)) });
  const table = { type: 'element', tagName: 'table', children: [{ type: 'element', tagName: 'thead', children: [row('th', 'N', 'S')] }, { type: 'element', tagName: 'tbody', children: [row('td', 'a|b', '1')] }] };
  assert.deepEqual(rowsOf(table), [['N', 'S'], ['a|b', '1']]); assert.equal(toMarkdownTable(rowsOf(table)), '| N | S |\n| --- | --- |\n| a\\|b | 1 |');
});
