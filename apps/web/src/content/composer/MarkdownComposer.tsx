// Live-Markdown message editor for the chat composer (CodeMirror 6). The editor owns its document: ordinary typing
// never re-renders the parent, the document is always raw Markdown, and the EditorView is created once per mount.
// Props are read through a ref by the long-lived extensions, so changing a callback or preference needs no rebuild.
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { CSSProperties, Ref } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import './composer.css';
import { attrsExt, buildExtensions, createCompartments, modeExt, placeholderCompartmentValue, readOnlyExt } from './composerExtensions.ts';
import type { ComposerCallbacks, ComposerDynamic, ComposerMode } from './composerExtensions.ts';
import { createEditorHandle } from './composerBridge.ts';
import type { ComposerEditorHandle } from './composerBridge.ts';

export type { ComposerEditorHandle, SetMarkdownOptions } from './composerBridge.ts';
export type { ComposerMode } from './composerExtensions.ts';

export interface MarkdownComposerProps {
  /** Initial document, applied once on mount. Afterwards use the handle (setMarkdown). */
  initialValue?: string;
  /** Cheap: called from the update listener with the raw Markdown after each user edit. Not called for setMarkdown unless asked. */
  onChange?: (markdown: string) => void;
  /** Called on selection or caret movement. Keep the handler cheap (store to a ref). */
  onSelectionChange?: (selection: { from: number; to: number }) => void;
  /** First refusal for every keydown (not during IME composition). Return true when handled (Tab/Enter/Escape/arrows for popovers). */
  onKeyIntercept?: (event: KeyboardEvent) => boolean;
  /** Send gesture, per `enterSends`. */
  onSubmit?: () => void;
  /** Files or screenshots on the clipboard; the paste is cancelled and delegated. */
  onPasteFiles?: (files: File[]) => void;
  onFocusChange?: (focused: boolean) => void;
  /** true: Enter sends, Shift+Enter is a newline. false: Ctrl/Cmd+Enter sends, Enter is a newline. Default true. */
  enterSends?: boolean;
  readOnly?: boolean;
  disabled?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  /** Controlled mode; omit for uncontrolled (see defaultMode, onModeChange, and the handle's toggleSource). */
  mode?: ComposerMode;
  defaultMode?: ComposerMode;
  onModeChange?: (mode: ComposerMode) => void;
  /** false = never format (always source). */
  liveFormatting?: boolean;
  minRows?: number;
  maxRows?: number;
  autoFocus?: boolean;
  className?: string;
  id?: string;
  'aria-autocomplete'?: 'none' | 'inline' | 'list' | 'both';
  'aria-controls'?: string;
  'aria-activedescendant'?: string;
  'aria-expanded'?: boolean;
  'aria-describedby'?: string;
}

export const MarkdownComposer = forwardRef<ComposerEditorHandle, MarkdownComposerProps>(function MarkdownComposer(props, ref: Ref<ComposerEditorHandle>) {
  const { minRows = 1, maxRows = 8, className, id } = props;
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const live = useRef(props); live.current = props;
  const [innerMode, setInnerMode] = useState<ComposerMode>(props.defaultMode ?? 'live');
  const wanted: ComposerMode = props.mode ?? innerMode;
  const mode: ComposerMode = props.liveFormatting === false ? 'source' : wanted;
  const modeRef = useRef(mode); modeRef.current = mode;
  const compartments = useMemo(createCompartments, []);

  const dynamic = (): ComposerDynamic => {
    const p = live.current;
    return {
      readOnly: !!p.readOnly, disabled: !!p.disabled, mode: modeRef.current, placeholder: p.placeholder,
      aria: {
        'aria-label': p.ariaLabel ?? 'Message',
        'aria-autocomplete': p['aria-autocomplete'], 'aria-controls': p['aria-controls'], 'aria-activedescendant': p['aria-activedescendant'],
        'aria-expanded': p['aria-expanded'] === undefined ? undefined : String(p['aria-expanded']), 'aria-describedby': p['aria-describedby'],
      },
    };
  };

  const toggleSource = useCallback(() => {
    const next: ComposerMode = modeRef.current === 'source' ? 'live' : 'source';
    if (live.current.liveFormatting === false) return;
    if (live.current.mode === undefined) setInnerMode(next);
    live.current.onModeChange?.(next);
  }, []);

  // Stable callbacks object: every method reads the latest props.
  const callbacks = useMemo<ComposerCallbacks>(() => ({
    enterSends: () => live.current.enterSends ?? true,
    onSubmit: () => live.current.onSubmit?.(),
    onKeyIntercept: e => live.current.onKeyIntercept?.(e) ?? false,
    onChange: doc => live.current.onChange?.(doc),
    onSelectionChange: s => live.current.onSelectionChange?.(s),
    onFocusChange: f => live.current.onFocusChange?.(f),
    onPasteFiles: files => live.current.onPasteFiles?.(files),
    onToggleSource: () => toggleSource(),
  }), [toggleSource]);

  const makeState = useCallback((doc: string, anchor = doc.length, head = anchor) =>
    EditorState.create({ doc, selection: { anchor, head }, extensions: buildExtensions(callbacks, compartments, dynamic()) }),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [callbacks, compartments]);

  useEffect(() => {
    const view = new EditorView({ state: makeState(live.current.initialValue ?? ''), parent: host.current! });
    viewRef.current = view;
    if (live.current.autoFocus) view.focus();
    return () => { view.destroy(); viewRef.current = null; };
  }, [makeState]);

  // Prop-driven reconfiguration; never touches the document or the view instance.
  const ariaKey = JSON.stringify([props.ariaLabel, props['aria-autocomplete'], props['aria-controls'], props['aria-activedescendant'], props['aria-expanded'], props['aria-describedby']]);
  useEffect(() => {
    const view = viewRef.current; if (!view) return;
    const d = dynamic();
    view.dispatch({ effects: [
      compartments.readOnly.reconfigure(readOnlyExt(d)),
      compartments.mode.reconfigure(modeExt(d.mode)),
      compartments.attrs.reconfigure(attrsExt(d)),
      compartments.placeholder.reconfigure(placeholderCompartmentValue(d.placeholder)),
    ] });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.readOnly, props.disabled, mode, props.placeholder, ariaKey, compartments]);

  useImperativeHandle(ref, () => createEditorHandle({
    getView: () => viewRef.current,
    getMode: () => modeRef.current,
    toggleSource,
    makeState: (doc, a, h) => makeState(doc, a, h),
    emitChange: doc => live.current.onChange?.(doc),
  }), [makeState, toggleSource]);

  const style = { '--composer-min-rows': minRows, '--composer-max-rows': maxRows } as CSSProperties;
  return <div ref={host} id={id} className={'mads-composer' + (className ? ' ' + className : '')} data-mode={mode} style={style} />;
});

export default MarkdownComposer;
