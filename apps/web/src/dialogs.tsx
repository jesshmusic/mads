import { useEffect, useState, type ReactNode } from 'react';
import { Button } from 'antd';
import { Dialog } from './ui/Dialog.tsx';

// In-app dialogs. Native confirm/alert/prompt boxes (Windows and Mac) are never used.

/** A modal panel with a title and a Close button; Escape and an outside click close it. */
export function Modal({ title, children, close, actions }: { title: ReactNode; children: ReactNode; close: () => void; actions?: ReactNode }) {
  return <Dialog title={title} onClose={close} className="app-dialog" width={576}
    footer={<>{actions && <Button onClick={close}>Cancel</Button>}{actions}{!actions && <Button type="primary" autoFocus onClick={close}>Close</Button>}</>}>
    <div className="app-dialog-body" tabIndex={0}>{children}</div>
  </Dialog>;
}

type Ask = { message: string; confirmLabel: string; title: ReactNode; resolve: (yes: boolean) => void };
let listener: ((a: Ask) => void) | undefined;
const waiting: Ask[] = [];

/** Asks a yes/no question in the app. Resolves true when the owner confirms, false on Cancel, Escape or an outside click. */
export function confirmDialog(message: string, opts: { confirmLabel?: string; title?: ReactNode } = {}): Promise<boolean> {
  return new Promise(resolve => {
    const ask = { message, confirmLabel: opts.confirmLabel ?? 'Yes', title: opts.title ?? 'Are you sure?', resolve };
    if (listener) listener(ask); else waiting.push(ask);
  });
}

/** Shows the questions asked with confirmDialog, one at a time. Mounted once for the whole app, inside MadsTheme. */
export function DialogHost() {
  const [queue, setQueue] = useState<Ask[]>([]);
  useEffect(() => {
    listener = a => setQueue(q => [...q, a]);
    for (const a of waiting.splice(0)) listener(a);
    return () => { listener = undefined; };
  }, []);
  const current = queue[0];
  if (!current) return null;
  const answer = (yes: boolean) => { current.resolve(yes); setQueue(q => q.slice(1)); };
  return <Modal key={queue.length + current.message} title={current.title} close={() => answer(false)}
    actions={<Button type="primary" autoFocus onClick={() => answer(true)}>{current.confirmLabel}</Button>}>
    {current.message.split('\n').map((line, i) => line ? <p key={i}>{line}</p> : null)}
  </Modal>;
}
