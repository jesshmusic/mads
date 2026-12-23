// A button-anchored panel (Ant Design Popover): the attach-files list, run lists, the attention bell. Opens on click or
// Enter/Space, moves focus into the panel, closes on Escape (focus returns to the button), an outside click, or Tab past
// either end of the panel. The panel is named for assistive technology and follows the app theme.
import { cloneElement, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { Popover } from 'antd';
import type { TooltipPlacement } from 'antd/es/tooltip';

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function Pop({ trigger, content, label, role = 'group', open: openProp, onOpenChange, onOpen, placement = 'bottomLeft', className, inBody, width }: {
  /** One element that takes a ref-free click: it gets aria-haspopup and aria-expanded. */
  trigger: ReactElement<any>; content: ReactNode; label: string; role?: 'group' | 'dialog';
  open?: boolean; onOpenChange?: (open: boolean) => void; onOpen?: () => void; placement?: TooltipPlacement;
  className?: string;
  /** Render the panel at the end of <body> (escapes a clipping or draggable parent) instead of next to the button. */
  inBody?: boolean; width?: number | string;
}) {
  const [own, setOwn] = useState(false);
  const open = openProp ?? own;
  const root = useRef<HTMLSpanElement>(null), panel = useRef<HTMLDivElement>(null);
  const set = (next: boolean) => { if (openProp === undefined) setOwn(next); onOpenChange?.(next); if (next) onOpen?.(); };
  const button = () => root.current?.querySelector<HTMLElement>('[data-pop-trigger]');
  const close = () => { set(false); button()?.focus(); };
  const edges = () => { const all = [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]; return [all[0], all[all.length - 1]]; };
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    if (!inBody) {
      // Let the browser move focus in document order before unmounting the panel.
      requestAnimationFrame(() => { if (panel.current && !panel.current.contains(document.activeElement)) set(false); });
      return;
    }
    const [first, last] = edges();
    if ((!e.shiftKey && document.activeElement === (last ?? panel.current)) || (e.shiftKey && document.activeElement === (first ?? panel.current))) { e.preventDefault(); close(); }
  };
  const afterOpen = (shown: boolean) => { if (shown) (edges()[0] ?? panel.current)?.focus(); };
  const panelNode = <div ref={panel} className="pop-body" role={role} aria-label={label} tabIndex={-1} onKeyDown={keys}>{content}</div>;
  return <span ref={root} className={'pop-root' + (className ? ' ' + className : '')} onKeyDown={e => { if (open && e.key === 'Escape' && e.target === button()) { e.preventDefault(); e.stopPropagation(); close(); } }}>
    <Popover open={open} onOpenChange={set} trigger="click" placement={placement} arrow={false} destroyOnHidden afterOpenChange={afterOpen}
      rootClassName={'mads-pop' + (className ? ' ' + className + '-panel' : '')} content={panelNode} overlayStyle={width ? { width } : undefined}
      getPopupContainer={inBody ? undefined : () => root.current!}>
      {cloneElement(trigger, { 'data-pop-trigger': '', 'aria-haspopup': role === 'dialog' ? 'dialog' : 'true', 'aria-expanded': open })}
    </Popover>
  </span>;
}
