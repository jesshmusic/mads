// Question blocks: an agent asks the owner to decide with a fenced block whose language is `question` and whose content
// is JSON {"question", "options", "multi"}. The Studio shows them as a dialog with buttons. Plain module (no React), so
// the broker (unanswered-question indicators, MADS-053) and the web app share it.

export interface QOption { label: string; description?: string }
export interface Question { question: string; options: QOption[]; multi: boolean }

const BLOCK = /```question[ \t]*\r?\n([\s\S]*?)```/g;

/** The valid question blocks in a reply (at most 4), and the reply text with those blocks removed. */
export function parseQuestions(text: string): { questions: Question[]; rest: string } {
  const questions: Question[] = [];
  const rest = text.replace(BLOCK, (whole, json: string) => {
    if (questions.length >= 4) return whole;
    try {
      const q = JSON.parse(json);
      const question = typeof q?.question === 'string' ? q.question.trim() : '';
      const options: QOption[] = (Array.isArray(q?.options) ? q.options : []).map((o: any) =>
        typeof o === 'string' ? { label: o.trim() }
          : o && typeof o.label === 'string' ? { label: o.label.trim(), description: typeof o.description === 'string' ? o.description.trim() : undefined } : null)
        .filter((o: QOption | null): o is QOption => !!o && !!o.label);
      if (!question || options.length < 2) return whole;   // not a usable question: leave it as written
      questions.push({ question, options, multi: q.multi === true });
      return '';
    } catch { return whole; }
  });
  return { questions, rest: rest.replace(/\n{3,}/g, '\n\n').trim() };
}

/** The owner's answer as a chat message. picks[i] = chosen labels for question i; other[i] = typed answer. */
export function answerText(qs: Question[], picks: string[][], other: string[]): string {
  return qs.map((q, i) => {
    const a = [...(picks[i] ?? []), ...(other[i]?.trim() ? [other[i].trim()] : [])];
    return `**${q.question}**\n→ ${a.length ? a.join('; ') : '(no answer)'}`;
  }).join('\n\n');
}

/** An unanswered question is cancelled this long after it was asked. */
export const QUESTION_TTL_MS = 30 * 60_000;

/** Agents whose replies can carry owner questions (the live chat agents). */
export const QUESTION_SENDERS = ['claude', 'codex', 'gpt'] as const;
/** The owner's answer message starts with this and replies to the question message. */
export const ANSWER_PREFIX = 'Answer to your question:';
export const isAnswer = (body: string) => body.startsWith(ANSWER_PREFIX);
/**
 * An agent withdraws its own open questions in a conversation with a fenced ```question-withdrawn block (optional reason).
 *
 * Canonical syntax, one source of truth: a withdrawal is a complete, closed, top-level BACKTICK code fence whose info
 * string begins (no leading space) with `question-withdrawn`. Detected by CommonMark-style fence tracking, so a mid-line
 * marker, a prose reference, a lone inline span, an unclosed opener, a tilde fence, or an example shown inside another
 * fenced block never clears a question — and the chat renderer and the broker agree. Restricting the opener to a backtick
 * fence with no space before `question-withdrawn` keeps the broker's cheap candidate pre-filter (instr(body,'```question'))
 * a provable superset of everything this accepts, so a withdrawal is never selected in chat yet missed by the broker.
 */
export function isWithdrawal(body: string): boolean {
  let fence = '';     // the open fence run (``` or ~~~), '' when not inside a fenced code block
  let pending = '';   // the backtick run of an open top-level question-withdrawn fence, awaiting its closing fence
  for (const raw of body.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    const closes = (run: string) => m && m[1][0] === run[0] && m[1].length >= run.length && !m[2].trim();
    if (pending) { if (closes(pending)) return true; continue; }   // a complete, closed withdrawal fence
    if (fence) { if (closes(fence)) fence = ''; continue; }        // inside some other fence: only its bare close ends it
    if (!m) continue;
    if (m[1][0] === '`' && /^question-withdrawn(?:\s|$)/.test(m[2])) pending = m[1];   // top-level backtick opener
    else fence = m[1];                                            // some other fenced block: skip its contents
  }
  return false;   // an unclosed opener does not withdraw
}

/**
 * Which question messages are still open. Input: one conversation's (or many conversations') agent messages in seq order,
 * each with the owner's replies to it. A question is closed by an owner answer, or by a later withdrawal from the same
 * agent in the same conversation.
 */
export function openQuestions<T extends { id: string; seq: number; sender: string; conversation: string; body: string; replies: string[] }>(rows: T[]): T[] {
  const withdrawn = withdrawnMessages(rows);
  return rows.filter(r => !r.replies.some(isAnswer) && !withdrawn.has(r.id) && parseQuestions(r.body).questions.length > 0);
}
/** Ids of messages followed by a withdrawal from the same agent in the same conversation. */
export function withdrawnMessages(rows: { id: string; seq: number; sender: string; conversation: string; body: string }[]): Set<string> {
  const latest = new Map<string, number>();   // conversation|agent -> seq of the latest withdrawal
  for (const r of rows) if (isWithdrawal(r.body)) {
    const key = r.conversation + '|' + r.sender;
    latest.set(key, Math.max(latest.get(key) ?? 0, r.seq));
  }
  return new Set(rows.filter(r => (latest.get(r.conversation + '|' + r.sender) ?? 0) > r.seq).map(r => r.id));
}
