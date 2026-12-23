// Composer editor logic (formatting commands, list behavior, triggers, paste, raw preservation). Pure EditorState, no DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, EditorSelection } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import * as F from './src/content/composer/formattingCommands.ts';
import { continueMarkup, indentListItems, outdentListItems, isSendGesture } from './src/content/composer/composerKeymap.ts';
import { findMentionFragment, findSlashCommandLine, isInsideCode } from './src/content/composer/composerBridge.ts';
import { htmlToMarkdown } from './src/content/composer/htmlToMarkdown.ts';
import { classifyPaste } from './src/content/composer/composerExtensions.ts';
import { buildDecorations } from './src/content/composer/markdownDecorations.ts';

const st = (doc, anchor, head = anchor) => EditorState.create({ doc, selection: EditorSelection.single(anchor ?? doc.length, head ?? anchor ?? doc.length), extensions: [markdown({ base: markdownLanguage })] });
const apply = (state, spec) => state.update(spec).state;
const run = (build, doc, a, b) => { const s = st(doc, a, b ?? a); const spec = build(s); return spec ? apply(s, spec) : s; };
const text = s => s.doc.toString();
const sel = s => s.sliceDoc(s.selection.main.from, s.selection.main.to);

test('Ctrl+B wraps the selection, keeps it selected, and repeating removes the markers', () => {
  const doc = 'important decision';
  let s = run(F.toggleBold, doc, 0, doc.length);
  assert.equal(text(s), '**important decision**'); assert.equal(sel(s), 'important decision');
  s = apply(s, F.toggleBold(s)); assert.equal(text(s), doc); assert.equal(sel(s), doc);
});

test('toggling removes markers whether they surround the selection or sit inside it', () => {
  assert.equal(text(run(F.toggleBold, '**x**', 2, 3)), 'x');          // inner selected
  assert.equal(text(run(F.toggleBold, '**x**', 0, 5)), 'x');          // whole thing selected
  assert.equal(text(run(F.toggleItalic, '***x***', 3, 4)), '**x**');  // italic off leaves bold
  assert.equal(text(run(F.toggleItalic, '**x**', 2, 3)), '***x***');  // bold is not italic
  assert.equal(text(run(F.toggleStrikethrough, 'a b', 0, 3)), '~~a b~~');
});

test('whitespace stays outside the markers; multi-line selections wrap each line', () => {
  assert.equal(text(run(F.toggleBold, 'say hello now', 3, 9)), 'say **hello** now');
  assert.equal(text(run(F.toggleBold, 'one\ntwo', 0, 7)), '**one**\n**two**');
  assert.equal(text(run(F.toggleBold, '**one**\n**two**', 0, 15)), 'one\ntwo');
});

test('an empty selection inserts a pair with the caret inside, and toggles an empty pair away', () => {
  const s = run(F.toggleBold, 'a ', 2);
  assert.equal(text(s), 'a ****'); assert.equal(s.selection.main.head, 4);
  assert.equal(text(apply(s, F.toggleBold(s))), 'a ');
});

test('inline code toggles and uses a longer fence around backticks', () => {
  assert.equal(text(run(F.toggleInlineCode, 'npm run build', 0, 13)), '`npm run build`');
  assert.equal(text(run(F.toggleInlineCode, '`x`', 1, 2)), 'x');
  assert.equal(text(run(F.toggleInlineCode, 'a`b', 0, 3)), '`` a`b ``');
});

test('Ctrl+K wraps as [text](url) selecting the url, edits an existing link, and treats a selected URL as the target', () => {
  let s = run(F.insertLink, 'docs', 0, 4);
  assert.equal(text(s), '[docs](url)'); assert.equal(sel(s), 'url');
  const existing = run(F.insertLink, 'see [docs](https://x.io/a) now', 6, 6);
  assert.equal(sel(existing), 'https://x.io/a');
  s = run(F.insertLink, 'https://example.com', 0, 19);
  assert.equal(text(s), '[](https://example.com)'); assert.equal(s.selection.main.head, 1);
  assert.equal(text(run(F.insertLink, '', 0)), '[text](url)');
});

test('list toggles: bullets, numbers, tasks, quote, with idempotent removal and conversion', () => {
  assert.equal(text(run(F.toggleUnorderedList, 'a\nb', 0, 3)), '- a\n- b');
  assert.equal(text(run(F.toggleUnorderedList, '- a\n- b', 0, 7)), 'a\nb');
  assert.equal(text(run(F.toggleOrderedList, 'a\n\nb', 0, 4)), '1. a\n\n2. b');
  assert.equal(text(run(F.toggleOrderedList, '- a\n- b', 0, 7)), '1. a\n2. b');
  assert.equal(text(run(F.toggleTaskList, 'a', 0)), '- [ ] a');
  assert.equal(text(run(F.toggleTaskList, '- [ ] a', 0)), 'a');
  assert.equal(text(run(F.toggleUnorderedList, '- [x] a', 0)), '- a');
  assert.equal(text(run(F.toggleBlockquote, 'a\nb', 0, 3)), '> a\n> b');
  assert.equal(text(run(F.toggleBlockquote, '> a\n> b', 0, 7)), 'a\nb');
  assert.equal(text(run(F.toggleUnorderedList, '', 0)), '- ');
});

test('heading cycle goes none, H1, H2, H3, none and setHeading toggles a level', () => {
  let s = st('title', 0);
  const seen = [];
  for (let i = 0; i < 4; i++) { s = apply(s, F.cycleHeading(s)); seen.push(text(s)); }
  assert.deepEqual(seen, ['# title', '## title', '### title', 'title']);
  assert.equal(text(run(F.setHeading(2), '## x', 0)), 'x');
  assert.equal(text(run(F.setHeading(1), '## x', 0)), '# x');
});

test('code block wraps lines, optional language, and a second use inside the fence removes it', () => {
  let s = run(F.toggleCodeBlock('ts'), 'a\nb', 0, 3);
  assert.equal(text(s), '```ts\na\nb\n```');
  s = st(text(s), 7);
  assert.equal(text(apply(s, F.toggleCodeBlockPlain(s))), 'a\nb');
  const empty = run(F.toggleCodeBlockPlain, '', 0);
  assert.equal(text(empty), '```\n\n```'); assert.equal(empty.selection.main.head, 4);
});

test('insert table adds the starter on its own lines and selects the first header cell', () => {
  const s = run(F.insertTable, 'intro', 5);
  assert.equal(text(s), 'intro\n' + F.TABLE_STARTER);
  assert.equal(sel(s), 'Column A');
  assert.equal(text(run(F.insertTable, '', 0)), F.TABLE_STARTER);
});

test('clear formatting strips syntax but not technical text or fenced code', () => {
  assert.equal(F.stripMarkdown('# **Hi** `x` [a](http://b) ~~c~~'), 'Hi x a c');
  assert.equal(F.stripMarkdown('- [x] done'), 'done');
  assert.equal(F.stripMarkdown('a * b and snake_case_id and **/*.tsx'), 'a * b and snake_case_id and **/*.tsx');
  assert.equal(F.stripMarkdown('```\n**keep**\n```'), '```\n**keep**\n```');
  assert.equal(text(run(F.clearFormatting, '> **q**', 0)), 'q');
});

test('list continuation: bullets, numbers (incrementing), tasks (new one unchecked), quote, and splitting a line', () => {
  const enter = (doc, at = doc.length) => { const s = st(doc, at); return apply(s, continueMarkup(s)); };
  assert.equal(text(enter('- a')), '- a\n- ');
  assert.equal(text(enter('* a')), '* a\n* ');
  assert.equal(text(enter('1. a')), '1. a\n2. ');
  assert.equal(text(enter('9) a')), '9) a\n10) ');
  assert.equal(text(enter('- [x] a')), '- [x] a\n- [ ] ');
  assert.equal(text(enter('  - a')), '  - a\n  - ');
  assert.equal(text(enter('> a')), '> a\n> ');
  assert.equal(text(enter('- ab', 3)), '- a\n- b');
  const s = apply(st('1. a', 4), continueMarkup(st('1. a', 4)));
  assert.equal(s.selection.main.head, text(s).length);
});

test('an empty list item ends the list (or outdents when nested); plain lines just get a newline', () => {
  const enter = (doc, at = doc.length) => { const s = st(doc, at); return apply(s, continueMarkup(s)); };
  assert.equal(text(enter('- a\n- ')), '- a\n');
  assert.equal(text(enter('1. a\n2. ')), '1. a\n');
  assert.equal(text(enter('- [ ] ')), '');
  assert.equal(text(enter('- a\n  - ')), '- a\n- ');
  assert.equal(text(enter('> ')), '');
  assert.equal(text(enter('hello')), 'hello\n');
  assert.equal(text(enter('- a', 1)), '-\n a');   // caret inside the marker: plain newline
});

test('no continuation inside a fenced code block; indentation is kept there', () => {
  const doc = '```\n  - x';
  const s = st(doc, doc.length);
  assert.equal(text(apply(s, continueMarkup(s))), doc + '\n  ');
});

test('Tab indents list items only; Shift+Tab outdents; outside lists both decline so focus can move', () => {
  assert.equal(indentListItems(st('plain', 3)), null);
  assert.equal(outdentListItems(st('plain', 3)), null);
  assert.equal(text(run(indentListItems, '- a', 3)), '  - a');
  assert.equal(text(run(indentListItems, '1. a', 3)), '   1. a');
  assert.equal(text(run(outdentListItems, '  - a', 5)), '- a');
  assert.equal(outdentListItems(st('- a', 3)), null);
  assert.equal(text(run(indentListItems, '- a\n- b\nplain', 0, 13)), '  - a\n  - b\nplain');
});

test('Send gesture honors the Enter-sends preference; Shift never sends', () => {
  const ev = (o) => ({ key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...o });
  assert.equal(isSendGesture(ev({}), true), true);
  assert.equal(isSendGesture(ev({ shiftKey: true }), true), false);
  assert.equal(isSendGesture(ev({ ctrlKey: true }), true), false);
  assert.equal(isSendGesture(ev({}), false), false);
  assert.equal(isSendGesture(ev({ ctrlKey: true }), false), true);
  assert.equal(isSendGesture(ev({ metaKey: true }), false), true);
  assert.equal(isSendGesture(ev({ ctrlKey: true, shiftKey: true }), false), false);
  assert.equal(isSendGesture(ev({ key: 'a' }), true), false);
});

test('mention fragment: found at word start, excluded in code, emails and mid-word', () => {
  assert.equal(findMentionFragment('hi @Cl', 6), 'Cl');
  assert.equal(findMentionFragment('@', 1), '');
  assert.equal(findMentionFragment('(@co', 4), 'co');
  assert.equal(findMentionFragment('user@example.com', 16), null);
  assert.equal(findMentionFragment('user@', 5), null);
  assert.equal(findMentionFragment('a@b', 3), null);
  assert.equal(findMentionFragment('run `x @Claude` now', 13), null);
  assert.equal(findMentionFragment('run `x @Cl', 10), 'Cl');                    // an unclosed backtick is not code
  assert.equal(findMentionFragment('```\n@Claude\n```', 11), null);
  assert.equal(findMentionFragment('```\nx\n```\n@Cl', 14), 'Cl');
  assert.equal(findMentionFragment('``a `b @x`` c', 10), null);   // double-backtick span containing a single backtick
  assert.equal(findMentionFragment('@Claude hello', 7), 'Claude');
  assert.equal(isInsideCode('a `b` c', 4), true);
});

test('slash command line: a leading / on a single line only', () => {
  assert.equal(findSlashCommandLine('/review'), '/review');
  assert.equal(findSlashCommandLine('/help me'), '/help me');
  assert.equal(findSlashCommandLine('/a\nb'), null);
  assert.equal(findSlashCommandLine('x /help'), null);
  assert.equal(findSlashCommandLine(''), null);
});

test('HTML-only paste converts the allowlisted subset to Markdown and drops everything else', () => {
  assert.equal(htmlToMarkdown('<p>Hello <strong>bold</strong> and <em>it</em> and <code>x</code></p>'), 'Hello **bold** and *it* and `x`');
  assert.equal(htmlToMarkdown('<h1>T</h1><h2>S</h2><p>p</p>'), '# T\n\n## S\n\np');
  assert.equal(htmlToMarkdown('<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul>'), '- a\n- b\n  - c');
  assert.equal(htmlToMarkdown('<ol><li>a</li><li>b</li></ol>'), '1. a\n2. b');
  assert.equal(htmlToMarkdown('<blockquote><p>q</p></blockquote>'), '> q');
  assert.equal(htmlToMarkdown('<pre><code class="language-ts">let a = 1;\nlet b = 2;</code></pre>'), '```ts\nlet a = 1;\nlet b = 2;\n```');
  assert.equal(htmlToMarkdown('<a href="https://x.io/p?a=1">site</a> <a href="javascript:alert(1)">bad</a>'), '[site](https://x.io/p?a=1) bad');
  assert.equal(htmlToMarkdown('<script>alert(1)</script><style>p{}</style><p onclick="x()">ok &amp; &lt;b&gt;</p>'), 'ok & <b>');
  assert.equal(htmlToMarkdown('<!--StartFragment--><span style="color:red">plain</span><!--EndFragment-->'), 'plain');
  assert.equal(htmlToMarkdown('<p>a<br>b</p>'), 'a\nb');
});

test('HTML tables become readable Markdown tables', () => {
  const md = htmlToMarkdown('<table><thead><tr><th>Name</th><th>Qty</th></tr></thead><tbody><tr><td>apple</td><td>3</td></tr><tr><td>a|b</td><td></td></tr></tbody></table>');
  assert.equal(md, '| Name  | Qty |\n|-------|-----|\n| apple | 3   |\n| a\\|b  |     |');
});

test('paste classification: text/plain wins exactly; files go to the host; html only when no plain text', () => {
  const data = (o) => ({ files: o.files ?? [], types: Object.keys(o.data ?? {}), getData: t => (o.data ?? {})[t] ?? '' });
  const png = { name: 'shot.png' };
  assert.deepEqual(classifyPaste(data({ files: [png] })), { kind: 'files', files: [png] });
  assert.deepEqual(classifyPaste(data({ files: [png], data: { 'text/plain': 'cells', 'text/html': '<table></table>' } })), { kind: 'text' });
  assert.deepEqual(classifyPaste(data({ data: { 'text/plain': '**raw** `md`', 'text/html': '<b>raw</b>' } })), { kind: 'text' });
  assert.deepEqual(classifyPaste(data({ data: { 'text/html': '<b>x</b>' } })), { kind: 'html', markdown: '**x**' });
  assert.deepEqual(classifyPaste(data({})), { kind: 'text' });
});

// ---- raw preservation ------------------------------------------------------------------------------------------

const LITERALS = [
  'Please update `App.tsx` and preserve **all existing behavior**.', 'C:\\Users\\Sam\\Documents', 'D:\\Projects\\Shop', '$HOME', '$env:PATH',
  'SELECT * FROM messages;', 'snake_case_identifier', '__dirname', 'user@example.com', '@Claude', '@Codex', '@GPT', '/help', '/review', 'npm run build',
  '**/*.tsx', '#123', 'C#', 'C++', 'a * b', '5 < 10', '$39.99',
];
const hasNode = (s, names) => { let hit = false; syntaxTree(s).iterate({ enter: n => { if (names.includes(n.name)) hit = true; } }); return hit; };

test('literal technical strings round-trip byte for byte through typing and replacement', () => {
  for (const lit of LITERALS) {
    let s = EditorState.create({ doc: '', extensions: [markdown({ base: markdownLanguage })] });
    for (const ch of lit) s = s.update({ changes: { from: s.doc.length, insert: ch }, selection: { anchor: s.doc.length + 1 }, userEvent: 'input.type' }).state;
    assert.equal(s.doc.toString(), lit);
    s = s.update({ changes: { from: 0, to: s.doc.length, insert: lit } }).state;
    assert.equal(s.doc.toString(), lit);
  }
});

test('literal strings acquire no emphasis, heading, list or hidden delimiters, wherever the caret is', () => {
  const plain = LITERALS.filter(l => !l.includes('`'));
  for (const lit of plain) {
    const s = st(lit, 0);
    assert.equal(hasNode(s, ['Emphasis', 'StrongEmphasis', 'ATXHeading1', 'BulletList', 'OrderedList', 'Strikethrough']), false, lit);
    for (const caret of [[], [{ from: 0, to: 0 }], [{ from: lit.length, to: lit.length }]]) {
      const d = buildDecorations(s, [{ from: 0, to: lit.length }], caret);
      const hidden = []; d.replaced.between(0, lit.length, (f, t) => { hidden.push([f, t]); });
      assert.deepEqual(hidden, [], lit);
    }
  }
});

test('the sample sentence formats (bold, code) but hides delimiters only while the caret is away', () => {
  const lit = LITERALS[0];
  const s = st(lit, 0);
  const away = []; buildDecorations(s, [{ from: 0, to: lit.length }], [{ from: 0, to: 0 }]).replaced.between(0, lit.length, (f, t) => { away.push(lit.slice(f, t)); });
  assert.deepEqual(away, ['`', '`', '**', '**']);
  const inBold = lit.indexOf('all') + 1;
  const near = []; buildDecorations(s, [{ from: 0, to: lit.length }], [{ from: inBold, to: inBold }]).replaced.between(0, lit.length, (f, t) => { near.push(lit.slice(f, t)); });
  assert.deepEqual(near, ['`', '`']);   // bold delimiters revealed, inline code still hidden
});

test('nothing formats inside fenced code and no delimiters hide there', () => {
  const doc = '```ts\nconst a = **b** + `c` + @Claude;\n```\n\n**real**';
  const s = st(doc, 0);
  const hidden = []; buildDecorations(s, [{ from: 0, to: doc.length }], []).replaced.between(0, doc.length, (f, t) => { hidden.push(doc.slice(f, t)); });
  assert.deepEqual(hidden, ['**', '**']);
  assert.equal(hidden.length, 2);
});

test('task markers and bullets render as widgets while the caret is off their line; headings hide their # marks', () => {
  const doc = '# Title\n\n- [ ] todo\n- item';
  const s = st(doc, 0);
  const out = []; buildDecorations(s, [{ from: 0, to: doc.length }], [{ from: doc.length, to: doc.length }]).replaced.between(0, doc.length, (f, t) => { out.push(doc.slice(f, t)); });
  assert.deepEqual(out, ['# ', '- ', '[ ]']);   // bullet of the touched last line stays raw
});

test('a markdown table, rule and link parse and decorate without errors', () => {
  const doc = '| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n\n[t](http://u)';
  const s = st(doc, 0);
  const d = buildDecorations(s, [{ from: 0, to: doc.length }], []);
  let n = 0; d.all.between(0, doc.length, () => { n++; });
  assert.ok(n > 8);
});
