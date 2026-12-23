// Markdown formatting commands for the composer. Each builder is a pure function of an EditorState that returns a
// TransactionSpec (or null), so it can be tested without a DOM; asCommand() adapts one to a CodeMirror command.
// The document is always raw Markdown: every command only inserts or removes Markdown characters.
import { EditorSelection } from '@codemirror/state';
import type { ChangeSpec, EditorState, SelectionRange, TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

export type FormatBuilder = (state: EditorState) => TransactionSpec | null;

export type ComposerCommandId =
  | 'bold' | 'italic' | 'strike' | 'code' | 'codeBlock' | 'heading' | 'bullets' | 'numbered' | 'tasks' | 'quote'
  | 'link' | 'table' | 'clear';

// ---- inline wrappers -------------------------------------------------------------------------------------------

type Seg = { from: number; to: number };
type WrapState = 'inside' | 'around' | 'none';

// Non-blank, whitespace-trimmed pieces of a range, one per line: wrapping `**a b **` would not parse as bold, and
// emphasis cannot span a blank line, so each line is wrapped on its own.
function segments(state: EditorState, range: { from: number; to: number }): Seg[] {
  const out: Seg[] = [];
  const doc = state.doc;
  let pos = range.from;
  while (pos <= range.to) {
    const line = doc.lineAt(pos);
    const a = Math.max(line.from, range.from), b = Math.min(line.to, range.to);
    const t = doc.sliceString(a, b);
    const lead = t.length - t.trimStart().length, trail = t.length - t.trimEnd().length;
    if (lead < t.length) out.push({ from: a + lead, to: b - trail });
    pos = line.to + 1;
  }
  return out;
}

// A run of N marker characters means different things per marker: a `*` run of 1 is italic, 2 bold, 3 both.
function runOk(run: number, marker: string): boolean {
  const ch = marker[0];
  if (marker.length === 1 && (ch === '*' || ch === '_')) return run % 2 === 1;
  return run >= marker.length;
}
function runBefore(state: EditorState, pos: number, ch: string): number {
  let n = 0;
  while (pos - n > 0 && state.doc.sliceString(pos - n - 1, pos - n) === ch) n++;
  return n;
}
function runAfter(state: EditorState, pos: number, ch: string): number {
  let n = 0;
  while (pos + n < state.doc.length && state.doc.sliceString(pos + n, pos + n + 1) === ch) n++;
  return n;
}

function wrapState(state: EditorState, seg: Seg, marker: string): WrapState {
  const ch = marker[0];
  const text = state.doc.sliceString(seg.from, seg.to);
  const lead = text.length - text.replace(new RegExp('^' + escapeRe(ch) + '+'), '').length;
  const trail = text.length - text.replace(new RegExp(escapeRe(ch) + '+$'), '').length;
  if (lead > 0 && trail > 0 && lead + trail < text.length && runOk(Math.min(lead, trail), marker)) return 'inside';
  const before = runBefore(state, seg.from, ch), after = runAfter(state, seg.to, ch);
  if (before > 0 && after > 0 && runOk(Math.min(before, after), marker)) return 'around';
  return 'none';
}
function escapeRe(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** Toggle an inline marker (`**`, `*`, `~~`, backtick) around each selection; repeating removes it again. */
export function toggleWrap(marker: string): FormatBuilder {
  return state => {
    const len = marker.length;
    const changes: { from: number; to: number; insert: string }[] = [];
    type Plan = { empty: boolean; pos: number; segs: { seg: Seg; st: WrapState }[]; remove?: boolean };
    const plans: Plan[] = state.selection.ranges.map(range => {
      const segs = segments(state, range).map(seg => ({ seg, st: wrapState(state, seg, marker) }));
      if (!segs.length) {
        // Nothing to wrap: toggle an empty pair around the caret, or insert one.
        const pos = range.to;
        const inPair = state.doc.sliceString(pos - len, pos) === marker && state.doc.sliceString(pos, pos + len) === marker;
        return { empty: true, pos, segs, remove: inPair };
      }
      return { empty: false, pos: range.to, segs };
    });
    for (const p of plans) {
      if (p.empty) {
        if (p.remove) { changes.push({ from: p.pos - len, to: p.pos, insert: '' }, { from: p.pos, to: p.pos + len, insert: '' }); }
        else changes.push({ from: p.pos, to: p.pos, insert: marker + marker });
        continue;
      }
      const unwrap = p.segs.every(s => s.st !== 'none');
      for (const { seg, st } of p.segs) {
        if (unwrap) {
          if (st === 'inside') changes.push({ from: seg.from, to: seg.from + len, insert: '' }, { from: seg.to - len, to: seg.to, insert: '' });
          else changes.push({ from: seg.from - len, to: seg.from, insert: '' }, { from: seg.to, to: seg.to + len, insert: '' });
        } else if (st === 'none') {
          changes.push({ from: seg.from, to: seg.from, insert: marker }, { from: seg.to, to: seg.to, insert: marker });
        }
      }
    }
    changes.sort((a, b) => a.from - b.from || a.to - b.to);
    const cs = state.changes(changes);
    // Keep the inner text selected so the same shortcut toggles it back.
    const ranges = plans.map(p => {
      if (p.empty) return EditorSelection.cursor(cs.mapPos(p.pos, -1) + (p.remove ? -len : len));
      const unwrap = p.segs.every(s => s.st !== 'none');
      const first = p.segs[0], last = p.segs[p.segs.length - 1];
      const innerFrom = unwrap && first.st === 'inside' ? first.seg.from + len : first.seg.from;
      const innerTo = unwrap && last.st === 'inside' ? last.seg.to - len : last.seg.to;
      return EditorSelection.range(cs.mapPos(innerFrom, 1), cs.mapPos(innerTo, -1));
    });
    return { changes: cs, selection: EditorSelection.create(ranges, state.selection.mainIndex), userEvent: 'format.inline', scrollIntoView: true };
  };
}

export const toggleBold = toggleWrap('**');
export const toggleItalic = toggleWrap('*');
export const toggleStrikethrough = toggleWrap('~~');

/** Inline code. A selection that itself contains backticks gets a longer fence, as CommonMark requires. */
export const toggleInlineCode: FormatBuilder = state => {
  const sel = state.selection.main;
  const text = state.doc.sliceString(sel.from, sel.to);
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map(s => s.length));
  if (longest > 0 && !/^`.*`$/s.test(text.trim())) {
    const fence = '`'.repeat(longest + 1);
    return { changes: { from: sel.from, to: sel.to, insert: `${fence} ${text} ${fence}` }, selection: EditorSelection.cursor(sel.from + text.length + 2 * fence.length + 2), userEvent: 'format.inline' };
  }
  return toggleWrap('`')(state);
};

// ---- links -----------------------------------------------------------------------------------------------------

const LINK_RE = /(!?)\[([^\]\n]*)\]\(([^)\n]*)\)/g;

/** The inline link `[text](url)` that contains [from, to] on one line, if any. */
export function linkAt(state: EditorState, from: number, to: number) {
  const line = state.doc.lineAt(from);
  LINK_RE.lastIndex = 0;
  for (let m = LINK_RE.exec(line.text); m; m = LINK_RE.exec(line.text)) {
    if (m[1]) continue;   // an image, not a link
    const start = line.from + m.index, end = start + m[0].length;
    if (start <= from && to <= end) {
      const urlTo = end - 1, urlFrom = urlTo - m[3].length;
      return { from: start, to: end, urlFrom, urlTo };
    }
  }
  return null;
}

/** Ctrl+K: wrap the selection as [text](url) and select the url part, or select the url of the link under the caret. */
export const insertLink: FormatBuilder = state => {
  const sel = state.selection.main;
  const existing = linkAt(state, sel.from, sel.to);
  if (existing) return { selection: EditorSelection.range(existing.urlFrom, existing.urlTo), userEvent: 'format.link', scrollIntoView: true };
  const text = state.doc.sliceString(sel.from, sel.to);
  if (!text.trim()) {
    const at = sel.to;
    return { changes: { from: at, to: at, insert: '[text](url)' }, selection: EditorSelection.range(at + 1, at + 5), userEvent: 'format.link', scrollIntoView: true };
  }
  if (/^https?:\/\/\S+$/i.test(text.trim())) {
    // A selected URL becomes the target; the caret waits in the empty text.
    return { changes: { from: sel.from, to: sel.to, insert: `[](${text.trim()})` }, selection: EditorSelection.cursor(sel.from + 1), userEvent: 'format.link', scrollIntoView: true };
  }
  const urlFrom = sel.from + 1 + text.length + 2;
  return { changes: [{ from: sel.from, insert: '[' }, { from: sel.to, insert: '](url)' }], selection: EditorSelection.range(urlFrom, urlFrom + 3), userEvent: 'format.link', scrollIntoView: true };
};

// ---- line prefixes ---------------------------------------------------------------------------------------------

const RE_TASK = /^(\s*)[-*+]\s+\[[ xX]\]\s+/;
const RE_BULLET = /^(\s*)[-*+]\s+(?!\[[ xX]\]\s)/;
const RE_ORDERED = /^(\s*)\d{1,9}[.)]\s+/;
const RE_LIST_ANY = /^(\s*)(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d{1,9}[.)]\s+)/;
const RE_QUOTE = /^(\s*)>[ \t]?/;
const RE_HEADING = /^(#{1,6})[ \t]+/;
const RE_FENCE = /^\s{0,3}(`{3,}|~{3,})/;

/** Line numbers touched by the selection (a range ending at the start of a line does not include that line). */
function touchedLines(state: EditorState): number[] {
  const seen = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    let b = state.doc.lineAt(r.to).number;
    if (!r.empty && b > a && state.doc.line(b).from === r.to) b--;
    for (let n = a; n <= b; n++) seen.add(n);
  }
  return [...seen].sort((x, y) => x - y);
}

/** Lines a block command applies to: the non-blank touched lines, or the first touched line when all are blank. */
function targetLines(state: EditorState): { from: number; to: number; text: string }[] {
  const all = touchedLines(state).map(n => state.doc.line(n));
  const solid = all.filter(l => l.text.trim());
  return (solid.length ? solid : all.slice(0, 1)).map(l => ({ from: l.from, to: l.to, text: l.text }));
}

function prefixBuilder(kind: 'bullets' | 'numbered' | 'tasks' | 'quote'): FormatBuilder {
  const own = { bullets: RE_BULLET, numbered: RE_ORDERED, tasks: RE_TASK, quote: RE_QUOTE }[kind];
  return state => {
    const lines = targetLines(state);
    if (!lines.length) return null;
    const all = lines.every(l => own.test(l.text));
    const changes: ChangeSpec[] = [];
    let n = 0;
    for (const l of lines) {
      const m = own.exec(l.text);
      if (all) {
        const indent = m![1] ?? '';
        changes.push({ from: l.from + indent.length, to: l.from + m![0].length, insert: '' });
        continue;
      }
      if (kind === 'quote') { changes.push({ from: l.from, insert: '> ' }); continue; }
      n++;
      const other = RE_LIST_ANY.exec(l.text);
      const indent = other ? other[1] : /^\s*/.exec(l.text)![0];
      const cut = other ? other[0].length : indent.length;
      const marker = kind === 'bullets' ? '- ' : kind === 'tasks' ? '- [ ] ' : `${n}. `;
      changes.push({ from: l.from + indent.length, to: l.from + cut, insert: marker });
    }
    const cs = state.changes(changes);
    return { changes: cs, selection: state.selection.map(cs, 1), userEvent: 'format.block', scrollIntoView: true };
  };
}
export const toggleUnorderedList = prefixBuilder('bullets');
export const toggleOrderedList = prefixBuilder('numbered');
export const toggleTaskList = prefixBuilder('tasks');
export const toggleBlockquote = prefixBuilder('quote');

/** Set heading `level` on the touched lines, or remove it when the first line already has that level. */
export function setHeading(level: number): FormatBuilder {
  return state => {
    const lines = targetLines(state);
    if (!lines.length) return null;
    const cur = RE_HEADING.exec(lines[0].text)?.[1].length ?? 0;
    const next = cur === level ? 0 : level;
    const changes = lines.map(l => {
      const m = RE_HEADING.exec(l.text);
      return { from: l.from, to: l.from + (m ? m[0].length : 0), insert: next ? '#'.repeat(next) + ' ' : '' };
    });
    const cs = state.changes(changes);
    return { changes: cs, selection: state.selection.map(cs, 1), userEvent: 'format.block', scrollIntoView: true };
  };
}

/** Cycle none -> H1 -> H2 -> H3 -> none from the first touched line. */
export const cycleHeading: FormatBuilder = state => {
  const lines = targetLines(state);
  if (!lines.length) return null;
  const cur = RE_HEADING.exec(lines[0].text)?.[1].length ?? 0;
  const next = cur >= 3 ? 0 : cur + 1;
  const changes = lines.map(l => {
    const m = RE_HEADING.exec(l.text);
    return { from: l.from, to: l.from + (m ? m[0].length : 0), insert: next ? '#'.repeat(next) + ' ' : '' };
  });
  const cs = state.changes(changes);
  return { changes: cs, selection: state.selection.map(cs, 1), userEvent: 'format.block', scrollIntoView: true };
};

// ---- fenced code -----------------------------------------------------------------------------------------------

/** True when `pos` is on or inside a fenced code block (scans fence lines; cheap enough for a composer draft). */
export function isInFencedCode(state: EditorState, pos: number): boolean {
  return fenceBlockAt(state, pos) !== null;
}

/** The [open line, close line] numbers of the fenced block containing `pos`; close is null for an unclosed fence. */
export function fenceBlockAt(state: EditorState, pos: number): { open: number; close: number | null } | null {
  const target = state.doc.lineAt(pos).number;
  let open = 0, marker = '';
  for (let n = 1; n <= state.doc.lines; n++) {
    const m = RE_FENCE.exec(state.doc.line(n).text);
    if (!open) {
      if (m) { open = n; marker = m[1]; }
      if (n === target && open) return { open, close: closeOf(state, open, marker) };
      continue;
    }
    const closes = m && m[1][0] === marker[0] && m[1].length >= marker.length && !state.doc.line(n).text.replace(RE_FENCE, '').trim();
    if (closes) {
      if (target >= open && target <= n) return { open, close: n };
      open = 0;
    } else if (n === target) return { open, close: closeOf(state, open, marker) };
  }
  return null;
}
function closeOf(state: EditorState, open: number, marker: string): number | null {
  for (let n = open + 1; n <= state.doc.lines; n++) {
    const text = state.doc.line(n).text, m = RE_FENCE.exec(text);
    if (m && m[1][0] === marker[0] && m[1].length >= marker.length && !text.replace(RE_FENCE, '').trim()) return n;
  }
  return null;
}

/** Wrap the selected lines in a fence (with an optional language), or remove the fence the caret is inside. */
export function toggleCodeBlock(lang = ''): FormatBuilder {
  return state => {
    const sel = state.selection.main, doc = state.doc;
    const block = fenceBlockAt(state, sel.head);
    if (block) {
      const open = doc.line(block.open), close = block.close ? doc.line(block.close) : null;
      const changes: ChangeSpec[] = [{ from: open.from, to: Math.min(open.to + 1, doc.length), insert: '' }];
      if (close) changes.push({ from: Math.max(close.from - 1, open.to + 1), to: close.to, insert: '' });
      const cs = state.changes(changes);
      return { changes: cs, selection: state.selection.map(cs, -1), userEvent: 'format.block' };
    }
    const fence = '```' + lang;
    if (sel.empty) {
      const line = doc.lineAt(sel.head);
      if (!line.text.trim()) {
        return { changes: { from: line.from, to: line.to, insert: fence + '\n\n```' }, selection: EditorSelection.cursor(line.from + fence.length + 1), userEvent: 'format.block', scrollIntoView: true };
      }
      return { changes: { from: line.to, insert: '\n' + fence + '\n\n```' }, selection: EditorSelection.cursor(line.to + fence.length + 2), userEvent: 'format.block', scrollIntoView: true };
    }
    const a = doc.lineAt(sel.from), bLine = doc.lineAt(sel.to);
    const b = bLine.from === sel.to && bLine.number > a.number ? doc.line(bLine.number - 1) : bLine;
    return {
      changes: [{ from: a.from, insert: fence + '\n' }, { from: b.to, insert: '\n```' }],
      selection: EditorSelection.cursor(a.from + fence.length + 1 + (b.to - a.from) + 4),
      userEvent: 'format.block', scrollIntoView: true,
    };
  };
}
export const toggleCodeBlockPlain = toggleCodeBlock('');

// ---- table -----------------------------------------------------------------------------------------------------

export const TABLE_STARTER = '| Column A | Column B |\n|----------|----------|\n|          |          |';

/** Insert the starter table on its own lines after the caret and select its first header cell. */
export const insertTable: FormatBuilder = state => {
  const at = state.selection.main.to, doc = state.doc;
  const before = at > 0 && doc.sliceString(at - 1, at) !== '\n' ? '\n' : '';
  const after = at < doc.length && doc.sliceString(at, at + 1) !== '\n' ? '\n' : '';
  const start = at + before.length + 2;
  return { changes: { from: at, insert: before + TABLE_STARTER + after }, selection: EditorSelection.range(start, start + 8), userEvent: 'format.block', scrollIntoView: true };
};

// ---- clear formatting ------------------------------------------------------------------------------------------

/** Strip Markdown syntax from text, line by line, leaving fenced code untouched. Conservative: needs flanking text. */
export function stripMarkdown(text: string): string {
  let inFence = false;
  return text.split('\n').map(line => {
    if (RE_FENCE.test(line)) { inFence = !inFence; return line; }
    if (inFence) return line;
    let s = line.replace(/^(\s*)(?:#{1,6}[ \t]+|(?:>[ \t]?)+)/, '$1').replace(/^(\s*)(?:[-*+][ \t]+\[[ xX]\][ \t]+|[-*+][ \t]+|\d{1,9}[.)][ \t]+)/, '$1');
    s = s.replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
      .replace(/(`+)([^`\n]+?)\1/g, '$2')
      .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '$1')
      .replace(/(?<![\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*])/g, '$1')
      .replace(/(?<!\w)__(?=\S)(.+?)(?<=\S)__(?!\w)/g, '$1')
      .replace(/(?<![\w])_(?=\S)([^_\n]+?)(?<=\S)_(?![\w])/g, '$1')
      .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '$1');
    return s;
  }).join('\n');
}

/** Remove Markdown syntax from the selection, or from the caret's line when nothing is selected. */
export const clearFormatting: FormatBuilder = state => {
  const changes: { from: number; to: number; insert: string }[] = [];
  for (const r of state.selection.ranges) {
    let from = r.from, to = r.to;
    if (r.empty) { const l = state.doc.lineAt(r.from); from = l.from; to = l.to; }
    else { from = state.doc.lineAt(from).from; to = state.doc.lineAt(to).to; }
    const text = state.doc.sliceString(from, to), out = stripMarkdown(text);
    if (out !== text) changes.push({ from, to, insert: out });
  }
  if (!changes.length) return null;
  const cs = state.changes(changes);
  return { changes: cs, selection: state.selection.map(cs, 1), userEvent: 'format.clear', scrollIntoView: true };
};

// ---- command table (single source for the keymap and the toolbar) -----------------------------------------------

export interface FormatCommandDef { id: ComposerCommandId; label: string; key?: string; build: FormatBuilder }

export const FORMAT_COMMANDS: FormatCommandDef[] = [
  { id: 'bold', label: 'Bold', key: 'Mod-b', build: toggleBold },
  { id: 'italic', label: 'Italic', key: 'Mod-i', build: toggleItalic },
  { id: 'strike', label: 'Strikethrough', key: 'Mod-Shift-x', build: toggleStrikethrough },
  { id: 'code', label: 'Inline code', key: 'Mod-e', build: toggleInlineCode },
  { id: 'codeBlock', label: 'Code block', key: 'Mod-Shift-m', build: toggleCodeBlockPlain },
  { id: 'heading', label: 'Heading', key: 'Mod-Shift-h', build: cycleHeading },
  { id: 'bullets', label: 'Bulleted list', key: 'Mod-Shift-8', build: toggleUnorderedList },
  { id: 'numbered', label: 'Numbered list', key: 'Mod-Shift-7', build: toggleOrderedList },
  { id: 'tasks', label: 'Task list', key: 'Mod-Shift-6', build: toggleTaskList },
  { id: 'quote', label: 'Quote', key: 'Mod-Shift-9', build: toggleBlockquote },
  { id: 'link', label: 'Link', key: 'Mod-k', build: insertLink },
  { id: 'table', label: 'Insert table', build: insertTable },
  { id: 'clear', label: 'Clear formatting', key: 'Mod-\\', build: clearFormatting },
];

/** Adapt a builder to a CodeMirror command. Always claims the key (so the browser does not act on it). */
export function asCommand(build: FormatBuilder): (view: EditorView) => boolean {
  return view => {
    if (view.state.readOnly) return true;
    const spec = build(view.state);
    if (spec) view.dispatch(spec);
    return true;
  };
}

/** Run a command by id (toolbar, handle). Returns false for an unknown id. */
export function runFormatCommand(view: EditorView, id: ComposerCommandId): boolean {
  const def = FORMAT_COMMANDS.find(c => c.id === id);
  return def ? asCommand(def.build)(view) : false;
}

/** "Mod-Shift-8" -> "Ctrl+Shift+8" (or the Mac symbols). */
export function shortcutLabel(key: string, mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)): string {
  const parts = key.split('-');
  return parts.map(p => p === 'Mod' ? (mac ? '\u2318' : 'Ctrl') : p === 'Shift' ? (mac ? '\u21E7' : 'Shift') : p.length === 1 ? p.toUpperCase() : p).join(mac ? '' : '+');
}

export type { SelectionRange };
