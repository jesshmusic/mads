import { useState, type RefObject } from 'react';
import { ChevronDownIcon, TypeIcon } from 'lucide-react';
import { Icon } from '../../icons.tsx';
import { FORMAT_COMMANDS, shortcutLabel } from './formattingCommands.ts';
import type { ComposerEditorHandle } from './composerBridge.ts';
import './composer.css';

/** Kept in the + panel so the editor's first character stays beside the attachment control. */
export function FormattingToolbar({ editor, disabled, allowSource = true, onDone }: {
  editor: RefObject<ComposerEditorHandle | null>; disabled?: boolean; allowSource?: boolean; onDone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const finish = () => {
    setOpen(false);
    onDone?.();
    editor.current?.focus();
  };
  return <div>
    <button type="button" className="composer-format-trigger" disabled={disabled} aria-expanded={open}
      onClick={() => setOpen(!open)}><Icon icon={TypeIcon} />Formatting<Icon icon={ChevronDownIcon} /></button>
    {open && <div className="composer-format-pop" role="group" aria-label="Text formatting">
      {FORMAT_COMMANDS.map(c => (
        <button key={c.id} type="button" disabled={disabled}
          onClick={() => { editor.current?.runCommand(c.id); finish(); }}>
          <span>{c.label}</span>{c.key && <span className="kbd">{shortcutLabel(c.key)}</span>}
        </button>
      ))}
      {allowSource && <button type="button" disabled={disabled} className="wide"
        onClick={() => { editor.current?.toggleSource(); finish(); }}>
        <span>{editor.current?.isSource() ? 'Switch to live formatting' : 'Show Markdown source'}</span>
        <span className="kbd">{shortcutLabel('Mod-Shift-u')}</span>
      </button>}
    </div>}
  </div>;
}
