// The `review` block: its wire format and how a verdict is read. Every review path (Team chat, production items, Codex
// changelists, visual review) uses these. How to review and what to do with findings is the project's written guidance
// (MADS.md "Team guidance", AGENTS.md "When reviewing"); MADS routes the result and never decides another round.

/** The fenced block a reviewer ends with. `key` is the field that names what is reviewed. */
export function reviewBlockSpec(key: 'item' | 'changelist', id: string | number, words: 'approve' | 'pass' = 'approve'): string {
  const ok = words, no = words === 'pass' ? 'fail' : 'changes';
  return 'End with:\n```review\n' + `{"${key}": ${typeof id === 'number' ? id : JSON.stringify(id)}, "verdict": "${ok}" | "${no}", ` +
    '"blocking": ["each material defect: file and line, impact, evidence, how to check"], "advisory": ["optional observations"]}\n```\n' +
    `Use "${no}" only with at least one blocking finding. Approval with advisory notes completes the review.`;
}

export interface ReviewVerdict {
  /** Normalized outcome: approve (no blocking finding) or changes (at least one). */
  verdict: 'approve' | 'changes';
  /** The word the reviewer used (approve, pass, changes or fail). */
  stated: string;
  item?: string;
  changelist?: string;
  blocking: string[];
  advisory: string[];
  /** Text for the record and for the author: blocking findings first, then advisory notes. */
  findings: string;
  /** The reviewer said changes but listed no blocking finding, so the review approves with observations. */
  advisoryOnly: boolean;
}

function list(v: unknown): string[] {
  const one = (x: any): string => {
    if (x == null) return '';
    if (typeof x !== 'object') return String(x).trim();
    const head = String(x.issue ?? x.finding ?? x.summary ?? x.text ?? '').trim();
    const rest = [x.file && `${x.file}${x.line ? `:${x.line}` : ''}`, x.impact && `impact: ${x.impact}`, x.evidence && `evidence: ${x.evidence}`,
      x.origin && `origin: ${x.origin}`, x.check && `check: ${x.check}`].filter(Boolean).join('; ');
    return [head, rest].filter(Boolean).join(' — ') || (Object.keys(x).length ? JSON.stringify(x) : '');
  };
  if (Array.isArray(v)) return v.map(one).filter(Boolean);
  const s = one(v);
  return s ? [s] : [];
}

/**
 * A `review` block (or a bare JSON reply). Extra fields (older blocks' `deeperReasoning`) are accepted and ignored. With a `blocking` field, the blocking findings decide the outcome: none
 * approves with observations, any requests changes. Without it (older blocks), the verdict word decides and
 * `findings`/`notes` keep their old meaning.
 */
export function parseReview(text: string): ReviewVerdict | undefined {
  const m = [...text.matchAll(/```review\s*\n([\s\S]*?)```/g)].pop();
  let v: any;
  try { v = JSON.parse(m?.[1] ?? text.trim().replace(/^```(?:json)?\s*\n/i, '').replace(/\n```$/, '')); } catch { return undefined; }
  if (!v || typeof v !== 'object') return undefined;
  const stated = String(v.verdict ?? '').toLowerCase();
  if (!['approve', 'changes', 'pass', 'fail'].includes(stated)) return undefined;
  const legacy = String(v.findings ?? v.notes ?? '').trim();
  const said = stated === 'approve' || stated === 'pass' ? 'approve' : 'changes';
  const extra = list(v.advisory);
  const listed = list(v.blocking);
  // Approval with observations needs an explicit empty list and no rejection text. A malformed or empty-valued
  // `blocking` (null, "", [null]) or a "changes" verdict with findings text falls back to the verdict word, so a
  // rejection is never approved away by a formatting slip.
  const cleared = Array.isArray(v.blocking) && v.blocking.length === 0 && !(said === 'changes' && legacy);
  const structured = listed.length > 0 || cleared;
  // Rejection text is kept with the blockers, never dropped.
  const blocking = structured ? (said === 'changes' && legacy && listed.length ? [...listed, legacy] : listed) : said === 'changes' && legacy ? [legacy] : [];
  const advisory = said === 'approve' && legacy ? [legacy, ...extra] : extra;
  // A legacy "changes" with no text stays a rejection: its findings may be in the prose.
  const verdict: 'approve' | 'changes' = structured ? (blocking.length ? 'changes' : 'approve') : said;
  const render = (b: string[], a: string[]) => [b.length ? `BLOCKING:\n${b.map(x => `- ${x}`).join('\n')}` : '',
    a.length ? `ADVISORY (optional):\n${a.map(x => `- ${x}`).join('\n')}` : ''].filter(Boolean).join('\n');
  const findings = structured ? render(blocking, advisory) : [legacy, extra.length ? render([], extra) : ''].filter(Boolean).join('\n');
  return {
    verdict, stated, item: v.item ? String(v.item) : undefined, changelist: v.changelist != null ? String(v.changelist) : undefined,
    blocking, advisory, findings: findings.slice(0, 6000),
    advisoryOnly: said === 'changes' && verdict === 'approve',
  };
}

/** Review outcomes for a production report, from recorded review items (`result` starts with approve or changes). */
export function reviewTotals(reviews: { result?: string | null; status: string }[]) {
  const done = reviews.filter(r => r.status === 'done' && r.result);
  const approved = done.filter(r => /^approve/.test(r.result!));
  return { reviews: done.length, approved: approved.length, withObservations: approved.filter(r => /^approve: /.test(r.result!)).length,
    changes: done.filter(r => /^changes/.test(r.result!)).length };
}
