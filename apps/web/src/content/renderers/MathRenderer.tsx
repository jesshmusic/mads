// A fenced ```math / ```latex block as display math through KaTeX (MIT). trust is off and expansion is bounded; on a LaTeX error the source stays.
import { useEffect, useState } from 'react';
import { ContentBlock } from '../ContentBlock.tsx';
import { ExpandedContentViewer } from '../viewer/ExpandedContentViewer.tsx';
import { tooLarge } from '../contentSecurity.ts';

export const KATEX_OPTIONS = { displayMode: true, throwOnError: true, trust: false, strict: 'ignore' as const, maxExpand: 1000, maxSize: 50, output: 'htmlAndMathml' as const };
export default function MathRenderer({ source, incomplete }: { source: string; incomplete?: boolean }) {
  const [html, setHtml] = useState(''), [error, setError] = useState(''), [open, setOpen] = useState(false), big = tooLarge(source, 20_000);
  useEffect(() => {
    if (incomplete || big) return; let off = false;
    void (async () => { try { const katex = (await import('katex')).default; await import('katex/dist/katex.min.css');
      const out = katex.renderToString(source.trim(), KATEX_OPTIONS); if (!off) { setHtml(out); setError(''); } } catch (e) { if (!off) setError(e instanceof Error ? e.message.replace(/^KaTeX parse error: /, '').split('\n')[0] : String(e)); } })();
    return () => { off = true; };
  }, [source, incomplete, big]);
  return <>
    <ContentBlock label="Math" source={source} sourceOnly={incomplete || !!big || (!!error && !html)} onExpand={html ? () => setOpen(true) : undefined}
      note={big || (error ? 'Could not typeset this equation: ' + error : incomplete ? 'Waiting for the rest of this block…' : undefined)}>
      <div className="math-block" dangerouslySetInnerHTML={{ __html: html }} />
    </ContentBlock>
    {open && <ExpandedContentViewer title="Math" source={source} onClose={() => setOpen(false)} zoomable><div className="math-block math-large" dangerouslySetInnerHTML={{ __html: html }} /></ExpandedContentViewer>}
  </>;
}
