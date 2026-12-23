import {live,roles,ownerText,type Role,type Live,type Options,type Routing,capacity} from './routing.ts';
import {validPath,sha} from './pathUtil.ts';
import {parseAgentModelSettings, type AgentModelSettings} from './contracts.ts';
import {privatePath} from './changeDiscovery.ts';
import fs from 'node:fs';
import path from 'node:path';

export interface Assignment {
  agent?:Live;branch?:string;taskId?:string;id:string;deliverable:string;capability:Role;scope:string[];acceptance:string;effort:number;dependencies:string[];
  /** Set only when the assignment truly needs web access. Research otherwise runs with whatever the agent has. */
  web?:boolean;
  modelRecommendations?: AgentModelSettings;
}
// Read an explicit protocol block only in the final agent answer. Ignore
// quotations and examples nested inside other fences. Prose is not parsed.
export function replyBlock(text:string,language:'team'|'conversation'){
  let fence='',active=false,body:string[]=[],value:string|undefined;
  for(const line of text.split(/\r?\n/)){
    if(!fence){
      const open=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if(open){fence=open[1];active=open[2].trim()===language;}
    }else if(line.trim().startsWith(fence) && [...line.trim()].every(c=>c===fence[0])){
      if(active){
        if(value!==undefined)throw Error('Multiple '+language+' blocks');
        value=body.join('\n');
      }
      fence='';active=false;body=[];
    }else if(active)body.push(line);
  }
  if(active)throw Error('Unclosed '+language+' block');
  return value;
}
export class AssignmentDependencyError extends Error {}
/** `canImplement` is the adapters' own answer to whether an agent has editing tools; omitted, every allowed agent may be assigned. */
export function proposals(text:string,goal:string,edit:boolean,allowed:readonly string[]=live,canImplement:(agent:string)=>boolean=()=>true):Assignment[] {
  const block=replyBlock(text,'team');
  if(block===undefined)return [];
  // Bound the complete packet. Individual acceptance criteria and deliverables are lossless.
  if(Buffer.byteLength(block)>(256<<10))throw Error('Assignment packet exceeds 256 KiB');
  const tasks=JSON.parse(block);
  if(!Array.isArray(tasks)||!tasks.length)throw Error('Invalid assignment count');
  const ids=new Set<string>();
  // A proposal can narrow a deliverable inside the granted project. It grants no new access.
  for(const t of tasks){
    if(!t || typeof t.id!=='string'||!/^[a-z][a-z0-9_-]{0,31}$/i.test(t.id)||ids.has(t.id) ||
      Object.keys(t).some(k=>!['agent','branch','taskId','id','deliverable','capability','scope','acceptance','effort','dependencies','web','modelRecommendations'].includes(k)) ||
      (t.taskId!==undefined && (typeof t.taskId!=='string'||!/^[-A-Za-z0-9]{1,32}$/.test(t.taskId))) ||
      (t.agent!==undefined && (!allowed.includes(t.agent) || (t.capability==='implementation' && !canImplement(t.agent)))) ||
      (t.branch!==undefined && (t.capability!=='implementation' || !t.agent || typeof t.branch!=='string' || !t.branch.trim() || t.branch.length>255)) ||
      !roles.includes(t.capability)||t.capability==='conversation'||
      (t.effort!==undefined && !(Number.isFinite(t.effort)&&t.effort>0)) || typeof t.deliverable!=='string' || !t.deliverable.trim() ||
      (t.acceptance!==undefined && typeof t.acceptance!=='string') || (t.web!==undefined && typeof t.web!=='boolean') ||
      (t.dependencies!==undefined && !Array.isArray(t.dependencies))||!Array.isArray(t.scope)||
      (t.capability==='implementation' && (!t.scope.length || !goal.trim())) ||
      t.scope.some((x:string)=>{try{return typeof x!=='string'||x!==validPath(x)||privatePath(x)}catch{return true}}))
      throw Error('Invalid assignment or scope: '+JSON.stringify(t.id??'')+' needs an id, capability, deliverable and relative scope paths (effort, acceptance and dependencies are optional)');
    if (Object.hasOwn(t, 'modelRecommendations'))
      t.modelRecommendations = parseAgentModelSettings(t.modelRecommendations);
    // Effort and acceptance are optional notes; the board and ledger still need a number, so a missing one counts as 1.
    t.effort??=1;t.acceptance??='';t.dependencies??=[];
    ids.add(t.id);
  }
  const sorted:Assignment[]=[];
  while(sorted.length<tasks.length){
    const next=tasks.find(t=>!sorted.includes(t)&&t.dependencies.every((d:string)=>sorted.some(a=>a.id===d)));
    if(!next){
      const missing=tasks.flatMap(t=>t.dependencies).find(id=>!ids.has(id));
      if(typeof missing==='string' && /^[a-z][a-z0-9_-]{0,31}$/i.test(missing))
        throw new AssignmentDependencyError('Unknown assignment dependency '+missing+'. Dependencies refer to IDs within this Team block.');
      throw new AssignmentDependencyError('Assignment dependencies could not be resolved within this Team block.');
    }
    sorted.push(next);
  }
  return sorted;
}
export function ownerFiles(goal:string){
  return [...new Set(ownerText(goal).split(/\s+/).map(x=>x.replace(/[,.;]$/,'')).filter(x=>
    /^(?:[\w-]+\/)*[\w-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|cpp|h|cs|css|md|txt)$/i.test(x) &&
    !/(?:secret|token|password|credential|private[_-]key)/i.test(x)))].slice(0,16);
}
export function snapshot(root:string,files:string[]){
  const result:Record<string,string|null>={};let bytes=0;
  for(const rel of files){
    const file=path.join(root,validPath(rel));
    try {
      const stat=fs.lstatSync(file);
      if(!stat.isFile()||stat.nlink!==1||fs.realpathSync.native(file)!==file||(bytes+=stat.size)>32000)return;
      const body=fs.readFileSync(file,'utf8');
      if(/[\x00\ufffd]/.test(body))return;
      result[rel]=body;
    } catch(e:any){if(e.code!=='ENOENT')return;result[rel]=null;}
  }
  return result;
}
export function difference(before:ReturnType<typeof snapshot>,after:ReturnType<typeof snapshot>){
  if(!before||!after)return;
  const changes=Object.keys(before).filter(f=>before[f]!==after[f]).map(file=>({file,before:before[file],after:after[file]}));
  return changes.length?{base:sha(JSON.stringify(before)),revision:sha(JSON.stringify(after)),changes}:undefined;
}
export function helper(s:Routing,t:Assignment,author:Live,driver:Live,approved:Live[],hint?:Live){
  if(t.capability==='implementation'){
    const id=t.agent??author;
    const c=s.candidates.find(x=>x.id===id);
    if(!c || !approved.includes(id) || !s.options.assignments.implementation.includes(id) ||
      !c.ready || !c.files || !c.edit || capacity(c,s.options).reserved)return;
    return id;
  }
  hint ??= t.agent;
  const order=s.options.assignments[t.capability];
  const usable=order.filter(id=>!hint || hint===id).filter(id=>{
    const c=s.candidates.find(x=>x.id===id);
    if(!c || !approved.includes(id)||!c.ready||capacity(c,s.options).specialist||capacity(c,s.options).reserved)return false;
    // Review and research work from what is supplied in the conversation. File access is required only for
    // assignments that name project files to work in, and web access only when the assignment says it needs it.
    if(t.scope.length && !c.files && t.capability!=='review' && t.capability!=='research')return false;
    if(t.web && !c.web)return false;
    return true;
  });
  // The owner's Team & Roles order decides; a named agent is always honored, even the author. Who may review whose work
  // is the project's written guidance, not a routing rule.
  return usable[0];
}
/**
 * Dispatcher phase 4 (design §6.3): the time budget counts active minutes, the union of the route's running turns' wall
 * time (two turns at once for 10 minutes count 10), never time spent waiting for the owner. Callers that know the turns
 * pass `active`; without it the route's wall time since it started is used (the earlier, stricter rule).
 */
export function budgetStop(r:{started:number;calls:any[];budget:Options},now=Date.now(),active?:number){
  return r.calls.length>=r.budget.calls || (r.budget.minutes>0 && (active ?? now-r.started)>=r.budget.minutes*60000);   // minutes 0 = no time limit
}
/** Union of [start, end) intervals in milliseconds. */
export function activeMs(spans:[number,number][]){
  let total=0,end=-Infinity;
  for(const [s,e] of [...spans].filter(([s,e])=>e>s).sort((x,y)=>x[0]-y[0])){
    if(e<=end)continue;
    total+=e-Math.max(s,end);end=e;
  }
  return total;
}
export const teamInstructions=[
  'Team delivery is through its lead. An @mention of a teammate anywhere in a reply (outside quotes and code) requests their participation and returns the answer to the caller. A plain name is a reference that needs no response. A question block requests an owner decision.',
  'One top-level fenced team block carries a JSON array of assignments. Each item has id, deliverable, capability (implementation, research, design, validation, review) and scope (array of project-relative files or folders; empty for review or research of material already supplied). Optional: dependencies (array of earlier ids), web (true only when research needs web access), agent (the ID of the agent you choose), taskId (links the work to a queued board task) and branch (implementation only: an existing separate Git checkout; omit it to use the primary checkout; independent assignments on distinct checkouts can overlap). Project sharing and the available tools determine file access. Results return to the lead.',
  'An assignment may include modelRecommendations keyed by agent ID, with optional model and effort strings for each agent. Owner selections take precedence. How to choose a model or effort is the project\'s written guidance.',
].join('\n');
