// Interface icons: Lucide (ISC), drawn with a 1px stroke at every size (owner decision 2026-12-17; docs/design/workspace-ui/README.md).
// Logos: Simple Icons (CC0) for Claude, GitHub Copilot, OpenCode, Cline and Mistral; Font Awesome Free Brands (CC BY 4.0) for OpenAI, which Simple Icons lacks.
// The owner's own icon is picked from Font Awesome Free solid (loaded only in Settings) and stored as its SVG path.
import { BotIcon, BriefcaseIcon, LayersIcon, UserIcon, type LucideIcon } from 'lucide-react';
import { siClaude, siGithubcopilot, siOpencode, siCline, siMistralai } from 'simple-icons';
import { faOpenai } from '@fortawesome/free-brands-svg-icons/faOpenai';

/** A single-path filled mark (logos and the owner's icon). */
export type Glyph = { glyph: true; w: number; h: number; d: string; evenOdd?: boolean; name?: string };
const glyph = (w: number, h: number, d: string, name?: string): Glyph => ({ glyph: true, w, h, d, name });
export const claudeLogo = glyph(24, 24, siClaude.path, 'Claude');
export const copilotLogo = glyph(24, 24, siGithubcopilot.path, 'GitHub Copilot');
export const openaiLogo = glyph(faOpenai.icon[0], faOpenai.icon[1], faOpenai.icon[4] as string, 'OpenAI');

/** Shown before you search in the owner's icon picker (Font Awesome Free solid icon names). */
export const SUGGESTED_ICONS = ["user","user-astronaut","user-ninja","hat-wizard","hat-cowboy","crown","dragon","cat","dog","horse","frog","otter","kiwi-bird","crow","fish","paw","feather","tree","leaf","seedling","mountain-sun","moon","fire","star","gem","heart","ghost","rocket","gamepad","dice-d20","chess-knight","guitar","music","headphones","palette","masks-theater","wand-magic-sparkles","mug-hot","book","compass"];
/** The owner's chosen icon as stored (its own SVG path, so the chat never needs the whole icon set). */
export type OwnerIcon = { name: string; w: number; h: number; d: string };
export const ownerIconDef = (o: OwnerIcon): Glyph => glyph(o.w, o.h, o.d, o.name);

export type IconSpec = LucideIcon | Glyph;

/** The one sender and agent mark lookup (chat, Settings, Quick Start). GPT and Codex share the OpenAI logo (design, 2026-12-17).
 *  Any other ID, such as a custom Codex registration, gets a generic mark, never nothing. */
// Additional monochrome paths from LobeHub and Continue. See public/agent-icon-notices.txt.
const AGENT_MARKS: Record<string, IconSpec> = {
  owner: UserIcon, claude: claudeLogo, codex: openaiLogo, gpt: openaiLogo, copilot: copilotLogo,
  chatgpt: BriefcaseIcon, system: LayersIcon,
  antigravity: { ...glyph(24, 24, 'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z', 'Google Antigravity'), evenOdd: true },
  opencode: glyph(24, 24, siOpencode.path, 'OpenCode'),
  junie: { ...glyph(24, 24, 'M24 9.333C24 18.666 20 24 9.333 24H8v-8h1.333C14 16 16 14 16 9.333V8h8v1.333zM8 16H0V8h8v8zM16 8H8V0h8v8z', 'JetBrains Junie'), evenOdd: true },
  kiro: { ...glyph(24, 24, 'M4.594 6.677C6.67-2.226 18.746-2.211 21.16 6.632c.353 1.297 1.725 7.582-1.673 13.747-1.545 2.797-5.841 5.49-6.99 1.883C8.6 25.477 3.315 24.1 5.789 18.609l-.318.143c-3.57 1.305-3.863-1.208-3.173-2.513.45-.84.727-1.335.937-1.897.353-.975.458-1.568.593-2.498.27-1.837.277-3.607.765-5.167zm8.37.01a.92.92 0 00-.81.428c-.217.323-.33.825-.33 1.462 0 .705.15 1.89 1.14 1.89h.008c.757 0 1.214-.705 1.214-1.89 0-.622-.127-1.125-.367-1.455a1.014 1.014 0 00-.855-.435zm4.08 0a.92.92 0 00-.81.428c-.217.323-.33.825-.33 1.462 0 .705.15 1.89 1.14 1.89h.008c.757 0 1.215-.705 1.215-1.89 0-.622-.128-1.125-.368-1.455a1.014 1.014 0 00-.855-.435z', 'Kiro'), evenOdd: true },
  cline: glyph(24, 24, siCline.path, 'Cline'),
  continue: glyph(13, 13, 'M10.4742 1.6668L9.77141 2.88516L11.5477 5.95951C11.5607 5.98283 11.5685 6.01135 11.5685 6.03728C11.5685 6.0632 11.5607 6.09172 11.5477 6.11505L9.77141 9.19199L10.4742 10.4104L13 6.03728L10.4742 1.66421V1.6668ZM9.4991 2.72702L10.2019 1.50867H8.79634L8.09357 2.72702H9.5017H9.4991ZM8.09097 3.0433L9.73249 5.88173H11.138L9.4991 3.0433H8.09097ZM9.4991 9.03645L11.138 6.19542H9.73249L8.09097 9.03645H9.4991ZM8.09097 9.35273L8.79374 10.5659H10.1993L9.4965 9.35273H8.08837H8.09097ZM3.32716 10.8666C3.29864 10.8666 3.27271 10.8588 3.24939 10.8458C3.22599 10.8329 3.20527 10.8122 3.19227 10.7889L1.41332 7.71183H0.00777705L2.53362 12.0824H7.58267L6.87991 10.8666H3.32976H3.32716ZM7.15222 10.7085L7.85498 11.9242L8.55775 10.7059L7.85498 9.48755L7.15222 10.7059V10.7085ZM7.58267 9.33201H4.30484L3.60207 10.5503H6.87991L7.58267 9.33201ZM4.02992 9.17647L2.38841 6.33536L1.68562 7.55376L3.32716 10.3948L4.02992 9.17647ZM0.00518489 7.39562H1.41073L2.1135 6.17729H0.71055L0.00518489 7.39562ZM3.18454 1.29611C3.19746 1.27278 3.21826 1.25205 3.24159 1.23908C3.26491 1.22612 3.29344 1.21834 3.31936 1.21834H6.87471L7.57747 0H2.52582L0 4.37305H1.40555L3.17934 1.29871L3.18454 1.29611ZM2.1135 5.90506L1.41073 4.68673H0.00518489L0.707957 5.90506H2.1135ZM3.32196 1.69013L1.68303 4.52859L2.38581 5.74699L4.02472 2.90848L3.32196 1.69013ZM6.87731 1.532H3.59427L4.29704 2.75034H7.58007L6.87731 1.532ZM7.85498 2.5922L8.55515 1.37647L7.85498 0.158126L7.15222 1.37388L7.85498 2.5922Z', 'Continue'),
  vibe: glyph(24, 24, siMistralai.path, 'Mistral Vibe'),
};
export const agentMark = (id: string): IconSpec => Object.hasOwn(AGENT_MARKS, id) ? AGENT_MARKS[id] : BotIcon;

/** An icon; decorative unless a label is given. Sizes: 20 in the header and toolbars, 16 in lists and rows (the default).
 *  `filled` fills a Lucide shape (the Stop square). */
export function Icon({ icon, label, className, size = 16, filled }: { icon: IconSpec; label?: string; className?: string; size?: number; filled?: boolean }) {
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true as const };
  const cls = `icon${filled ? ' filled' : ''}${className ? ` ${className}` : ''}`;
  if ('glyph' in icon) return <svg {...a11y} className={cls} viewBox={`0 0 ${icon.w} ${icon.h}`} width={size} height={size} fill="currentColor" focusable="false">
    {label && <title>{label}</title>}<path d={icon.d} fillRule={icon.evenOdd ? 'evenodd' : undefined} /></svg>;
  const L = icon;
  return <L {...a11y} className={cls} size={size} strokeWidth={1} absoluteStrokeWidth fill={filled ? 'currentColor' : 'none'}>{label && <title>{label}</title>}</L>;
}
/** The single back control used everywhere: a circular button with a caret (MADS-048). */
export function BackButton({ onClick, label = 'Back', title, className, disabled, keyShortcuts }:
  { onClick: () => void; label?: string; title?: string; className?: string; disabled?: boolean; keyShortcuts?: string }) {
  return <button type="button" className={`back-btn${className ? ` ${className}` : ''}`} aria-label={label}
    title={title ?? label} aria-keyshortcuts={keyShortcuts} disabled={disabled} onClick={onClick}>
    <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
  </button>;
}
