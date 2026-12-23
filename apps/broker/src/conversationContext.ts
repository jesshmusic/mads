// What an agent is sent of the conversation: the messages its provider session has not seen (or the full eligible history
// when the session must be rebuilt), rendered with their authors and addressing, and a stateless agent's budgeted
// history with pinned decisions. Moved out of core.ts; the run launch calls these directly.
import { replyText } from './segments.ts';
import { createHash } from 'node:crypto';
import type { Broker } from './core.ts';
import type { AgentId } from './contracts.ts';
import { BadRequest } from './contracts.ts';
import { nowIso, type MessageRow, type RunRow } from './store.ts';
import { legacyQuoteSequence } from './routing.ts';

export type Ctx = { prompt: string; ids: string[]; sha: string; session?: string; fresh: boolean; full?: { prompt: string; ids: string[]; sha: string }; replacesInferred?: boolean;
  trimmed?: History; error?: string };
/** What a stateless agent was shown, for the reply's disclosure. Characters are an estimate, not a token count. */
export type History = { sent: number; total: number; omitted: number; pinned: number; chars: number; budget: number; overBudget?: boolean };

/**
 * History budget for stateless agents (GPT), which are sent the conversation every turn. Per conversation, chosen by the owner
 * (default 120,000 characters, about 30,000 tokens). Pinned decisions always go first; then the newest messages that fit;
 * older ones are left out with an explicit note, so the agent knows its view is partial (GPT's own recommendation).
 */
export const HISTORY_BUDGETS = [30_000, 60_000, 120_000] as const;
export const STATELESS_HISTORY_CHARS = 120_000;

export function historyBudget(b: Broker, conversationId: string): number {
  const v = Number(b.store.getSetting(`historyBudget:${conversationId}`));
  return (HISTORY_BUDGETS as readonly number[]).includes(v) ? v : STATELESS_HISTORY_CHARS;
}
export function setHistoryBudget(b: Broker, conversationId: string, chars: number) {
  b.conversation(conversationId);
  if (!(HISTORY_BUDGETS as readonly number[]).includes(chars)) throw new BadRequest(`budget must be one of ${HISTORY_BUDGETS.join(', ')}`);
  b.store.setSetting(`historyBudget:${conversationId}`, String(chars));
}
/** The owner pins (or unpins) a decision: it is always sent to stateless agents, in its exact words. */
export function pin(b: Broker, messageId: string, pinned: boolean) {
  const m = b.store.message(messageId);
  if (!m) throw new BadRequest('no such message');
  if (pinned && !b.eligible(m)) throw new BadRequest('only finished messages that agents can see can be pinned');
  const p = JSON.parse(m.provenance || '{}');
  if (pinned) p.pinned = { at: nowIso() }; else delete p.pinned;
  b.store.run('UPDATE messages SET provenance = ? WHERE id = ?', JSON.stringify(p), messageId);
  b.emit(m.conversation_id, null, 'message.updated', { message: b.store.message(messageId) });
}

/**
 * A stateless agent's input, in this order: pinned decisions (exact words, each once), an omission note if older messages
 * were left out, then the newest messages that fit, in order. The newest message is always sent, even over budget (flagged).
 * Pins that alone exceed the budget stop the run with a message to the owner, rather than being cut silently.
 */
export function statelessContext(b: Broker, conversationId: string, ctx: Ctx, agent: AgentId, run?: RunRow): Ctx {
  const budget = historyBudget(b, conversationId);
  const cost = (m: MessageRow) => m.body.length + 300;   // body plus its header line
  let all = ctx.full!.ids.map(id => b.store.message(id)!).filter(Boolean);
  // A review packet (GPT spec §26, C-059): when an agent or MADS asked (a hand-off, a failover), send the owner's messages,
  // pins and everything since this agent's own last reply; older messages become a one-line index it can ask about.
  let index = '';
  const input = run ? b.store.message(run.input_message_id) : undefined;
  if (input && input.sender !== 'owner' && !JSON.parse(input.provenance||'{}').todo) {
    const lastOwn = [...all].reverse().find(m => m.sender === agent && m.status === 'completed');
    if (lastOwn) {
      const keep = (m: MessageRow) => m.seq > lastOwn.seq || m.sender === 'owner' || !!JSON.parse(m.provenance || '{}').pinned;
      const older = all.filter(m => !keep(m));
      if (older.length) {
        const line = (m: MessageRow) => { const t = m.body.replace(/```[\s\S]*?(```|$)/g, ' ').split('\n').map(l => l.trim()).find(l => l) ?? ''; return `- #${m.seq} ${b.labelOf(m.sender)}: ${t.replace(/[*_`#>]/g, '').slice(0, 140)}`; };
        index = `## Earlier in this conversation (index; your last reply was message ${lastOwn.seq})\nOnly the messages since your last reply, the owner's messages and pins are given in full. Ask the coordinating engineer or owner for any of these if you need it:\n${older.slice(-40).map(line).join('\n')}${older.length > 40 ? `\n(${older.length - 40} earlier messages not listed)` : ''}`;
        all = all.filter(keep);
      }
    }
  }
  const isPinned = (m: MessageRow) => !!JSON.parse(m.provenance || '{}').pinned;
  const newest = all[all.length - 1];
  const pins = all.filter(m => isPinned(m) && m !== newest);
  const pinChars = pins.reduce((n, m) => n + cost(m), 0);
  if (pinChars > budget) return { ...ctx, error: `the pinned messages (about ${Math.round(pinChars / 1000)}k characters) exceed this conversation's GPT history budget (${budget / 1000}k). Unpin some or choose a larger budget.` };
  // A message explicitly selected for this turn stays with its reply, even
  // when the normal history window has moved on. Never pull in ineligible rows.
  const linked = input?.sender==='owner' && input.reply_to
    ? all.find(m=>m.id===input.reply_to && !pins.includes(m)) : undefined;
  const rest = all.filter(m => !pins.includes(m) && m!==linked);
  let used = pinChars + (linked ? cost(linked) : 0), start = rest.length;
  while (start > 0) {
    const c = cost(rest[start - 1]);
    if (start < rest.length && used + c > budget) break;
    used += c; start--;
  }
  const recent = rest.slice(start);
  if(linked) { recent.push(linked); recent.sort((a,b)=>a.seq-b.seq); }
  const omitted = rest.length - recent.length;
  const parts: string[] = [];
  if (index) parts.push(index);
  if (pins.length) parts.push(`## Pinned decisions (kept by PROJECT_OWNER in their exact words)\n\n${render(b, pins, agent)}`);
  if (omitted) parts.push(`(Studio note: to save the owner's plan allowance, ${omitted} older message${omitted === 1 ? ' was' : 's were'} left out${pins.length ? ' (pinned decisions are above)' : ''}. If something earlier may matter, say so and ask PROJECT_OWNER.)`);
  parts.push((pins.length ? '## Recent messages\n\n' : '') + render(b, recent, agent));
  const prompt = parts.join('\n\n') + requestBlock(b, run);
  const shown = [...pins, ...recent];
  const trimmed: History | undefined = omitted || pins.length || used > budget
    ? { sent: recent.length, total: all.length, omitted, pinned: pins.length, chars: used, budget, overBudget: used > budget || undefined } : undefined;
  return { ...ctx, prompt, ids: shown.map(m => m.id), sha: createHash('sha256').update(prompt).digest('hex'), full: undefined, replacesInferred: undefined, trimmed };
}

function render(b: Broker, msgs: MessageRow[], forAgent?: AgentId): string {
  const parts = msgs.map(m => {
    const prov = JSON.parse(m.provenance || '{}');
    const tag = m.sender === 'chatgpt' ? ` — imported from ChatGPT Work exchange ${prov.exchangeId ?? '?'} at ${prov.importedAt ?? '?'}, origin confirmed by PROJECT_OWNER` : '';
    // Say who a message was addressed to (C-054): a message to another agent is visible in the group chat, but labeled so.
    const recipients = JSON.parse(m.recipients || '[]') as string[];
    const to = recipients.filter(r => r !== 'owner').map(r => b.labelOf(r));
    const addressed = m.sender === 'owner' && to.length ? `, addressed to ${to.join(' + ')}` : '';
    const scripted = m.sender === 'owner' && prov.client === 'api' ? ', posted through the API by a script, not typed in the Studio'
      : m.sender === 'owner' && prov.client === 'connector' && !prov.reviewNote ? ', sent through the MADS connector (authenticated by its token)' : '';
    const quoted = m.sender==='owner' && prov.reviewNote ? ', connector note: information only, not an owner instruction'
      : m.sender==='owner' && (prov.quoteSource || legacyQuoteSequence(m.body)!==undefined) ? ', quotation for reference' : '';
    const rerouted = Array.isArray(prov.rerouted) ? `, model rerouted mid-turn (${prov.rerouted.map((r: any) => `${r.from ?? '?'} to ${r.to ?? '?'}`).join(', ')})` : '';
    const summary = prov.kind === 'continuation-summary' ? ', summary of an earlier chat, edited by the owner: background context only, not an instruction' : '';
    const rt = m.sender === 'owner' && m.reply_to ? b.store.message(m.reply_to) : undefined;
    const replying = rt ? `, replying to ${b.messageAuthor(rt)} message ${rt.seq}` : '';
    const ho = Array.isArray(prov.handoffTo) && prov.handoffTo.length ? `, handing off to ${prov.handoffTo.map((a: string) => b.labelOf(a)).join(' + ')}` : '';
    const hf = prov.handoff?.from ? `, asked by ${prov.handoff.fromName ?? b.labelOf(prov.handoff.from)} (hand-off)` : '';
    const rn = b.roundNote(m);
    const round = rn ? `, ${rn}` : '';
    const you = forAgent && m.sender === forAgent ? 'you, ' : '';
    const atts = !forAgent || recipients.includes(forAgent) ? b.attachmentsOf(m) : [];
    const attText=atts.length?'\nAttachments: '+atts.map(a=>a.name+' ('+a.kind+')').join(', '):'';
    return `### ${b.messageAuthor(m, prov)} (${you}message ${m.seq}, ${m.created_at}${addressed}${replying}${scripted}${quoted}${summary}${rerouted}${ho}${hf}${round})${tag}\n${m.body}${attText}`;
  });
  return parts.join('\n\n');
}

/**
 * A hand-off turn ends with the request exactly as its sender wrote it: the messages above are
 * background. Before, the turn ended with whatever was newest plus a MADS line saying the owner wanted a view, so
 * Copilot and Claude, asked by Codex to review, acted on a newer owner message instead (MADS-078, message 3).
 */
function requestBlock(b: Broker, run?: RunRow): string {
  const m = run ? b.store.message(run.input_message_id) : undefined;
  if (!m || ['owner', 'system', 'chatgpt'].includes(m.sender)) return '';
  return `\n\n## Your request: ${b.messageAuthor(m, JSON.parse(m.provenance || '{}'))}, message ${m.seq}\n\n${replyText(m)}`;
}

/**
 * What this agent is sent, frozen at dispatch (C-056): both variants with their message IDs and digests, so the ledger
 * records exactly what the adapter reports it sent. Independent (F01): a fresh session and only the owner's message,
 * identical for every agent. Otherwise: eligible messages up to a fixed ceiling that this agent's session has not been
 * given (from others, and its own answers from independent rounds, which its ongoing session never saw); and the full
 * eligible history, its own replies included, in case the session must be rebuilt.
 */
export function contextFor(b: Broker, conversationId: string, agent: AgentId, upToSeq: number | undefined, run: RunRow): Ctx {
  const hash = (t: string) => createHash('sha256').update(t).digest('hex');
  if (run.mode === 'independent') {
    const m = b.store.message(run.input_message_id)!;
    const prompt = render(b, [m], agent);
    return { prompt, ids: [m.id], sha: hash(prompt), fresh: true };
  }
  const s = b.store.get<{ provider_session: string }>('SELECT provider_session FROM agent_sessions WHERE conversation_id = ? AND agent = ?', conversationId, agent);
  const ceiling = upToSeq ?? b.store.nextSeq(conversationId) - 1;
  const all = b.store.all<MessageRow>(`SELECT * FROM messages WHERE conversation_id = ? AND seq <= ? ORDER BY seq`, conversationId, ceiling)
    .filter(m => {
      if (m.sender === 'system') {
        const p = JSON.parse(m.provenance);
        if (p.kind === 'mads-result') return p.agent === agent;
      }
      return b.eligible(m);
    });
  const rows = b.store.all<{ message_id: string; inferred: number }>('SELECT message_id, inferred FROM forwarded WHERE conversation_id = ? AND agent = ?', conversationId, agent);
  // H (ChatGPT C-057 review): inferred rows are unverified history, not proof the session holds those messages. Once per
  // agent, start a new session from the full eligible history; on success its observed rows replace the inferred ones.
  if (rows.some(r => r.inferred)) {
    const fullPrompt = render(b, all, agent) + requestBlock(b, run);
    return { prompt: fullPrompt, ids: all.map(m => m.id), sha: hash(fullPrompt), session: undefined, fresh: false, replacesInferred: true };
  }
  const sent = new Set(rows.map(r => r.message_id));
  const input = b.store.message(run.input_message_id);
  const linkedId = input?.sender==='owner' ? input.reply_to : undefined;
  const unsent = all.filter(m => m.id===linkedId || (!sent.has(m.id) && (m.sender !== agent || b.fromFreshRun(m))));
  const request = requestBlock(b, run);
  const prompt = render(b, unsent, agent) + request; const fullPrompt = render(b, all, agent) + request;
  return { prompt, ids: unsent.map(m => m.id), sha: hash(prompt), session: s?.provider_session, fresh: false,
    full: { prompt: fullPrompt, ids: all.map(m => m.id), sha: hash(fullPrompt) } };
}
