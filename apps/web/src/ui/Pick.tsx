// The one drop-down for "pick one from a list": an antd Select with the accessible name on the combobox.
import type { CSSProperties, ReactNode } from 'react';
import { Select } from 'antd';

export type PickOption<T extends string> = { value: T; label: ReactNode; title?: string; disabled?: boolean };

export function Pick<T extends string>({ value, options, onPick, label, disabled, className, style, placeholder, wide }: {
  value: T | null; options: readonly PickOption<T>[]; onPick: (v: T) => void; label: string; disabled?: boolean; className?: string; style?: CSSProperties; placeholder?: string;
  /** Let the open list be as wide as its longest option instead of the field. */
  wide?: boolean;
}) {
  return <Select<T> aria-label={label} value={value} options={options.map(o => ({ ...o }))} onChange={v => onPick(v)} disabled={disabled}
    className={className} style={{ minWidth: '9em', ...style }} placeholder={placeholder} popupMatchSelectWidth={!wide}
    getPopupContainer={trigger => trigger.closest('dialog') ?? document.body} />;
}

/** Options from plain strings (value and label the same). */
export const plainOptions = (items: readonly string[]): PickOption<string>[] => items.map(v => ({ value: v, label: v }));
