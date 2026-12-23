// The bridge between the editor and its host: the imperative handle, caret coordinates for popovers, and the
// editor-side trigger helpers for @mentions and /commands (the host keeps its own resolveMentions logic).
import { EditorSelection } from '@codemirror/state';
import type { EditorState } from '@codemirror/state';
import { redo, undo } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { runFormatCommand } from './formattingCommands.ts';
import type { ComposerCommandId } from './formattingCommands.ts';
import { silentChange } from './composerExtensions.ts';
import type { ComposerMode } from './composerExtensions.ts';

export interface SetMarkdownOptions {
  /** Keep the current selection (clamped to the new text). Default: the caret goes to the end. */
  preserveSelection?: boolean;
  /** Keep undo history (the change can be undone). Default: history is cleared, as for a restored draft or a sent message. */
  preserveHistory?: boolean;
  /** Report the change through onChange. Default false: the host initiated it and already knows. */
  emit?: boolean;
}

export interface ComposerEditorHandle {
  focus(): void;
  getMarkdown(): string;
  setMarkdown(value: string, options?: SetMarkdownOptions): void;
  getSelection(): { from: number; to: number };
  setSelection(from: number, to?: number): void;
  /** Replace the selection with `text`; the caret lands after it. */
  replaceSelection(text: string): void;
  /** Insert `text` at the end of the selection without deleting anything; the caret lands after it. */
  insertText(text: string): void;
  /** Viewport coordinates of the caret (for positioning a mention popover), or null when it is not rendered. */
  getCaretCoordinates(): { left: number; top: number; bottom: number } | null;
  undo(): void;
  redo(): void;
  // Extras
  /** Replace [from, to] with `text` and put the caret after it (mention completion). */
  replaceRange(from: number, to: number, text: string): void;
  toggleSource(): void;
  isSource(): boolean;
  /** Run a formatting command by id (toolbar). */
  runCommand(id: ComposerCommandId): void;
}

export interface HandleDeps {
  getView(): EditorView | null;
  getMode(): ComposerMode;
  toggleSource(): void;
  /** Fresh state with the same extensions, used to reset undo history. */
  makeState(doc: string, anchor: number, head: number): EditorState;
  emitChange(doc: string): void;
}

export function createEditorHandle(d: HandleDeps): ComposerEditorHandle {
  const v = () => d.getView();
  const clamp = (n: number, len: number) => Math.max(0, Math.min(len, n));
  return {
    focus() { v()?.focus(); },
    getMarkdown() { return v()?.state.doc.toString() ?? ''; },
    setMarkdown(value, o = {}) {
      const view = v(); if (!view) return;
      const len = value.length;
      const sel = view.state.selection.main;
      const anchor = o.preserveSelection ? clamp(sel.anchor, len) : len, head = o.preserveSelection ? clamp(sel.head, len) : len;
      if (o.preserveHistory) {
        if (view.state.doc.toString() !== value) {
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value }, selection: EditorSelection.single(anchor, head), annotations: o.emit ? [] : [silentChange.of(true)], userEvent: 'set.markdown' });
        } else view.dispatch({ selection: EditorSelection.single(anchor, head) });
        return;
      }
      const had = view.hasFocus;
      view.setState(d.makeState(value, anchor, head));   // setState does not run update listeners
      if (had) view.focus();
      if (o.emit) d.emitChange(value);
    },
    getSelection() { const m = v()?.state.selection.main; return m ? { from: m.from, to: m.to } : { from: 0, to: 0 }; },
    setSelection(from, to = from) {
      const view = v(); if (!view) return;
      const len = view.state.doc.length;
      view.dispatch({ selection: EditorSelection.single(clamp(from, len), clamp(to, len)), scrollIntoView: true });
    },
    replaceSelection(text) {
      const view = v(); if (!view || view.state.readOnly) return;
      view.dispatch(view.state.replaceSelection(text), { userEvent: 'input', scrollIntoView: true });
    },
    insertText(text) {
      const view = v(); if (!view || view.state.readOnly) return;
      const at = view.state.selection.main.to;
      view.dispatch({ changes: { from: at, insert: text }, selection: EditorSelection.cursor(at + text.length), userEvent: 'input', scrollIntoView: true });
    },
    getCaretCoordinates() {
      const view = v(); if (!view) return null;
      const c = view.coordsAtPos(view.state.selection.main.head);
      return c ? { left: c.left, top: c.top, bottom: c.bottom } : null;
    },
    undo() { const view = v(); if (view) undo(view); },
    redo() { const view = v(); if (view) redo(view); },
    replaceRange(from, to, text) {
      const view = v(); if (!view || view.state.readOnly) return;
      const len = view.state.doc.length, a = clamp(Math.min(from, to), len), b = clamp(Math.max(from, to), len);
      view.dispatch({ changes: { from: a, to: b, insert: text }, selection: EditorSelection.cursor(a + text.length), userEvent: 'input', scrollIntoView: true });
    },
    toggleSource() { d.toggleSource(); },
    isSource() { return d.getMode() === 'source'; },
    runCommand(id) { const view = v(); if (view) { runFormatCommand(view, id); view.focus(); } },
  };
}

// ---- mention and slash triggers --------------------------------------------------------------------------------

/** True when `pos` sits inside a fenced code block or an inline code span (so @ and / are literal text there). */
export function isInsideCode(text: string, pos: number): boolean {
  const lines = text.split('\n');
  let offset = 0, fence = '';
  for (const line of lines) {
    const end = offset + line.length;
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      // Inside a fence until a closing line; the caret on the closing line is also "in code".
      if (pos >= offset && pos <= end) return true;
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !line.replace(/^\s{0,3}(`{3,}|~{3,})/, '').trim()) fence = '';
    } else if (m) {
      if (pos >= offset && pos <= end) return true;
      fence = m[1];
    } else if (pos >= offset && pos <= end) {
      return inInlineCode(line, pos - offset);
    }
    offset = end + 1;
    if (offset > pos && !fence) break;
  }
  return false;
}

function inInlineCode(line: string, col: number): boolean {
  const runs = [...line.matchAll(/`+/g)];
  for (let i = 0; i < runs.length; i++) {
    const open = runs[i];
    const close = runs.slice(i + 1).find(r => r[0].length === open[0].length);
    if (!close) continue;
    const from = open.index! + open[0].length, to = close.index!;
    if (col >= from && col <= to) return true;
    if (col < from) return false;
    i = runs.indexOf(close);
  }
  return false;
}

/**
 * The `@fragment` being typed before `caret` (without the @), or null. Matches the app's existing mentionFragment rule
 * (@ must start the text or follow whitespace/an opening bracket or punctuation), and additionally never triggers in
 * inline or fenced code. `user@example.com` and mid-word `a@b` return null because a letter precedes the @.
 */
export function findMentionFragment(text: string, caret: number): string | null {
  const prefix = text.slice(0, caret);
  const m = /(?:^|[\s([{,;:!?&+])@([a-z0-9-]*)$/i.exec(prefix);
  if (!m) return null;
  const atPos = caret - m[1].length - 1;
  if (isInsideCode(text, atPos + 1)) return null;
  return m[1];
}

/** The slash-command text when the draft is a single line starting with `/`, else null. */
export function findSlashCommandLine(text: string): string | null {
  if (!text.startsWith('/') || /[\r\n]/.test(text)) return null;
  return text;
}
