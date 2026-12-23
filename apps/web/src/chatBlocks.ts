import { parseQuestions, type Question } from './questions.ts';
// Operation blocks agents end a reply with (board, memory, mads, ...) are for MADS, not for reading: the chat hides them.
// The stored message keeps the full text. `question` blocks (question cards), `schedule` and `team-settings` (their own
// cards) and ordinary code fences are never hidden. A `details` block is shown on the agent's workspace card instead.

export const HIDDEN_FENCES = ['board', 'memory', 'mads', 'team', 'job', 'accept', 'evidence', 'review', 'assign',
  'conversation', 'question-withdrawn', 'read-task', 'work', 'shared-file', 'details'];

type Piece = { language: string; info: string; lines: string[]; closed: boolean } | { text: string };

/** Splits text into fenced blocks (CommonMark-style, backtick or tilde) and the plain lines between them. */
function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  let plain: string[] = [];
  let open: { run: string; language: string; info: string; lines: string[] } | undefined;
  const flush = () => { if (plain.length) out.push({ text: plain.join('\n') }); plain = []; };
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (open) {
      if (m && m[1][0] === open.run[0] && m[1].length >= open.run.length && !m[2].trim()) {
        out.push({ language: open.language, info: open.info, lines: open.lines, closed: true }); open = undefined;
      } else open.lines.push(raw);
      continue;
    }
    if (m) {
      flush();
      const info = m[2].trim();
      open = { run: m[1], language: info.split(/\s+/)[0].toLowerCase(), info: info.slice(info.split(/\s+/)[0].length).trim(), lines: [] };
      continue;
    }
    plain.push(raw);
  }
  flush();
  if (open) out.push({ language: open.language, info: open.info, lines: open.lines, closed: false });
  return out;
}
const hidden = (p: Piece) => 'language' in p && HIDDEN_FENCES.includes(p.language);
const render = (p: Piece) => 'text' in p ? p.text : ['```' + p.language + (p.info ? ' ' + p.info : ''), ...p.lines, ...(p.closed ? ['```'] : [])].join('\n');

/** The reply without its operation blocks (an unfinished block, still streaming, is hidden too). */
export function stripOperationBlocks(text: string): string {
  if (!/```|~~~/.test(text)) return text;
  const all = pieces(text);
  if (!all.some(hidden)) return text;
  return all.filter(p => !hidden(p)).map(render).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Blocks that become a card once the reply is finished; until then their source is hidden as well. */
const CARD_FENCES = ['question', 'schedule', 'team-settings'];

/** A reply still being written: no block source, not even a half-typed opening fence, plus the questions already complete. */
export function streamingView(text: string): { text: string; questions: Question[] } {
  if (!/```|~~~/.test(text)) return { text, questions: [] };
  const fences = [...HIDDEN_FENCES, ...CARD_FENCES], questions: Question[] = [], all = pieces(text);
  const kept = all.filter((p, i) => {
    if (!('language' in p)) return true;
    if (p.language === 'question' && p.closed) questions.push(...parseQuestions(render(p)).questions);
    const opening = i === all.length - 1 && !p.closed && !p.lines.length && fences.some(f => f.startsWith(p.language));
    return !fences.includes(p.language) && !opening;
  });
  if (kept.length === all.length) return { text, questions };
  return { text: kept.map(render).join('\n').replace(/\n{3,}/g, '\n\n').trim(), questions };
}

/** The last complete `details` block of a reply: optional title (after the word details) and a Markdown body. */
export function extractDetails(text: string): { title?: string; body: string } | undefined {
  if (!text.includes('details')) return undefined;
  const found = pieces(text).filter((p): p is Extract<Piece, { language: string }> => 'language' in p && p.language === 'details' && p.closed);
  const last = found.at(-1);
  const body = last?.lines.join('\n').trim();
  return last && body ? { title: last.info || undefined, body } : undefined;
}

/** A MADS notice as one line: its first line without a trailing colon; `full` is set when more follows. */
export function noticeLine(body: string): { line: string; full: boolean } {
  const lines = body.trim().split(/\r?\n/);
  const first = lines.findIndex(l => l.trim());
  const line = (lines[first] ?? '').trim().replace(/[:：]\s*$/, '').replace(/^#+\s*/, '');
  return { line, full: lines.slice(first + 1).some(l => l.trim()) };
}
