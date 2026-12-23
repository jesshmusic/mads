// True once the element is within `margin` of the viewport, and stays true (a drawn block is not torn down on scroll; its output is cached).
import { useEffect, useState, type RefObject } from 'react';
export function useVisible(ref: RefObject<Element | null>, margin = '600px'): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current; if (seen || !el) return;
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { setSeen(true); io.disconnect(); } }, { rootMargin: margin });
    io.observe(el); return () => io.disconnect();
  }, [ref, seen, margin]);
  return seen;
}
/** A block finished changing height: a pinned transcript re-pins to the bottom (Conversation listens). */
export const announceResize = () => window.dispatchEvent(new Event('mads-content-resize'));
