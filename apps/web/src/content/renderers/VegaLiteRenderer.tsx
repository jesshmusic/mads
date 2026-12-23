// Vega-Lite / Vega (BSD-3) charts from EMBEDDED data only. Expressions run through vega-interpreter (an AST interpreter), so no eval and no
// 'unsafe-eval' in the CSP. Remote data, files, URLs, signals that load, and oversized specs are refused before anything is built.
import { useEffect, useRef, useState } from 'react';
import { SvgBlock } from './SvgBlock.tsx';
import { palette } from '../contentTheme.ts';
import { checkChartSpec } from './chartSpec.ts';
import { downloadText, toCsv } from '../viewer/exportContent.ts';
import { ExpandedContentViewer } from '../viewer/ExpandedContentViewer.tsx';

const refuseLoader = { load: async () => { throw new Error('Remote loading is disabled.'); }, sanitize: async () => { throw new Error('Remote loading is disabled.'); }, http: async () => { throw new Error('Remote loading is disabled.'); }, file: async () => { throw new Error('File loading is disabled.'); } };

async function build(source: string) {
  let spec: Record<string, any>; try { spec = JSON.parse(source); } catch (e) { throw new Error('Invalid JSON: ' + (e instanceof Error ? e.message : e)); }
  checkChartSpec(spec);
  const [vega, vl, { expressionInterpreter }] = await Promise.all([import('vega'), import('vega-lite'), import('vega-interpreter')]);
  const c = palette(), grid = c.border;
  const config = { background: 'transparent', font: c.font, view: { stroke: 'transparent' }, title: { color: c.text }, text: { color: c.text },
    axis: { labelColor: c.muted, titleColor: c.text, domainColor: grid, gridColor: grid, tickColor: grid }, legend: { labelColor: c.muted, titleColor: c.text },
    range: { category: [c.claude, c.codex, c.gpt, c.chatgpt, '#e6c07b', '#e06c75', '#56b6c2', '#98c379'] }, ...(spec.config ?? {}) };
  const isLite = !spec.$schema || /vega-lite/i.test(String(spec.$schema)) || !('marks' in spec);
  const compiled = isLite ? vl.compile({ ...spec, config } as never).spec : spec;
  const runtime = vega.parse(compiled as never, undefined, { ast: true } as never);
  return { vega, runtime, interpreter: expressionInterpreter, spec };
}
async function toSvg(source: string) {
  const { vega, runtime, interpreter } = await build(source);
  const view = new vega.View(runtime, { expr: interpreter as never, renderer: 'none', loader: refuseLoader as never, logLevel: vega.Warn });
  try { return await view.toSVG(); } finally { view.finalize(); }
}
function tableOf(spec: Record<string, any>): string[][] | undefined {
  const values = spec?.data?.values ?? spec?.datasets?.[Object.keys(spec?.datasets ?? {})[0]];
  if (!Array.isArray(values) || !values.length || typeof values[0] !== 'object') return undefined;
  const cols = [...new Set(values.flatMap((r: object) => Object.keys(r)))];
  return [cols, ...values.map((r: Record<string, unknown>) => cols.map(c => String(r[c] ?? '')))];
}
/** Live (hoverable) chart for the expanded viewer: a Vega SVG view with a plain tooltip. Built once per source and finalized on cleanup; tooltip state never rebuilds it. */
function LiveChart({ source }: { source: string }) {
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current; if (!el) return;
    let off = false, view: { finalize(): void } | undefined;
    void build(source).then(async ({ vega, runtime, interpreter }) => {
      if (off) return;
      const v = new vega.View(runtime, { expr: interpreter as never, renderer: 'svg', loader: refuseLoader as never, container: el, hover: true });
      v.tooltip((_h: unknown, ev: MouseEvent, _i: unknown, value: unknown) => {
        if (value == null) return setTip(null);
        const text = typeof value === 'object' ? Object.entries(value as object).map(([k, x]) => `${k}: ${x}`).join('\n') : String(value);
        setTip({ x: ev.clientX + 12, y: ev.clientY + 12, text });
      });
      await v.runAsync(); if (off) v.finalize(); else view = v;
    }).catch(() => undefined);
    return () => { off = true; view?.finalize(); };
  }, [source]);
  return <div className="live-chart" ref={host} onMouseLeave={() => setTip(null)}>
    {tip && <div className="chart-tip" style={{ left: tip.x, top: tip.y }} role="tooltip">{tip.text}</div>}</div>;
}
export default function VegaLiteRenderer({ source, incomplete }: { source: string; incomplete?: boolean }) {
  const [data, setData] = useState(false);
  let table: string[][] | undefined; try { table = tableOf(JSON.parse(source)); } catch { /* not valid yet */ }
  return <>
    <SvgBlock label="Chart" kind="vega-lite" source={source} incomplete={incomplete} draw={toSvg} filename="chart"
      expandedExtra={src => <LiveChart source={src} />}
      extraMenu={table ? [{ key: 'data', label: 'View data', onClick: () => setData(true) }, { key: 'csv', label: 'Save data as CSV', onClick: () => downloadText('chart-data.csv', toCsv(table!), 'text/csv') },
        { key: 'spec', label: 'Save specification', onClick: () => downloadText('chart.vl.json', source, 'application/json') }] : [{ key: 'spec', label: 'Save specification', onClick: () => downloadText('chart.vl.json', source, 'application/json') }]} />
    {data && table && <ExpandedContentViewer title="Chart data" onClose={() => setData(false)} zoomable={false}>
      <table className="data-table"><thead><tr>{table[0].map(c => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{table.slice(1, 1001).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></ExpandedContentViewer>}
  </>;
}
