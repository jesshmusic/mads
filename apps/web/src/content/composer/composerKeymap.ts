// Key handling for the composer: the host's key hook, Send vs Newline, list continuation, list indent, and the
// formatting shortcuts. Order matters: the host hook and Send run first (domEventHandlers at the highest precedence),
// then this keymap, then the standard editing keys.
import { EditorSelection } from '@codemirror/state';
import type { EditorState, Extension, TransactionSpec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import { deleteMarkupBackward } from '@codemirror/lang-markdown';
import { FORMAT_COMMANDS, asCommand, isInFencedCode } from './formattingCommands.ts';
import type { FormatBuilder } from './formattingCommands.ts';

// ---- list continuation -----------------------------------------------------------------------------------------

const LIST = /^([ \t]*)((?:>[ \t]?)*)([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?/;
const QUOTE_ONLY = /^([ \t]*)((?:>[ \t]?)+)/;
const STEP_BULLET = 2, STEP_ORDERED = 3;   // spaces added by Tab; Shift+Tab removes the same

/** Enter/Shift+Enter: continue a bullet, number, task or quote; an empty item ends (or outdents) it. Pure. */
export const continueMarkup: FormatBuilder = state => {
  const spec = state.changeByRange(range => {
    const doc = state.doc;
    const line = doc.lineAt(range.from), lineTo = doc.lineAt(range.to);
    const col = range.from - line.from;
    const inFence = isInFencedCode(state, range.from);
    const plain = () => {
      // Plain newline; inside code keep the indentation so pasted/typed code stays aligned.
      const indent = inFence ? /^[ \t]*/.exec(line.text)![0].slice(0, col) : '';
      return { changes: { from: range.from, to: range.to, insert: '\n' + indent }, range: EditorSelection.cursor(range.from + 1 + indent.length) };
    };
    if (inFence) return plain();
    const m = LIST.exec(line.text);
    const after = doc.sliceString(range.to, lineTo.to);
    if (m && col >= m[0].length) {
      const before = line.text.slice(m[0].length, col);
      const [, indent, quote, indent2, bullet, num, delim, gap, task] = m;
      if (!before.trim() && !after.trim()) {
        const lead = indent + indent2;
        if (lead.length) {
          // Empty nested item: outdent one level instead of leaving the list.
          const cut = Math.min(bullet ? STEP_BULLET : STEP_ORDERED, indent2.length ? indent2.length : indent.length);
          const at = line.from + (indent2.length ? indent.length + quote.length : 0);
          return { changes: { from: at, to: at + cut, insert: '' }, range: EditorSelection.cursor(range.from - cut) };
        }
        const keep = quote;   // leaving a quoted list keeps the quote
        return { changes: { from: line.from, to: lineTo.to, insert: keep }, range: EditorSelection.cursor(line.from + keep.length) };
      }
      const marker = bullet ? bullet : `${Number(num) + 1}${delim}`;
      const prefix = indent + quote + indent2 + marker + gap + (task ? '[ ] ' : '');
      return { changes: { from: range.from, to: range.to, insert: '\n' + prefix }, range: EditorSelection.cursor(range.from + 1 + prefix.length) };
    }
    const q = !m ? QUOTE_ONLY.exec(line.text) : null;
    if (q && col >= q[0].length) {
      const before = line.text.slice(q[0].length, col);
      if (!before.trim() && !after.trim()) return { changes: { from: line.from, to: lineTo.to, insert: '' }, range: EditorSelection.cursor(line.from) };
      return { changes: { from: range.from, to: range.to, insert: '\n' + q[0] }, range: EditorSelection.cursor(range.from + 1 + q[0].length) };
    }
    return plain();
  });
  return { ...spec, userEvent: 'input', scrollIntoView: true } as TransactionSpec;
};

// ---- list indent -----------------------------------------------------------------------------------------------

function listLines(state: EditorState) {
  const out: { from: number; text: string; step: number }[] = [];
  const seen = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    let b = state.doc.lineAt(r.to).number;
    if (!r.empty && b > a && state.doc.line(b).from === r.to) b--;
    for (let n = a; n <= b; n++) {
      if (seen.has(n)) continue;
      seen.add(n);
      const l = state.doc.line(n), m = LIST.exec(l.text);
      if (m) out.push({ from: l.from, text: l.text, step: m[4] ? STEP_BULLET : STEP_ORDERED });
    }
  }
  return out;
}

/** Tab inside a list: indent the touched list items. Null (so Tab keeps its normal focus behavior) outside a list. */
export const indentListItems: FormatBuilder = state => {
  const lines = listLines(state);
  if (!lines.length) return null;
  const cs = state.changes(lines.map(l => ({ from: l.from, insert: ' '.repeat(l.step) })));
  return { changes: cs, selection: state.selection.map(cs, 1), userEvent: 'input.indent', scrollIntoView: true };
};

/** Shift+Tab inside an indented list item: outdent. Null at the left edge so focus can move back. */
export const outdentListItems: FormatBuilder = state => {
  const changes = [];
  for (const l of listLines(state)) {
    const ws = /^[ \t]*/.exec(l.text)![0];
    if (!ws) continue;
    const cut = ws[0] === '\t' ? 1 : Math.min(l.step, ws.length);
    changes.push({ from: l.from, to: l.from + cut, insert: '' });
  }
  if (!changes.length) return null;
  const cs = state.changes(changes);
  return { changes: cs, selection: state.selection.map(cs, 1), userEvent: 'delete.dedent', scrollIntoView: true };
};

// Keys belong to the IME while it composes (Enter confirms a candidate); never let a command act on them.
const idle = (view: EditorView) => !(view.composing || view.compositionStarted);

/** Like asCommand but returns false when the builder declines, so the key falls through. */
function passThrough(build: FormatBuilder) {
  return (view: EditorView) => {
    if (view.state.readOnly || !idle(view)) return false;
    const spec = build(view.state);
    if (!spec) return false;
    view.dispatch(spec);
    return true;
  };
}

// ---- host-facing key hook and Send ------------------------------------------------------------------------------

export interface KeyHooks {
  /** Latest value of the Send-vs-Newline preference (read on every key so a setting change needs no rebuild). */
  enterSends(): boolean;
  onSubmit(): void;
  /** Host first refusal (mention popover, slash suggestions). Return true when it handled the key. */
  onKeyIntercept?(event: KeyboardEvent): boolean;
}

/** True while an IME is composing: Enter then confirms the candidate and must never send. */
export function isComposingEvent(event: KeyboardEvent, view: EditorView): boolean {
  return event.isComposing || event.keyCode === 229 || view.composing || view.compositionStarted;
}

/** Enter sends when enterSends (and no Ctrl/Cmd); otherwise Ctrl/Cmd+Enter sends. Shift never sends. */
export function isSendGesture(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>, enterSends: boolean): boolean {
  if (event.key !== 'Enter' || event.shiftKey || event.altKey) return false;
  const mod = event.ctrlKey || event.metaKey;
  return enterSends ? !mod : mod;
}

export function composerKeyHandler(hooks: KeyHooks): Extension {
  return Prec.highest(EditorView.domEventHandlers({
    keydown(event, view) {
      if (isComposingEvent(event, view)) return false;
      if (hooks.onKeyIntercept?.(event)) { event.preventDefault(); return true; }
      if (isSendGesture(event, hooks.enterSends())) { event.preventDefault(); hooks.onSubmit(); return true; }
      return false;
    },
  }));
}

// ---- keymap ----------------------------------------------------------------------------------------------------

export function composerKeymap(onToggleSource?: () => void): Extension {
  const newline = passThrough(continueMarkup);
  const bindings = [
    // Send was decided above, so every Enter that reaches here is a newline gesture.
    { key: 'Enter', run: newline },
    { key: 'Shift-Enter', run: newline },
    { key: 'Mod-Enter', run: newline },
    // Tab only works inside a list; elsewhere it must not trap keyboard focus.
    { key: 'Tab', run: passThrough(indentListItems) },
    { key: 'Shift-Tab', run: passThrough(outdentListItems) },
    { key: 'Backspace', run: (view: EditorView) => idle(view) && deleteMarkupBackward(view) },
    ...FORMAT_COMMANDS.filter(c => c.key).map(c => ({ key: c.key!, run: (view: EditorView) => idle(view) && asCommand(c.build)(view), preventDefault: true })),
    ...(onToggleSource ? [{ key: 'Mod-Shift-u', run: () => { onToggleSource(); return true; }, preventDefault: true }] : []),
  ];
  return Prec.high(keymap.of(bindings));
}
