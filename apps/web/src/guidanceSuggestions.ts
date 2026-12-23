// Optional guidance suggestions. Each one is ordinary Markdown the customer may insert into their own guidance.
// Once inserted the text belongs to the customer: nothing here records which suggestions were used, enables
// behavior or re-inserts text. Suggestions are never part of factory guidance.

export type Suggestion = { id: string; title: string; text: string };
export type SuggestionCategory = { id: string; title: string; suggestions: Suggestion[] };

const s = (id: string, title: string, text: string): Suggestion => ({ id, title, text });

export const suggestionCategories: SuggestionCategory[] = [
  { id: 'collaboration', title: 'Collaboration', suggestions: [
    s('coordinate-shared', 'Coordinate shared files', 'Coordinate with teammates before changing the same files or shared resources.'),
    s('independent-fast', 'Work independently', 'Work independently when collaboration would only add delay.'),
    s('share-discoveries', 'Share discoveries', 'Share discoveries with teammates working on related tasks.'),
  ] },
  { id: 'delegation', title: 'Delegation and division of work', suggestions: [
    s('delegate-clean-split', 'Delegate clean splits', 'Hand work to another agent only when it divides cleanly; otherwise one agent completes it end to end.'),
    s('delegate-context', 'Give delegates full context', 'When delegating, state the goal, the relevant files and what a finished result looks like, so the other agent does not have to guess.'),
    s('delegate-results', 'Bring results back', 'When delegated work returns, check it against the original request before reporting it as done.'),
  ] },
  { id: 'planning', title: 'Planning', suggestions: [
    s('plan-risky', 'Plan large changes', 'Write a short plan before large or risky changes.'),
    s('plan-steps', 'Break down requests', 'Break complex requests into steps that can each be completed and checked independently.'),
    s('plan-approval', 'Ask about design decisions', 'Ask for my approval of significant design decisions before implementing them.'),
  ] },
  { id: 'review', title: 'Review', suggestions: [
    s('review-independent', 'Independent review', 'Request an independent review of consequential changes when another suitable agent is available.'),
    s('review-consolidate', 'Consolidate findings', 'Consolidate review findings and distinguish significant defects from optional suggestions.'),
    s('review-disagree', 'Surface disagreements', 'Present unresolved disagreements to me instead of choosing silently.'),
  ] },
  { id: 'corrections', title: 'Corrections and problem resolution', suggestions: [
    s('fix-cause', 'Fix the cause', 'When something fails, find the cause before changing code, and fix the cause rather than the symptom.'),
    s('fix-own-mistakes', 'Own mistakes', 'If you discover a mistake in your earlier work, say so plainly and correct it.'),
    s('fix-stuck', 'Ask when stuck', 'If an approach has failed twice, stop and tell me what you tried and what you need.'),
  ] },
  { id: 'testing', title: 'Testing and verification', suggestions: [
    s('test-report', 'Run checks and report', 'Run the appropriate checks for a change and report what was verified.'),
    s('test-limits', 'State verification limits', 'When verification is unavailable, say what could not be checked.'),
    s('test-regression', 'Add regression coverage', 'Include regression coverage for corrected defects where practical.'),
  ] },
  { id: 'tasks', title: 'Task management', suggestions: [
    s('tasks-board', 'Use the Task Board', 'Use the shared Task Board for work that spans sessions.'),
    s('tasks-current', 'Keep status current', 'Keep task status and dependencies current as work progresses.'),
    s('tasks-outstanding', 'Separate outstanding work', 'Record outstanding delivery steps separately from completed work.'),
  ] },
  { id: 'source-control', title: 'Source control', suggestions: [
    s('git-commit', 'Commit verified work', 'Commit completed, verified changes in logical increments.'),
    s('git-unrelated', 'Keep commits focused', 'Keep unrelated changes out of commits.'),
    s('git-publish', 'Ask before publishing', 'Ask me before publishing changes to a remote system.'),
  ] },
  { id: 'models', title: 'Model selection and usage', suggestions: [
    s('model-economical', 'Prefer economical models', 'Prefer economical models for routine work.'),
    s('model-advanced', 'Reserve advanced reasoning', 'Reserve advanced reasoning for difficult or consequential problems.'),
    s('model-reuse', 'Reuse findings', 'Reuse earlier findings instead of repeating the same analysis.'),
  ] },
  { id: 'communication', title: 'Communication', suggestions: [
    s('comm-brief', 'Keep replies brief', 'Keep chat replies brief and put details in the workspace.'),
    s('comm-plain', 'Explain in plain language', 'Explain significant decisions in plain language.'),
    s('comm-status', 'Report status', 'Report what is completed, what is outstanding and what is unresolved.'),
  ] },
  { id: 'research', title: 'Research and citations', suggestions: [
    s('research-primary', 'Prefer primary sources', 'Prefer primary sources, and distinguish verified fact from inference.'),
    s('research-cite', 'Cite sources', 'Cite external sources where appropriate.'),
    s('research-conflict', 'Flag conflicts', 'Point out conflicting or uncertain information instead of smoothing it over.'),
  ] },
  { id: 'creative', title: 'Creative work and feedback', suggestions: [
    s('creative-direction', 'Preserve my direction', 'Preserve my creative direction and style.'),
    s('creative-alternatives', 'Offer alternatives', 'Offer alternatives when a creative decision is still open.'),
    s('creative-explain', 'Explain creative choices', 'Explain important creative choices, and avoid unnecessary changes to established work.'),
  ] },
];

export const allSuggestions = (): Suggestion[] => suggestionCategories.flatMap(c => c.suggestions);

const norm = (text: string) => text.replace(/\s+/g, ' ').trim();
const asBullet = (text: string) => text.trim().split(/\r?\n/).map((line, i) => (i ? '  ' : '- ') + line).join('\n');
const bulletPattern = (text: string) => new RegExp('(^|\\n)[ \\t]*[-*][ \\t]+' + norm(text).split(' ').map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+') + '[ \\t]*(?=\\n|$)');

/** True when the guidance already contains this suggestion's wording (ignoring bullet marker and whitespace). */
export function hasSuggestion(guidance: string, suggestion: Pick<Suggestion, 'text'>): boolean {
  return norm(guidance).includes(norm(suggestion.text));
}

type Suggested = Pick<Suggestion, 'text'> & { id?: string };

// Where each category's bullets go in the factory guidance. Categories with no counterpart there get their own section.
const FACTORY_HEADINGS = ['Collaboration', 'Working together', 'Communication'];
const HEADING_FOR: Record<string, string> = {
  collaboration: 'Collaboration', delegation: 'Collaboration', communication: 'Communication',
  planning: 'Working together', review: 'Working together', corrections: 'Working together', testing: 'Working together',
  tasks: 'Working together', 'source-control': 'Working together', models: 'Working together',
};
/** The `### ` subsection a suggestion belongs under. */
export function suggestionHeading(suggestion: Suggested): string {
  const category = suggestionCategories.find(c => c.suggestions.some(x => x.id === suggestion.id));
  return category ? (HEADING_FOR[category.id] ?? category.title) : 'Communication';
}
const lineHeading = (line: string) => /^(#{1,3})[ \t]+(.*?)[ \t#]*$/.exec(line);
const isHeading = (line: string, heading: string) => { const m = lineHeading(line); return !!m && m[1].length === 3 && m[2].toLowerCase() === heading.toLowerCase(); };

/** Insert the suggestion as a Markdown bullet under its `### <category>` subsection, adding that section at the end when absent. Returns the guidance unchanged when its wording is already present. */
export function insertSuggestion(guidance: string, suggestion: Suggested): string {
  if (hasSuggestion(guidance, suggestion)) return guidance;
  const heading = suggestionHeading(suggestion);
  const bullet = asBullet(suggestion.text);
  const lines = guidance.replace(/\s+$/, '').split('\n');
  const at = lines.findIndex(l => isHeading(l, heading));
  if (at < 0) {
    const body = lines.join('\n');
    return (body ? body + '\n\n' : '') + '### ' + heading + '\n\n' + bullet + '\n';
  }
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i++) if (lineHeading(lines[i])) { end = i; break; }
  let last = end - 1;
  while (last > at && !lines[last].trim()) last--;
  const gap = last > at && /^\s*[-*]\s/.test(lines[last]) ? [] : [''];
  lines.splice(last + 1, 0, ...gap, ...bullet.split('\n'));
  return lines.join('\n') + '\n';
}

/** Remove one inserted bullet line (exactly as insertSuggestion writes it). Nothing else is touched; anything the customer edited stays.
 *  A section MADS added (not a factory subsection) that the removal leaves empty goes with it. */
export function removeSuggestion(guidance: string, suggestion: Suggested): string {
  const match = bulletPattern(suggestion.text).exec(guidance);
  if (!match) return guidance;
  const start = match.index + match[1].length;
  const end = match.index + match[0].length;
  const out = guidance.slice(0, start).replace(/\n{2,}$/, '\n\n').concat(guidance.slice(end).replace(/^\n/, ''));
  const heading = suggestionHeading(suggestion);
  if (!suggestion.id || FACTORY_HEADINGS.includes(heading)) return out;
  const lines = out.split('\n');
  const at = lines.findIndex(l => isHeading(l, heading));
  if (at < 0) return out;
  let next = at + 1;
  while (next < lines.length && !lines[next].trim()) next++;
  if (next < lines.length && !lineHeading(lines[next])) return out;
  lines.splice(at, next - at);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n*$/, '\n').replace(/^\n+$/, '');
}
