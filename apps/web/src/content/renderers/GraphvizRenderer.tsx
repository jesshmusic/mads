// Graphviz DOT through Viz.js (MIT), packaged locally (WebAssembly). Loaded on first use; image attributes and external links are removed
// by the shared SVG sanitizer; layout is bounded by source size and edge count.
import { SvgBlock } from './SvgBlock.tsx';
import { palette } from '../contentTheme.ts';

let loaded: Promise<{ renderString: (s: string, o?: object) => string }> | undefined;
const viz = () => loaded ??= import('@viz-js/viz').then(m => m.instance());
const EDGES = 3000;
export async function drawDot(source: string): Promise<string> {
  if ((source.match(/->|--/g) ?? []).length > EDGES) throw new Error(`Too many edges to lay out here (limit ${EDGES}).`);
  if (/\b(image|shapefile|fontpath|imagepath)\s*=/i.test(source)) throw new Error('External files are not allowed in a graph.');
  const c = palette(), q = (s: string) => `"${s}"`;
  const defaults = `bgcolor=transparent; graph [fontname=${q(c.font.split(',')[0].replace(/["']/g, '') || 'sans-serif')}, fontcolor=${q(c.text)}, color=${q(c.border)}]; node [color=${q(c.border)}, fontcolor=${q(c.text)}, fontname="sans-serif"]; edge [color=${q(c.muted)}, fontcolor=${q(c.muted)}, fontname="sans-serif"];`;
  const dot = source.replace(/\{/, '{ ' + defaults);
  return (await viz()).renderString(dot, { format: 'svg', engine: 'dot' });
}
export default function GraphvizRenderer({ source, incomplete }: { source: string; incomplete?: boolean }) {
  return <SvgBlock label="Graph" kind="graphviz" source={source} incomplete={incomplete} draw={drawDot} filename="graph" />;
}
