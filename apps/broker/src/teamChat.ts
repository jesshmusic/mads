// Team chat routes (moved out of core.ts unchanged): the lead's assignments, parallel batches, results returned to the
// requester, and the owner's Team budget. MADS routes; the agents decide what comes next.
import { handoffBusy } from './deliveryQueue.ts';
import type { Broker } from './core.ts';
import type { MessageRow, RunRow } from './store.ts';
import type { Live } from './routing.ts';
import { BadRequest } from './contracts.ts';
import { refusal } from './privacy.ts';
import { difference, budgetStop, activeMs, AssignmentDependencyError, proposals, replyBlock, helper, type Assignment } from './team.ts';
import { agentNotice } from './agentNotice.ts';
import { isAnswer, parseQuestions } from './questions.ts';
import type { PostMessage } from './contracts.ts';

/**
 * The Team an owner's answer continues, or undefined when the answer is an ordinary message. A question holds its Team and
 * records who asked and what they were doing (`asked`). The answer takes that Team over: the asker continues its own work,
 * waiting assignments follow, members still working report to it, and results return to the lead as before. When another
 * answer already continued the Team, only the asker's own work is continued and its result returns to the lead.
 */
export function answeredTeam(b: Broker, conv:string, req:PostMessage):{owner:MessageRow;whole:boolean;routing:Record<string,any>}|undefined {
  if(req.team || req.routing || req.quoteSource || !req.replyTo || req.mode!=='direct' || req.recipients.length!==1 || !isAnswer(req.body))return;
  const question=b.store.message(req.replyTo), agent=req.recipients[0] as Live;
  if(!question?.run_id || question.conversation_id!==conv || question.sender!==agent)return;
  const owner=b.originOwner(b.store.run_(question.run_id)!);
  const r=owner && JSON.parse(owner.provenance||'{}').routing, asked=r?.asked?.[question.id];
  if(!owner || !asked || !['held','active','complete','accepted'].includes(r.status) || b.unattended(conv) || b.workPaused() || !b.chatOptions(conv).enabled ||
     ![agent,r.driver as Live].every(id=>b.adapters[id] && b.authorityHolds(conv,id,r.scope[id])))return;
  const whole=r.status==='held', {[question.id]:_answered,...others}=r.asked;
  const base={...r,asked:whole?others:{},unsent:asked.unsent,request:r.request ?? owner.id,question:question.id,retried:true,
    current:asked.work,batch:null,calls:[],continuedBy:undefined,resume:undefined,checkpoint:undefined,evidence:undefined,next:undefined};
  if(!whole)return {owner,whole,routing:{...base,pending:[],planned:false,split:false}};
  const live=b.store.all<RunRow>("SELECT * FROM runs WHERE conversation_id=? AND status IN ('queued','running')",conv).filter(x=>b.originOwner(x)?.id===owner.id);
  const asking=Object.values(others).map((x:any)=>x.agent), batch:Record<string,any>={}, unstarted:any[]=[];
  for(const [member,work] of Object.entries(r.batch??{})){
    if(member===agent || asking.includes(member))continue;
    if(live.some(x=>x.agent===member))batch[member]=work; else unstarted.push(work);
  }
  return {owner,whole,routing:{...base,pending:[...unstarted,...(r.pending??[])],
    batch:Object.keys(batch).length?{...batch,[agent]:asked.work}:null,
    calls:r.calls.filter((c:any)=>live.some(x=>x.id===c.id))}};
}

export function teamResult(b: Broker, owner:MessageRow,run:RunRow,text:string,diff?:ReturnType<typeof difference>){
  owner=b.teamOwner(owner);
  const r=JSON.parse(b.store.message(owner.id)!.provenance).routing;
  const conv=owner.conversation_id, pid=r.project, agent=run.agent as Live, replyId=run.output_message_id;
  const finish=(status:string,why?:string)=>{
    b.checkpoint(owner.id,{status,evidence:replyId,current:null,
      ...(r.resume==='claimed'?{resume:'finished'}:{})});
    if(why)b.notice(conv,why);
  };
  const question=parseQuestions(text).questions.length>0;
  const unsent=()=>b.handoffTargets(text,agent).length>0 || /^\x60{3}team\b/m.test(text);
  if(r.status==='held' && Object.keys(r.asked??{}).length && r.batch?.[agent] && !b.startPaused(owner.id)){
    // Another member's question holds the Team. This result is kept for when the owner answers.
    const {[agent]:work,...rest}=r.batch;
    b.checkpoint(owner.id,question?{asked:{...r.asked,[replyId]:{agent,work,unsent:unsent()}}}
      :{batch:rest,...(work.id?{done:[...(r.done??[]),work.id],evidenceMap:{...(r.evidenceMap??{}),[work.id]:replyId}}:{})});
    return;
  }
  if(r.status!=='active' || b.startPaused(owner.id))return finish('held','Team paused. Review progress before continuing.');
  if(r.operationRun===run.id && !r.receipt){
    const remaining=!!(r.delegate && (r.pending?.length || agent!==r.driver || b.handoffTargets(text,agent).length));
    b.checkpoint(owner.id,{status:'accepted',remaining,evidence:replyId});
    return;
  }
  if(r.current?.planning && (!r.delegate || !b.chatOptions(conv).delegate))
    return finish('held','Delegation is off. No implementation started.');
  if(!r.delegate || !b.chatOptions(conv).delegate){
    b.unsentMention(conv,agent,b.handoffTargets(text,agent),'delegation is off for this Team.');
    return finish(r.edit?'accepted':'complete');
  }
  if(JSON.parse(owner.provenance).todo && r.driver===agent)b.openTaskConversation(owner,run,text);
  const work=r.batch?.[agent]??r.current;
  const planned:Assignment[]=r.pending??[];
  const done=r.done??[];
  const diffs:Record<string,string>={...(r.diffs??{})};
  if(question){
    b.unsentMention(conv,agent,b.handoffTargets(text,agent),'the Team is waiting for your decision on the question first.');
    b.checkpoint(owner.id,{asked:{...(r.asked??{}),[replyId]:{agent,work:work??null,unsent:unsent()}}});
    return finish('held','Waiting for an owner decision.');
  }
  const evidence=r.evidenceMap??{};
  const changes=diff?.revision??r.diff;
  let proposed: Assignment[] = [];
  if ((!work && agent===r.agent) || work?.planning || (work?.final && agent===r.driver)) {
    try { proposed = proposals(text, owner.body, r.edit, b.agentIds(), a => b.canImplement(a)); }
    catch(e){
      if(!(e instanceof AssignmentDependencyError))throw e;
      // Nothing from this block has been scheduled. Return a receipt to the
      // sender in the same route, with planning access and its usual budget.
      if(agent!==r.driver || r.dependencyReceipt || r.batch || r.operationRun || r.receipt || planned.length)
        return finish('held','No assignments sent. '+e.message);
      b.checkpoint(owner.id,{dependencyReceipt:replyId});
      planned.push({resumeAgent:agent,resumeWork:{planning:true,deliveryError:e.message}} as any);
    }
  }
  // A structured assignment already delivers the message to its named agent.
  // Addressing the caller delivers the answer through the existing return
  // path. Only additional recipients need a new consultation.
  const targets = b.handoffTargets(text,agent).filter(id =>
    id !== work?.askedBy && !proposed.some(assignment => assignment.agent === id));
  if(targets.length){
    // Put the original assignment back after the answers, including its
    // checkout and dependencies. A consultation never ends the assignment.
    const activityTasks = b.recordedRunTasks(run,pid);
    const requests=targets.map(target=>({id:'help-'+run.id+'-'+target,deliverable:text,
      capability:target==='gpt' && b.routing(pid).candidates.find(c=>c.id===target)?.web?'research':'conversation',scope:[],acceptance:'',effort:1,dependencies:[],hint:target,askedBy:agent,activityTasks}));
    planned.unshift(...requests as any,{resumeAgent:agent,resumeWork:work??null} as any);
  }else if(work?.id){
    done.push(work.id);evidence[work.id]=replyId;
    if(work.capability==='implementation' && diff?.revision){diffs[work.id]=diff.revision;b.reviewPackets.set(owner.id+':'+diff.revision,diff);}
  }
  if(r.batch){
    // Dispatcher phase 4: rolling slots. A finished member frees its slot for the next ready assignment at once; the
    // route continues past the batch only when every member has returned. A review's result goes back like any other.
    const rest={...r.batch};delete rest[agent];
    if(Object.keys(rest).length){
      const started=b.fillTeamBatch(owner,r,rest,planned,done,diffs,evidence,1);
      b.checkpoint(owner.id,{batch:rest,done,pending:planned,evidenceMap:evidence,diffs,
        ...(started.some(a=>rest[a].capability==='implementation')?{split:true}:{})});
      for(const a of started)b.startHandoff(conv,agent,r.calls.length,replyId,a as Live);
      return;
    }
    b.checkpoint(owner.id,{batch:null,done,pending:planned,evidenceMap:evidence,diffs});
  }
  let requester:Live=r.requester??agent;
  let hint:Live|undefined;
  if(work?.final && !targets.length && !proposed.length && !planned.length)return finish(r.edit?'accepted':'complete');
  for (const assignment of proposed) {
    // Reissuing an ID starts a new attempt. Its dependents must wait for the new reply.
    const previous = done.indexOf(assignment.id);
    if (previous !== -1) done.splice(previous, 1);
    delete evidence[assignment.id];
    planned.push(assignment);
  }
  if(work?.planning && !targets.length && !planned.length)return finish('complete');
  const task=planned.shift();
  let target:Live|undefined;
  let current:any=task;
  if((task as any)?.resumeAgent){
    target=(task as any).resumeAgent;
    current=(task as any).resumeWork;
  }else if(task){
    hint=(task as any).hint;
    if(task.capability==='review' && r.edit && (!diff || r.changes?.at(-1)?.withheld || r.changes?.at(-1)?.limited)){
      current={...task,limited:true};
      b.notice(conv,'Review covers available source and findings. The exact change could not be captured.');
    }
    const state=b.routing(pid);
    target=helper(state,task,r.lastEditor??r.agent,r.driver,Object.keys(r.scope) as Live[],hint);
    if(!target || target===agent && !task.agent && task.capability!=='implementation' && !(task as any).askedBy){
      if(task.capability==='implementation')return finish('held','The assigned engineer or workspace is unavailable.');
      const back=(task as any).askedBy && (planned[0] as any)?.resumeAgent?planned.shift() as any:undefined;
      target=back?.resumeAgent??requester;
      current=back?.resumeWork??null;
      b.notice(conv,'Requested help unavailable. Returning to '+b.labelOf(target!)+' to continue.');
    }
    if(task.capability==='implementation'){
      if(!r.edit)return finish('held','Editing is not available for this assignment.');
    }
    if(task.capability==='review' && current && !current.limited && diff){
      b.reviewPackets.set(owner.id+':'+diff.revision,diff);
      current={...task,diff:diff.revision,tests:replyId};
    }
  }else if(r.planned && (r.split || work?.capability==='implementation' && (work.branch || agent!==r.agent))){
    target=r.driver;
    current={final:true,integration:!r.coordinate && r.driver===r.agent};
  }else if(work && agent!==requester){
    target=requester;current=null;
  }else if(agent!==r.driver){
    target=r.driver;current={final:true};
  }else return finish(r.edit?'accepted':'complete');
  const budget=b.collaborationBudget(conv);
  const tokens=r.calls.reduce((n:number,c:any)=>{
    const u=JSON.parse(b.store.run_(c.id)?.usage??'{}');return n+(u.inputTokens??0)+(u.outputTokens??0);
  },0);
  if(b.teamStop(r)||r.calls.length>budget.turns || budget.tokens && tokens>=budget.tokens)
    return finish('held','Team budget reached. Review progress before continuing.');
  // Follow the driver's dependency graph. A consultation return is a
  // continuation point, not an independent assignment.
  const parallel=Math.min(r.budget.parallel,b.chatOptions(conv).parallel);
  let batch:Record<string,any>|null=null, others:string[]=[];
  if(task?.branch)b.resolveCheckout(b.project(pid).root,task.branch);
  // Dispatcher phase 4: fill every free slot with ready assignments (reviews included) instead of a fixed pair.
  if(target && task?.capability && current?.id===task.id && parallel>1 && !handoffBusy(b, conv,pid,target,owner.id)){
    batch={[target]:current};
    others=b.fillTeamBatch(owner,r,batch,planned,done,diffs,evidence,0);
    if(!others.length)batch=null;
  }
  const effort=proposed.filter(x=>x.capability==='implementation').reduce((n,x)=>n+x.effort,0);
  b.checkpoint(owner.id,{batch,split:r.split||!!(batch && Object.values(batch).some(a=>a.capability==='implementation')),pending:planned,done,evidenceMap:evidence,diffs,current,requester,
    evidence:replyId,diff:changes,
    planned:r.planned||!!proposed.length,effort:effort||r.effort,reviewer:task?.capability==='review'?target:r.reviewer,
    next:target});
  const busy=handoffBusy(b, conv,pid,target!,owner.id);
  if(busy){
    b.waiting.push({team:owner.id,conv,from:agent,depth:r.calls.length,replyId,target:target!});b.saveWaiting();
    agentNotice(b,conv,target!,'Team handoff waiting for '+b.labelOf(target!)+'.');
  }else{
    b.startHandoff(conv,agent,r.calls.length,replyId,target!);
    for(const a of others)b.startHandoff(conv,agent,r.calls.length,replyId,a as Live);
  }
}

/**
 * Dispatcher phase 4 (design §6.5, §15.1): moves ready assignments from `planned` into `batch` while the Team has a
 * free slot and turns to spare (one is kept for the lead's final turn). Stops at a consultation's resume point: the
 * asker continues once every answer is back. A review gets the exact change of the work it depends on, and a named reviewer is honored (the
 * default choice leans away from the author). Returns the agents to start.
 */
export function fillTeamBatch(b: Broker, owner:MessageRow,r:any,batch:Record<string,any>,planned:any[],done:string[],diffs:Record<string,string>,evidence:Record<string,string>,running:number):string[]{
  const conv=owner.conversation_id,pid=r.project,started:string[]=[];
  if(r.status!=='active' || b.startPaused(owner.id) || b.teamStop(r))return started;
  const parallel=Math.min(r.budget.parallel,b.chatOptions(conv).parallel),turns=b.collaborationBudget(conv).turns;
  const state=b.routing(pid), already=running?Object.keys(batch).length:0;
  for(const sibling of [...planned]){
    // Turns this route will have used once this sibling starts: those recorded, the members not yet started, this one.
    const size=Object.keys(batch).length, next=r.calls.length+(size-already)+1;
    if(size>=parallel || next+1>r.budget.calls || next>turns)break;
    if(!sibling?.capability)break;
    if(!(sibling.dependencies??[]).every((id:string)=>done.includes(id)))continue;
    const review=sibling.capability==='review';
    const authors=review?(sibling.dependencies??[]).map((id:string)=>b.store.message(evidence[id]??'')?.sender).filter(Boolean):[];
    const candidate=helper(state,sibling,review?(authors[0]??r.lastEditor??r.agent):r.agent,r.driver,Object.keys(r.scope) as Live[],sibling.hint);
    if(!candidate || batch[candidate] || handoffBusy(b, conv,pid,candidate,owner.id))continue;
    let work=sibling;
    if(sibling.capability==='implementation'){
      if(!r.edit)continue;
      if(sibling.branch)b.resolveCheckout(b.project(pid).root,sibling.branch);
    }else if(review && r.edit){
      const dep=[...(sibling.dependencies??[])].reverse().find((id:string)=>diffs[id]);
      work=dep && b.reviewPackets.has(owner.id+':'+diffs[dep]) ? {...sibling,diff:diffs[dep],tests:evidence[dep]} : {...sibling,limited:true};
    }
    batch[candidate]=work;
    planned.splice(planned.indexOf(sibling),1);
    started.push(candidate);
  }
  return started;
}

/** Team budget with active minutes (design §6.3): the union of the route's turns' running time. */
export function teamStop(b: Broker, r:any){
  const now=Date.now();
  const spans=(r.calls??[]).map((c:any)=>b.store.run_(c.id)).filter((x:any)=>x?.started_at)
    .map((x:any)=>[Date.parse(x.started_at),x.ended_at?Date.parse(x.ended_at):now] as [number,number]);
  return budgetStop(r,now,activeMs(spans));
}
