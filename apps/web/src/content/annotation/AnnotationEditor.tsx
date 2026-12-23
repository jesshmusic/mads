// Non-destructive image annotation editor (owner spec section 18). The source raster is never
// modified; marks are vector objects in original-image coordinates, flattened only on export.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Stage, Layer, Group, Image as KImage, Shape, Transformer } from 'react-konva';
import type Konva from 'konva';
import { MousePointer2, Hand, Pencil, Highlighter, ArrowUpRight, Minus, Square, Circle, Type, Hash, Eraser, Undo2, Redo2, ZoomIn, ZoomOut, Maximize, Download, Copy, Paperclip, X, Trash2, ScanSearch } from 'lucide-react';
import './annotation.css';
import { type Annotation, type ToolId, type AnnotationSettings, PALETTE, loadSettings, saveSettings, rememberCustom, newId } from './annotationTypes.ts';
import { createHistory, commit, undo, redo, canUndo, canRedo, amend } from './annotationHistory.ts';
import { actualSizeView, annotationBox, boxFrom, clampZoom, constrainLine, constrainSquare, fitAnnotationToBox, fitView, hitsAnnotation, imageToView, nextMarkerNumber, simplifyPoints, translateAnnotation, viewToImage, wheelFactor, zoomAt, type Box, type View } from './annotationGeometry.ts';
import { contrastColor, drawAnnotation, measureText } from './annotationRender.ts';
import { annotatedName, copyImageToClipboard, exportAnnotated, saveBlobAs } from './annotationExport.ts';

export interface AnnotationEditorProps {
  source: { url: string; name: string };
  initial?: Annotation[];
  onAttach(blob: Blob, name: string, annotations: Annotation[]): void;
  onCopyDone?(): void;
  onSave?(blob: Blob, name: string): void;
  onClose(modified: boolean): void;
}

const TOOLS: { id: ToolId; label: string; key: string; Icon: typeof Pencil }[] = [
  { id: 'select', label: 'Select', key: 'V', Icon: MousePointer2 }, { id: 'pan', label: 'Pan (hold Space)', key: '', Icon: Hand },
  { id: 'pen', label: 'Pen', key: 'P', Icon: Pencil }, { id: 'highlighter', label: 'Highlighter', key: 'H', Icon: Highlighter },
  { id: 'arrow', label: 'Arrow', key: 'A', Icon: ArrowUpRight }, { id: 'line', label: 'Line', key: 'L', Icon: Minus },
  { id: 'rectangle', label: 'Rectangle', key: 'R', Icon: Square }, { id: 'ellipse', label: 'Ellipse', key: 'O', Icon: Circle },
  { id: 'text', label: 'Text', key: 'T', Icon: Type }, { id: 'marker', label: 'Numbered marker', key: 'N', Icon: Hash },
  { id: 'eraser', label: 'Eraser', key: 'E', Icon: Eraser },
];
const KEY_TOOL: Record<string, ToolId> = { v: 'select', p: 'pen', h: 'highlighter', a: 'arrow', l: 'line', r: 'rectangle', o: 'ellipse', t: 'text', n: 'marker', e: 'eraser' };
const isTyping = (t: EventTarget | null) => t instanceof Element && !!t.closest('input,textarea,select,[contenteditable="true"]');
const ctxOf = (c: unknown) => (c as { _context: CanvasRenderingContext2D })._context;

interface Editing { id: string | null; kind: 'text' | 'marker'; x: number; y: number; value: string; }
interface Draft { tool: ToolId; x0: number; y0: number; pts: number[]; shift: boolean; id: string; }

function buildDraft(d: Draft, x1: number, y1: number, s: AnnotationSettings): Annotation | null {
  const base = { id: d.id, color: s.color, strokeWidth: s.strokeWidth, opacity: s.opacity, x: 0, y: 0, width: 0, height: 0 };
  switch (d.tool) {
    case 'pen': return { ...base, type: 'pen', points: d.pts };
    case 'highlighter': return { ...base, type: 'highlighter', points: d.pts, strokeWidth: s.strokeWidth * 4, opacity: Math.min(s.opacity, 0.4) };
    case 'arrow': case 'line': {
      const e = d.shift ? constrainLine(d.x0, d.y0, x1, y1) : { x: x1, y: y1 };
      return { ...base, type: d.tool, points: [d.x0, d.y0, e.x, e.y] };
    }
    case 'rectangle': case 'ellipse': {
      const e = d.shift ? constrainSquare(d.x0, d.y0, x1, y1) : { x: x1, y: y1 };
      return { ...base, type: d.tool, ...boxFrom(d.x0, d.y0, e.x, e.y), fill: s.fill ? s.color : undefined };
    }
    default: return null;
  }
}

export function AnnotationEditor({ source, initial, onAttach, onCopyDone, onSave, onClose }: AnnotationEditorProps) {
  const baseline = useRef<Annotation[]>(initial ?? []);
  const [hist, setHist] = useState(() => createHistory<Annotation>(baseline.current));
  const [saved, setSaved] = useState<Annotation[]>(baseline.current);
  const [tool, setTool] = useState<ToolId>('select');
  const [settings, setSettings] = useState<AnnotationSettings>(loadSettings);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Annotation | null>(null);
  const [erased, setErased] = useState<Set<string> | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [view, setView] = useState<View>({ zoom: 1, offsetX: 0, offsetY: 0 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [loadError, setLoadError] = useState('');
  const [space, setSpace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);

  const root = useRef<HTMLDivElement>(null), viewport = useRef<HTMLDivElement>(null), trRef = useRef<Konva.Transformer>(null);
  const nodes = useRef(new Map<string, Konva.Shape>());
  const drag = useRef<Draft | null>(null), panDrag = useRef<{ cx: number; cy: number; ox: number; oy: number } | null>(null), eraseSet = useRef<Set<string> | null>(null);
  const autoFit = useRef(true), viewRef = useRef(view), amendKey = useRef({ key: '', t: 0 });
  viewRef.current = view;

  const list = erased ? hist.present.filter(a => !erased.has(a.id)) : hist.present;
  const modified = hist.present !== saved;
  const panning = tool === 'pan' || space;
  const selectedAnn = hist.present.find(a => a.id === selected) ?? null;

  // Image loading: same-origin, blob or data URLs only; the source pixels are never touched.
  useEffect(() => {
    let live = true;
    setImg(null); setLoadError('');
    const el = new window.Image();
    el.onload = () => { if (live) setImg(el); };
    el.onerror = () => { if (live) setLoadError(`Could not open "${source.name}". The file may be missing, damaged or not an image.`); };
    el.src = source.url;
    return () => { live = false; el.onload = null; el.onerror = null; el.src = ''; };
  }, [source.url, source.name]);

  useEffect(() => {
    const el = viewport.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { if (img && size.w > 0 && autoFit.current) setView(fitView(img.naturalWidth, img.naturalHeight, size.w, size.h)); }, [img, size.w, size.h]);
  useEffect(() => { root.current?.focus(); }, []);
  useEffect(() => { saveSettings(settings); }, [settings]);
  useEffect(() => { const m = nodes.current; return () => { m.clear(); }; }, []);

  // The Transformer follows the selection (select tool only).
  useEffect(() => {
    const tr = trRef.current; if (!tr) return;
    const n = tool === 'select' && !panning && selected && !editing ? nodes.current.get(selected) : undefined;
    tr.nodes(n ? [n] : []); tr.getLayer()?.batchDraw();
  }, [selected, tool, panning, editing, hist.present, img]);

  const push = useCallback((next: Annotation[]) => { amendKey.current.key = ''; setHist(h => commit(h, next)); }, []);
  const doUndo = useCallback(() => { setSelected(null); setHist(undo); }, []);
  const doRedo = useCallback(() => { setSelected(null); setHist(redo); }, []);
  const patchSelected = (patch: Partial<Annotation>, key: string) => {
    if (!selectedAnn) return;
    let next: Annotation = { ...selectedAnn, ...patch };
    if (next.type === 'text' && patch.fontSize !== undefined) next = { ...next, ...measureText(next.text ?? '', next.fontSize ?? 28) };
    const list2 = hist.present.map(a => (a.id === next.id ? next : a));
    const now = Date.now(), k = `${next.id}:${key}`;
    // A slider drag is one undo step, not one per tick.
    if (amendKey.current.key === k && now - amendKey.current.t < 800) setHist(h => amend(h, list2)); else setHist(h => commit(h, list2));
    amendKey.current = { key: k, t: now };
  };
  const changeSettings = (patch: Partial<AnnotationSettings>, key: string, annPatch?: Partial<Annotation>) => {
    setSettings(s => ({ ...s, ...patch }));
    if (annPatch) patchSelected(annPatch, key);
  };

  const fit = () => { if (!img) return; autoFit.current = true; setView(fitView(img.naturalWidth, img.naturalHeight, size.w, size.h)); };
  const actual = () => { if (!img) return; autoFit.current = false; setView(actualSizeView(img.naturalWidth, img.naturalHeight, size.w, size.h)); };
  const zoomBy = (f: number, px = size.w / 2, py = size.h / 2) => { autoFit.current = false; setView(v => zoomAt(v, px, py, clampZoom(v.zoom * f))); };
  useEffect(() => {
    const el = viewport.current; if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect(); autoFit.current = false;
      setView(v => zoomAt(v, e.clientX - r.left, e.clientY - r.top, v.zoom * wheelFactor(e.deltaY)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Pointer handling: viewport pixels are converted to image pixels before anything is stored.
  const imgPoint = (e: PointerEvent) => {
    const r = viewport.current!.getBoundingClientRect();
    return viewToImage(viewRef.current, e.clientX - r.left, e.clientY - r.top);
  };
  const eraseAt = (x: number, y: number) => {
    const set = eraseSet.current; if (!set) return;
    const tol = 6 / viewRef.current.zoom;
    for (let i = hist.present.length - 1; i >= 0; i--) {   // topmost only
      const a = hist.present[i];
      if (!set.has(a.id) && hitsAnnotation(a, x, y, tol)) { set.add(a.id); setErased(new Set(set)); break; }
    }
  };
  const onPointerDown = (e: Konva.KonvaEventObject<PointerEvent>) => {
    const ev = e.evt; if (ev.button > 1) return;
    root.current?.focus({ preventScroll: true });
    try { (ev.target as Element).setPointerCapture?.(ev.pointerId); } catch { /* not capturable: moves still arrive over the stage */ }
    if (editing) return;
    if (ev.button === 1 || panning) { autoFit.current = false; panDrag.current = { cx: ev.clientX, cy: ev.clientY, ox: viewRef.current.offsetX, oy: viewRef.current.offsetY }; return; }
    const p = imgPoint(ev);
    if (tool === 'select') { const id = e.target.id(); setSelected(id && nodes.current.has(id) ? id : null); return; }
    setSelected(null);
    if (tool === 'eraser') { eraseSet.current = new Set(); eraseAt(p.x, p.y); return; }
    if (tool === 'marker') {
      const d = Math.round(Math.max(28, settings.fontSize * 1.5)), id = newId();
      const m: Annotation = { id, type: 'marker', x: p.x, y: p.y, width: d, height: d, color: settings.color, strokeWidth: 2, opacity: settings.opacity, fontSize: Math.round(d * 0.55), markerNumber: nextMarkerNumber(hist.present) };
      push([...hist.present, m]); setSelected(id); setTool('select');   // placing a marker only numbers it; it never submits or invents text
      return;
    }
    drag.current = { tool, x0: p.x, y0: p.y, pts: [p.x, p.y], shift: ev.shiftKey, id: newId() };
    setDraft(buildDraft(drag.current, p.x, p.y, settings));
  };
  const onPointerMove = (e: Konva.KonvaEventObject<PointerEvent>) => {
    const ev = e.evt;
    if (panDrag.current) { const d = panDrag.current; setView(v => ({ ...v, offsetX: d.ox + ev.clientX - d.cx, offsetY: d.oy + ev.clientY - d.cy })); return; }
    const p = imgPoint(ev);
    if (eraseSet.current) { eraseAt(p.x, p.y); return; }
    const d = drag.current; if (!d) return;
    d.shift = ev.shiftKey;
    const lx = d.pts[d.pts.length - 2], ly = d.pts[d.pts.length - 1];
    if ((d.tool === 'pen' || d.tool === 'highlighter') && Math.hypot(p.x - lx, p.y - ly) * viewRef.current.zoom >= 1.5) d.pts.push(p.x, p.y);
    setDraft(buildDraft({ ...d, pts: d.pts.slice() }, p.x, p.y, settings));
  };
  const onPointerUp = (e: Konva.KonvaEventObject<PointerEvent>) => {
    const ev = e.evt;
    if (panDrag.current) { panDrag.current = null; return; }
    if (eraseSet.current) {
      const s = eraseSet.current; eraseSet.current = null; setErased(null);
      if (s.size) { push(hist.present.filter(a => !s.has(a.id))); setSelected(null); }   // one undo step per eraser stroke
      return;
    }
    const d = drag.current; if (!d) return;
    drag.current = null;
    const p = imgPoint(ev), z = viewRef.current.zoom;
    if (d.tool === 'text') { setDraft(null); setEditing({ id: null, kind: 'text', x: d.x0, y: d.y0, value: '' }); return; }   // opened on release so the textarea keeps focus
    d.shift = ev.shiftKey;
    const a = buildDraft({ ...d, pts: d.pts.slice() }, p.x, p.y, settings);
    setDraft(null);
    if (!a) return;
    if (a.type === 'pen' || a.type === 'highlighter') a.points = a.points!.length <= 2 ? [...a.points!, ...a.points!] : simplifyPoints(a.points!, 0.8 / z);
    else if (Math.hypot(p.x - d.x0, p.y - d.y0) * z < 4) return;   // an accidental click, not a shape
    push([...hist.present, a]);
    if (a.type !== 'pen' && a.type !== 'highlighter') setSelected(a.id);
  };
  const cancelOperation = () => { drag.current = null; panDrag.current = null; eraseSet.current = null; setDraft(null); setErased(null); };

  // Text and marker-number editing.
  const startEdit = (a: Annotation) => {
    if (a.type === 'text') setEditing({ id: a.id, kind: 'text', x: a.x, y: a.y, value: a.text ?? '' });
    else if (a.type === 'marker') setEditing({ id: a.id, kind: 'marker', x: a.x, y: a.y, value: String(a.markerNumber ?? '') });
  };
  const finishEdit = (value: string) => {
    const ed = editing; if (!ed) return;
    setEditing(null);
    if (ed.kind === 'marker') {
      const n = Math.floor(Number(value.trim()));
      if (ed.id && value.trim() && Number.isFinite(n) && n >= 0 && n < 1000) push(hist.present.map(a => (a.id === ed.id ? { ...a, markerNumber: n } : a)));
      return;
    }
    const text = value.replace(/\s+$/, '');
    if (ed.id) {
      if (!text) { push(hist.present.filter(a => a.id !== ed.id)); setSelected(null); return; }   // an emptied label is removed
      push(hist.present.map(a => (a.id === ed.id ? { ...a, text, ...measureText(text, a.fontSize ?? 28) } : a)));
    } else if (text) {
      const id = newId(), fs = settings.fontSize;
      push([...hist.present, { id, type: 'text', x: ed.x, y: ed.y, color: settings.color, strokeWidth: 1, opacity: settings.opacity, text, fontSize: fs, textBackground: settings.textBackground ? contrastColor(settings.color) : undefined, ...measureText(text, fs) }]);
      setSelected(id); setTool('select');
    }
  };
  const onDblClick = (e: Konva.KonvaEventObject<MouseEvent>) => { const a = hist.present.find(x => x.id === e.target.id()); if (a && tool === 'select') startEdit(a); };

  const requestClose = () => { if (modified) setConfirmClose(true); else onClose(false); };
  const removeSelected = () => { if (!selected) return; push(hist.present.filter(a => a.id !== selected)); setSelected(null); };
  const run = async (fn: (blob: Blob) => void | Promise<void>, doneText?: string) => {
    if (!img || busy) return;
    setBusy(true); setNotice(null);
    try {
      const r = await exportAnnotated(img, hist.present);
      await fn(r.blob);
      setNotice(r.warning ? { kind: 'info', text: r.warning } : doneText ? { kind: 'info', text: doneText } : null);
    } catch (err) { setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Could not export the image.' }); }
    finally { setBusy(false); root.current?.focus({ preventScroll: true }); }   // the busy button was disabled, which dropped focus and would kill shortcuts
  };
  const name = annotatedName(source.name);
  const doAttach = () => run(b => { onAttach(b, name, hist.present); setSaved(hist.present); });
  const doSave = () => run(b => { if (onSave) onSave(b, name); else saveBlobAs(b, name); }, 'Saved a copy.');
  const doCopy = () => run(async b => { await copyImageToClipboard(b); onCopyDone?.(); }, 'Copied the annotated image.');

  // Shortcuts live on the editor root, never on window, and stay out of the way while typing.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (isTyping(e.target)) return;
    const k = e.key, low = k.toLowerCase(), mod = e.ctrlKey || e.metaKey;
    if (k === ' ') { if (!space) setSpace(true); e.preventDefault(); return; }
    if (mod && low === 'z') { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
    if (mod && low === 'y') { e.preventDefault(); doRedo(); return; }
    if (mod && k === '0') { e.preventDefault(); fit(); return; }
    if (mod && (k === '+' || k === '=')) { e.preventDefault(); zoomBy(1.25); return; }
    if (mod && (k === '-' || k === '_')) { e.preventDefault(); zoomBy(0.8); return; }
    if (mod || e.altKey) return;
    if (k === 'Escape') {
      e.preventDefault();
      if (confirmClose) setConfirmClose(false);
      else if (drag.current || panDrag.current || eraseSet.current) cancelOperation();
      else if (selected) setSelected(null);
      else if (tool !== 'select') setTool('select');
      else requestClose();
      return;
    }
    if ((k === 'Delete' || k === 'Backspace') && selected) { e.preventDefault(); removeSelected(); return; }
    const t = KEY_TOOL[low]; if (t) { setTool(t); if (t !== 'select') setSelected(null); }
  };
  const onKeyUp = (e: React.KeyboardEvent) => { if (e.key === ' ') { setSpace(false); if (!isTyping(e.target)) e.preventDefault(); } };

  const interactive = tool === 'select' && !panning;
  const shapes = useMemo(() => list.map(a => {
    const box = annotationBox(a);
    const poly = !!a.points && a.type !== 'rectangle' && a.type !== 'ellipse';
    return (
      <Shape key={a.id} id={a.id} name="ann" x={box.x} y={box.y} width={box.width} height={box.height} fill="#000"
        ref={(n: Konva.Shape | null) => { if (n) nodes.current.set(a.id, n); else nodes.current.delete(a.id); }}
        listening={interactive} draggable={interactive} visible={!(editing && editing.id === a.id)}
        sceneFunc={(c: unknown) => { const x = ctxOf(c); x.save(); x.translate(-box.x, -box.y); drawAnnotation(x, a); x.restore(); }}
        hitFunc={(c: unknown, shape: Konva.Shape) => {
          const x = ctxOf(c); x.save(); x.strokeStyle = shape.colorKey; x.fillStyle = shape.colorKey;
          if (poly && a.points) {   // thin lines get a generous hit width so they are easy to grab
            x.lineWidth = Math.max(a.strokeWidth, 14); x.lineCap = 'round'; x.beginPath(); x.moveTo(a.points[0] - box.x, a.points[1] - box.y);
            for (let i = 2; i + 1 < a.points.length; i += 2) x.lineTo(a.points[i] - box.x, a.points[i + 1] - box.y);
            x.stroke();
          } else x.fillRect(0, 0, box.width, box.height);
          x.restore();
        }}
        onDragEnd={(e: Konva.KonvaEventObject<DragEvent>) => { const n = e.target; push(hist.present.map(o => (o.id === a.id ? translateAnnotation(o, n.x() - box.x, n.y() - box.y) : o))); }}
        onTransformEnd={(e: Konva.KonvaEventObject<Event>) => {
          const n = e.target as Konva.Shape, sx = n.scaleX(), sy = n.scaleY();
          const to: Box = { x: n.x(), y: n.y(), width: Math.max(2, box.width * sx), height: Math.max(2, box.height * sy) };
          n.scale({ x: 1, y: 1 });
          push(hist.present.map(o => (o.id === a.id ? fitAnnotationToBox(o, box, to) : o)));
        }}
      />);
  }), [list, interactive, editing]); // eslint-disable-line react-hooks/exhaustive-deps

  const editBox = editing ? imageToView(view, editing.x, editing.y) : null;
  const editAnn = editing?.id ? hist.present.find(a => a.id === editing.id) : null;
  const editFont = editAnn?.fontSize ?? settings.fontSize;
  const draftBox = draft ? annotationBox(draft) : null;
  const all = [...PALETTE as readonly string[], ...settings.custom];
  const cursor = panning ? (panDrag.current ? 'grabbing' : 'grab') : tool === 'select' ? 'default' : tool === 'text' ? 'text' : 'crosshair';

  return (
    <div className="ann-root" ref={root} tabIndex={-1} role="group" aria-label={`Annotate ${source.name}`} onKeyDown={onKeyDown} onKeyUp={onKeyUp}>
      <div className="ann-top">
        <span className="ann-name" title={source.name}>{source.name}{modified ? ' (edited)' : ''}</span>
        <button type="button" className="ann-btn" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!canUndo(hist)} onClick={doUndo}><Undo2 size={16} /></button>
        <button type="button" className="ann-btn" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo(hist)} onClick={doRedo}><Redo2 size={16} /></button>
        <button type="button" className="ann-btn" aria-label="Clear annotations" title="Clear annotations (the image is not changed)" disabled={!hist.present.length} onClick={() => { push([]); setSelected(null); }}><Trash2 size={16} /></button>
        <span className="ann-spacer" />
        <button type="button" className="ann-btn ann-text-btn" aria-label="Save a copy" title="Save a copy as PNG" disabled={!img || busy} onClick={doSave}><Download size={15} /> Save a copy</button>
        <button type="button" className="ann-btn ann-text-btn" aria-label="Copy image" title="Copy the annotated image" disabled={!img || busy} onClick={doCopy}><Copy size={15} /> Copy image</button>
        <button type="button" className="ann-btn ann-text-btn ann-primary" aria-label="Attach annotated image" title="Attach the annotated image to the message" disabled={!img || busy} onClick={doAttach}><Paperclip size={15} /> Attach</button>
        <button type="button" className="ann-btn" aria-label="Close" title="Close (Esc)" onClick={requestClose}><X size={16} /></button>
      </div>
      {confirmClose && (
        <div className="ann-banner" role="alertdialog" aria-label="Discard annotations?">
          <span>Discard your annotations? The original image is not changed.</span>
          <button type="button" className="ann-btn ann-text-btn" autoFocus onClick={() => setConfirmClose(false)}>Keep editing</button>
          <button type="button" className="ann-btn ann-text-btn ann-danger" onClick={() => onClose(true)}>Discard</button>
        </div>
      )}
      {notice && <div className={`ann-banner ${notice.kind === 'error' ? 'ann-error' : ''}`} role={notice.kind === 'error' ? 'alert' : 'status'}><span>{notice.text}</span><button type="button" className="ann-btn" aria-label="Dismiss" onClick={() => setNotice(null)}><X size={14} /></button></div>}
      <div className="ann-main">
        <div className="ann-tools" role="toolbar" aria-label="Annotation tools" aria-orientation="vertical">
          {TOOLS.map(({ id, label, key, Icon }) => (
            <button key={id} type="button" className={`ann-btn ann-tool ${tool === id ? 'on' : ''}`} aria-pressed={tool === id} aria-label={label} title={key ? `${label} (${key})` : label} onClick={() => { setTool(id); if (id !== 'select') setSelected(null); }}><Icon size={18} /></button>
          ))}
        </div>
        <div className="ann-stage" ref={viewport} style={{ cursor }}>
          {loadError ? <div className="ann-state" role="alert">{loadError}</div>
            : !img ? <div className="ann-state" role="status">Loading image...</div>
            : size.w > 0 && (
              <Stage width={size.w} height={size.h} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onDblClick={onDblClick}>
                <Layer>
                  <Group x={view.offsetX} y={view.offsetY} scaleX={view.zoom} scaleY={view.zoom}>
                    <KImage image={img} listening={false} />
                    {shapes}
                    {draft && draftBox && <Shape listening={false} x={draftBox.x} y={draftBox.y} width={draftBox.width} height={draftBox.height}
                      sceneFunc={(c: unknown) => { const x = ctxOf(c); x.save(); x.translate(-draftBox.x, -draftBox.y); drawAnnotation(x, draft); x.restore(); }} />}
                  </Group>
                  <Transformer ref={trRef} rotateEnabled={false} keepRatio={selectedAnn?.type === 'marker'} borderStroke="#2f9bff" anchorStroke="#2f9bff" anchorFill="#ffffff" anchorSize={9} boundBoxFunc={(o, n) => (n.width < 6 || n.height < 6 ? o : n)} />
                </Layer>
              </Stage>
            )}
          {editing && editBox && (editing.kind === 'text'
            ? <textarea className="ann-edit" autoFocus aria-label="Text label" defaultValue={editing.value} rows={1}
                style={{ left: editBox.x, top: editBox.y, fontSize: editFont * view.zoom, color: editAnn?.color ?? settings.color, minWidth: 80 * Math.max(0.5, view.zoom) }}
                onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); setEditing(null); } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finishEdit(e.currentTarget.value); } }}
                onKeyUp={e => e.stopPropagation()} onBlur={e => finishEdit(e.currentTarget.value)} />
            : <input className="ann-edit ann-edit-num" autoFocus aria-label="Marker number" defaultValue={editing.value} inputMode="numeric" maxLength={3}
                style={{ left: editBox.x - 24, top: editBox.y - 14 }}
                onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); setEditing(null); } else if (e.key === 'Enter') { e.preventDefault(); finishEdit(e.currentTarget.value); } }}
                onKeyUp={e => e.stopPropagation()} onBlur={e => finishEdit(e.currentTarget.value)} />)}
        </div>
      </div>
      <div className="ann-bottom">
        <div className="ann-group" role="group" aria-label="Color">
          {all.map(c => <button key={c} type="button" className={`ann-swatch ${settings.color.toLowerCase() === c ? 'on' : ''}`} style={{ background: c }} aria-label={`Color ${c}`} title={c} aria-pressed={settings.color.toLowerCase() === c}
            onClick={() => { setSettings(s => rememberCustom(s, c)); if (selectedAnn) patchSelected({ color: c, fill: selectedAnn.fill ? c : undefined, textBackground: selectedAnn.textBackground ? contrastColor(c) : undefined }, 'color'); }} />)}
          <label className="ann-custom" title="Custom color"><input type="color" aria-label="Custom color" value={settings.color}
            onChange={e => { const c = e.target.value; setSettings(s => rememberCustom(s, c)); if (selectedAnn) patchSelected({ color: c, fill: selectedAnn.fill ? c : undefined, textBackground: selectedAnn.textBackground ? contrastColor(c) : undefined }, 'color'); }} /></label>
        </div>
        <label className="ann-field" title="Thickness">Thickness
          <input type="range" min={1} max={40} value={settings.strokeWidth} aria-label="Thickness" onChange={e => { const v = +e.target.value; changeSettings({ strokeWidth: v }, 'w', selectedAnn && selectedAnn.type !== 'text' && selectedAnn.type !== 'marker' ? { strokeWidth: selectedAnn.type === 'highlighter' ? v * 4 : v } : undefined); }} /></label>
        <label className="ann-field" title="Opacity">Opacity
          <input type="range" min={10} max={100} value={Math.round(settings.opacity * 100)} aria-label="Opacity" onChange={e => { const v = +e.target.value / 100; changeSettings({ opacity: v }, 'o', selectedAnn ? { opacity: v } : undefined); }} /></label>
        <label className="ann-field" title="Font size">Font
          <input type="range" min={12} max={120} value={settings.fontSize} aria-label="Font size" onChange={e => { const v = +e.target.value; changeSettings({ fontSize: v }, 'f', selectedAnn && selectedAnn.type === 'text' ? { fontSize: v } : undefined); }} /></label>
        <label className="ann-check"><input type="checkbox" checked={settings.textBackground} onChange={e => changeSettings({ textBackground: e.target.checked }, 'tb', selectedAnn?.type === 'text' ? { textBackground: e.target.checked ? contrastColor(selectedAnn.color) : undefined } : undefined)} /> Text background</label>
        <label className="ann-check"><input type="checkbox" checked={settings.fill} onChange={e => changeSettings({ fill: e.target.checked }, 'fill', selectedAnn && (selectedAnn.type === 'rectangle' || selectedAnn.type === 'ellipse') ? { fill: e.target.checked ? selectedAnn.color : undefined } : undefined)} /> Fill shapes</label>
        <span className="ann-spacer" />
        <button type="button" className="ann-btn" aria-label="Zoom out" title="Zoom out (Ctrl+-)" onClick={() => zoomBy(0.8)}><ZoomOut size={16} /></button>
        <span className="ann-zoom" aria-live="polite" aria-label="Zoom">{Math.round(view.zoom * 100)}%</span>
        <button type="button" className="ann-btn" aria-label="Zoom in" title="Zoom in (Ctrl++)" onClick={() => zoomBy(1.25)}><ZoomIn size={16} /></button>
        <button type="button" className="ann-btn ann-text-btn" aria-label="Fit" title="Fit to window (Ctrl+0)" onClick={fit}><Maximize size={15} /> Fit</button>
        <button type="button" className="ann-btn ann-text-btn" aria-label="Actual size" title="Actual size (100%)" onClick={actual}><ScanSearch size={15} /> 100%</button>
      </div>
    </div>
  );
}
export default AnnotationEditor;
