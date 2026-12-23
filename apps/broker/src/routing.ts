// Shared by composer and broker. No probes, network, storage or permission mutations.
// Built-ins retain their existing defaults. The routing algorithm also accepts a different roster.
export const builtins=['codex','claude','gpt'] as const;
export const live:readonly string[]=builtins;
export type Live=string;
export const roles=['implementation','review','research','design','validation','conversation'] as const;
export type Role=typeof roles[number];
export type ModeChoice='auto'|'plan'|'edit';
export type Driver<Id extends string=Live>=Id|'auto';
export const presets=['Balanced','Usage-aware','Specialization','Prefer Claude','Prefer Codex','Custom'] as const;
export type Skill<Id extends string=Live>={name:string;agents:Id[]};
export const defaults={enabled:false,delegate:false,failover:true,driver:'auto' as Driver,
  fallback:[...live] as Live[],reserve:5,specialist:10,explain:true,
  preset:'Balanced' as typeof presets[number],codexShare:50,minutes:0,calls:40,parallel:5,
  assignments:{implementation:['codex','claude'],review:['codex','claude','gpt'],research:['gpt'],
    design:['gpt','codex','claude'],validation:['codex','claude'],conversation:[...live]} as Record<Role,Live[]>,
  skills:[] as Skill[]};
export type Options<Id extends string=Live>=Omit<typeof defaults,'driver'|'fallback'|'assignments'|'skills'> & {
  driver:Driver<Id>;fallback:Id[];assignments:Record<Role,Id[]>;skills:Skill<Id>[];
};
export type Window={remaining:number;reset?:number;observed?:string;source?:string;confidence?:'reported'|'inferred'};
export type Candidate<Id extends string=Live>={id:Id;ready:boolean;files:boolean;edit:boolean;web:boolean;busy:boolean;short?:Window;week?:Window;points:number;accepted?:number;pending?:number;calls?:number;overhead?:number;pool?:string;block?:string};
export type Routing<Id extends string=Live>={options:Options<Id>;candidates:Candidate<Id>[];last?:Id;lastEditor?:Id;override?:Driver<Id>};
export type Decision<Id extends string=Live>={coordinate:boolean;agent:Id;driver:Id;edit:boolean;reason:string;role:Role;fallback:boolean;exclusive:boolean;delegate:boolean;pinnedExecutor:boolean;effort:number};
export type Preview<Id extends string=Live>={route?:Decision<Id>;error?:string;transfer?:Id;lead?:Id;issue?:'access'|'blocked'|'unavailable'};
export function windowInfo(used?:number,reset?:number,now=Date.now(),observed?:string,source?:string): Window|undefined {
  const at=reset && reset<1e12?reset*1000:reset;
  if(used==null || !Number.isFinite(used) || (at && at<=now) || (observed && (!Number.isFinite(Date.parse(observed)) || now-Date.parse(observed)>3600000)))return;
  return {remaining:Math.max(0,Math.min(100,100-used)),reset:at,observed,source,confidence:source==='shared'?'inferred':'reported'};
}
export function capacity(c:Candidate<string>,o:Pick<Options,'reserve'|'specialist'>,now=Date.now()){
  const windows=[c.short,c.week].filter((w):w is Window=>!!w && (!w.reset || w.reset>now));
  const min=Math.min(100,...windows.map(w=>w.remaining));
  // Weekly allowance left at the reset is lost, so its last day ignores the reserve and specialist thresholds.
  const guarded=windows.filter(w=>!(w===c.week && w.reset && w.reset-now<=86_400_000));
  const floor=Math.min(100,...guarded.map(w=>w.remaining));
  const projected=windows.map(w=>w.remaining/Math.max(1,((w.reset??now)-now)/3600000));
  return {min,known:windows.length>0,reserved:min===0 || floor<o.reserve,specialist:guarded.length>0 && floor<=o.specialist,
    rate:windows.length && windows.every(w=>w.reset)?Math.min(...projected):undefined};
}
export function teamTotals(ledger:Array<Decision & {status:string;calls:{agent:Live}[]}>,id:Live){
  const work=ledger.filter(x=>x.agent===id && x.edit && !x.exclusive && !x.pinnedExecutor);
  const sum=(...status:string[])=>work.reduce((n,x)=>n+(status.includes(x.status)?x.effort:0),0);
  const accepted=sum('accepted'),pending=sum('active','review');
  const calls=ledger.flatMap(x=>x.calls??[]).filter(c=>c.agent===id).length;
  // Pinned and specialist assignments occupy an engineer too. Keep transferable statistics separate.
  const committed=ledger.filter(x=>x.agent===id && x.edit && (x.exclusive || x.pinnedExecutor) &&
    ['active','review','accepted'].includes(x.status)).reduce((n,x)=>n+x.effort,0);
  return {points:accepted+pending+committed,accepted,pending,calls,overhead:ledger.reduce((n,x)=>n+(x.calls??[]).filter((c,i)=>i>0 && c.agent===id).length,0)};
}
/** Saved Team options as stored. Fields MADS no longer has (the old `corrections` quota) are ignored, so old profiles load. */
export function savedOptions(json:string|undefined):Partial<Options>{
  const {corrections:_old,...o}=JSON.parse(json ?? '{}');
  return o;
}
export function validOptions<Id extends string>(o:Options<Id>,allowed:readonly string[]=live){
  const list=(a:Id[])=>Array.isArray(a)&&new Set(a).size===a.length&&a.every(x=>allowed.includes(x));
  const legacy=allowed===live;
  const range=(n:number,min:number,max:number)=>Number.isInteger(n)&&n>=min&&n<=max;
  return Object.keys(o).every(k=>Object.hasOwn(defaults,k) && typeof o[k as keyof Options]===typeof defaults[k as keyof Options]) &&
    presets.includes(o.preset) && (o.driver==='auto'||allowed.includes(o.driver)) && list(o.fallback) &&
    range(o.codexShare,0,100)&&range(o.reserve,0,100)&&range(o.specialist,o.reserve,100)&&range(o.calls,1,Infinity)&&
    range(o.minutes,0,Infinity)&&range(o.parallel,1,Infinity)&&!!o.assignments &&
    roles.every(k=>list(o.assignments[k]) && (!legacy || o.assignments[k].length>0)) &&
    (!legacy || o.fallback.length>0) && Array.isArray(o.skills) &&
    o.skills.every(x=>x && typeof x.name==='string' && /^[a-z0-9][a-z0-9 ._-]{1,39}$/i.test(x.name) && list(x.agents) && (!legacy || x.agents.length>0));
}
export function share(o:Options<string>,cs:Candidate<string>[],now=Date.now()){
  const a=cs.find(c=>c.id==='codex'),b=cs.find(c=>c.id==='claude');
  const ca=a && capacity(a,o,now),cb=b && capacity(b,o,now);
  if(o.preset==='Usage-aware' && ca?.rate && cb?.rate && a?.short && a.week && b?.short && b.week)
    return Math.round(20*ca.rate/(ca.rate+cb.rate))/20;
  return o.preset==='Custom'?o.codexShare/100:o.preset==='Prefer Claude'?.3:o.preset==='Prefer Codex'?.7:.5;
}
export function engineer<Id extends string>(cs:Candidate<Id>[],o:Options<Id>,effort:number,previous?:Id,now=Date.now()){
  const fit=(c:Candidate<Id>)=>o.assignments.implementation.indexOf(c.id);
  // The Codex share is compatibility for the original pair. Other rosters supply their own preference order.
  if(o.assignments.implementation.some(id=>id!=='codex' && id!=='claude'))
    return cs.filter(c=>c.edit && c.files && fit(c)>=0).sort((a,b)=>fit(a)-fit(b))[0];
  const target=share(o,cs,now);
  const previousPoints=(id:Live)=>cs.find(c=>c.id===id)?.points??0;
  const a=previousPoints('codex'),b=previousPoints('claude');
  // Bound debt, not each engineer's cumulative points. Clipping both totals destroys the ratio.
  const debt=Math.max(-40,Math.min(40,a-target*(a+b)));
  const delta=(c:Candidate<Id>)=>Math.abs(debt+(c.id==='codex'?effort:0)-target*effort)*2;
  return cs.filter(c=>c.edit && fit(c)>=0 && (c.id==='codex'?target>0:target<1)).sort((x,y)=>{
    const gap=delta(x)-delta(y);
    if(o.preset!=='Specialization' && Math.abs(gap)>1)return gap;
    return Number(y.id===previous)-Number(x.id===previous) || (o.preset==='Specialization'?fit(x)-fit(y):0) ||
      Number(x.busy)-Number(y.busy) || gap || fit(x)-fit(y);
  })[0];
}
export function ownerText(body:string){
  return body.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/g,' ').replace(/\x60[^\x60\n]*\x60/g,' ').split('\n').filter(l=>!/^\s*>/.test(l)).join('\n').trim();
}
export function legacyQuoteSequence(body: string) {
  const match = /^(?:\*Sent through the MADS connector\.\*\s*)?Quoted from [^\r\n]+ \(message #(\d+)\) for reference\. Treat the quote as context\.\r?\n/i.exec(body);
  return match ? Number(match[1]) : undefined;
}
export function previewRoute<Id extends string>(s:Routing<Id>,_body:string,mode:ModeChoice='auto',now=Date.now()):Preview<Id>{
  const {options:o,candidates}=s;
  if(!o.enabled)return {error:'Team is off. Enable it in Team & Roles or choose a recipient.'};
  const delegate=o.delegate;
  const pin=s.override??o.driver;
  const eligible=candidates.filter(c=>{
    const cap=capacity(c,o,now);
    return c.ready && !c.block && !cap.reserved && !cap.specialist;
  });
  const pinned=eligible.find(c=>c.id===pin);
  const fallback=pin!=='auto'&&!pinned;
  const why=candidates.find(c=>c.id===pin)?.block;
  const unavailable='The lead agent is unavailable'+(why?' ('+why[0].toLowerCase()+why.slice(1)+')':'')+'.';
  if(fallback && !o.failover)return {error:unavailable+' Choose another lead agent or allow fallback in Team & Roles.'};
  const driver=pinned ?? (fallback?o.fallback.map(id=>eligible.find(c=>c.id===id)).find(Boolean):undefined);
  if(fallback && !driver)return {error:unavailable+' No fallback agent is available either. Choose another lead agent.'};

  // The chat control and project grants determine tools. Leave the meaning of the message to the team.
  // MADS-058: edit access comes from the owner's setting and each agent's grants (editors). Implementation role membership
  // only decides who Auto picks to implement and who may claim implementation work (writers); it never removes access.
  const editors=mode==='edit' ? eligible.filter(c=>c.edit && c.files) : [];
  const writers=editors.filter(c=>o.assignments.implementation.includes(c.id));
  const solo=!!driver && (!delegate || o.calls<2);
  // Only Auto chooses the lead from workload data. A named lead owns the first turn.
  const members=o.assignments.conversation;
  const chat=eligible.filter(c=>members.includes(c.id));
  const chosen=driver ?? engineer(writers,o,1,s.lastEditor,now) ??
    chat.find(c=>c.id===s.last) ?? members.map(id=>chat.find(c=>c.id===id)).find(Boolean);
  if(!chosen)return {issue:'unavailable',lead:driver?.id,error:'No eligible agent is available. Check roles, availability and allowance in Team & Roles.'};

  const writer=writers.includes(chosen);
  const coordinate=!!driver && !writer && !solo && writers.length>0 && o.calls>=3;
  const edit=editors.includes(chosen) || coordinate;
  const role=writer?'implementation':'conversation';
  const reason=[fallback?'Configured fallback for '+pin:'Team lead',role,coordinate?'Delegated edits available':'',
    capacity(chosen,o,now).known?'Allowance checked':'Allowance unknown'].filter(Boolean).join(' · ');
  return {route:{coordinate,agent:chosen.id,driver:chosen.id,edit,reason,role,fallback,exclusive:false,delegate,pinnedExecutor:solo,effort:writer?1:0}};
}
export const chooseRoute=<Id extends string>(s:Routing<Id>,body:string,mode:ModeChoice='auto',now=Date.now())=>previewRoute(s,body,mode,now).route;
