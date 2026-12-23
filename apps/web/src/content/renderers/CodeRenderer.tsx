// Syntax-highlighted code through Shiki (MIT), the JavaScript regex engine (no WebAssembly), languages and themes loaded on demand.
// Copy returns the exact source (never line numbers or toolbar text). Incomplete (streaming) fences stay plain monospace; a completed block
// is highlighted once per source + language + theme and reused.
import { useEffect, useMemo, useState } from 'react';
import { Button } from 'antd';
import { WrapTextIcon, HashIcon } from 'lucide-react';
import { Icon } from '../../icons.tsx';
import { ContentBlock } from '../ContentBlock.tsx';
import { ExpandedContentViewer } from '../viewer/ExpandedContentViewer.tsx';
import { downloadText } from '../viewer/exportContent.ts';
import { htmlCache } from '../contentCache.ts';
import { fingerprint } from '../contentTypes.ts';
import { useEffectiveTheme } from '../contentTheme.ts';
import { useView } from '../../view.ts';
import { announceResize } from '../useVisible.ts';

type Shiki = typeof import('shiki');
let loaded: Promise<{ shiki: Shiki; hl: Awaited<ReturnType<Shiki['createHighlighter']>> }> | undefined;
const engine = () => loaded ??= import('shiki').then(async shiki => ({ shiki, hl: await shiki.createHighlighter({ themes: ['github-dark-default', 'github-light-default'], langs: [], engine: shiki.createJavaScriptRegexEngine() }) }));
const queue: { p: Promise<unknown> } = { p: Promise.resolve() };

/** Highlighted HTML (escaped by Shiki), or undefined when the language is unknown. Serialized so grammars load once. */
export async function highlight(code: string, lang: string, theme: 'dark' | 'light'): Promise<string | undefined> {
  const key = `${theme}:${lang}:${fingerprint(code)}`, hit = htmlCache.get(key); if (hit !== undefined) return hit || undefined;
  const run = async () => {
    const { shiki, hl } = await engine();
    const known = (shiki.bundledLanguages as Record<string, unknown>)[lang];
    if (!known) { htmlCache.set(key, ''); return undefined; }
    await hl.loadLanguage(known as never);
    const html = hl.codeToHtml(code, { lang, theme: theme === 'dark' ? 'github-dark-default' : 'github-light-default' });
    htmlCache.set(key, html); return html;
  };
  const next = queue.p.then(run, run); queue.p = next.catch(() => undefined); return next;
}
const EXT: Record<string, string> = { typescript: 'ts', javascript: 'js', python: 'py', csharp: 'cs', cpp: 'cpp', powershell: 'ps1', bash: 'sh', shellscript: 'sh', yaml: 'yml', markdown: 'md' };
const COLLAPSE_AT = 40, COLLAPSED_LINES = 20;

export default function CodeRenderer({ source, lang, filename, incomplete, bare }: { source: string; lang: string; filename?: string; incomplete?: boolean; bare?: boolean }) {
  const view = useView(), theme = useEffectiveTheme();
  const [wrapOverride, setWrap] = useState<boolean | null>(null), [linesOverride, setLines] = useState<boolean | null>(null), [html, setHtml] = useState<string>(), [open, setOpen] = useState(false), [expanded, setExpanded] = useState(false);
  const wrap = wrapOverride ?? view.codeWrap, lines = linesOverride ?? view.codeLines;   // a block's own toggle wins; otherwise the Settings preference, live
  const code = source.replace(/\n$/, ''), total = useMemo(() => code.split('\n').length, [code]);
  useEffect(() => {
    if (incomplete || !view.highlight || !lang) { setHtml(undefined); return; } let off = false;
    void highlight(code, lang, theme).then(h => { if (!off) { setHtml(h); requestAnimationFrame(announceResize); } }).catch(() => { if (!off) setHtml(undefined); });
    return () => { off = true; };
  }, [code, lang, theme, incomplete, view.highlight]);
  const long = total > COLLAPSE_AT && !expanded;
  const name = filename ?? 'code.' + (EXT[lang] ?? (lang || 'txt'));
  const body = (cls: string) => html ? <div className={cls} dangerouslySetInnerHTML={{ __html: html }} /> : <pre className={cls + ' code-plain'}><code>{code}</code></pre>;
  if (bare) return <div className="code-wrap">{body('code-body')}</div>;
  return <>
    <ContentBlock label={filename ?? (lang || 'Code')} source={code} className="code-block"
      onExpand={total > 8 ? () => setOpen(true) : undefined}
      extra={<>
        <Button size="small" type="text" className="cblock-btn" aria-pressed={wrap} title="Wrap long lines" onClick={() => setWrap(x => !x)}><Icon icon={WrapTextIcon} /></Button>
        <Button size="small" type="text" className="cblock-btn" aria-pressed={lines} title="Line numbers" onClick={() => setLines(x => !x)}><Icon icon={HashIcon} /></Button></>}
      menu={[{ key: 'save', label: 'Save as ' + name, onClick: () => downloadText(name, code + '\n') }]}>
      <div className={'code-wrap ' + (wrap ? 'wrap ' : '') + (lines ? 'numbered ' : '') + (long ? 'collapsed' : '')} style={long ? { maxHeight: `calc(${COLLAPSED_LINES} * 1.5em + 1.2em)` } : undefined}>{body('code-body')}</div>
      {total > COLLAPSE_AT && <Button size="small" type="link" className="link code-more" onClick={() => setExpanded(x => !x)}>{expanded ? 'Collapse' : `Show ${total - COLLAPSED_LINES} more lines`}</Button>}
    </ContentBlock>
    {open && <ExpandedContentViewer title={name} source={code} filename={name} onClose={() => setOpen(false)} zoomable={false}
      actions={[{ label: 'Save', onClick: () => downloadText(name, code + '\n') }]}><div className={'code-wrap ' + (wrap ? 'wrap ' : '') + (lines ? 'numbered' : '')}>{body('code-body')}</div></ExpandedContentViewer>}
  </>;
}
