// The desktop app's own title bar (the window has no system frame): the MADS menu, the open chat's title and room for
// the system's window buttons. Only the desktop host draws it; a browser tab keeps its own.
import { MadsWordmark } from './logo/MadsLogo.tsx';
import { Button } from 'antd';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { MenuIcon } from 'lucide-react';
import { host } from './api.ts';
import { Icon } from './icons.tsx';

let title = '';
let slot: HTMLElement | null = null;
const subs = new Set<() => void>();
const changed = () => subs.forEach(f => f());
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
/** What the bar names next to MADS: the open project, or nothing. */
export function setTitleBarText(text: string) { if (text !== title) { title = text; changed(); } }
/** The bar's action area (right end, before the system buttons): views put their header actions here with a portal.
 *  Null in a browser tab, where those actions stay in the view's own header. */
export function useTitleBarSlot() { return useSyncExternalStore(subscribe, () => slot); }
const setSlot = (el: HTMLElement | null) => { if (el !== slot) { slot = el; changed(); } };

/** Marks the page for the frame the host draws (CSS reserves the bar's height). */
export function installFrame() { if (host?.frame) document.documentElement.dataset.frame = host.frame; }

const hex = (v: string) => /^#[0-9a-f]{6}$/i.test(v) ? v : '';
/** The system buttons follow the theme: the bar's background and text colors, sent when either may have changed. */
function useOverlayColors() {
  useEffect(() => {
    if (host?.frame !== 'overlay' || !host.titleBar) return;
    let last = '';
    const sync = () => {
      const css = getComputedStyle(document.documentElement);
      const color = hex(css.getPropertyValue('--bg').trim()), symbol = hex(css.getPropertyValue('--text').trim());
      if (!color || !symbol || color + symbol === last) return;
      last = color + symbol;
      void host!.titleBar!({ color, symbol }).catch(() => { last = ''; });
    };
    sync();
    const seen = new MutationObserver(sync);
    seen.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const dark = matchMedia('(prefers-color-scheme: dark)');
    dark.addEventListener('change', sync);
    return () => { seen.disconnect(); dark.removeEventListener('change', sync); };
  }, []);
}

export function TitleBar() {
  const text = useSyncExternalStore(subscribe, () => title);
  const [open, setOpen] = useState(false);
  useOverlayColors();
  if (!host?.frame) return null;
  return <div className="titlebar" role="banner">
    {host.menu && <Button className="titlebar-menu icon-btn" aria-label="MADS menu" title="Menu" aria-haspopup="menu" aria-expanded={open}
      onClick={e => {
        const r = e.currentTarget.getBoundingClientRect();
        setOpen(true);
        void host!.menu!({ x: Math.round(r.left), y: Math.round(r.bottom + 2) }).finally(() => setOpen(false));
      }}><Icon icon={MenuIcon} /></Button>}
    <span className="titlebar-brand"><MadsWordmark /></span>
    {text && <span className="titlebar-title" title={text}>{text}</span>}
    <span className="titlebar-space" />
    <div className="titlebar-actions" ref={setSlot} />
  </div>;
}
