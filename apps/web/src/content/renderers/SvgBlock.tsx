// Shared shell for blocks that produce SVG (Mermaid, Graphviz, Vega-Lite, ABC): draws near the viewport only, caches by source + theme,
// keeps the last good drawing while a newer text does not parse yet, and offers expand / PNG / SVG / copy image through the common viewer.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ContentBlock } from '../ContentBlock.tsx';
import { ExpandedContentViewer } from '../viewer/ExpandedContentViewer.tsx';
import { copyImage, downloadBlob, downloadText, svgToPng } from '../viewer/exportContent.ts';
import { svgCache } from '../contentCache.ts';
import { fingerprint } from '../contentTypes.ts';
import { sanitizeSvg, tooLarge } from '../contentSecurity.ts';
import { effectiveTheme, useEffectiveTheme } from '../contentTheme.ts';
import { announceResize, useVisible } from '../useVisible.ts';
import type { ReactNode } from 'react';

export function SvgBlock({ label, kind, source, incomplete, draw, filename, expandedExtra, extraMenu }: {
  label: string; kind: string; source: string; incomplete?: boolean; filename: string;
  /** Produce SVG text for the source in the given theme. Sanitized here. */
  draw: (source: string, theme: 'dark' | 'light') => Promise<string>;
  expandedExtra?: (source: string, theme: 'dark' | 'light') => ReactNode;
  extraMenu?: { key: string; label: string; onClick: () => void }[];
}) {
  const ref = useRef<HTMLDivElement>(null), visible = useVisible(ref);
  const theme = useEffectiveTheme(), key = useMemo(() => `${kind}:${theme}:${fingerprint(source)}`, [kind, theme, source]);
  const [svg, setSvg] = useState(() => svgCache.get(key) ?? ''), [error, setError] = useState(''), [open, setOpen] = useState(false), [busy, setBusy] = useState(false);
  const big = tooLarge(source), stamp = useRef(0);
  useEffect(() => {
    const cached = svgCache.get(key);
    if (cached !== undefined) { setSvg(cached); setError(''); return; }
    if (!visible || incomplete || big) return;
    const mine = ++stamp.current;
    const t = setTimeout(async () => {   // coalesce: a completed block is drawn once, not on every keystroke of a streaming reply
      try {
        const out = sanitizeSvg(await draw(source, effectiveTheme()));
        if (mine !== stamp.current) return;
        svgCache.set(key, out); setSvg(out); setError(''); requestAnimationFrame(announceResize);
      } catch (e) { if (mine === stamp.current) setError(e instanceof Error ? e.message.split('\n')[0] : String(e)); }
    }, 200);
    return () => clearTimeout(t);
  }, [key, visible, incomplete, big]);   // eslint-disable-line react-hooks/exhaustive-deps
  const png = async () => svgToPng(svg, { scale: 3, background: undefined });
  const act = async (f: () => Promise<void>) => { setBusy(true); try { await f(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } };
  const items = svg ? [
    { key: 'png', label: 'Save as PNG', onClick: () => void act(async () => downloadBlob(filename + '.png', await png())) },
    { key: 'svg', label: 'Save as SVG', onClick: () => downloadText(filename + '.svg', svg, 'image/svg+xml') },
    { key: 'img', label: 'Copy image', onClick: () => void act(async () => copyImage(await png())) },
    ...(extraMenu ?? []),
  ] : [];
  const failed = !!error && !svg;
  const note = big || (incomplete ? 'Waiting for the rest of this block…' : failed ? 'Could not draw this ' + label.toLowerCase() + ': ' + error
    : error ? 'The latest text could not be drawn yet: ' + error : busy ? 'Working…' : undefined);
  return <div ref={ref}>
    <ContentBlock label={label} source={source} sourceOnly={!!big || incomplete || failed} note={note} onExpand={svg ? () => setOpen(true) : undefined} menu={items}>
      {svg ? <div className="svg-host" role="img" aria-label={label} dangerouslySetInnerHTML={{ __html: svg }} /> : <div className="cblock-pending meta">Drawing…</div>}
    </ContentBlock>
    {open && svg && <ExpandedContentViewer title={label} source={source} filename={filename} onClose={() => setOpen(false)} zoomable
      actions={[{ label: 'PNG', onClick: async () => downloadBlob(filename + '.png', await png()) }, { label: 'SVG', onClick: () => downloadText(filename + '.svg', svg, 'image/svg+xml') },
        { label: 'Copy image', onClick: async () => copyImage(await png()) }]}>
      {expandedExtra?.(source, theme) ?? <div className="svg-host svg-host-large" dangerouslySetInnerHTML={{ __html: svg }} />}
    </ExpandedContentViewer>}
  </div>;
}
