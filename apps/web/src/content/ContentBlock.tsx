// The one frame around every specialized block: a compact header (type, Source, Copy, Expand, overflow) that appears on hover and focus.
// The exact original source is always what Copy returns and what Source shows. A failed render keeps the rest of the message usable.
import { Component, useState, type ReactNode } from 'react';
import { Button, Dropdown, type MenuProps } from 'antd';
import { CheckIcon, CodeIcon, CopyIcon, EllipsisIcon, Maximize2Icon, ImageIcon } from 'lucide-react';
import { Icon } from '../icons.tsx';
import { copyText } from './viewer/exportContent.ts';
import './content.css';

export function ContentBlock({ label, source, children, onExpand, extra, menu, sourceOnly, note, className }: {
  label: string; source: string; children?: ReactNode; onExpand?: () => void; extra?: ReactNode; menu?: MenuProps['items'];
  /** Show only the source (incomplete, too large, or failed to render). */
  sourceOnly?: boolean; note?: ReactNode; className?: string;
}) {
  const [showSource, setShowSource] = useState(false), [copied, setCopied] = useState(false);
  const copy = async () => { try { await copyText(source); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard unavailable */ } };
  const source_ = sourceOnly || showSource;
  return <figure className={'cblock ' + (className ?? '')} aria-label={label}>
    <header className="cblock-head">
      <span className="cblock-type">{label}</span><span className="spacer" />
      {!sourceOnly && <Button size="small" type="text" className="cblock-btn" aria-pressed={showSource} onClick={() => setShowSource(x => !x)} title={showSource ? 'Show rendered' : 'Show source'}>
        <Icon icon={showSource ? ImageIcon : CodeIcon} /><span>{showSource ? 'Rendered' : 'Source'}</span></Button>}
      {extra}
      <Button size="small" type="text" className="cblock-btn" onClick={() => void copy()} aria-label={'Copy ' + label.toLowerCase() + ' source'} title="Copy source">
        <Icon icon={copied ? CheckIcon : CopyIcon} /><span>{copied ? 'Copied' : 'Copy'}</span></Button>
      {onExpand && !sourceOnly && <Button size="small" type="text" className="cblock-btn" onClick={onExpand} aria-label={'Expand ' + label.toLowerCase()} title="Expand"><Icon icon={Maximize2Icon} /></Button>}
      {menu && menu.length > 0 && <Dropdown trigger={['click']} menu={{ items: menu }}><Button size="small" type="text" className="cblock-btn" aria-label="More actions" title="More"><Icon icon={EllipsisIcon} /></Button></Dropdown>}
    </header>
    {note && <div className="cblock-note meta" role="status">{note}</div>}
    {source_ ? <pre className="cblock-source"><code>{source}</code></pre> : <div className="cblock-body">{children}</div>}
  </figure>;
}

/** A renderer that throws leaves the rest of the message intact and shows the source with a local, concise error. */
export class BlockBoundary extends Component<{ label: string; source: string; children: ReactNode }, { error?: string; attempt: number }> {
  state = { error: undefined as string | undefined, attempt: 0 };
  static getDerivedStateFromError(e: unknown) { return { error: e instanceof Error ? e.message.split('\n')[0] : String(e) }; }
  componentDidUpdate(prev: { source: string }) { if (prev.source !== this.props.source && this.state.error) this.setState({ error: undefined }); }
  render() {
    if (!this.state.error) return <div key={this.state.attempt}>{this.props.children}</div>;
    return <ContentBlock label={this.props.label} source={this.props.source} sourceOnly note={<>Could not draw this {this.props.label.toLowerCase()}: {this.state.error}{' '}
      <Button type="link" size="small" className="link" onClick={() => this.setState({ error: undefined, attempt: this.state.attempt + 1 })}>Retry</Button></>} />;
  }
}
