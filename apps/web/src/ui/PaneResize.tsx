import { useLayoutEffect, useRef } from 'react';

const keys = { workspace: 'mads.workspaceHeight2', activity: 'inspectorW' };

/** The adjacent pane owns its size. Save only deliberate changes so a small window never overwrites a large-window preference. */
export function PaneResize({ pane }: { pane: keyof typeof keys }) {
  const ref = useRef<HTMLDivElement>(null);
  const vertical = pane === 'activity';
  const name = vertical ? 'activity sidebar' : 'workspace';
  useLayoutEffect(() => {
    const handle = ref.current!;
    const target = vertical ? handle.parentElement! : handle.previousElementSibling as HTMLElement;
    const container = target.parentElement!;
    const key = keys[pane];
    const prop = vertical ? '--inspector-w' : '--workspace-height';
    const min = vertical ? 220 : 44;
    const limit = () => vertical ? Math.min(620, Math.max(260, window.innerWidth - 720)) : Math.max(min, container.clientHeight - 220);
    const size = () => vertical ? target.offsetWidth : target.offsetHeight;
    const fit = (v: number) => Math.round(Math.max(min, Math.min(limit(), v)));
    const apply = (v: number) => {
      if (v > 0) container.style.setProperty(prop, fit(v) + 'px');
      else container.style.removeProperty(prop);
    };
    const save = (v: number) => {
      if (v) localStorage.setItem(key, String(fit(v)));
      else localStorage.removeItem(key);
      apply(v);
    };
    let drag: { start: number; initial: number; value: number } | undefined;
    const restore = () => { if (!drag) apply(Number(localStorage.getItem(key))); };
    const announce = () => {
      handle.setAttribute('aria-valuemax', String(limit()));
      handle.setAttribute('aria-valuenow', String(size()));
    };
    const point = (event: PointerEvent) => vertical ? -event.clientX : event.clientY;
    const start = (event: PointerEvent) => {
      if (event.button !== 0 || !event.isPrimary || drag) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      drag = { start: point(event), initial: size(), value: size() };
    };
    const move = (event: PointerEvent) => {
      if (!drag || !handle.hasPointerCapture(event.pointerId)) return;
      drag.value = fit(drag.initial + point(event) - drag.start);
      apply(drag.value);
    };
    const cancel = () => { drag = undefined; restore(); };
    const end = (event: PointerEvent) => {
      if (drag && handle.hasPointerCapture(event.pointerId)) save(drag.value);
      drag = undefined;
    };
    const reset = () => save(0);
    const keyboard = (event: KeyboardEvent) => {
      if (drag && event.key === 'Escape') { event.preventDefault(); cancel(); return; }
      if (event.target !== handle || drag) return;
      const increase = vertical ? 'ArrowLeft' : 'ArrowDown';
      const decrease = vertical ? 'ArrowRight' : 'ArrowUp';
      if (![increase, decrease, 'Home', 'End', 'Enter'].includes(event.key)) return;
      event.preventDefault();
      save(event.key === 'Enter' ? 0 : event.key === 'Home' ? min : event.key === 'End' ? limit() : size() + (event.key === increase ? 24 : -24));
    };
    const events = new AbortController();
    const options = { signal: events.signal };
    handle.addEventListener('pointerdown', start, options);
    handle.addEventListener('pointermove', move, options);
    handle.addEventListener('pointerup', end, options);
    handle.addEventListener('lostpointercapture', cancel, options);
    handle.addEventListener('dblclick', reset, options);
    window.addEventListener('keydown', keyboard, options);
    const observer = new ResizeObserver(() => { restore(); announce(); });
    observer.observe(container);
    const sizes = new ResizeObserver(announce);
    sizes.observe(target);
    restore();
    announce();
    return () => {
      observer.disconnect();
      sizes.disconnect();
      events.abort();
      container.style.removeProperty(prop);
    };
  }, [pane, vertical]);
  return <div ref={ref} tabIndex={0} role="separator" className={vertical ? 'inspector-resize' : 'ws-split-handle'}
    aria-orientation={vertical ? 'vertical' : 'horizontal'} aria-label={'Resize ' + name} aria-valuemin={vertical ? 220 : 44}
    title="Drag or use arrow keys to resize · Double-click or press Enter to reset" />;
}
