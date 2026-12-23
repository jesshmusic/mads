// ABC music notation through abcjs (MIT) as an SVG score. Notation is independent of playback: there is no autoplay and no remote soundfont,
// and this build has no bundled sounds, so there is no Play button. Copy ABC / Save ABC use the exact source.
import { SvgBlock } from './SvgBlock.tsx';
import { palette } from '../contentTheme.ts';
import { downloadText } from '../viewer/exportContent.ts';

export async function drawAbc(source: string): Promise<string> {
  const abcjs = (await import('abcjs')).default;
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;left:-99999px;top:0;width:720px;visibility:hidden';
  document.body.appendChild(host);
  try {
    const c = palette();
    const tunes = abcjs.renderAbc(host, source, { add_classes: false, foregroundColor: c.text, paddingtop: 6, paddingbottom: 6, paddingleft: 6, paddingright: 6 });
    if (!tunes?.length || !host.querySelector('svg')) throw new Error('This is not valid ABC notation.');
    const warnings = tunes[0]?.warnings;
    const svg = [...host.querySelectorAll('svg')].map(s => s.outerHTML).join('');
    if (!svg) throw new Error(warnings?.[0]?.replace(/<[^>]+>/g, '') ?? 'Nothing to draw.');
    return svg;
  } finally { host.remove(); }
}
export default function MusicRenderer({ source, incomplete }: { source: string; incomplete?: boolean }) {
  return <SvgBlock label="Music" kind="abc" source={source} incomplete={incomplete} draw={drawAbc} filename="score"
    extraMenu={[{ key: 'abc', label: 'Save ABC', onClick: () => downloadText('score.abc', source) }]} />;
}
