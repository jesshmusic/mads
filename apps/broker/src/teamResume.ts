// Interrupted Team work: what a stopped route did, how the owner or a posting connector settles it (retire a proven
// no-op, accept the changes, resume the turn). Moved out of core.ts; records stay the single source of what happened.
import type { Broker } from './core.ts';
import { BadRequest } from './contracts.ts';
import { nowIso, type MessageRow, type RunRow } from './store.ts';
import type { Live } from './routing.ts';
// A posting connector can retire a proven no-op, never accept changes,
// attest to owner inspection, retry the turn, or override missing evidence.
/** The run that was actually interrupted: the hold's recorded evidence (e.g. GPT after a Codex handoff), else the first call. */
export function interruptedRun(b: Broker, r:any):RunRow|undefined{
  const recorded=r?.evidence?b.store.get<RunRow>('SELECT * FROM runs WHERE output_message_id=?',r.evidence):undefined;
  return recorded ?? (r?.calls?.[0]?.id?b.store.run_(r.calls[0].id):undefined);
}

export function interruptionEvidence(b: Broker, r:any){
  const run=interruptedRun(b, r);
  const id=run?.id;
  const events=run?b.store.all<{name:string;count:number}>(
    "SELECT json_extract(payload,'$.name') name,COUNT(*) count FROM events WHERE run_id=? AND type='tool.status' GROUP BY name",id):[];
  // The Codex adapter puts commentary and service notices on the tool channel.
  // Unknown items must still be treated as possible execution.
  const totals={notices:0,commands:0,fileChanges:0,otherTools:0};
  for(const {name,count} of events){
    if(['session','progress','model','codex'].includes(name))totals.notices+=count;
    else if(name==='commandExecution')totals.commands+=count;
    else if(name==='fileChange')totals.fileChanges+=count;
    else totals.otherTools+=count;
  }
  return {runStatus:run?.status??'unknown',...totals};
}

// A stopped consultation has no write lease. Confirm from actual output
// records that every earlier writer finished and reported an unchanged tree.
export function stoppedReader(b: Broker, owner:MessageRow,r:any){
  if(!r?.calls?.length || r.operation || r.receipt || r.diff || r.inspection || r.moreEdits || r.submission)return false;
  let editors=0, interrupted=false;
  for(const call of r.calls){
    const run=b.store.run_(call.id);
    if(!run || run.conversation_id!==owner.conversation_id || run.agent!==call.agent ||
      !run.ended_at || b.originOwner(run)?.id!==owner.id)return false;
    const output=b.store.message(run.output_message_id);
    if(!output || output.run_id!==run.id || output.sender!==run.agent)return false;
    const p=JSON.parse(output.provenance);
    if(p.agent!==run.agent || !p.sessionPolicy)return false;
    const editor=!!(p.projectEditor||p.chatEdit);
    if(editor)editors++;
    if(run.status==='interrupted' && !editor && p.runId===run.id)interrupted=true;
    else if(run.status!=='completed')return false;
  }
  return interrupted && editors===(r.changes?.length??0) && (r.changes??[]).every((c:any)=>
    c.kind==='git' && c.inspection===false && c.limited===false && c.withheld===0 &&
    c.files?.length===0 && c.renames?.length===0 && !c.revision);
}

export function reconcileNoOp(b: Broker, projectId:string,id:string){
  const m=b.store.message(id);
  const r=JSON.parse(m?.provenance??'{}').routing;
  if(m?.sender!=='owner'||r?.project!==projectId||b.conversation(m.conversation_id).project_id!==projectId)
    throw new BadRequest('Unknown Team request for this project.');
  if(r.status==='cancelled' && r.recovery==='verified-no-op')return {cleared:true};
  const call=r.calls?.[0], change=r.changes?.[0], cp=r.checkpoint;
  const run=call?.id && b.store.run_(call.id);
  const empty=(a:unknown)=>Array.isArray(a) && !a.length;
  const activity=interruptionEvidence(b, r);
  const reader=r.status==='reconcile' && stoppedReader(b, m,r);
  if(!reader){
  if(r.status!=='reconcile'||!r.edit||r.agent!=='codex'||r.calls?.length!==1||r.changes?.length!==1||
    r.operation||r.receipt||r.diff||r.inspection||r.moreEdits||r.submission||r.coordinate)
    throw new BadRequest('This is not an isolated, single-turn interruption. Review the request in Chat.');
  if(
    !run||run.agent!=='codex'||run.status!=='interrupted'||run.input_message_id!==id||
    !run.started_at||!run.ended_at||run.conversation_id!==m.conversation_id)
    throw new BadRequest('The broker could not confirm the interrupted run ended. Review the request in Chat.');
  if(
    change?.kind!=='git'||change.inspection!==false||change.limited!==false||change.withheld!==0||
    !empty(change.files)||!empty(change.renames)||change.revision)
    throw new BadRequest('Cannot verify a clean interruption. Review the request in Chat.');
  if(
    cp?.goal!==id||cp.verified||![cp.jobs,cp.approvals,cp.remaining,cp.decisions].every(empty))
    throw new BadRequest('The checkpoint has outstanding or unverified work. Review it in Chat.');
  if(activity.commands || activity.fileChanges || activity.otherTools)
    throw new BadRequest('Execution activity requires review in Chat. Check mads_status for counts.');
  }else if(cp?.goal!==id || cp.verified || ![cp.jobs,cp.approvals].every(empty)){
    throw new BadRequest('This interruption has outstanding operations.');
  }
  if(b.pendingApprovals().some(a=>a.projectId===projectId)||
    b.workUnderway(projectId,true)||
    b.store.get("SELECT r.id FROM runs r JOIN conversations c ON c.id=r.conversation_id WHERE c.project_id=? AND r.status IN ('queued','running','cancel_uncertain')",projectId))
    throw new BadRequest('Check active work and outstanding approvals in Chat.');
  b.checkpoint(id,{status:'cancelled',recovery:'verified-no-op',recovered:nowIso(),recoveredBy:'connector'});
  return {cleared:true};
}

export function acceptTeam(b: Broker, id:string,accept:boolean,inspected=false){
  const m=b.store.message(id);
  const route=JSON.parse(m?.provenance??'{}').routing;
  if(m && (m.sender==='owner'||(m.sender==='system' && JSON.parse(m.provenance).todo)) && route?.status==='reconcile' && accept===false){
    // MADS-080: only this request's own active work blocks Dismiss; unrelated replies in the chat do not.
    if(b.store.all<RunRow>("SELECT * FROM runs WHERE conversation_id=? AND status IN ('queued','running')",m.conversation_id).some(r=>b.originOwner(r)?.id===id))
      throw new BadRequest('Wait for this request\'s active work to stop.');
    b.checkpoint(id,{status:'inspected',reviewer:'owner',reviewed:nowIso()});return {ok:true};
  }
  if(!m || (m.sender!=='owner'&&!JSON.parse(m.provenance||'{}').todo)||route?.status!=='review' || typeof accept!=='boolean')throw new BadRequest('No Team change awaiting owner review.');
  // Legacy rows only: MADS no longer asks the owner to accept Team work; a turn finishes as accepted.
  b.checkpoint(id,{status:accept?'accepted':'declined',reviewer:'owner',reviewed:nowIso(),inspected:inspected===true});
  return {ok:true};
}

/**
 * MADS-055: the latest owner-requested resume of an interrupted request. 'active' while its turn is queued, running or in
 * an uncertain cancel (never start another then); 'done' once it completed; 'ended' when it failed or was cut off, sent
 * or not, so the owner can resume again with a fresh verify-first request.
 */
export function resumeState(b: Broker, r:any):{message?:string;state?:'active'|'done'|'ended'}{
  const message=(r?.resumeAttempts??[]).at(-1) as string|undefined;
  if(!message)return {};
  const runs=b.store.all<{status:string}>('SELECT status FROM runs WHERE input_message_id=?',message);
  const state=runs.some(x=>['queued','running','cancel_uncertain'].includes(x.status))?'active':runs.some(x=>x.status==='completed')?'done':'ended';
  return {message,state};
}

/**
 * MADS-055: Resume an interrupted request. The interrupted agent gets one new owner message that quotes the request and
 * the recorded evidence and asks it to verify what is already done before continuing. It goes through the normal owner
 * path, so the chat's current editing setting and the agent's permissions decide access (postOwnerMessage). Each attempt
 * has its own idempotency key; while one is active a repeated click returns it. The hold (and its evidence) stays until
 * a resume turn completes (settleResume); an attempt that fails or is cut off leaves the notice for another Resume.
 */
export function resumeInterrupted(b: Broker, id:string){
  const m=b.store.message(id);
  const p=JSON.parse(m?.provenance??'{}'),r=p.routing;
  if(!m || (m.sender!=='owner'&&!p.todo) || !r)throw new BadRequest('No interrupted request to resume.');
  const prior=resumeState(b, r);
  // The persisted runs decide: a completed attempt resolves the request even if a restart came before settleResume saved it.
  if(prior.message && (prior.state==='active' || prior.state==='done' || r.status!=='reconcile'))return {resumed:prior.message};   // a repeated click never starts more work; a resolved hold returns its resume regardless of the attempt run's recorded state
  if(r.status!=='reconcile')throw new BadRequest('This request is no longer waiting for recovery.');
  if(b.store.get("SELECT id FROM runs WHERE conversation_id=? AND status IN ('queued','running','cancel_uncertain')",m.conversation_id))
    throw new BadRequest('Wait for active work in this chat to stop, then resume.');
  const run=interruptedRun(b, r);
  const agent=(run?.agent ?? r.agent) as Live;
  const files=[...new Set((r.changes??[]).flatMap((c:any)=>(c.files??[]).map((f:any)=>f.file)).filter(Boolean))] as string[];
  const a=interruptionEvidence(b, r);
  const original=m.body.length>4000?m.body.slice(0,4000)+'\n[…]':m.body;
  const body=[
    `Resume interrupted request #${m.seq}. You stopped before finishing it.`,
    `Before doing anything else, check what is already done and verify it instead of repeating it: ${files.length?`files changed so far: ${files.slice(0,40).join(', ')}${files.length>40?` and ${files.length-40} more`:''}`:'no file changes were recorded'}; recorded activity: ${a.commands} commands, ${a.fileChanges} file events, ${a.otherTools} other tool events.`,
    `Then continue from where you stopped and finish the request. Do not rerun completed steps.`,
    '', 'Original request:', ...original.split('\n').map(line=>'> '+line),
  ].join('\n');
  const attempts=[...(r.resumeAttempts??[])] as string[];
  const sameAgent=run?.agent===r.agent || !run;
  const result=b.postOwnerMessage(m.conversation_id,{body,recipients:[agent],mode:'direct',idempotencyKey:`resume-${id}-${attempts.length+1}`,replyTo:id,
    codexMode:agent==='codex'?((sameAgent?p.codexMode:undefined)??(r.edit?'edits':'plan')):undefined,claude:agent==='claude'&&sameAgent?p.claude:undefined,client:'web-ui',
    assignedTasks:run && (JSON.parse(b.store.message(run.output_message_id)?.provenance ?? '{}').activityTasks ?? b.runTaskLinks(run,b.conversation(m.conversation_id).project_id))});
  b.checkpoint(id,{resumeAttempts:[...attempts,result.message.id]});
  return {resumed:result.message.id};
}

/** Bookkeeping after a resume turn completed (resumeState already treats it as resolved): record it on the hold; evidence stays. */
export function settleResume(b: Broker, input:MessageRow|undefined){
  const hold=/:resume-(msg_[a-z0-9]+)-\d+$/.exec(input?.idempotency_key??'')?.[1];
  const m=hold?b.store.message(hold):undefined;
  const r=JSON.parse(m?.provenance??'{}').routing;
  if(!m || r?.status!=='reconcile' || resumeState(b, r).message!==input!.id)return;
  b.checkpoint(m.id,{status:'inspected',reviewer:'owner',reviewed:nowIso(),resumed:input!.id});
}