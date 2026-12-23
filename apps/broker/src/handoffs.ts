// Agent hand-offs (moved out of core.ts unchanged). An agent's reply that @mentions Claude / Codex / GPT anywhere outside
// quotes and code is delivered to that agent (owner decisions 2026-12-12, 2026-12-15); undelivered mentions get a visible
// notice. Limits: the owner's hand-off budget when set, never to itself, a busy target waits, never from an independent
// round. ChatGPT Work is never triggered.
import { replyText } from './segments.ts';
import type { Broker } from './core.ts';
import { PRODUCTION_KINDS } from './messageKinds.ts';
import { nowIso, type MessageRow, type RunRow } from './store.ts';
import type { AgentId } from './contracts.ts';
import type { Live } from './routing.ts';
import { refusal } from './privacy.ts';
import { handoffBusy, steerHandoff, drainOwner } from './deliveryQueue.ts';
import { agentNotice } from './agentNotice.ts';

export function recoverConsultation(b: Broker, replyId:string): void {
  const reply=b.store.message(replyId);
  if(!reply?.run_id || reply.status!=='completed')return;
  const request=b.store.run_(reply.run_id);
  const p=JSON.parse(reply.provenance);
  if(!request || p.returning || !p.returnTo?.length || !p.handoffTo?.length ||
     b.startPaused(request.input_message_id) ||
     JSON.parse(b.originOwner(request)?.provenance??'{}').routing)return;
  if(b.waiting.some(w=>w.replyId===replyId) ||
     b.store.get("SELECT id FROM runs WHERE input_message_id=? AND status!='failed'",replyId))return;
  // All follow-up recipients failed. The requester's original answer is still
  // valid, and its original return path still owns the continuation.
  b.notice(reply.conversation_id,'Follow-up unavailable. Returning the available answer to '+p.returnTo[0]+'.');
  b.handOff(request,replyId,'');
}

/**
 * Mid-turn delivery: a finished message an agent writes before its final answer that @mentions
 * another agent is posted and handed off at once, under the same limits and safeguards as a final reply. Team and
 * production turns keep end-of-turn delivery.
 */
export function sendRemark(b: Broker, run: RunRow, text: string) {
  const conv=b.conversation(run.conversation_id), from=run.agent as AgentId;
  const targets=b.handoffTargets(text,from), sent=b.remarks.get(run.id)??[];
  if(!targets.length || sent.includes(text)) return;
  const previous=b.store.message(run.input_message_id);
  const prior=JSON.parse(previous?.provenance||'{}');
  const request=JSON.parse(b.originOwner(run)?.provenance??'{}');
  const skip=run.mode==='independent' ? 'this was an independent round, so each agent answers the owner separately.'
    : b.startPaused(run.input_message_id) ? 'work is paused.'
    : PRODUCTION_KINDS.includes(prior.kind) ? 'production turns report back to the production run.'
    : request.routing ? 'Team turns deliver mentions from the final reply.'
    : request.client==='connector' && request.codexMode==='edits' ? 'this connector request asked for a single reply.' : '';
  if(skip) return b.unsentMention(conv.id,from,targets,skip);
  const {budget,depth,over}=b.handoffBudget(run);
  const room=over ? 0 : budget.turns-depth+1-b.waiting.filter(w=>w.conv===conv.id && !w.held).length;
  b.unsentMention(conv.id,from,targets.splice(Math.max(0,room)),'the hand-off limit for this request is reached.');
  if(!targets.length) return;
  // A message only to agents that asked this turn for something is their answer: they owe no reply to it.
  const asked=previous && !prior.returning && prior.handoffTo?.includes(from) ? [previous.sender as string] : [];
  const askers:string[]=[...asked,...JSON.parse(b.store.getSetting('steeredReturns:'+run.id)??'[]')];
  const message=b.store.insertMessage({conversationId:conv.id,sender:from as MessageRow['sender'],recipients:['owner'],status:'completed',
    body:text,replyTo:run.input_message_id,runId:run.id,
    provenance:{midTurn:true,handoffTo:targets,returnTo:[],returning:targets.every(a=>askers.includes(a))}});
  b.emit(conv.id,run.id,'message.committed',{message});
  b.remarks.set(run.id,[...sent,text]);
  for(const a of targets) b.dispatchHandoff(conv.id,conv.project_id,from,depth,message.id,a);
}

/** A mention that MADS does not deliver is reported in the conversation, never dropped silently. */
export function unsentMention(b: Broker, conv:string,from:AgentId,targets:AgentId[],why:string){
  if(targets.length)agentNotice(b,conv,from,`${b.labelOf(from)} mentioned ${targets.map(a=>b.labelOf(a)).join(' + ')}. Not sent: ${why}`);
}

/**
 * Dispatcher phase 5: hand-offs of a reply committed just before MADS stopped. Each target is sent its delivery once:
 * a target already waiting, waiting for a session or started for this reply is skipped.
 */
export function recoverDeliveries(b: Broker) {
  for (const { key, value } of b.store.all<{ key: string; value: string }>("SELECT key,value FROM settings WHERE key LIKE 'deliverPending:%'")) {
    const msgId = key.slice('deliverPending:'.length), run = b.store.run_(value), reply = b.store.message(msgId);
    try {
      if (run?.status === 'completed' && reply?.status === 'completed') {
        const sent = b.store.all<{ body: string }>("SELECT body FROM messages WHERE run_id=? AND json_extract(provenance,'$.midTurn')=1", run.id).map(m => m.body);
        b.handOff(run, msgId, sent.reduce((rest, s) => rest.replace(s, ''), replyText(reply)), true);
      }
    } catch (e: any) { b.log(`hand-off recovery: ${e.message}`); }
    finally { b.store.run('DELETE FROM settings WHERE key=?', key); }
  }
}

export function handedOff(b: Broker, convId: string, replyId: string, a: AgentId) {
  return b.waiting.some(w => w.conv === convId && w.replyId === replyId && w.target === a) ||
    !!b.store.get("SELECT id FROM runs WHERE conversation_id=? AND agent=? AND input_message_id=? AND (status='queued' OR started_at IS NOT NULL)", convId, a, replyId);
}

export function handOff(b: Broker, run: RunRow, replyId: string, text: string, recovery = false): void {
  const conv = b.conversation(run.conversation_id);
  const from = run.agent as AgentId;
  const targets = b.handoffTargets(text, from);
  if (b.startPaused(run.input_message_id)) return b.unsentMention(conv.id,from,targets,'work is paused.');
  if (PRODUCTION_KINDS.includes(JSON.parse(b.store.message(run.input_message_id)?.provenance || '{}').kind))
    return b.unsentMention(conv.id,from,targets,'production turns report back to the production run.');
  const previous = b.store.message(run.input_message_id);
  const owner = b.originOwner(run);
  const request=JSON.parse(owner?.provenance??'{}');
  if(request.client==='connector' && request.codexMode==='edits')
    return b.unsentMention(conv.id,from,targets,'this connector request asked for a single reply.');
  // Carry the outstanding caller through nested consultations. A returned
  // answer does not itself create another consultation.
  const prior=JSON.parse(previous?.provenance??'{}');
  const waiting:AgentId[]=prior.returnTo??[];
  const requested=previous && !prior.returning && b.agentIds().includes(previous.sender as Live) &&
    prior.handoffTo?.includes(from) &&
    b.handoffTargets(replyText(previous).slice(prior.answerStart??0),previous.sender as AgentId).includes(from);
  // MADS-057: hand-offs delivered into this turn at a checkpoint return to their senders too.
  const steered:AgentId[]=JSON.parse(b.store.getSetting('steeredReturns:'+run.id)??'[]');
  b.returnsConsumed.add(run.id);
  if(steered.length)b.store.run('DELETE FROM settings WHERE key = ?','steeredReturns:'+run.id);
  let returnTo=requested ? [previous!.sender as AgentId,...waiting] : waiting;
  const extra=steered.filter(a=>a!==from && !returnTo.includes(a));
  if(extra.length)returnTo=requested ? [returnTo[0],...extra,...returnTo.slice(1)] : [...extra,...returnTo];
  // A leading address to the caller and an implicit reply are the same
  // return. Keep any other requests ahead of that continuation.
  const caller=returnTo[0];
  if(caller && targets.includes(caller))targets.splice(targets.indexOf(caller),1);
  const returning=!!caller && !targets.length;
  if(returning){
    targets.push(caller);
    returnTo=returnTo.slice(1);
  }
  if (!targets.length) return;
  const { budget, depth, over: spent } = b.handoffBudget(run);
  if (spent) {
    b.notice(conv.id, 'Hand-off limit reached. Review the turn or token budget in Automation and reply to continue.');
    return;
  }
  const over=targets.splice(budget.turns-depth+1);
  b.unsentMention(conv.id,from,over,'the hand-off limit for this request is reached.');
  const reply = b.store.message(replyId)!;
  const p = JSON.parse(reply.provenance || '{}'); p.handoffTo = targets; p.returnTo=returnTo; p.returning=returning;
  b.store.run('UPDATE messages SET provenance = ? WHERE id = ?', JSON.stringify(p), replyId);
  b.emit(conv.id, null, 'message.updated', { message: b.store.message(replyId) });
  for (const a of targets) {
    // Parallel answers to the same question share one return. Separate
    // questions keep their own requester and continuation, even if busy.
    if(returning && b.waiting.some(w=>{
      if(w.team || w.conv!==conv.id || w.target!==a)return false;
      const other=b.store.message(w.replyId);
      return other?.run_id && JSON.parse(other.provenance).returning &&
        b.store.run_(other.run_id)?.input_message_id===run.input_message_id;
    }))continue;
    if(recovery && b.handedOff(conv.id,replyId,a))continue;
    b.dispatchHandoff(conv.id, conv.project_id, from, depth, replyId, a);
  }
  if(!returning && caller)b.recoverConsultation(replyId);
}

/**
 * The hand-off budget for a run's owner request: every branch from that request counts, including queued sibling
 * handoffs. `over` means no further hand-off may start. Only the owner's budget limits it.
 */
export function handoffBudget(b: Broker, run: RunRow) {
  const owner = b.originOwner(run);
  const budget = b.collaborationBudget(run.conversation_id);
  const root = owner?.id ?? run.input_message_id;
  const chain = b.store.all<{usage:string;input:string}>(`WITH RECURSIVE chain AS (
    SELECT id,input_message_id,output_message_id,agent,usage FROM runs WHERE input_message_id=?
    UNION SELECT r.id,r.input_message_id,r.output_message_id,r.agent,r.usage FROM chain c
      JOIN messages i ON i.id=c.output_message_id OR (i.run_id=c.id AND json_extract(i.provenance,'$.midTurn')=1)
      JOIN runs r ON r.input_message_id=i.id)
    SELECT c.usage,c.input_message_id AS input FROM chain c JOIN messages m ON m.id=c.output_message_id`, root);
  const depth = 1 + chain.filter(row=>row.input!==root).length;
  const used = chain.reduce((sum, row) => {
    const u=JSON.parse(row.usage || '{}');
    return sum + (u.inputTokens ?? 0) + (u.outputTokens ?? 0);
  },0);
  return { budget, depth, over: depth > budget.turns || !!(budget.tokens && used >= budget.tokens) };
}

/**
 * The one place an agent hand-off (or a returned answer) is sent: now if the target is free, otherwise it waits in line
 * behind owner messages and earlier hand-offs and is offered to the target's running turn when that is safe (MADS-057).
 */
export function dispatchHandoff(b: Broker, convId: string, projectId: string, from: AgentId, depth: number, replyId: string, a: AgentId) {
  if (!b.adapters[a]) { agentNotice(b, convId, a, `${b.labelOf(from)}'s hand-off to ${b.labelOf(a)} was not delivered: it is not set up.`); return; }
  const busy = handoffBusy(b, convId, projectId, a, replyId);
  if (busy) {   // wait for the target to finish instead of dropping the hand-off
    if (b.waiting.some(w => w.replyId===replyId && w.target===a)) return;
    const w = { conv: convId, from, depth, replyId, target: a };
    b.waiting.push(w); b.saveWaiting();
    // One accurate note per hand-off: offered to the running turn first, so it is either "reached in its current turn"
    // or (when not offered, or the offer is declined) "waiting". Never both.
    const wait = () => { if (b.waiting.includes(w)) agentNotice(b, convId, a, `${b.labelOf(from)}'s hand-off to ${b.labelOf(a)} is waiting: ${busy}. It goes out after that.`); };
    if (!steerHandoff(b, w, wait)) wait();
    return;
  }
  b.startHandoff(convId, from, depth, replyId, a);
}

