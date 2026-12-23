import { useState, type RefObject } from 'react';
import { Button } from 'antd';
import { PlusIcon, UploadIcon } from 'lucide-react';
import { get } from './api.ts';
import { Icon } from './icons.tsx';
import { Pop } from './ui/Pop.tsx';
import { useView } from './view.ts';
import { FormattingToolbar } from './content/composer/FormattingToolbar.tsx';
import type { ComposerEditorHandle } from './content/composer/composerBridge.ts';

export type Att = { id: string; name: string; kind: 'image' | 'text' | 'file'; size: number; preview?: string };

export function AttachmentMenu({ editor, convId, atts, disabled, uploadFiles, onSelect }: { editor: RefObject<ComposerEditorHandle | null>; convId: string; atts: Att[]; disabled: boolean; uploadFiles: () => void; onSelect: (file: Att) => void }) {
  const [open, setOpen] = useState(false);
  const { composerToolbar, liveMarkdown } = useView();
  const [files, setFiles] = useState<Att[] | null>(null);
  const [error, setError] = useState('');
  const load = async () => {
    setFiles(null); setError('');
    try { setFiles((await get<{ attachments: Att[] }>(`/api/conversations/${convId}/attachments`)).attachments); }
    catch (e: any) { setError(e.message); }
  };
  const names = new Map<string, number>();
  for (const file of files ?? []) {
    const name = file.name.toLowerCase();
    names.set(name, (names.get(name) ?? 0)+1);
  }
  const label = composerToolbar ? 'Attach files or format text' : 'Attach files';
  return <Pop open={open} onOpenChange={setOpen} onOpen={() => void load()} placement="topLeft" label={label} className="attach-pop"
    trigger={<button type="button" className="attach-trigger" aria-label={label} title={label}><Icon icon={PlusIcon} size={20} /></button>}
    content={<div className="control-menu attachment-menu">
    <Button disabled={disabled || atts.length >= 10} onClick={() => { setOpen(false); uploadFiles(); }}><Icon icon={UploadIcon}/>Upload files</Button>
    {composerToolbar && <FormattingToolbar editor={editor} disabled={disabled} allowSource={liveMarkdown} onDone={()=>setOpen(false)} />}
    <strong>Shared Files</strong>
    <small>Reuse a file from any session in this project.</small>
    {error ? <div role="alert">{error} <Button onClick={() => void load()}>Retry</Button></div>
      : !files ? <small role="status">Loading sent files…</small>
      : !files.length ? <small>No shared files yet.</small>
      : <ul className="shared-files">{files.map(file => {
        const added = atts.some(a => a.id === file.id);
        return <li key={file.id}><Button disabled={added || disabled || atts.length >= 10}
          onClick={() => { setOpen(false); onSelect(file); }}>{added ? 'Attached ' : 'Attach '}{file.name}
          {(names.get(file.name.toLowerCase()) ?? 0)>1 && <small> · {file.id}</small>}
        </Button></li>;
      })}</ul>}
    </div>} />;
}
