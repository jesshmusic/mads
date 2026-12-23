// One place for "pick one of a few" controls, so call sites stay tiny and look the same everywhere.
import type { ReactNode } from 'react';
import { Button, Segmented } from 'antd';

/** Pick exactly one option. Values may be strings, numbers or booleans. Arrow keys, the radio group role and the aria-label come from the underlying radio inputs. */
export function Choice<T extends string | number | boolean>({ value, options, onPick, label, disabled, className }: {
  value: T; options: readonly (readonly [T, ReactNode])[]; onPick: (v: T) => void; label: string; disabled?: boolean; className?: string;
}) {
  const i = options.findIndex(([v]) => v === value);
  return <Segmented className={('choice ' + (className ?? '')).trim()} aria-label={label} disabled={disabled} value={i < 0 ? 0 : i}
    options={options.map(([, text], k) => ({ value: k, label: text }))} onChange={k => onPick(options[Number(k)][0])} />;
}

/** A row of buttons where each can be on or off (pressed or expanded) and clicking the chosen one again turns it off. */
export function ToggleChoice({ options, isOn, onToggle, label, state = 'pressed', className }: {
  options: readonly { key: string; label: ReactNode; title?: string; disabled?: boolean }[]; isOn: (key: string) => boolean;
  onToggle: (key: string) => void; label: string; state?: 'pressed' | 'expanded'; className?: string;
}) {
  return <div className={('choice-toggle ' + (className ?? '')).trim()} role="group" aria-label={label}>
    {options.map(o => <Button key={o.key} htmlType="button" type={isOn(o.key) ? 'primary' : 'text'} title={o.title} disabled={o.disabled}
      {...(state === 'expanded' ? { 'aria-expanded': isOn(o.key) } : { 'aria-pressed': isOn(o.key) })} onClick={() => onToggle(o.key)}>{o.label}</Button>)}
  </div>;
}
