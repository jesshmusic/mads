// Undo/redo over vector object lists only (never bitmaps). Each entry is an immutable array that
// shares unchanged objects with its neighbors, so a 200-step history stays small.
export interface History<T> { past: T[][]; present: T[]; future: T[][]; }
export const HISTORY_LIMIT = 200;

export const createHistory = <T,>(initial: T[] = []): History<T> => ({ past: [], present: initial, future: [] });

/** One call = one undo step (a whole stroke, drag or edit). A no-op commit adds nothing. */
export function commit<T>(h: History<T>, next: T[], limit = HISTORY_LIMIT): History<T> {
  if (next === h.present) return h;
  const past = [...h.past, h.present];
  if (past.length > limit) past.splice(0, past.length - limit);
  return { past, present: next, future: [] };   // a new action drops the redo branch
}
export const canUndo = <T,>(h: History<T>) => h.past.length > 0;
export const canRedo = <T,>(h: History<T>) => h.future.length > 0;
export function undo<T>(h: History<T>): History<T> {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] };
}
export function redo<T>(h: History<T>): History<T> {
  if (!h.future.length) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) };
}
/** Replaces the present without a new step: folds a burst of slider edits into the step they started. */
export function amend<T>(h: History<T>, next: T[]): History<T> {
  return next === h.present ? h : { past: h.past, present: next, future: h.future };
}
