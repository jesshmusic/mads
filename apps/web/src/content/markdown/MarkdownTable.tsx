// A table gets a copy toolbar (Markdown / TSV / CSV) and an expanded view with sorting, filtering and a sticky header. Exports guard against
// spreadsheet formulas; the on-screen cells are never altered.
import { useMemo, useState, type ReactNode } from 'react';
import { Button, Dropdown, Input } from 'antd';
import { CopyIcon, Maximize2Icon } from 'lucide-react';
import { Icon } from '../../icons.tsx';
import { ExpandedContentViewer } from '../viewer/ExpandedContentViewer.tsx';
import { copyText, downloadText, toCsv, toTsv } from '../viewer/exportContent.ts';

import { rowsOf, toMarkdownTable, type Hast } from './tableRows.ts';
export function MarkdownTable({ node, children }: { node?: Hast; children?: ReactNode }) {
  const rows = useMemo(() => node ? rowsOf(node) : [], [node]);
  const [open, setOpen] = useState(false), [q, setQ] = useState(''), [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const body = useMemo(() => {
    let r = rows.slice(1).filter(row => !q || row.some(c => c.toLowerCase().includes(q.toLowerCase())));
    if (sort) { const num = r.every(x => x[sort.col] === '' || !isNaN(parseFloat(x[sort.col].replace(/[,$%]/g, ''))));
      r = [...r].sort((a, b) => sort.dir * (num ? parseFloat(a[sort.col].replace(/[,$%]/g, '')) - parseFloat(b[sort.col].replace(/[,$%]/g, '')) : a[sort.col].localeCompare(b[sort.col], undefined, { numeric: true }))); }
    return r;
  }, [rows, q, sort]);
  const menu = [{ key: 'md', label: 'Copy as Markdown', onClick: () => void copyText(toMarkdownTable(rows)) }, { key: 'tsv', label: 'Copy for a spreadsheet (TSV)', onClick: () => void copyText(toTsv(rows)) },
    { key: 'csv', label: 'Copy as CSV', onClick: () => void copyText(toCsv(rows)) }, { key: 'save', label: 'Save as CSV', onClick: () => downloadText('table.csv', toCsv(rows), 'text/csv') }];
  return <div className="mdtable">
    <div className="mdtable-tools">
      <Dropdown trigger={['click']} menu={{ items: menu }}><Button size="small" type="text" className="cblock-btn" aria-label="Copy table" title="Copy table"><Icon icon={CopyIcon} /><span>Copy</span></Button></Dropdown>
      {rows.length > 3 && <Button size="small" type="text" className="cblock-btn" aria-label="Expand table" title="Expand" onClick={() => setOpen(true)}><Icon icon={Maximize2Icon} /></Button>}</div>
    <div className="mdtable-scroll"><table>{children}</table></div>
    {open && <ExpandedContentViewer title="Table" source={toMarkdownTable(rows)} zoomable={false} onClose={() => setOpen(false)}>
      <div className="table-viewer"><Input size="small" allowClear placeholder="Filter rows" aria-label="Filter rows" value={q} onChange={e => setQ(e.target.value)} />
        <div className="table-viewer-scroll"><table className="data-table"><thead><tr>{rows[0]?.map((h, i) => <th key={i}><button type="button" className="sort" aria-label={`Sort by ${h}`}
          onClick={() => setSort(s => s?.col === i ? (s.dir === 1 ? { col: i, dir: -1 } : null) : { col: i, dir: 1 })}>{h}{sort?.col === i ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}</button></th>)}</tr></thead>
          <tbody>{body.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div>
        <div className="meta">{body.length} of {rows.length - 1} rows</div></div></ExpandedContentViewer>}
  </div>;
}
