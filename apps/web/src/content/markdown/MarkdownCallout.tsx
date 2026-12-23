// > [!NOTE] / TIP / IMPORTANT / WARNING / CAUTION. Informational only: a callout never asks for or implies owner approval; real decisions use
// MADS's own question and approval cards.
import type { ReactNode } from 'react';
import { InfoIcon, LightbulbIcon, MessageSquareWarningIcon, OctagonAlertIcon, TriangleAlertIcon } from 'lucide-react';
import { Icon } from '../../icons.tsx';

const KINDS = { note: [InfoIcon, 'Note'], tip: [LightbulbIcon, 'Tip'], important: [MessageSquareWarningIcon, 'Important'], warning: [TriangleAlertIcon, 'Warning'], caution: [OctagonAlertIcon, 'Caution'] } as const;
export function CalloutBox({ kind, children }: { kind: string; children?: ReactNode }) {
  const [icon, label] = KINDS[kind as keyof typeof KINDS] ?? KINDS.note;
  return <aside className={'callout callout-' + kind} role="note" aria-label={label}><div className="callout-title"><Icon icon={icon} />{label}</div><div className="callout-body">{children}</div></aside>;
}
