// Icon-only buttons: always a text-type antd Button with an accessible name, so every one looks and behaves the same.
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { Button } from 'antd';

export function IconButton({ icon, label, title, onClick, disabled, danger, pressed, className, style }: {
  icon: ReactNode; label: string; title?: string; onClick?: () => void; disabled?: boolean; danger?: boolean; pressed?: boolean; className?: string; style?: ComponentPropsWithoutRef<'button'>['style'];
}) {
  return <Button htmlType="button" type="text" danger={danger} icon={icon} aria-label={label} title={title ?? label} aria-pressed={pressed}
    disabled={disabled} className={className} style={style} onClick={onClick} />;
}
