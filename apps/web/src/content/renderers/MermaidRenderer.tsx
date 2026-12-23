// Mermaid (MIT), loaded on first use. securityLevel 'strict', no HTML labels (so no foreignObject), directives stripped (they can try to
// override settings), a bounded size, one render at a time, and a time bound so a pathological diagram cannot freeze drawing.
import { SvgBlock } from './SvgBlock.tsx';
import { palette } from '../contentTheme.ts';

let loaded: Promise<typeof import('mermaid').default> | undefined;
const library = () => loaded ??= import('mermaid').then(m => m.default);
let counter = 0, queue: Promise<unknown> = Promise.resolve();
const withTimeout = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error('Drawing took too long (over ' + ms / 1000 + ' seconds).')), ms))]);

export async function drawMermaid(source: string, theme: 'dark' | 'light'): Promise<string> {
  const mermaid = await library(), c = palette();
  const text = source.replace(/^\s*%%\{[\s\S]*?\}%%\s*$/gm, '').trim();
  const run = async () => {
    mermaid.initialize(({ startOnLoad: false, securityLevel: 'strict', theme: 'base', maxTextSize: 50_000, maxEdges: 600, htmlLabels: false, flowchart: { htmlLabels: false }, fontFamily: c.font,
      themeVariables: { darkMode: theme === 'dark', background: 'transparent', fontFamily: c.font, primaryColor: c.card, primaryBorderColor: c.border, primaryTextColor: c.text,
        secondaryColor: c.bg, tertiaryColor: c.bg, lineColor: c.muted, textColor: c.text, mainBkg: c.card, nodeBorder: c.border, clusterBkg: c.bg, clusterBorder: c.border,
        edgeLabelBackground: c.bg, noteBkgColor: c.card, noteTextColor: c.text, actorBkg: c.card, actorBorder: c.border, actorTextColor: c.text, signalColor: c.muted, signalTextColor: c.text } }) as never);
    const id = 'mermaid-' + (++counter);
    try { return (await mermaid.render(id, text)).svg; } finally { document.getElementById('d' + id)?.remove(); document.getElementById(id)?.remove(); }
  };
  const next = queue.then(() => withTimeout(run(), 15_000));
  queue = next.catch(() => undefined);
  return next;
}
export default function MermaidRenderer({ source, incomplete }: { source: string; incomplete?: boolean }) {
  return <SvgBlock label="Diagram" kind="mermaid" source={source} incomplete={incomplete} draw={drawMermaid} filename="diagram" />;
}
