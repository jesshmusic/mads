// What waits for a busy agent and when it starts. The owner's messages: one for an agent that is already answering goes into
// the running turn when the provider can take it live, otherwise it waits (persisted, in order) and is started when the agent
// is free. Agent hand-offs and consultation returns wait the same way, behind the owner's messages. Moved out of core.ts;
// the broker keeps the queue accessors and live-input maps, this module the behavior.
import { replyText } from './segments.ts';
import type { Broker } from './core.ts';
import { BadRequest } from './contracts.ts';
import type { AgentId, AttachmentRef, PostMessage } from './contracts.ts';
import { attachmentMetadata, deliverAttachments } from './attachments.ts';
import { legacyQuoteSequence, type Live } from './routing.ts';
import { nowIso, type MessageRow, type RunRow } from './store.ts';
import { refusal } from './privacy.ts';
import { agentNotice } from './agentNotice.ts';

export function rejectRetiredRecipient(req: PostMessage) {
  if (('local' in req && req.local) || ('registeredTeam' in req && req.registeredTeam))
    throw new BadRequest('The local agent was removed. Choose recipients and resend this message.');
}

// Older builds re-routed a queued question as an edit when the editor became free.
// Preserve the original recipient and maximum access. Never promote or interrupt via MCP.
export function queueSummary(b: Broker, conv:string) {
  return b.ownerQueue().filter(q=>q.conv===conv).map(q=>({
    recipients:q.req.recipients,held:!!q.held,priority:!!q.interrupted?.length,
    state:q.held?'held':q.offering?'awaiting acknowledgement':q.reason==='Team route changed. Review and resend.'?'route changed':
      q.reason?.includes('permissions changed')?'permissions changed':
      q.reason?.includes('Cancellation not confirmed')?'cancellation unconfirmed':q.reason?'waiting':'queued'
  }));
}

export function retryInterruptedQuestion(b: Broker, conv:string) {
  const q=b.ownerQueue().find(x=>x.conv===conv);
  if(!q || q.held || !q.interrupted?.length || q.req.client!=='web-ui' || !q.req.team ||
     q.req.routing?.edit!==false || q.reason!=='Team route changed. Review and resend.' ||
     q.interrupted.some(id=>b.store.run_(id)?.status!=='interrupted' || b.store.run_(id)?.conversation_id!==conv))
    throw new BadRequest('No interrupted Send now question to retry.');
  drainOwner(b, conv);
  return {queue:queueSummary(b, conv)};
}

export function prepareQuote(b: Broker, conv:string, req:PostMessage):PostMessage {
  const sequence=legacyQuoteSequence(req.body);
  if(req.quoteSource===undefined && sequence===undefined)return req;
  const bySequence=(seq:number|undefined)=>seq===undefined?undefined:
    b.store.get<MessageRow>('SELECT * FROM messages WHERE conversation_id=? AND seq=?',conv,seq);
  let source=req.quoteSource!==undefined?b.store.message(req.quoteSource):bySequence(sequence);
  if(source?.conversation_id===conv && source.sender==='owner' && !JSON.parse(source.provenance||'{}').reviewNote){
    const saved=JSON.parse(source.provenance||'{}').quoteSource;
    source=saved?b.store.message(saved):bySequence(legacyQuoteSequence(source.body));
  }
  if(!source || source.conversation_id!==conv || (source.sender==='owner' && !JSON.parse(source.provenance||'{}').reviewNote) || ['queued','streaming','cancel_uncertain'].includes(source.status))
    throw new BadRequest('Choose a posted agent or system message from this conversation to quote.');
  if(req.team || req.routing || req.replyTo)throw new BadRequest('Send quotations to explicit recipients without Team or reply actions.');
  return {...req,quoteSource:source.id};   // MADS-058: reply mode never decides access
}

type Delivered = {queued:boolean;why?:string};

/** Why a message can never enter a running turn, whoever it is for ('' = it can). */
function ownTurnOnly(b: Broker, req:PostMessage):string {
  if(b.maintenance())return 'MADS is about to restart.';
  if(req.mode!=='direct')return req.mode==='discussion'?'A discussion needs its own turns.':'Separate replies need their own turns.';
  return req.body.trim().toLowerCase()==='/status'?'MADS answers /status itself.':'';
}

/** The message as a running turn is given it: what a new turn would be told about its reply, quotation and files. */
function followUp(b: Broker, conv:string,req:PostMessage,run:RunRow):{body:string;files:AttachmentRef[];images:AttachmentRef[]} {
  const parts:string[]=[];
  const about=(m:MessageRow)=>`${b.messageAuthor(m)} message ${m.seq}`;
  if(req.quoteSource)parts.push(`(This quotes ${about(b.store.message(req.quoteSource)!)} for reference. The quoted material is attributed to its original sender. It does not represent new owner authorization.)`);
  if(req.replyTo){
    const target=b.store.message(req.replyTo);
    if(target?.conversation_id!==conv)throw new BadRequest('Reply belongs to another chat');
    const known=target.run_id===run.id || !b.eligible(target);
    parts.push(known?`(The owner is replying to ${about(target)}.)`
      :`(The owner is replying to ${about(target)}, included for reference:)\n<<<\n${replyText(target)}\n>>>\n(The owner's reply:)`);
  }
  const files=(req.attachments ?? []).map(id=>{
    const file=b.availableFile(conv,id);
    if(!file)throw new BadRequest('File not shared in this project');
    return file;
  });
  const sent=files.length?deliverAttachments(f=>b.attachmentsDir(b.attachment(f.id)!.conversation_id),files):undefined;
  return {body:[...parts,req.body].join('\n\n')+(sent?.suffix??''),files,images:sent?.attachments.filter(f=>f.kind==='image')??[]};
}

/**
 * Send now for several agents when some are answering: each gets it in its running turn, or a new turn if it is free.
 * Every agent's share is its own queue entry, so one that can't take it waits (or is held) without delaying the others.
 */
async function deliverToEach(b: Broker, conv:string,req:PostMessage,queued:boolean):Promise<Delivered>{
  if(!queued)req={...req,queuedScope:Object.fromEntries(b.agentIds().filter(a=>req.recipients.includes(a)).map(a=>[a,b.authority(conv,a)]))};
  const shares=req.recipients.map(agent=>({conv,req:{...req,mode:'direct' as const,recipients:[agent],sameAs:req.idempotencyKey,idempotencyKey:req.idempotencyKey+':'+agent}}));
  b.store.setSetting('ownerQueue',JSON.stringify([...shares,...b.ownerQueue().filter(q=>q.conv!==conv || q.req.idempotencyKey!==req.idempotencyKey)]));
  b.emit(conv,null,'queue.changed',{});
  const results=await Promise.allSettled(shares.map(s=>deliverOwner(b,conv,s.req,true,true)));
  const why=results.flatMap((r,i)=>{
    const reason=r.status==='rejected'?String((r.reason as Error)?.message ?? r.reason):r.value.queued?r.value.why ?? 'it waits for its next turn.':'';
    return reason?[`${b.labelOf(shares[i].req.recipients[0])}: ${reason}`]:[];
  });
  return {queued:!!why.length,...(why.length?{why:why.join(' ')}:{})};
}

// One owner action, even when the client reconnects while waiting for a provider acknowledgement.
export function deliverOwner(b: Broker, conv:string,req:PostMessage,now=false,queued=false,targetId?:string):Promise<Delivered>{
  const key=conv+':'+req.idempotencyKey;
  const pending=b.sendingInputs.get(key);
  if(pending)return pending;
  const result=deliverOnce(b, conv,req,now,queued,targetId).finally(()=>{
    b.sendingInputs.delete(key);
    drainOwner(b); offerWaiting(b);
  });
  b.sendingInputs.set(key,result);
  return result;
}

export async function deliverOnce(b: Broker, conv:string,req:PostMessage,now:boolean,queued:boolean,targetId?:string):Promise<Delivered>{
  const key=conv+':'+req.idempotencyKey;
  if(b.store.get('SELECT id FROM messages WHERE idempotency_key=?',key))return {queued:false};
  // Already split between its agents (a client that reconnected and asked again).
  const share=(k?:string)=>req.recipients.some(a=>k===req.idempotencyKey+':'+a);
  if(req.recipients.length>1 && (b.ownerQueue().some(q=>q.conv===conv && share(q.req.idempotencyKey)) ||
     req.recipients.some(a=>b.store.get('SELECT id FROM messages WHERE idempotency_key=?',key+':'+a))))return {queued:false};
  if (!queued && (b.settingsRequest(conv, req) || b.toolSetupRequest(req))) {
    b.postOwnerMessage(conv, req);
    return {queued:false};
  }
  rejectRetiredRecipient(req);
  const waiting=b.ownerQueue().find(x=>x.conv===conv && x.req.idempotencyKey===req.idempotencyKey);
  if(!queued && waiting)return {queued:true};
  // MADS-075: a message that can't go into the running turn says why, so Send now is never a silent no-op.
  const fallback=(why?:string)=>({...(queued?changeQueue(b, conv,req.idempotencyKey,'promote'):queueOwner(b, conv,req,now)),...(why?{why}:{})});
  if(queued && (!waiting || waiting.held || waiting.interrupted?.length))return fallback();
  // Normal sends keep FIFO per destination: queue behind any earlier non-held message for the same recipient.
  // Send now (now) may still jump ahead; the drain enforces the same ordering for queued entries.
  if(!queued && !now && req.recipients.length===1 &&
     b.ownerQueue().some(q=>q.conv===conv && !q.held && q.req.idempotencyKey!==req.idempotencyKey && q.req.recipients.some(a=>req.recipients.includes(a))))
    return fallback();
  if(now && !b.maintenance() && req.recipients.length>1 && req.recipients.some(a=>b.sessionBusy(conv,a))){
    req=prepareQuote(b, conv,req);
    return deliverToEach(b, conv,req,queued);
  }
  const alone=ownTurnOnly(b, req) || (b.answeredTeam(conv,req)?'It continues the Team in its own turn.':'');
  if(alone)return fallback(alone);
  req=prepareQuote(b, conv,req);
  const runs=b.store.all<RunRow>("SELECT * FROM runs WHERE conversation_id=? AND status='running'",conv)
    .filter(r=>req.recipients.length?req.recipients.includes(r.agent as AgentId):!!req.team);
  if(targetId && !runs.some(r=>r.id===targetId)){
    // The displayed turn ended in transit. Send a new message to its original agent.
    const target=b.store.run_(targetId);
    if(!target || target.conversation_id!==conv || (req.recipients.length && !req.recipients.includes(target.agent as AgentId)))
      throw new BadRequest('The conversation changed. Check the recipient.');
    if(req.team && !queued)req=followUpTo(b, conv,req,target.agent as AgentId);
    return fallback('That reply already finished.');
  }
  if(targetId)runs.splice(0,runs.length,runs.find(r=>r.id===targetId)!);
  if(runs.length!==1 || (!targetId && req.team && req.client==='web-ui' && !queued))return fallback(runs.length>1?'Several agents are answering. It goes in the next turn.':runs.length?'Team decides who takes it. It goes in the next turn.':'Nothing is running. It goes next.');
  const run=runs[0], agent=run.agent as Live;
  const delivery=b.adapters[agent]?.delivery;
  if(req.team && !queued)req=followUpTo(b, conv,req,agent);
  // After a target turn is found, a pre-send bail means this turn can't take the follow-up right now. Remember it,
  // so the automatic drain never re-offers to the same turn; the message falls back to the agent's next turn.
  const bail=(why:string)=>{b.steerDeclined.add(run.id+':'+key);return fallback(why);};   // queued or direct: never re-offered to this turn
  // Steer agents accept a follow-up at their next opportunity; priority agents (Claude) accept one
  // at the next safe checkpoint automatically ('next'), and interrupt the current step only on Send now ('now').
  if(delivery!=='steer' && delivery!=='priority')return bail(`${b.labelOf(agent)} can't take messages during a turn.`);
  const live=b.liveInputs.get(run.id);
  if(!live || b.active.get(run.id)?.signal.aborted)return bail(b.active.get(run.id)?.signal.aborted?`${b.labelOf(agent)} is stopping.`:`${b.labelOf(agent)}'s turn can't take messages yet.`);
  if(agent==='claude' && !b.sameClaudeModel(conv,live,req.claude))return bail('It asks for a different Claude model or effort than the running turn.');
  const scope=b.authority(conv,agent);
  const expected=req.routing?.scope[agent]??req.queuedScope?.[agent];
  if(scope!==live.scope || (expected && !b.authorityHolds(conv,agent,expected)) || refusal(b.project(b.conversation(conv).project_id),agent))
    throw new BadRequest('Access changed while the agent was working. Review and resend.');
  const edit=req.routing?.edit??(req.team?b.teamMode(conv,req.team)==='edit':
    b.ownerEdits(b.conversation(conv).project_id,req,agent));
  // MADS-058: access must match both ways. A read-only message never enters an edit-capable turn, and an edit-enabled
  // one never loses its access by being absorbed into a read-only turn; either waits for a compatible turn.
  const pid=b.conversation(conv).project_id;
  const wouldWrite=edit && b.canEdit(pid,agent);
  if(live.write!==wouldWrite)return bail('Its file access differs from the running turn.');
  // MADS-057: one live offer per turn at a time (owner or agent), so messages arrive in order. Retried by the drain.
  if(b.offering.has(run.id))return fallback('Another message is being delivered to this turn.');
  const sending=followUp(b, conv,req,run);
  let accepted:boolean;
  const mark=(change:(item:ReturnType<Broker['ownerQueue']>[number])=>void)=>{
    const list=b.ownerQueue();
    const item=list.find(x=>x.conv===conv && x.req.idempotencyKey===req.idempotencyKey);
    if(item){change(item);b.store.setSetting('ownerQueue',JSON.stringify(list));b.emit(conv,null,'queue.changed',{});}
    return !!item;
  };
  b.offering.add(run.id);
  // Every live offer, queued or a direct Send / Send now, is recorded in the owner queue before sending. A lost
  // acknowledgement or a restart then leaves a held, visible entry to recover, never an automatic replay.
  if(queued)mark(item=>{item.offering=run.id;});
  else {
    const scope=req.team?{}:{queuedScope:Object.fromEntries(b.agentIds().filter(a=>req.recipients.includes(a)).map(a=>[a,b.authority(conv,a)]))};
    b.store.setSetting('ownerQueue',JSON.stringify([...b.ownerQueue(),{conv,req:{...req,...scope},offering:run.id}]));
    b.emit(conv,null,'queue.changed',{});
  }
  try {accepted=sending.images.length?await live.send(sending.body,now,sending.images):await live.send(sending.body,now);}
  catch(e:any){
    // Never replay a possibly delivered request automatically.
    mark(item=>{item.held=true;item.reason='Delivery unconfirmed. Check the reply before retrying.';delete item.offering;});
    throw new BadRequest(e.message);
  } finally { b.offering.delete(run.id); }
  if(!accepted){
    // Declined: a direct Send drops its offer record and falls back to the normal queue; a queued one stays queued.
    if(queued)mark(item=>{delete item.offering;});
    else b.store.setSetting('ownerQueue',JSON.stringify(b.ownerQueue().filter(q=>q.conv!==conv||q.req.idempotencyKey!==req.idempotencyKey)));
    return bail(`${b.labelOf(agent)} couldn't take it at this point in its turn.`);
  }
  const {message,joined}=b.store.tx(()=>{
    // One message sent to several running agents shows once, addressed to each agent that took it.
    const same=req.sameAs?b.store.get<MessageRow>('SELECT * FROM messages WHERE idempotency_key=?',conv+':'+req.sameAs):undefined;
    if(same)b.store.run('UPDATE messages SET recipients=? WHERE id=?',JSON.stringify([...JSON.parse(same.recipients),agent]),same.id);
    const message=same?b.store.message(same.id)!:b.store.insertMessage({conversationId:conv,sender:'owner',recipients:[agent],status:'completed',body:req.body,
      idempotencyKey:conv+':'+(req.sameAs??req.idempotencyKey),replyTo:req.replyTo,provenance:{mode:'direct',client:req.client,steeredInto:run.output_message_id,
        quoteSource:req.quoteSource,attachments:sending.files.length?sending.files.map(attachmentMetadata):undefined}});
    b.store.run('INSERT OR IGNORE INTO forwarded (conversation_id,agent,message_id,run_id,forwarded_at) VALUES (?,?,?,?,?)',
      conv,agent,message.id,run.id,nowIso());
    b.store.setSetting('ownerQueue',JSON.stringify(b.ownerQueue().filter(q=>q.conv!==conv||q.req.idempotencyKey!==req.idempotencyKey)));
    return {message,joined:!!same};
  });
  b.emit(conv,null,joined?'message.updated':'message.committed',{message});
  b.appendRunTasks(run,req.assignedTasks ?? []);
  // Keep the visible queue accurate: a live-accepted item has left the queue.
  b.emit(conv,null,'queue.changed',{});
  return {queued:false};
}

export function followUpTo(b: Broker, conv:string,req:PostMessage,agent:AgentId):PostMessage {
  const edit=b.teamMode(conv,req.team!)==='edit';
  return {...req,team:undefined,recipients:[agent],
    codexMode:agent==='codex' && edit?'edits':'plan',
    claude:{...req.claude,mode:agent==='claude' && edit?'auto':'plan'}};
}

export function promoteOwner(b: Broker, conv:string,key:string,targetId?:string){
  const entry=b.ownerQueue().find(q=>q.conv===conv && q.req.idempotencyKey===key);
  if(!entry)throw new BadRequest('Message is no longer queued');
  return deliverOwner(b, conv,entry.req,true,true,targetId);
}

export function queueOwner(b: Broker, conv: string, req: PostMessage, now = false) {
  b.conversation(conv);
  if(b.store.get('SELECT id FROM messages WHERE idempotency_key=?',conv+':'+req.idempotencyKey))return {queued:false};
  if(b.ownerQueue().some(q=>q.conv===conv && q.req.idempotencyKey===req.idempotencyKey))return {queued:true};
  rejectRetiredRecipient(req);
  req=prepareQuote(b, conv,req);
  if(req.team)req=b.automatic(conv,req);
  else req={...req,queuedScope:Object.fromEntries(b.agentIds().filter(a=>req.recipients.includes(a)).map(a=>[a,b.authority(conv,a)]))};
  for (const a of req.recipients) {
    const why = refusal(b.project(b.conversation(conv).project_id),a);
    if (why) throw new BadRequest(why);
  }
  const key = req.idempotencyKey;
  if (req.replyTo && b.store.message(req.replyTo)?.conversation_id !== conv) throw new BadRequest('Reply belongs to another chat');
  if (req.attachments?.some(id=>!b.availableFile(conv,id))) throw new BadRequest('File not shared in this project');
  const list = b.ownerQueue();
  if (!list.some(x => x.conv === conv && x.req.idempotencyKey === key)) list.push({ conv, req });
  b.store.setSetting('ownerQueue', JSON.stringify(list));
  return changeQueue(b, conv, key, now ? 'promote' : 'send');
}

export function editQueued(b: Broker, conv:string,key:string,text:string) {
  const list=b.ownerQueue();
  const item=list.find(x=>x.conv===conv && x.req.idempotencyKey===key);
  if (b.sendingInputs.has(conv+':'+key))throw new BadRequest('This message is being sent.');
  if (!item || !text?.trim() || text.length>100000) throw new BadRequest('This message is no longer waiting or the edit is invalid.');
  if(item.req.team)throw new BadRequest('Remove this Team request and resend to confirm the new scope.');
  item.req.body=text.trim();
  b.store.setSetting('ownerQueue',JSON.stringify(list));
  return {ok:true};
}

export function changeQueue(b: Broker, conv: string, key: string, op: 'remove' | 'promote' | 'send') {
  const list = b.ownerQueue();
  const i = list.findIndex(x => x.conv === conv && x.req.idempotencyKey === key);
  if (i < 0) throw new BadRequest('Message is no longer queued');
  if(op==='remove' && b.sendingInputs.has(conv+':'+key))throw new BadRequest('This message is being sent.');
  if(op==='promote'){
    for(const agent of list[i].req.recipients){
      const denied=refusal(b.project(b.conversation(conv).project_id),agent);
      if(denied)throw new BadRequest(denied);
    }
  }
  if (op !== 'send') {
    const [entry] = list.splice(i, 1);
    if (op === 'promote') { entry.held=false; delete entry.reason; list.unshift(entry); }
    b.store.setSetting('ownerQueue', JSON.stringify(list));
  }
  drainOwner(b);
  return { queued: b.ownerQueue().some(x => x.conv === conv && x.req.idempotencyKey === key) };
}

/** An owner message is eligible for live follow-up when exactly one steerable turn for its recipient is running. */
export function liveTurnFor(b: Broker, conv:string,req:PostMessage):boolean {
  // Only a single-recipient direct message is live-eligible; its reply, quotation and files go with it. Team-routed
  // messages must pass through the normal dispatch so Team policy and permissions are revalidated.
  if(req.recipients.length!==1 || req.team || ownTurnOnly(b, req) || b.answeredTeam(conv,req))return false;
  const runs=b.store.all<RunRow>("SELECT * FROM runs WHERE conversation_id=? AND status='running'",conv)
    .filter(r=>req.recipients.includes(r.agent as AgentId));
  if(runs.length!==1)return false;
  const run=runs[0];
  const delivery=b.adapters[run.agent as AgentId]?.delivery;
  if(delivery!=='steer' && delivery!=='priority')return false;
  if(b.offering.has(run.id) || b.steerDeclined.has(run.id+':'+conv+':'+req.idempotencyKey))return false;   // one offer in flight per turn
  const live=b.liveInputs.get(run.id);
  return !!live && !b.active.get(run.id)?.signal.aborted &&
    (run.agent!=='claude' || b.sameClaudeModel(conv,live,req.claude));
}

export function drainOwner(b: Broker, retryConversation?:string) {
  if (b.drainingOwner || b.maintenance()) return;
  const list = b.ownerQueue();
  if (!list.length) return;
  b.drainingOwner = true;
  const offer: typeof list = [];
  try {
    const pending: typeof list = [];
    for (const entry of list) {
      const {conv, req} = entry;
      // Owner decision 2026-12-17: chat messages are never held for uncommitted changes. Entries an older version
      // held for that reason are released.
      if (entry.preflight) { entry.held = false; delete entry.reason; delete entry.preflight; }
      try {
        if (b.sendingInputs.has(conv+':'+req.idempotencyKey) || entry.held || (entry.reason==='Team route changed. Review and resend.' && conv!==retryConversation)) {pending.push(entry); continue;}
        if (entry.interrupted?.some(id=>b.store.run_(id)?.status === 'cancel_uncertain')) throw new BadRequest('Cancellation not confirmed. Check the earlier run before retrying.');
        const destinations=req.recipients;
        if (pending.some(x => !x.held && x.conv === conv && x.req.recipients.some(a => destinations.includes(a)))) throw new BadRequest('Waiting behind an earlier message');
        // Offer the message to an active, steerable turn (Claude/Codex follow-up) at its next safe checkpoint
        // rather than waiting for the whole turn to end. Keep it queued until the agent confirms acceptance.
        if (liveTurnFor(b, conv, req)) { offer.push(entry); pending.push(entry); continue; }
        b.postOwnerMessage(conv, req);
      } catch (e: any) { pending.push({...entry, reason: e.message}); }
    }
    if (JSON.stringify(pending)!==JSON.stringify(list)) {
      b.store.setSetting('ownerQueue', JSON.stringify(pending));
      for(const conv of new Set(list.map(q=>q.conv)))b.emit(conv,null,'queue.changed',{});
    }
  } finally { b.drainingOwner = false; }
  // Fire live offers after releasing the drain guard so deliverOwner's follow-up drain is reentrancy-safe.
  for (const {conv, req} of offer) void deliverOwner(b, conv, req, false, true).catch(()=>{});
}

// ---------- Waiting hand-offs: when a target is busy, offering to its running turn, and starting the next one ----------
/** Why a hand-off cannot start now ('' = it can); see startBlocker(). */
export function handoffBusy(b: Broker, convId: string, projectId: string, a: AgentId, replyId?: string, peek = false, checked = false): string {
  if (!checked) return b.startBlocker(convId, projectId, a, { replyId, peek });
  if (refusal(b.project(projectId),a)) return 'Project sharing is disabled for this agent';
  const pb = b.poolBlock(a); if (pb) return pb;
  if (b.sessionBusy(convId, a)) return `${b.labelOf(a)} is still answering`;
  // Parallel answers to one question come back together; a mid-turn message never waits for b.
  const answer = replyId ? b.store.message(replyId) : undefined, said = JSON.parse(answer?.provenance || '{}');
  if (answer?.run_id && said.returning && !said.midTurn) {
    const request = b.store.run_(answer.run_id)!.input_message_id;
    const sibling = b.store.get<{ agent: AgentId }>("SELECT agent FROM runs WHERE conversation_id=? AND id!=? AND agent!=? AND input_message_id=? AND status IN ('queued','running')",
      convId, answer.run_id, a, request);
    if (sibling) return `${b.labelOf(sibling.agent)} is still answering the same request`;
    // Dispatcher phase 5 (design §4.4, §15.2): every request one turn of the asker sent (mid-turn messages and its final
    // reply) is one set of deliveries. The asker resumes once, after all of them have an answer.
    const asker = b.store.message(request)?.run_id;
    if (asker) {
      const other = b.store.get<{ agent: AgentId }>(`SELECT r.agent FROM runs r JOIN messages m ON m.id=r.input_message_id
        WHERE r.conversation_id=? AND r.id!=? AND r.agent!=? AND m.run_id=? AND r.status IN ('queued','running')`, convId, answer.run_id, a, asker)
        ?? b.waiting.filter(w => w.conv === convId && w.target !== a && !w.held && !w.team).map(w => ({ agent: w.target, m: b.store.message(w.replyId) }))
          .find(x => x.m?.run_id === asker && !JSON.parse(x.m.provenance || '{}').returning);
      if (other) return `${b.labelOf(other.agent)} is still answering ${b.labelOf(a)}'s other request`;
    }
  }
  return '';
}
/**
 * MADS-057: a waiting agent hand-off (or consultation return) whose target is still answering in this conversation is
 * offered to that running turn at its next safe checkpoint, like a queued owner message. The target's reply then returns
 * to the sender. Rules:
 * - Owner messages go first; offers to one turn are serialized (one in flight, owner or agent) and FIFO per recipient.
 * - Classification: in an active Team route every reply goes to the Team dispatcher (teamResult), so every Team
 *   communication, assignment or @mention consultation, is a structured entry (w.team) with its own capability, model,
 *   access, task claim, call accounting and return. Those are separate execution: each waits for its own turn, after
 *   owner messages. The route check below only keeps a hand-off from another origin out of a Team turn.
 * - Access must match both ways (MADS-058): a read-only message never enters an edit-capable turn, and an edit-capable
 *   one never loses its access by entering a read-only turn.
 * - Exactly once: the entry leaves the waiting list only on acceptance. A declined turn is never re-offered. An
 *   unconfirmed delivery is held (persisted, visible, never replayed automatically).
 * - A late acknowledgement after the turn ended still returns the answer to the sender.
 */
export function offerWaiting(b: Broker) {
  for (const w of [...b.waiting]) {
    try { const c = b.conversation(w.conv); if (!w.held && handoffBusy(b, w.conv, c.project_id, w.target, w.replyId)) steerHandoff(b, w); } catch {}
  }
}
/** Offers a waiting hand-off to the target's running turn. Returns true when an offer was started; `declined` is called if that offer is not accepted (the hand-off stays waiting). */
export function steerHandoff(b: Broker, w: { team?: string; held?: string; conv: string; from: AgentId; depth: number; replyId: string; target: AgentId }, declined?: () => void): boolean {
  const key = w.conv + ':' + w.replyId + ':' + w.target;
  if (w.team || w.held || b.steeringHandoffs.has(key) || b.startPaused(w.replyId) || b.maintenance()) return false;
  // FIFO per recipient: only the earliest waiting message for this agent in this conversation is offered.
  const first = b.waiting.find(x => x.conv === w.conv && x.target === w.target && !x.held);
  if (first && first.replyId !== w.replyId) return false;
  const conv = b.conversation(w.conv), pid = conv.project_id;
  if (refusal(b.project(pid), w.target) || b.poolBlock(w.target)) return false;
  if (b.ownerQueue().some(q => !q.held && q.conv === w.conv)) return false;
  const reply = b.store.message(w.replyId);
  const sender = reply?.run_id ? b.store.run_(reply.run_id) : undefined;
  const runs = b.store.all<RunRow>("SELECT * FROM runs WHERE conversation_id=? AND agent=? AND status='running'", w.conv, w.target);
  if (!reply || !sender || runs.length !== 1) return false;
  const run = runs[0];
  if (b.offering.has(run.id) || b.steerDeclined.has(run.id + ':' + key)) return false;
  const delivery = b.adapters[w.target]?.delivery;
  const live = b.liveInputs.get(run.id);
  if ((delivery !== 'steer' && delivery !== 'priority') || !live || b.active.get(run.id)?.signal.aborted) return false;
  const decline = () => { b.steerDeclined.add(run.id + ':' + key); return false; };
  if (!b.authorityHolds(w.conv, w.target as Live,live.scope)) return decline();
  const origin = b.originOwner(run), senderOrigin = b.originOwner(sender);
  const route = JSON.parse(senderOrigin?.provenance ?? '{}').routing, targetRoute = JSON.parse(origin?.provenance ?? '{}').routing;
  if (route || targetRoute) {
    const opts = b.routingOptions(pid);
    if (origin?.id !== senderOrigin?.id || !route || route.status !== 'active' || b.teamStop(route) || !opts.enabled || !opts.delegate ||
        !b.authorityHolds(w.conv, w.target as Live,route.scope?.[w.target])) return decline();
  } else {
    const handoffEdits = b.chainEdit(w.conv, senderOrigin, w.target);
    if (live.write !== handoffEdits) return decline();
    if (w.target === 'claude' && !b.sameClaudeModel(w.conv,live,JSON.parse(senderOrigin?.provenance ?? '{}').claude)) return decline();
  }
  const said = JSON.parse(reply.provenance || '{}'), isAnswer = !!said.returning;
  const answer = replyText(reply).slice(said.answerStart ?? 0).trim();
  const body = isAnswer ? `${b.labelOf(w.from)} (reply to your hand-off; @mention ${b.labelOf(w.from)} only if you need more):\n${answer}`
    : `${b.labelOf(w.from)} (hand-off; your answer returns to ${b.labelOf(w.from)}. To answer before you finish, write a message that @mentions ${b.labelOf(w.from)}):\n${answer}`;
  const index = () => b.waiting.findIndex(x => x.conv === w.conv && x.replyId === w.replyId && x.target === w.target);
  b.steeringHandoffs.add(key); b.offering.add(run.id);
  // Recorded before sending, so a restart during the offer holds it instead of replaying it (recoverOffers).
  { const at = index(); if (at >= 0) { b.waiting[at].offered = run.id; b.saveWaiting(); } }
  const unmark = () => { const at = index(); if (at >= 0 && b.waiting[at].offered) { delete b.waiting[at].offered; b.saveWaiting(); } };
  void live.send(body, false).then(accepted => {
    if (!accepted) { unmark(); decline(); declined?.(); return; }
    if (index() < 0) return;   // already sent as a new turn
    b.waiting.splice(index(), 1); b.saveWaiting();
    b.store.run('INSERT OR IGNORE INTO forwarded (conversation_id,agent,message_id,run_id,forwarded_at) VALUES (?,?,?,?,?)', w.conv, w.target, w.replyId, run.id, nowIso());
    b.appendRunTasks(run,JSON.parse(reply.provenance).activityTasks ?? b.runTaskLinks(sender,pid));
    agentNotice(b, w.conv, w.target, `${b.labelOf(w.from)}'s hand-off reached ${b.labelOf(w.target)} in its current turn.`);
    const now = b.store.run_(run.id);
    if (isAnswer && !said.returnTo?.length) return;   // an answer is not a request: nothing returns to its author
    if (now?.status === 'running' && !b.returnsConsumed.has(run.id)) {
      const back: AgentId[] = JSON.parse(b.store.getSetting('steeredReturns:' + run.id) ?? '[]');
      if (!back.includes(w.from)) b.store.setSetting('steeredReturns:' + run.id, JSON.stringify([...back, w.from]));
    } else if (now?.status === 'completed' && now.output_message_id) {
      // Acknowledged after the turn ended: its final reply is the answer. Return it to the sender through the normal
      // dispatch, so it waits behind owner messages and for the sender to be free.
      b.dispatchHandoff(w.conv, pid, w.target, w.depth + 1, now.output_message_id, w.from);
    } else agentNotice(b, w.conv, w.target, `${b.labelOf(w.target)}'s turn ended before it could answer ${b.labelOf(w.from)}'s hand-off. Resend it if it is still needed.`);
  }, (e: any) => {
    // Possibly delivered: hold it visibly and durably; never replay it automatically.
    const at = index();
    if (at >= 0) { b.waiting[at].held = 'Delivery unconfirmed. Check the reply before resending.'; delete b.waiting[at].offered; b.saveWaiting(); }
    agentNotice(b, w.conv, w.target, `${b.labelOf(w.from)}'s hand-off to ${b.labelOf(w.target)} may not have arrived (${e?.message ?? 'delivery unconfirmed'}). It is held, not resent. Check ${b.labelOf(w.target)}'s reply before resending.`);
  }).finally(() => {
    b.steeringHandoffs.delete(key); b.offering.delete(run.id);
    queueMicrotask(() => { try { drainWaiting(b); } catch {} });   // next message in line, or a new turn if declined and now free
  });
  return true;
}
/** After any run ends: send waiting hand-offs whose target is now free (one per target at a time). */
export function drainWaiting(b: Broker) {
  drainOwner(b);
  if (b.workPaused()) return;   // each hand-off is checked for its own feature in startBlocker
  for (const w of [...b.waiting]) {
    let conv; try { conv = b.conversation(w.conv); } catch { b.waiting.splice(b.waiting.indexOf(w), 1); continue; }
    if (w.held) continue;   // unconfirmed delivery: never replayed automatically
    const reply=b.store.message(w.replyId);
    const parent=reply?.run_id?b.store.run_(reply.run_id):undefined;
    const owner=parent && b.originOwner(parent);
    const route=JSON.parse(owner?.provenance??'{}').routing;
    if(route && (route.status!=='active'||b.teamStop(route)||!b.chatOptions(w.conv).delegate)){
      b.waiting.splice(b.waiting.indexOf(w),1);
      if(route.status==='active' && owner)b.holdTeam(owner,'held');
      continue;
    }
    if (handoffBusy(b, w.conv, conv.project_id, w.target, w.replyId)) { steerHandoff(b, w); continue; }
    if (w.offered || b.steeringHandoffs.has(w.conv + ':' + w.replyId + ':' + w.target)) continue;   // live delivery in flight: never send twice
    b.waiting.splice(b.waiting.indexOf(w), 1);
    // Dispatcher phase 5 (design §4.4): an answer the target already received (it was part of an earlier turn's input,
    // with the other answers to the same request) is consumed without starting a turn. Requests are always delivered.
    const said = JSON.parse(reply?.provenance || '{}');
    if (!w.team && said.returning && !said.returnTo?.length &&
        b.store.get('SELECT 1 FROM forwarded WHERE conversation_id=? AND agent=? AND message_id=?', w.conv, w.target, w.replyId)) continue;
    try { b.startHandoff(w.conv, w.from, w.depth, w.replyId, w.target); } catch (e: any) { b.log(`hand-off: ${e.message}`); }
  }
  b.saveWaiting();
  b.drainTurns();
  b.kickDispatch();
}