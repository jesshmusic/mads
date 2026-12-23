// A hover/focus tip (Ant Design Tooltip); Escape closes it. The one tip wrapper for the app.
import { cloneElement, useState, type KeyboardEvent, type ReactElement } from 'react';
import { Tooltip } from 'antd';

export function Tip({ title, children, placement = 'topLeft' }: { title?: string; children: ReactElement<any>; placement?: 'topLeft' | 'top' | 'bottom' | 'bottomRight' | 'topRight' }) {
  const [open, setOpen] = useState(false);
  return <Tooltip title={title} open={title ? open : false} onOpenChange={setOpen} trigger={['hover', 'focus']} placement={placement} rootClassName="usage-tip" destroyOnHidden>
    {cloneElement(children, { onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); } })}</Tooltip>;
}
