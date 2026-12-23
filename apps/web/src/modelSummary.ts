// Pure text for the composer's single model control: which agent, model and effort each recipient will use.
export type ModelLine = { id: string; name: string; model: string; effort: string };

/** "gpt-5.6-luna" -> "luna": the family prefix is the same for every model, so only the distinguishing part is shown compactly. */
export const shortModel = (m: string) => m.replace(/^gpt-\d+(?:\.\d+)*-/i, '');

/** One agent: "Claude · Sonnet · Low" (the full form, for a single recipient and for tooltips). */
export const lineText = (l: ModelLine) => `${l.name} · ${shortModel(l.model)} · ${l.effort}`;

/** The collapsed control's text. One agent keeps the dotted form; several use a compact "Name Model Effort | ..." summary. */
export function summaryText(lines: ModelLine[]) {
  if (lines.length === 1) return lineText(lines[0]);
  return lines.map(l => `${l.name} · ${shortModel(l.model)} ${l.effort}`).join(' | ');
}

/** Tooltip and accessible name: always the full text for every agent. */
export const summaryLabel = (lines: ModelLine[]) => `Model and effort: ${lines.map(l => `${l.name}, ${l.model}, ${l.effort}`).join('; ')}`;
