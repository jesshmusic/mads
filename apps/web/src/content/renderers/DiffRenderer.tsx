// Code differences: compact unified view inline; expanded unified or side-by-side with file names, line numbers and changed-section navigation.
// Symbols (+ / -) accompany the colors. Display only: rendering a patch never applies it, and a patch in a reply is illustrative unless MADS's
// own Changes record says otherwise.
import { useMemo, useRef, useState } from 'react';
import { Button } from 'antd';
import { ContentBlock } from '../ContentBlock.tsx';
import { ExpandedContentViewer } from '../viewer/ExpandedContentViewer.tsx';
import { downloadText } from '../viewer/exportContent.ts';
import { parseDiff, sideBySide, type DiffFile, type DiffLine } from './diffParse.ts';

const SIGN = { add: '+', del: '−', ctx: ' ', meta: '' } as const;
function Unified({ file }: { file: DiffFile }) {
  return <table className="diff-table" aria-label={'Changes to ' + (file.name || 'code')}><tbody>{file.lines.map((l, i) => <tr key={i} className={'diff-' + l.type} data-change={l.type === 'add' || l.type === 'del' ? '' : undefined}>
    <td className="diff-no" aria-hidden>{l.oldNo ?? ''}</td><td className="diff-no" aria-hidden>{l.newNo ?? ''}</td>
    <td className="diff-sign" aria-label={l.type === 'add' ? 'added' : l.type === 'del' ? 'removed' : undefined}>{SIGN[l.type]}</td><td className="diff-text"><code>{l.text}</code></td></tr>)}</tbody></table>;
}
function Split({ file }: { file: DiffFile }) {
  const cell = (l: DiffLine | undefined, side: 'old' | 'new') => <>
    <td className="diff-no" aria-hidden>{l && l.type !== 'meta' ? (side === 'old' ? l.oldNo : l.newNo) ?? '' : ''}</td>
    <td className={'diff-text ' + (l ? 'diff-' + (l.type === 'meta' ? 'meta' : side === 'old' ? (l.type === 'del' ? 'del' : 'ctx') : (l.type === 'add' ? 'add' : 'ctx')) : 'diff-empty')}
      {...(l && (l.type === 'add' || l.type === 'del') ? { 'data-change': '' } : {})}><code>{l ? (l.type === 'add' && side === 'old' ? '' : l.type === 'del' && side === 'new' ? '' : l.text) : ''}</code></td></>;
  return <table className="diff-table diff-split"><tbody>{sideBySide(file.lines).map(([a, b], i) => <tr key={i}>{cell(a, 'old')}{cell(b, 'new')}</tr>)}</tbody></table>;
}
export default function DiffRenderer({ source, incomplete }: { source: string; incomplete?: boolean }) {
  const files = useMemo(() => incomplete ? [] : parseDiff(source), [source, incomplete]);
  const [open, setOpen] = useState(false), [mode, setMode] = useState<'unified' | 'split'>('unified'), [at, setAt] = useState(-1);
  const stage = useRef<HTMLDivElement>(null);
  const added = files.reduce((n, f) => n + f.added, 0), removed = files.reduce((n, f) => n + f.removed, 0);
  const jump = (d: number) => {
    const rows = [...(stage.current?.querySelectorAll('[data-change]') ?? [])]; if (!rows.length) return;
    // Changed sections: move to the first change after the current one that starts a new run.
    const starts = rows.filter((r, i) => i === 0 || r.closest('tr')?.previousElementSibling !== rows[i - 1].closest('tr'));
    const next = (at + d + starts.length) % starts.length; setAt(next); starts[next].scrollIntoView({ block: 'center' });
  };
  const body = (m: 'unified' | 'split') => files.map((f, i) => <div key={i} className="diff-file">
    {f.name && <div className="diff-name"><strong>{f.name}</strong> <span className="meta">+{f.added} −{f.removed}</span></div>}
    {m === 'split' ? <Split file={f} /> : <Unified file={f} />}</div>);
  return <>
    <ContentBlock label="Diff" source={source} sourceOnly={incomplete || !files.length} onExpand={() => setOpen(true)}
      note={incomplete ? 'Waiting for the rest of this block…' : !files.length ? 'No changes to show.' : undefined} className="diff-block"
      menu={[{ key: 'save', label: 'Save patch', onClick: () => downloadText('changes.patch', source.endsWith('\n') ? source : source + '\n', 'text/x-diff') }]}
      extra={files.length ? <span className="meta cblock-stat">+{added} −{removed}</span> : undefined}>
      <div className="diff-scroll">{body('unified')}</div>
    </ContentBlock>
    {open && <ExpandedContentViewer title="Changes" source={source} onClose={() => setOpen(false)} zoomable={false} actions={[{ label: 'Save patch', onClick: () => downloadText('changes.patch', source, 'text/x-diff') }]}>
      <div className="diff-viewer" ref={stage}>
        <div className="diff-tools"><Button size="small" aria-pressed={mode === 'unified'} onClick={() => setMode('unified')}>Unified</Button>
          <Button size="small" aria-pressed={mode === 'split'} onClick={() => setMode('split')}>Side by side</Button>
          <Button size="small" onClick={() => jump(-1)}>Previous change</Button><Button size="small" onClick={() => jump(1)}>Next change</Button></div>
        {body(mode)}</div></ExpandedContentViewer>}
  </>;
}
