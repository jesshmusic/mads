// One full-size viewer for diagrams, charts, images, notation, tables and long code: title, Copy / Save / Close, zoom, Fit, Reset, Source.
// Escape closes; focus moves in and returns to whatever opened it. Content stays inside MADS (no navigation, no remote loading).
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from 'antd';
import { CodeIcon, DownloadIcon, ImageIcon, XIcon, ZoomInIcon, ZoomOutIcon, ScanIcon } from 'lucide-react';
import { Icon } from '../../icons.tsx';
import { copyText } from './exportContent.ts';

export interface ViewerAction { label: string; onClick: () => void | Promise<void> }
export function ExpandedContentViewer({ title, onClose, source, children, zoomable = true, actions = [], filename }: {
  title: string; onClose: () => void; source?: string; children: ReactNode; zoomable?: boolean; actions?: ViewerAction[]; filename?: string;
}) {
  const root = useRef<HTMLDivElement>(null), origin = useRef<Element | null>(document.activeElement);
  const [scale, setScale] = useState(1), [pos, setPos] = useState({ x: 0, y: 0 }), [showSource, setShowSource] = useState(false), [status, setStatus] = useState('');
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  useEffect(() => {
    root.current?.focus();
    const back = origin.current as HTMLElement | null;
    return () => { back?.focus?.(); };
  }, []);
  const bodyRef = useRef<HTMLDivElement>(null);
  // A native, non-passive listener: React's onWheel is passive, so it could not stop the page behind from scrolling.
  useEffect(() => {
    const el = bodyRef.current; if (!el || !zoomable || showSource) return;
    const on = (e: WheelEvent) => { e.preventDefault(); setScale(s => Math.min(16, Math.max(0.1, s * (e.deltaY < 0 ? 1.1 : 0.9)))); };
    el.addEventListener('wheel', on, { passive: false }); return () => el.removeEventListener('wheel', on);
  }, [zoomable, showSource]);
  const fit = useCallback(() => { setScale(1); setPos({ x: 0, y: 0 }); }, []);
  const zoomBy = (f: number) => setScale(s => Math.min(16, Math.max(0.1, s * f)));
  const run = async (a: ViewerAction) => { try { await a.onClick(); setStatus(a.label + ' done'); } catch (e) { setStatus(e instanceof Error ? e.message : String(e)); } };
  return <div className="cviewer" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={root}
    onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } else if (zoomable && (e.ctrlKey || e.metaKey) && (e.key === '+' || e.key === '=')) { e.preventDefault(); zoomBy(1.25); }
      else if (zoomable && (e.ctrlKey || e.metaKey) && e.key === '-') { e.preventDefault(); zoomBy(0.8); } else if (zoomable && (e.ctrlKey || e.metaKey) && e.key === '0') { e.preventDefault(); fit(); } }}>
    <header className="cviewer-head">
      <strong className="cviewer-title">{title}</strong><span className="spacer" />
      {source !== undefined && <Button size="small" type="text" aria-pressed={showSource} onClick={() => setShowSource(x => !x)}><Icon icon={showSource ? ImageIcon : CodeIcon} /> {showSource ? 'Rendered' : 'Source'}</Button>}
      {source !== undefined && <Button size="small" type="text" onClick={() => void copyText(source).then(() => setStatus('Source copied'))}>Copy source</Button>}
      {actions.map(a => <Button key={a.label} size="small" type="text" onClick={() => void run(a)}><Icon icon={DownloadIcon} /> {a.label}</Button>)}
      {zoomable && <><Button size="small" type="text" aria-label="Zoom out" onClick={() => zoomBy(0.8)}><Icon icon={ZoomOutIcon} /></Button>
        <span className="cviewer-zoom" aria-live="polite">{Math.round(scale * 100)}%</span>
        <Button size="small" type="text" aria-label="Zoom in" onClick={() => zoomBy(1.25)}><Icon icon={ZoomInIcon} /></Button>
        <Button size="small" type="text" onClick={fit} title="Fit to window (Ctrl+0)"><Icon icon={ScanIcon} /> Fit</Button>
        <Button size="small" type="text" onClick={() => { setScale(1); setPos({ x: 0, y: 0 }); }}>Reset</Button></>}
      <Button size="small" type="text" aria-label="Close" onClick={onClose}><Icon icon={XIcon} /></Button>
    </header>
    <div className="cviewer-body" aria-describedby="cviewer-status" ref={bodyRef}
      onPointerDown={zoomable ? e => { if (e.button === 0 && !showSource) { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, px: pos.x, py: pos.y }; } } : undefined}
      onPointerMove={zoomable ? e => { const d = drag.current; if (d) setPos({ x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y }); } : undefined}
      onPointerUp={() => { drag.current = null; }} onDoubleClick={zoomable ? fit : undefined}>
      {showSource ? <pre className="cblock-source">{source}</pre>
        : <div className="cviewer-stage" style={zoomable ? { transform: `translate(${pos.x}px, ${pos.y}px) scale(${scale})` } : undefined}>{children}</div>}
    </div>
    <span id="cviewer-status" className="sr-only" role="status">{status}</span>
    {status && <div className="cviewer-status meta">{status}{filename ? ' · ' + filename : ''}</div>}
  </div>;
}
