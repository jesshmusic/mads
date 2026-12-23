import { defaults, presets, roles, validOptions, live, type Driver, type Live, type Options } from './routing.ts';

export type Change = {scope:'project'|'global'|'chat'; patch:Partial<Options>; expected:Partial<Options>};
export const labels:Record<keyof Options,string>={
  enabled:'Team', delegate:'Delegation', failover:'Automatic fallback', driver:'Lead agent',
  fallback:'Fallback order', reserve:'Reserve (%)', specialist:'Specialist threshold (%)',
  explain:'Explain choices', preset:'Workload', codexShare:'Codex share (%)', minutes:'Minutes',
  calls:'Agent calls', parallel:'Parallel agents', assignments:'Responsibilities', skills:'Skills',
};

// Only a complete slash command can save Team settings directly.
export function teamCommand(command:string):{scope:Change['scope'];patch:Partial<Options>}|undefined{
  const match=/^\/team +(project|global) +(lead|workload|delegation|enabled|fallback) +([a-z0-9 %-]+)$/.exec(command);
  if(!match)return;
  const scope=match[1] as Change['scope'],key=match[2],value=match[3];
  if(key==='lead'){
    if(['claude','codex','gpt','auto'].includes(value))return {scope,patch:{driver:value as Options['driver']}};
    return;
  }
  if(key==='workload'){
    const preset=presets.find(p=>p.toLowerCase()===value);
    if(preset && preset!=='Custom')return {scope,patch:{preset}};
    if(/^\d{1,3}%$/.test(value) && parseInt(value)<=100)return {scope,patch:{preset:'Custom',codexShare:parseInt(value)}};
    return;
  }
  if(value==='on'||value==='off')return {scope,patch:{[key==='delegation'?'delegate':key==='fallback'?'failover':'enabled']:value==='on'}};
}

export function checkedChange(scope:Change['scope'],base:Options,patch:Partial<Options>):Change|undefined{
  if(!base || !patch || typeof patch!=='object'||Array.isArray(patch))return;
  const keys=Object.keys(patch) as (keyof Options)[];
  if(!keys.length || keys.some(k=>!Object.hasOwn(defaults,k)) || !validOptions({...base,...patch}))return;
  if(patch.assignments && Object.keys(patch.assignments).some(k=>!roles.some(r=>r===k)))return;
  if(patch.skills?.some(s=>Object.keys(s).some(k=>k!=='name' && k!=='agents')))return;
  return {scope,patch,expected:Object.fromEntries(keys.map(k=>[k,base[k]]))};
}

// A reply can offer a change for approval, never save it. Scope defaults to this project; "scope":"global" targets the
// global defaults, "scope":"chat" sets only this conversation's lead.
export const proposalInstructions='\nIf asked to change Team settings, propose a final fenced team-settings JSON block with only the changed fields, e.g. {"driver":"codex"}. It applies to this project by default; add "scope":"global" for the global defaults, or "scope":"chat" to set only this conversation\'s lead (e.g. {"scope":"chat","driver":"codex"}). The owner must click Apply.';
const block=/^```team-settings[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$(?![\s\S])/m;

// A conversation only overrides its lead: accept a single driver field and carry the current override for concurrency.
function chatLeadChange(patch:Record<string,unknown>,current:Driver|undefined):Change|undefined{
  const keys=Object.keys(patch);
  if(keys.length!==1 || keys[0]!=='driver')return;
  const d=patch.driver;
  if(d!=='auto' && !live.includes(d as Live))return;
  return {scope:'chat',patch:{driver:d as Driver},expected:current?{driver:current}:{}};
}

export function proposal(text:string,base:Options,global?:Options,chatLead?:Driver){
  if(!text.includes('```team-settings') || text.length>64000)return;
  const match=text.match(block);
  if(!match || text.indexOf('```team-settings')!==match.index)return;
  let raw:any;
  try{raw=JSON.parse(match[1]);}catch{return;}
  if(!raw || typeof raw!=='object' || Array.isArray(raw))return;
  const {scope,...patch}=raw;
  if(scope===undefined || scope==='project')return checkedChange('project',base,patch);
  if(scope==='global')return global?checkedChange('global',global,patch):undefined;
  if(scope==='chat')return chatLeadChange(patch,chatLead);
}
export function proposalBody(text:string){return text.replace(block,'').trimEnd();}
