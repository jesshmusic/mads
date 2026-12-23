import { useEffect, useId, useRef } from 'react';
import { ART } from './logoArt.ts';
import { createLogoScheduler, type LogoAction } from './logoMotion.ts';
import './logoMotion.css';

const CLASSES: Record<LogoAction, string[]> = {
  blink: ['is-blink'], 'glance-left': ['is-glance-left'], 'glance-right': ['is-glance-right'], glow: ['is-glow'], brow: ['is-brow'],
  'glance-left-blink': ['is-glance-left', 'is-blink-late'], 'glance-right-blink': ['is-glance-right', 'is-blink-late'],
};
const ALL = [...new Set(Object.values(CLASSES).flat())];
const EYE = 'matrix(0.549451,0,0,0.549451,-22.725275,-1.648352)';

function WordmarkArt() {
  return <>
    <path className="ml-wm" d={ART.word} fill="none" strokeWidth="10" />
    {[414, 634, 878].map(cx => <circle key={cx} className="ml-dot" cx={cx} cy="954" r="10" />)}
  </>;
}

/** Preserve the product name for screen readers and text search. */
export function MadsWordmark() {
  return <span className="mads-wordmark">
    <span className="sr-only">MADS</span>
    <svg viewBox="192 905 886 102" aria-hidden="true" focusable="false" fill="currentColor">
      <WordmarkArt />
    </svg>
  </span>;
}

/**
 * The MADS mark: an inline SVG with the approved artwork, plus ambient random movement (blink, glance, glow, raised brow).
 * Decorative only: it reads nothing from the app. Movement is driven by class changes on the root, so React never
 * re-renders it, and it stops for reduced motion and while the document is hidden.
 */
export function MadsLogo({ animate = true, className }: { animate?: boolean; className?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');   // unique per instance, valid inside url(#…)
  const root = useRef<SVGSVGElement>(null);
  const scheduler = useRef<ReturnType<typeof createLogoScheduler> | null>(null);

  useEffect(() => {
    const svg = root.current;
    if (!animate || !svg || typeof matchMedia !== 'function') return;
    const rest = () => svg.classList.remove(...ALL);
    const sched = scheduler.current = createLogoScheduler({
      play: action => { rest(); svg.getBoundingClientRect(); svg.classList.add(...CLASSES[action]); },
      rest,
    });
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => {
      const still = reduced.matches || document.hidden || document.documentElement.dataset.motion === 'reduced';
      if (still) sched.stop(); else sched.start();   // starting again always begins with a fresh random delay
    };
    sync();
    reduced.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    const settings = new MutationObserver(sync);
    settings.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    return () => {
      reduced.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
      settings.disconnect();
      sched.stop();
      scheduler.current = null;
    };
  }, [animate]);

  const id = (name: string) => `${uid}-${name}`;
  const ref = (name: string) => `url(#${id(name)})`;
  return <svg ref={root} onClick={() => scheduler.current?.trigger()} className={'mads-logo' + (className ? ' ' + className : '')} viewBox="0 0 1000 1000" role="img" aria-label="MADS"
    xmlns="http://www.w3.org/2000/svg" xmlSpace="preserve" style={{ fillRule: 'evenodd', clipRule: 'evenodd' }}>
    <defs>
      <clipPath id={id('eye-clip')} clipPathUnits="userSpaceOnUse"><path className="ml-opening" transform={EYE} d={ART.aperOpen} /></clipPath>
      <radialGradient id={id('halo')} color="#FFB45D">
        <stop stopColor="currentColor" offset="0" stopOpacity=".65" />
        <stop stopColor="currentColor" offset=".48" stopOpacity=".44" />
        <stop stopColor="currentColor" offset="1" stopOpacity="0" />
      </radialGradient>
      {ART.grads.map(g => <linearGradient key={g.n} id={id('lin' + g.n)} x1="0" y1="0" x2="1" y2="0" gradientUnits="userSpaceOnUse" gradientTransform={g.xf}>
        {g.stops.map(([offset, color]) => <stop key={offset} offset={offset} style={{ stopColor: color, stopOpacity: 1 }} />)}
      </linearGradient>)}
    </defs>
    <g transform="matrix(1.82,0,0,1.82,41.36,3)">
      <path className="ml-ground" d={ART.ground} />
      {ART.triangles.map(t => <path key={t.gradient} d={t.d} fill={ref('lin' + t.gradient)} />)}
      <ellipse className="ml-glow" cx="252" cy="258" rx="64" ry="41" fill={ref('halo')} />
      <g clipPath={ref('eye-clip')}><g className="ml-gaze">
        <g transform="matrix(0.69987,0,0,0.69987,-120.618712,-81.691832)"><circle cx="532.412" cy="484.702" r="34.568" fill="white" /></g>
      </g></g>
      <g transform={EYE}><path className="ml-lids" d={ART.lids} fill="white" /></g>
      <g transform="matrix(0.549451,0,0,0.549451,-23.151913,-5.731371)"><path d={ART.tailCap} fill="white" /></g>
      <g transform={EYE}><path d={ART.tailJoint} fill="white" /></g>
      <g transform="matrix(0.261643,0,0,0.261643,214.217042,323.552191)"><path d={ART.tail} fill="white" /></g>
      <g transform="matrix(1.194107,0,0,1.194107,-47.500171,-35.378786)"><path className="ml-brow" d={ART.brow} fill="white" /></g>
    </g>
    <g transform="matrix(1,0,0,1,-136,-65)">
      <WordmarkArt />
    </g>
  </svg>;
}
