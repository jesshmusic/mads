// The one modal dialog: an Ant Design Modal that follows the app theme (MadsTheme). Escape, the close button and a click
// on the backdrop all call onClose, so a caller can still refuse (a busy save). Focus moves into the dialog on open
// (rc-dialog traps Tab inside) and returns to what had it when the dialog goes away.
import { useEffect, useRef, type ReactNode } from 'react';
import { Modal } from 'antd';

export type DialogProps = {
  /** The dialog's accessible name. Shown as the header unless `hideTitle` is set. */
  title: ReactNode;
  /** Name the dialog for assistive technology without showing a header (a quick switcher, a question window). */
  hideTitle?: boolean;
  onClose: () => void;
  /** Escape does this instead of onClose (a switcher that clears its field first). */
  onEscape?: () => void;
  /** Footer buttons; none by default. */
  footer?: ReactNode;
  className?: string;
  width?: number | string;
  /** Distance from the top of the window instead of centering. */
  top?: number | string;
  /** An X button in the header, named for assistive technology. */
  closeLabel?: string;
  children?: ReactNode;
};

export function Dialog({ title, hideTitle, onClose, onEscape, footer, className, width = 560, top, closeLabel, children }: DialogProps) {
  const back = useRef<HTMLElement | null>(typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null);
  useEffect(() => () => { const b = back.current; if (b && b.isConnected && b !== document.body) setTimeout(() => b.focus?.(), 0); }, []);
  const closable = closeLabel ? { 'aria-label': closeLabel, title: closeLabel } as object : false;
  return <Modal open centered={top === undefined} style={top === undefined ? undefined : { top }} destroyOnClose title={title} footer={footer ?? null} width={width}
    closable={closable as any} onCancel={onClose} maskClosable keyboard={!onEscape} focusTriggerAfterClose={false} transitionName="" maskTransitionName=""
    className={'mads-modal' + (hideTitle ? ' mads-modal-untitled' : '') + (className ? ' ' + className : '')}>
    {onEscape ? <div onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onEscape(); } }}>{children}</div> : children}
  </Modal>;
}
