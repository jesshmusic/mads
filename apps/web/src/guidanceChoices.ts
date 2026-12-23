// The four optional ways to start a project's shared guidance, and what each would change. Pure functions over the
// project's current document; nothing here stores a decision. Once applied, the document is the only record.
import { clearGuidance, replaceGuidance, teamGuidance } from '../../broker/src/guidanceSection.ts';

export type Choice = 'standard' | 'customize' | 'keep' | 'none';

export interface ProjectGuidanceState {
  text: string;          // the shared document as saved (empty when there is none)
  pending: boolean;      // legacy Rules and Notes are waiting to be migrated; nothing is saved yet
  nativeFiles: string[]; // agent instruction files that already exist in the project folder (AGENTS.md, CLAUDE.md)
  folderless: boolean;
  standard: string;      // the factory guidance section, from the broker
}

const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const SKELETON = '# MADS\n\n## Notes\n';

/** True when the document is just the factory guidance (what a new project starts with), with nothing of the customer's. */
export function isStandardOnly(s: ProjectGuidanceState): boolean {
  const rest = flat(clearGuidance(s.text)).replace(/^# MADS( ## Notes)?$/, '');
  return !!s.text.trim() && flat(teamGuidance(s.text)) === flat(teamGuidance(s.standard)) && !rest;
}

/** The customer has instructions of their own in the shared document. */
export function hasOwnContent(s: ProjectGuidanceState): boolean {
  return !!s.text.trim() && !isStandardOnly(s);
}

export type Current = 'none' | 'standard' | 'custom';
export function currentGuidance(s: ProjectGuidanceState): Current {
  const g = flat(teamGuidance(s.text));
  return !g ? 'none' : g === flat(teamGuidance(s.standard)) ? 'standard' : 'custom';
}

/** Only choices that fit the project as it is: nothing to keep means no "keep" choice. */
export function offeredChoices(s: ProjectGuidanceState): Choice[] {
  if (s.pending) return ['keep'];
  const keep = hasOwnContent(s) || s.nativeFiles.length > 0;
  return ['standard', 'customize', ...(keep ? ['keep' as const] : []), 'none'];
}

/** Existing content is the natural default to preserve; otherwise the recommended standard guidance. */
export function defaultChoice(s: ProjectGuidanceState): Choice {
  return s.pending || hasOwnContent(s) ? 'keep' : 'standard';
}

/** The document that choosing `choice` would leave, built from the current text. Keep leaves it untouched. */
export function applyChoice(choice: Choice, s: ProjectGuidanceState, custom = ''): string {
  const base = s.text.trim() ? s.text : SKELETON;
  if (choice === 'keep') return s.text;
  if (choice === 'standard') return replaceGuidance(base, s.standard);
  if (choice === 'none') return s.text.trim() ? clearGuidance(s.text) : s.text;
  return custom.trim() ? replaceGuidance(base, '## Team guidance\n\n' + custom.trim()) : clearGuidance(base);
}

/** What the choice changes in the shared guidance, so it can be shown before anything is saved. */
export function guidanceChange(before: string, after: string): { replaced: boolean; added: boolean; removed: boolean } {
  const a = flat(teamGuidance(before)), b = flat(teamGuidance(after));
  return { replaced: !!a && !!b && a !== b, added: !a && !!b, removed: !!a && !b };
}

/** The line under "Use the standard guidance": states what is true of this project now, not of the picked choice. */
export function standardExplanation(s: ProjectGuidanceState): string {
  switch (currentGuidance(s)) {
    case 'standard': return 'This project already uses the standard guidance.';
    case 'custom': return 'Replaces the guidance this project has now with a short, general note: follow your instructions, work alone or together as fits, report clearly.';
    default: return 'A short, general note: follow your instructions, work alone or together as fits, report clearly.';
  }
}
