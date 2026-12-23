// Live Markdown formatting for the composer. The document stays raw Markdown; this only decorates the view:
// styled spans, line classes, and replace decorations that hide delimiters of completed constructs. A construct whose
// extent the selection touches (or, for line-level marks, whose line the caret is on) shows its delimiters instead.
// Only the visible ranges are walked, so cost follows the viewport, not the draft length.
import { syntaxTree } from '@codemirror/language';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';

export interface Span { from: number; to: number }

class BulletWidget extends WidgetType {
  eq(o: WidgetType) { return o instanceof BulletWidget; }
  toDOM() { const s = document.createElement('span'); s.className = 'cm-md-bullet'; s.textContent = '\u2022'; return s; }
}
class CheckWidget extends WidgetType {
  checked: boolean;
  constructor(checked: boolean) { super(); this.checked = checked; }
  eq(o: WidgetType) { return o instanceof CheckWidget && o.checked === this.checked; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-md-check' + (this.checked ? ' cm-md-checked' : '');
    s.setAttribute('role', 'checkbox'); s.setAttribute('aria-checked', String(this.checked)); s.setAttribute('aria-label', this.checked ? 'Task, done' : 'Task, not done');
    return s;
  }
  ignoreEvent() { return false; }   // let the mousedown reach toggleTaskOnClick
}

const HIDE = Decoration.replace({});
const BULLET = Decoration.replace({ widget: new BulletWidget() });
const CHECK = [Decoration.replace({ widget: new CheckWidget(false) }), Decoration.replace({ widget: new CheckWidget(true) })];
const markCache = new Map<string, Decoration>(), lineCache = new Map<string, Decoration>();
const mark = (c: string) => { let d = markCache.get(c); if (!d) markCache.set(c, d = Decoration.mark({ class: c })); return d; };
const lineDeco = (c: string) => { let d = lineCache.get(c); if (!d) lineCache.set(c, d = Decoration.line({ class: c })); return d; };

export interface Built { all: DecorationSet; replaced: DecorationSet }

/** Decorations for `ranges` of the document given the current selection (empty array = nothing revealed). Pure. */
export function buildDecorations(state: EditorState, ranges: readonly Span[], selection: readonly Span[]): Built {
  const doc = state.doc;
  const out: Range<Decoration>[] = [], replaced: Range<Decoration>[] = [];
  const lines = new Set<string>();
  const touches = (f: number, t: number) => selection.some(r => r.from <= t && r.to >= f);
  // Inline marks reveal their delimiters only while the caret is inside the span: typing the closing mark collapses it at once, and arrowing back in shows it again.
  const within = (f: number, t: number) => selection.some(r => r.from < t && r.to > f);
  const lineTouched = (pos: number) => { const l = doc.lineAt(pos); return touches(l.from, l.to); };
  const add = (f: number, t: number, cls: string) => { if (t > f) out.push(mark(cls).range(f, t)); };
  // Replace decorations from a plugin may not cross a line break.
  const hide = (f: number, t: number, deco: Decoration = HIDE) => {
    if (t <= f || doc.lineAt(f).to < t) return;
    const r = deco.range(f, t); out.push(r); replaced.push(r);
  };
  const lineAdd = (pos: number, cls: string) => {
    const l = doc.lineAt(pos), key = cls + '@' + l.from;
    if (!lines.has(key)) { lines.add(key); out.push(lineDeco(cls).range(l.from)); }
  };
  const eachLine = (f: number, t: number, within: Span, fn: (lineFrom: number, i: number, last: boolean) => void) => {
    const a = doc.lineAt(f), b = doc.lineAt(t);
    for (let n = Math.max(a.number, doc.lineAt(within.from).number); n <= Math.min(b.number, doc.lineAt(within.to).number); n++) fn(doc.line(n).from, n - a.number, n === b.number);
  };
  const text = (f: number, t: number) => doc.sliceString(f, t);

  const tree = syntaxTree(state);
  for (const range of ranges) {
    tree.iterate({
      from: range.from, to: range.to,
      enter: node => {
        const name = node.name;
        switch (name) {
          case 'StrongEmphasis': add(node.from, node.to, 'cm-md-strong'); return;
          case 'Emphasis': add(node.from, node.to, 'cm-md-em'); return;
          case 'Strikethrough': add(node.from, node.to, 'cm-md-strike'); return;
          case 'EmphasisMark': case 'StrikethroughMark': {
            const p = node.node.parent;
            if (p && !within(p.from, p.to)) hide(node.from, node.to); else add(node.from, node.to, 'cm-md-delim');
            return;
          }
          case 'InlineCode': {
            add(node.from, node.to, 'cm-md-code');
            const s = text(node.from, node.to);
            const n = /^`+/.exec(s)?.[0].length ?? 0;
            if (n * 2 < s.length) {
              if (within(node.from, node.to)) { add(node.from, node.from + n, 'cm-md-delim'); add(node.to - n, node.to, 'cm-md-delim'); }
              else { hide(node.from, node.from + n); hide(node.to - n, node.to); }
            }
            return false;
          }
          case 'ATXHeading1': case 'ATXHeading2': case 'ATXHeading3': case 'ATXHeading4': case 'ATXHeading5': case 'ATXHeading6':
            eachLine(node.from, node.to, range, f => lineAdd(f, 'cm-md-h' + name.slice(-1)));
            return;
          case 'SetextHeading1': case 'SetextHeading2':
            eachLine(node.from, node.to, range, (f, _i, last) => { if (!last) lineAdd(f, 'cm-md-h' + name.slice(-1)); });
            return;
          case 'HeaderMark': {
            const p = node.node.parent;
            if (p && p.name.startsWith('ATX') && node.from === p.from && p.to > node.to && !lineTouched(node.from)) {
              hide(node.from, node.to + (text(node.to, node.to + 1) === ' ' ? 1 : 0));
            } else add(node.from, node.to, 'cm-md-delim');
            return;
          }
          case 'Blockquote': eachLine(node.from, node.to, range, f => lineAdd(f, 'cm-md-quote')); return;
          case 'QuoteMark':
            if (lineTouched(node.from)) add(node.from, node.to, 'cm-md-delim');
            else hide(node.from, node.to + (text(node.to, node.to + 1) === ' ' ? 1 : 0));
            return;
          case 'ListMark': {
            const list = node.node.parent?.parent;
            if (list?.name === 'BulletList') {
              const task = node.node.nextSibling?.name === 'Task';
              if (lineTouched(node.from)) add(node.from, node.to, 'cm-md-delim');
              else if (task) hide(node.from, node.to + (text(node.to, node.to + 1) === ' ' ? 1 : 0));
              else hide(node.from, node.to, BULLET);
            } else add(node.from, node.to, 'cm-md-listmark');
            return;
          }
          case 'Task': {
            if (/^\[[xX]\]/.test(text(node.from, node.from + 3))) add(node.from + 3, node.to, 'cm-md-done');
            return;
          }
          case 'TaskMarker': {
            const checked = /[xX]/.test(text(node.from, node.to));
            if (lineTouched(node.from)) add(node.from, node.to, 'cm-md-delim');
            else hide(node.from, node.to, CHECK[checked ? 1 : 0]);
            return;
          }
          case 'FencedCode': case 'CodeBlock':
            eachLine(node.from, node.to, range, (f, i, last) => lineAdd(f, 'cm-md-fence' + (i === 0 ? ' cm-md-fence-first' : '') + (last ? ' cm-md-fence-last' : '')));
            return;
          case 'CodeMark': case 'CodeInfo': add(node.from, node.to, 'cm-md-fence-mark'); return;
          case 'Table': eachLine(node.from, node.to, range, (f, i) => lineAdd(f, 'cm-md-table' + (i === 0 ? ' cm-md-table-head' : ''))); return;
          case 'TableDelimiter': add(node.from, node.to, 'cm-md-table-delim'); return;
          case 'HorizontalRule':
            lineAdd(node.from, 'cm-md-hr');
            if (!lineTouched(node.from)) add(node.from, node.to, 'cm-md-hr-text');
            return;
          case 'Image': add(node.from, node.to, 'cm-md-image'); return;
          case 'Link': {
            const marks: Span[] = [];
            for (let c = node.node.firstChild; c; c = c.nextSibling) if (c.name === 'LinkMark') marks.push({ from: c.from, to: c.to });
            const inline = marks.length === 4 && text(marks[0].from, marks[0].to) === '[' && text(marks[1].from, marks[1].to) === ']' && text(marks[2].from, marks[2].to) === '(';
            if (!inline) { add(node.from, node.to, 'cm-md-link'); return; }
            add(marks[0].to, marks[1].from, 'cm-md-link');
            if (touches(node.from, node.to)) { for (const m of marks) add(m.from, m.to, 'cm-md-delim'); add(marks[2].to, marks[3].from, 'cm-md-url'); }
            else { hide(marks[0].from, marks[0].to); hide(marks[1].from, node.to); }
            return;
          }
        }
      },
    });
  }
  return { all: Decoration.set(out, true), replaced: Decoration.set(replaced, true) };
}

const live = ViewPlugin.fromClass(class {
  built: Built;
  constructor(view: EditorView) { this.built = this.build(view); }
  update(u: ViewUpdate) {
    // Rebuild only when something that changes the output changed: text, viewport, selection/focus, or a parse step.
    if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.built = this.build(u.view);
  }
  build(view: EditorView): Built {
    // An unfocused editor reveals nothing, like a finished message.
    const sel = view.hasFocus ? view.state.selection.ranges.map(r => ({ from: r.from, to: r.to })) : [];
    return buildDecorations(view.state, view.visibleRanges, sel);
  }
}, {
  decorations: v => v.built.all,
  provide: p => EditorView.atomicRanges.of(view => view.plugin(p)?.built.replaced ?? Decoration.none),
});

/** Click on a rendered task checkbox toggles `[ ]` / `[x]` in the Markdown text. */
const toggleTaskOnClick = EditorView.domEventHandlers({
  mousedown(event, view) {
    const el = event.target instanceof Element ? event.target.closest('.cm-md-check') : null;
    if (!el || view.state.readOnly) return false;
    const pos = view.posAtDOM(el);
    const at = [pos, pos - 1, pos + 1].find(p => p >= 0 && /^\[[ xX]\]$/.test(view.state.sliceDoc(p, p + 3)));
    if (at === undefined) return false;
    const checked = view.state.sliceDoc(at + 1, at + 2) !== ' ';
    view.dispatch({ changes: { from: at + 1, to: at + 2, insert: checked ? ' ' : 'x' }, userEvent: 'input.toggle' });
    event.preventDefault();
    return true;
  },
});

/** The live-formatting extension. Reconfigure to [] for source mode. */
export function markdownDecorations() { return [live, toggleTaskOnClick]; }
