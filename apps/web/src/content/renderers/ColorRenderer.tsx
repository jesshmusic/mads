// ```palette blocks: one labeled sample per line ("#E87942 Claude") with contrast against white and black text, and copy in hex / RGB / HSL.
// Also the small inline swatch used for a genuine color written in inline code.
import { useMemo } from 'react';
import { Popover } from 'antd';
import { ContentBlock } from '../ContentBlock.tsx';
import { copyText } from '../viewer/exportContent.ts';
import { contrast, parseColor, toHex, toHsl, toRgb, type RGBA } from './colors.ts';

const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 1 }, BLACK: RGBA = { r: 0, g: 0, b: 0, a: 1 };
const grade = (r: number) => r >= 7 ? 'AAA' : r >= 4.5 ? 'AA' : r >= 3 ? 'AA large' : 'fails';
export function Forms({ c, raw }: { c: RGBA; raw: string }) {
  return <div className="color-forms">{[['Original', raw], ['Hex', toHex(c)], ['RGB', toRgb(c)], ['HSL', toHsl(c)]].map(([n, v]) =>
    <button key={n} type="button" className="color-form" onClick={() => void copyText(v)} title={'Copy ' + n}><span>{n}</span><code>{v}</code></button>)}</div>;
}
export function Swatch({ raw, size = 12 }: { raw: string; size?: number }) {
  const c = parseColor(raw); if (!c) return null;
  return <Popover trigger={['click']} content={<Forms c={c} raw={raw} />} title="Copy color">
    <button type="button" className="swatch" aria-label={'Color ' + raw + '. Copy as hex, RGB or HSL'} style={{ width: size, height: size, background: toRgb(c) }} /></Popover>;
}
export default function ColorRenderer({ source, incomplete }: { source: string; incomplete?: boolean }) {
  const rows = useMemo(() => source.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => { const m = /^(\S+)\s*(.*)$/.exec(l)!; return { raw: m[1], label: m[2], c: parseColor(m[1]) }; }), [source]);
  const bad = rows.length === 0 || rows.every(r => !r.c);
  return <ContentBlock label="Palette" source={source} sourceOnly={incomplete || bad} note={bad && !incomplete ? 'No colors found. Write one per line, such as #E87942 Claude.' : undefined}>
    <ul className="palette">{rows.map((r, i) => r.c ? <li key={i} className="palette-row">
      <Popover trigger={['click']} content={<Forms c={r.c} raw={r.raw} />} title="Copy color"><button type="button" className="palette-chip" aria-label={`${r.label || r.raw}: copy color`} style={{ background: toRgb(r.c) }}>
        <span style={{ color: '#fff' }}>Aa</span><span style={{ color: '#000' }}>Aa</span></button></Popover>
      <span className="palette-name"><strong>{r.label || r.raw}</strong><code>{toHex(r.c)}</code></span>
      <span className="meta palette-contrast">White text {contrast(r.c, WHITE).toFixed(1)}:1 ({grade(contrast(r.c, WHITE))}) · Black text {contrast(r.c, BLACK).toFixed(1)}:1 ({grade(contrast(r.c, BLACK))})</span>
    </li> : <li key={i} className="meta">{r.raw} is not a color</li>)}</ul>
  </ContentBlock>;
}
