// Annotation model. Every coordinate is in ORIGINAL-IMAGE pixels, never viewport pixels, so
// zoom, pan and export never change what an object means.
export type ToolId = 'select' | 'pan' | 'pen' | 'highlighter' | 'arrow' | 'line' | 'rectangle' | 'ellipse' | 'text' | 'marker' | 'eraser';
export type AnnotationType = 'pen' | 'highlighter' | 'arrow' | 'line' | 'rectangle' | 'ellipse' | 'text' | 'marker';

export interface Annotation {
  id: string;
  type: AnnotationType;
  /** Flat [x0,y0,x1,y1,...] for pen/highlighter; the two endpoints for arrow/line. Image coordinates. */
  points?: number[];
  /** Top-left of the box for rectangle/ellipse/text; center for marker. */
  x: number; y: number;
  width: number; height: number;
  color: string;
  strokeWidth: number;
  opacity: number;
  text?: string;
  fontSize?: number;
  markerNumber?: number;
  /** Translucent fill color for rectangle/ellipse. */
  fill?: string;
  /** Background chip behind text. */
  textBackground?: string;
}

export const PALETTE = ['#e5312b', '#f28c28', '#f6d32d', '#2eb85c', '#1fc8d8', '#2f6bff', '#8a4fe0', '#ffffff', '#000000'] as const;

export interface AnnotationSettings {
  color: string; strokeWidth: number; opacity: number; fontSize: number;
  textBackground: boolean; fill: boolean; custom: string[];
}
export const DEFAULT_SETTINGS: AnnotationSettings = { color: PALETTE[0], strokeWidth: 4, opacity: 1, fontSize: 28, textBackground: false, fill: false, custom: [] };
export const SETTINGS_KEY = 'mads-annotate';

const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const HEX = /^#[0-9a-f]{6}$/i;

/** Tolerates missing, truncated or hostile storage: bad fields fall back to defaults. */
export function parseSettings(raw: string | null | undefined): AnnotationSettings {
  let o: Record<string, unknown> = {};
  try { const p = raw ? JSON.parse(raw) : null; if (p && typeof p === 'object' && !Array.isArray(p)) o = p as Record<string, unknown>; } catch { /* corrupt: defaults */ }
  const d = DEFAULT_SETTINGS;
  return {
    color: typeof o.color === 'string' && HEX.test(o.color) ? o.color : d.color,
    strokeWidth: num(o.strokeWidth, 1, 64, d.strokeWidth), opacity: num(o.opacity, 0.05, 1, d.opacity), fontSize: num(o.fontSize, 8, 200, d.fontSize),
    textBackground: o.textBackground === true, fill: o.fill === true,
    custom: Array.isArray(o.custom) ? o.custom.filter((c): c is string => typeof c === 'string' && HEX.test(c)).slice(0, 8) : [],
  };
}
export function loadSettings(): AnnotationSettings {
  try { return parseSettings(localStorage.getItem(SETTINGS_KEY)); } catch { return { ...DEFAULT_SETTINGS }; }
}
export function saveSettings(s: AnnotationSettings): void {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* storage full or blocked: settings just don't persist */ }
}
/** Adds a color to the recent custom list unless it is already a palette color. */
export function rememberCustom(s: AnnotationSettings, color: string): AnnotationSettings {
  const c = color.toLowerCase();
  if (!HEX.test(c) || (PALETTE as readonly string[]).includes(c) || s.custom.includes(c)) return { ...s, color: c };
  return { ...s, color: c, custom: [c, ...s.custom].slice(0, 8) };
}

let counter = 0;
export const newId = () => `a${Date.now().toString(36)}${(counter++).toString(36)}`;
