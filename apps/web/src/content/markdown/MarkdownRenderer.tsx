// The Markdown pipeline for every message, answer, report and summary. GFM + MADS line breaks + math (loaded on demand) + callouts. Raw HTML
// is never parsed (no rehype-raw), links are scheme-checked, and each fenced block goes to its specialized renderer or plain code.
import { Suspense, createContext, memo, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { remarkBreaks } from '../../chatText.ts';
import { useView } from '../../view.ts';
import { BlockBoundary, ContentBlock } from '../ContentBlock.tsx';
import { blockKind, fenceLanguage, openFenceOffset } from '../contentTypes.ts';
import { safeHref } from '../contentSecurity.ts';
import { ColorRenderer, DiffRenderer, GraphvizRenderer, MathRenderer, MermaidRenderer, MusicRenderer, StructuredDataRenderer, VegaLiteRenderer } from '../rendererRegistry.ts';
import CodeRenderer from '../renderers/CodeRenderer.tsx';
import { Swatch } from '../renderers/ColorRenderer.tsx';
import { HEX, parseColor } from '../renderers/colors.ts';
import { rehypeCallouts } from './calloutPlugin.ts';
import { protectDollars } from './dollars.ts';
import { FileRef, looksLikeFileRef } from './FileRef.tsx';
import { MarkdownTable } from './MarkdownTable.tsx';
import { CalloutBox } from './MarkdownCallout.tsx';

export interface RichOptions {
  projectId?: string;
  /** Renders a project-relative or attached image (needs the app's authenticated loader). */
  image?: (src: string, alt: string) => ReactNode;
}
const Ctx = createContext<{ open: number; opts: RichOptions }>({ open: -1, opts: {} });
const BASE_PLUGINS = [remarkGfm, remarkBreaks];

/** remark-math + rehype-katex are loaded only when a message has something that could be math. */
type MathPlugins = { remark: unknown[]; rehype: unknown[] } | undefined;
let mathLoaded: MathPlugins, mathLoading: Promise<void> | undefined;
const MAYBE_MATH = /\$\$|\\\(|\$[^\s$][^$\n]*\$/;
function useMath(body: string, enabled: boolean): MathPlugins {
  const need = enabled && MAYBE_MATH.test(body), [, force] = useState(0);
  useEffect(() => {
    if (!need || mathLoaded) return; let off = false;
    mathLoading ??= (async () => {
      const [{ default: remarkMath }, { default: rehypeKatex }] = await Promise.all([import('remark-math'), import('rehype-katex'), import('katex/dist/katex.min.css')]);
      mathLoaded = { remark: [[remarkMath, { singleDollarTextMath: true }]], rehype: [[rehypeKatex, { throwOnError: false, trust: false, strict: 'ignore', maxExpand: 1000, output: 'htmlAndMathml' }]] };
    })();
    void mathLoading.then(() => { if (!off) force(n => n + 1); });
    return () => { off = true; };
  }, [need]);
  return need ? mathLoaded : undefined;
}

const textOf = (c: ReactNode): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map(textOf).join('') : '';
type PreProps = { children?: ReactNode; node?: { position?: { start?: { offset?: number } } } };

function Block({ children, node }: PreProps) {
  const { open } = useContext(Ctx), view = useView();
  const only = Array.isArray(children) ? children[0] : children;
  const props = (only as { props?: { className?: string; children?: ReactNode } } | null)?.props;
  const lang = fenceLanguage(props?.className), source = textOf(props?.children).replace(/\n$/, '');
  const start = node?.position?.start?.offset ?? -1, incomplete = open >= 0 && start >= 0 && Math.abs(start - open) <= 3;
  const k0 = blockKind(lang), kind = view.diagrams || incomplete || !['mermaid', 'graphviz', 'chart', 'music'].includes(k0) ? k0 : 'code';   // the diagrams switch covers diagrams, charts and notation only
  const fallback = <ContentBlock label={lang || 'Code'} source={source} sourceOnly note="Loading…" />;
  const label = ({ mermaid: 'Diagram', graphviz: 'Graph', chart: 'Chart', diff: 'Diff', data: 'Data', music: 'Music', palette: 'Palette', math: 'Math', code: 'Code' } as const)[kind];
  const draw = () => {
    switch (kind) {
      case 'mermaid': return <MermaidRenderer source={source} incomplete={incomplete} />;
      case 'graphviz': return <GraphvizRenderer source={source} incomplete={incomplete} />;
      case 'chart': return <VegaLiteRenderer source={source} incomplete={incomplete} />;
      case 'diff': return <DiffRenderer source={source} incomplete={incomplete} />;
      case 'data': return <StructuredDataRenderer source={source} lang={lang} incomplete={incomplete} />;
      case 'music': return <MusicRenderer source={source} incomplete={incomplete} />;
      case 'palette': return <ColorRenderer source={source} incomplete={incomplete} />;
      case 'math': return <MathRenderer source={source} incomplete={incomplete} />;
      default: { const m = /^\s*(?:\/\/|#)?\s*([\w./\\-]+\.\w+)\s*$/.exec(source.split('\n', 1)[0] ?? ''); void m; return <CodeRenderer source={source} lang={lang} incomplete={incomplete} />; }
    }
  };
  return <BlockBoundary label={label} source={source}><Suspense fallback={fallback}>{draw()}</Suspense></BlockBoundary>;
}
function InlineCode({ children, className, node }: { children?: ReactNode; className?: string; node?: unknown }) {
  const { opts } = useContext(Ctx); void node;
  const text = textOf(children);
  if (className) return <code className={className}>{children}</code>;
  if (parseColor(text) && (!/^#/.test(text) || (HEX.test(text) && (text.length > 5 || /[a-f]/i.test(text))))) return <><code>{text}</code> <Swatch raw={text} /></>;
  if (opts.projectId && looksLikeFileRef(text)) return <FileRef text={text} projectId={opts.projectId} />;
  return <code>{children}</code>;
}
function Quote(props: { children?: ReactNode; [k: string]: unknown }) {
  const kind = props['data-callout'] as string | undefined;
  return kind ? <CalloutBox kind={kind}>{props.children}</CalloutBox> : <blockquote>{props.children}</blockquote>;
}

export const MarkdownRenderer = memo(function MarkdownRenderer({ body, options, math = true }: { body: string; options?: RichOptions; math?: boolean }) {
  const opts = options ?? {}, plugins = useMath(body, math);
  const open = useMemo(() => openFenceOffset(body), [body]);
  const components = useMemo<Components>(() => ({
    pre: Block as never,
    code: InlineCode as never,
    blockquote: Quote as never,
    table: MarkdownTable as never,
    img: ({ src, alt }) => { const s = String(src ?? ''); return !/^(?:[a-z][a-z0-9+.-]+:\/\/|data:|blob:)/i.test(s) && opts.image ? <>{opts.image(s, alt || s)}</> : <span className="meta">[image: {alt || s}]</span>; },
    a: ({ href, children }) => { const h = safeHref(href); return h ? <a href={h} target="_blank" rel="noopener noreferrer nofollow">{children}</a> : <span>{children}</span>; },
  }), [opts.image]);   // eslint-disable-line react-hooks/exhaustive-deps
  const value = useMemo(() => ({ open, opts }), [open, opts.projectId, opts.image]);   // eslint-disable-line react-hooks/exhaustive-deps
  const text = plugins ? protectDollars(body) : body;
  return <Ctx.Provider value={value}>
    <Markdown skipHtml remarkPlugins={[...BASE_PLUGINS, ...(plugins?.remark ?? [])] as never} rehypePlugins={[rehypeCallouts, ...(plugins?.rehype ?? [])] as never} components={components}>{text}</Markdown>
  </Ctx.Provider>;
});
