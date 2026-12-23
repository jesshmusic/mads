// JSON / JSONC / YAML / TOML / CSV / TSV. Highlighted source by default (never forced into a tree); valid data can switch to an expandable
// tree (search, copy value / path, pretty or compact) and CSV/TSV to a table. Parse failure keeps the exact source.
import { useEffect, useMemo, useState } from 'react';
import { Button, Input } from 'antd';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { Icon } from '../../icons.tsx';
import { ContentBlock } from '../ContentBlock.tsx';
import { copyText, downloadText, toCsv, toTsv } from '../viewer/exportContent.ts';
import { ExpandedContentViewer } from '../viewer/ExpandedContentViewer.tsx';
import CodeRenderer from './CodeRenderer.tsx';
import { countNodes, parseData, stripJsonc, type Parsed } from './dataParse.ts';

const pathText = (path: (string | number)[]) => path.reduce<string>((p, k) => typeof k === 'number' ? `${p}[${k}]` : /^[A-Za-z_]\w*$/.test(k) ? `${p}.${k}` : `${p}[${JSON.stringify(k)}]`, '$');
const isObj = (v: unknown): v is object => !!v && typeof v === 'object';
const matches = (v: unknown, q: string): boolean => !q || (isObj(v) ? Object.entries(v).some(([k, x]) => k.toLowerCase().includes(q) || matches(x, q)) : String(v).toLowerCase().includes(q));

function Node({ k, v, path, q, depth }: { k?: string | number; v: unknown; path: (string | number)[]; q: string; depth: number }) {
  const [open, setOpen] = useState(depth < 2 || !!q);
  if (!matches(v, q) && !(k !== undefined && String(k).toLowerCase().includes(q))) return null;
  const label = k === undefined ? null : <span className="tree-key">{typeof k === 'number' ? k : JSON.stringify(k).slice(1, -1)}<span className="meta">: </span></span>;
  const actions = <span className="tree-actions"><button type="button" onClick={() => void copyText(pathText(path))} title="Copy path">path</button>
    <button type="button" onClick={() => void copyText(isObj(v) ? JSON.stringify(v, null, 2) : String(v))} title="Copy value">value</button></span>;
  if (!isObj(v)) return <li className="tree-leaf">{label}<span className={'tree-val tree-' + (v === null ? 'null' : typeof v)}>{typeof v === 'string' ? JSON.stringify(v) : String(v)}</span>{actions}</li>;
  const entries = Object.entries(v), arr = Array.isArray(v);
  return <li><button type="button" className="tree-toggle" aria-expanded={open} onClick={() => setOpen(o => !o)}><Icon icon={open ? ChevronDownIcon : ChevronRightIcon} size={14} />{label}
    <span className="meta">{arr ? `[${entries.length}]` : `{${entries.length}}`}</span></button>{actions}
    {open && <ul>{entries.map(([ck, cv]) => <Node key={ck} k={arr ? Number(ck) : ck} v={cv} path={[...path, arr ? Number(ck) : ck]} q={q} depth={depth + 1} />)}</ul>}</li>;
}
function Rows({ rows }: { rows: string[][] }) {
  const [head, ...body] = rows;
  return <table className="data-table"><thead><tr>{head.map((c, i) => <th key={i}>{c}</th>)}</tr></thead><tbody>{body.slice(0, 2000).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table>;
}
export default function StructuredDataRenderer({ source, lang, incomplete }: { source: string; lang: string; incomplete?: boolean }) {
  const [parsed, setParsed] = useState<Parsed>(), [error, setError] = useState(''), [view, setView] = useState<'source' | 'tree' | 'table'>('source'), [q, setQ] = useState(''), [compact, setCompact] = useState(false), [open, setOpen] = useState(false);
  useEffect(() => {
    if (incomplete) return; let off = false;
    void parseData(lang, source).then(p => { if (p.kind === 'tree') countNodes(p.value); if (!off) { setParsed(p); setError(''); } }).catch(e => { if (!off) { setParsed(undefined); setError(e instanceof Error ? e.message.split('\n')[0] : String(e)); } });
    return () => { off = true; };
  }, [source, lang, incomplete]);
  const json = useMemo(() => parsed?.kind === 'tree' && (lang === 'json' || lang === 'jsonc') ? (() => { try { return JSON.stringify(JSON.parse(lang === 'jsonc' ? stripJsonc(source) : source), null, compact ? 0 : 2); } catch { return source; } })() : source, [parsed, compact, source, lang]);
  const canTree = parsed?.kind === 'tree', canTable = parsed?.kind === 'table', shown = view === 'tree' && canTree ? 'tree' : view === 'table' && canTable ? 'table' : 'source';
  if (incomplete || (!parsed && error)) return <CodeRenderer source={source} lang={lang === 'yml' ? 'yaml' : lang} incomplete={incomplete} />;
  const tree = parsed?.kind === 'tree' ? <div className="tree"><Input size="small" allowClear placeholder="Search keys and values" aria-label="Search data" value={q} onChange={e => setQ(e.target.value.toLowerCase())} />
    <ul className="tree-root"><Node v={parsed.value} path={[]} q={q} depth={0} /></ul></div> : null;
  const table = parsed?.kind === 'table' && parsed.rows.length ? <div className="diff-scroll"><Rows rows={parsed.rows} /></div> : null;
  const tools = <>
    {canTree && <Button size="small" type="text" className="cblock-btn" aria-pressed={shown === 'tree'} onClick={() => setView(shown === 'tree' ? 'source' : 'tree')}>{shown === 'tree' ? 'Source' : 'Tree'}</Button>}
    {canTable && <Button size="small" type="text" className="cblock-btn" aria-pressed={shown === 'table'} onClick={() => setView(shown === 'table' ? 'source' : 'table')}>{shown === 'table' ? 'Source' : 'Table'}</Button>}
    {canTree && (lang === 'json' || lang === 'jsonc') && shown === 'source' && <Button size="small" type="text" className="cblock-btn" aria-pressed={compact} onClick={() => setCompact(c => !c)}>{compact ? 'Pretty' : 'Compact'}</Button>}</>;
  const menu = [{ key: 'save', label: 'Save as ' + (lang === 'yml' ? 'yaml' : lang), onClick: () => downloadText('data.' + (lang === 'yml' ? 'yaml' : lang), source) },
    ...(canTable ? [{ key: 'csv', label: 'Save as CSV', onClick: () => downloadText('data.csv', toCsv((parsed as { rows: string[][] }).rows), 'text/csv') }, { key: 'tsv', label: 'Copy for spreadsheet', onClick: () => void copyText(toTsv((parsed as { rows: string[][] }).rows)) }] : [])];
  return <>
    <ContentBlock label={canTable ? 'Table data' : 'Data'} source={source} extra={tools} menu={menu} onExpand={shown === 'source' ? undefined : () => setOpen(true)}>
      {shown === 'tree' ? tree : shown === 'table' ? table : <CodeRenderer bare source={json} lang={lang === 'yml' ? 'yaml' : lang === 'jsonc' ? 'json' : lang} />}
    </ContentBlock>
    {open && <ExpandedContentViewer title="Data" source={source} onClose={() => setOpen(false)} zoomable={false}>{shown === 'tree' ? tree : table}</ExpandedContentViewer>}
  </>;
}
