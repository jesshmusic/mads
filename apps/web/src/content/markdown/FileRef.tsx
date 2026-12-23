// A file named in a message (src/App.tsx, core.ts:1289). Recognizing the text grants nothing: the broker resolves it inside the project
// folder, opens only plain document / image / source types, and refuses everything else.
import { Dropdown, message } from 'antd';
import { copyText } from '../viewer/exportContent.ts';
import { post } from '../../api.ts';
export { looksLikeFileRef } from './fileRefPattern.ts';

export function FileRef({ text, projectId }: { text: string; projectId: string }) {
  const act = async (mode: 'open' | 'folder') => {
    try { await post(`/api/projects/${projectId}/open-path`, { path: text, mode }); }
    catch (e) { void message.warning(e instanceof Error ? e.message : String(e)); }
  };
  return <Dropdown trigger={['click']} menu={{ items: [
    { key: 'open', label: 'Open', onClick: () => void act('open') },
    { key: 'folder', label: 'Open containing folder', onClick: () => void act('folder') },
    { key: 'copy', label: 'Copy path', onClick: () => void copyText(text.replace(/:\d+(?::\d+)?$/, '')) },
  ] }}><code className="fileref" role="button" tabIndex={0} title="File actions"
    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') (e.currentTarget as HTMLElement).click(); }}>{text}</code></Dropdown>;
}
