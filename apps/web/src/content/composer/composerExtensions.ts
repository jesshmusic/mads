// The bounded extension set for the composer. Static pieces are built once; the parts that depend on props live in
// Compartments so a prop change reconfigures them without ever recreating the EditorView.
//
// Deliberately NOT included: closeBrackets / auto-pairing (it would add characters the user did not type),
// drawSelection (the native selection keeps IME, spellcheck and screen readers working), and the default keymap's
// line-moving and indent bindings (Tab must keep its focus behavior outside lists).
import { Annotation, Compartment, EditorState } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { EditorView, placeholder as placeholderExt } from '@codemirror/view';
import { history, historyKeymap, standardKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { keymap } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import { composerKeyHandler, composerKeymap } from './composerKeymap.ts';
import type { KeyHooks } from './composerKeymap.ts';
import { markdownDecorations } from './markdownDecorations.ts';
import { htmlToMarkdown } from './htmlToMarkdown.ts';

export type ComposerMode = 'live' | 'source';

/** Marks a programmatic change (setMarkdown) so the change listener does not echo it back to the host. */
export const silentChange = Annotation.define<boolean>();

export interface ComposerCompartments {
  readOnly: Compartment; mode: Compartment; attrs: Compartment; placeholder: Compartment;
}
export function createCompartments(): ComposerCompartments {
  return { readOnly: new Compartment(), mode: new Compartment(), attrs: new Compartment(), placeholder: new Compartment() };
}

/** Prop-dependent state, applied through the compartments. */
export interface ComposerDynamic {
  readOnly: boolean;
  disabled: boolean;
  mode: ComposerMode;
  placeholder?: string;
  /** Extra content attributes (aria-*), undefined values are dropped. */
  aria: Record<string, string | undefined>;
}

export interface ComposerCallbacks extends KeyHooks {
  onChange(doc: string): void;
  onSelectionChange(sel: { from: number; to: number }): void;
  onFocusChange(focused: boolean): void;
  onPasteFiles(files: File[]): void;
  onToggleSource(): void;
}

export const readOnlyExt = (d: ComposerDynamic): Extension => [EditorState.readOnly.of(d.readOnly), EditorView.editable.of(!d.disabled)];
export const modeExt = (m: ComposerMode): Extension => [
  EditorView.editorAttributes.of({ class: m === 'source' ? 'cm-mode-source' : 'cm-mode-live' }),
  m === 'live' ? markdownDecorations() : [],
];
export const placeholderCompartmentValue = (text?: string): Extension => (text ? placeholderExt(text) : []);
export function attrsExt(d: ComposerDynamic): Extension {
  const attrs: Record<string, string> = { role: 'textbox', 'aria-multiline': 'true', spellcheck: 'true', autocapitalize: 'sentences' };
  for (const [k, v] of Object.entries(d.aria)) if (v !== undefined && v !== '') attrs[k] = v;
  if (d.readOnly) attrs['aria-readonly'] = 'true';
  return EditorView.contentAttributes.of(attrs);
}

/** The plain-text / files / html decision for a paste event, kept free of CodeMirror so it can be tested. */
export function classifyPaste(data: { files: ArrayLike<File>; getData(type: string): string; types: ArrayLike<string> }):
  { kind: 'files'; files: File[] } | { kind: 'html'; markdown: string } | { kind: 'text' } {
  const files = Array.from(data.files);
  const plain = data.getData('text/plain');
  const html = data.getData('text/html');
  // A screenshot or file wins, but a spreadsheet/Office copy carries both a picture and real text: keep the text.
  if (files.length && !(plain && html)) return { kind: 'files', files };
  if (plain) return { kind: 'text' };   // text/plain is pasted exactly, so Markdown, code and URLs survive untouched
  if (html) { const md = htmlToMarkdown(html); if (md) return { kind: 'html', markdown: md }; }
  return { kind: 'text' };
}

function pasteAndDropHandlers(cb: ComposerCallbacks): Extension {
  return EditorView.domEventHandlers({
    paste(event, view) {
      if (view.state.readOnly || !event.clipboardData) return false;
      const c = classifyPaste(event.clipboardData);
      if (c.kind === 'files') { event.preventDefault(); cb.onPasteFiles(c.files); return true; }
      if (c.kind === 'html') {
        event.preventDefault();
        view.dispatch(view.state.replaceSelection(c.markdown), { userEvent: 'input.paste', scrollIntoView: true });
        return true;
      }
      return false;   // CodeMirror inserts text/plain verbatim
    },
    // Dropped files are the host's job (its container handles drop); CodeMirror must not read them into the text.
    drop(event) { return !!event.dataTransfer?.files?.length; },
  });
}

/** Everything except the compartments' initial values; the caller adds those (see buildExtensions). */
export function buildExtensions(cb: ComposerCallbacks, c: ComposerCompartments, d: ComposerDynamic): Extension {
  return [
    c.readOnly.of(readOnlyExt(d)),
    c.mode.of(modeExt(d.mode)),
    c.attrs.of(attrsExt(d)),
    c.placeholder.of(placeholderCompartmentValue(d.placeholder)),
    history(),
    EditorView.lineWrapping,
    // markdownLanguage is CommonMark + GFM (tables, task lists, strikethrough). addKeymap is off: our own Enter/Backspace
    // handling (composerKeymap) replaces it, and no code-language loading keeps fenced code plain.
    markdown({ base: markdownLanguage, addKeymap: false }),
    composerKeyHandler(cb),
    composerKeymap(cb.onToggleSource),
    // The standard Enter (insertNewlineAndIndent) is dropped: Enter belongs to composerKeymap, and must do nothing while an IME composes.
    Prec.low(keymap.of([...historyKeymap, ...standardKeymap.filter(b => b.key !== 'Enter')])),
    pasteAndDropHandlers(cb),
    EditorView.updateListener.of(u => {
      if (u.docChanged && !u.transactions.some(t => t.annotation(silentChange))) cb.onChange(u.state.doc.toString());
      if (u.selectionSet || u.docChanged) { const m = u.state.selection.main; cb.onSelectionChange({ from: m.from, to: m.to }); }
      if (u.focusChanged) cb.onFocusChange(u.view.hasFocus);
    }),
  ];
}
