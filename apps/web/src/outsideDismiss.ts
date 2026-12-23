// MADS-061: a click outside a modal closes it the same safe way as Escape or Cancel, throughout MADS.
// Only a press that starts AND ends outside the panel counts, so selecting text or dragging out of a field never closes it.

type Rect = { left: number; top: number; right: number; bottom: number };
export const outside = (r: Rect, x: number, y: number) => x < r.left || x > r.right || y < r.top || y > r.bottom;

/** The open modal <dialog> this pointer event landed on the backdrop of, if any. Only the topmost modal gets backdrop clicks. */
function backdropOf(e: { target: unknown; clientX: number; clientY: number }): HTMLDialogElement | undefined {
  const d = e.target as HTMLDialogElement | null;
  if (!d || d.tagName !== 'DIALOG' || !d.open) return;
  try { if (!d.matches(':modal')) return; } catch { /* older engines: treat an open dialog as modal */ }
  return outside(d.getBoundingClientRect(), e.clientX, e.clientY) ? d : undefined;
}

/**
 * Native modal dialogs: an outside click sends the dialog the same cancelable `cancel` event Escape does, so each
 * dialog's own onCancel decides (a busy save or a confirmation can still refuse), then closes it if nothing refused.
 */
export function installDialogOutsideDismiss(doc: Pick<Document, 'addEventListener'>) {
  let pressed: HTMLDialogElement | undefined;
  doc.addEventListener('pointerdown', e => { pressed = backdropOf(e as PointerEvent); }, true);
  doc.addEventListener('click', e => {
    const d = pressed; pressed = undefined;
    if (!d || backdropOf(e as MouseEvent) !== d) return;
    const cancel = new Event('cancel', { cancelable: true });
    if (d.dispatchEvent(cancel) && d.open) d.close();
  }, true);
}
