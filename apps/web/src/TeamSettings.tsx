import {useEffect,useRef,useState,useId} from 'react';
import {capacity,live,presets,roles,type Live,type Options,type Candidate} from '../../broker/src/routing.ts';
const defaultLabels:Record<string,string>={gpt:'GPT',codex:'Codex',claude:'Claude Code'};
import {SettingsSection,SettingsField,Button,NumberInput,ScopeSelector,Notice} from './Controls.tsx';
import {remainingText} from './readiness.ts';
import {Pick,plainOptions} from './ui/Pick.tsx';
import {Checkbox} from 'antd';
import {Dialog} from './ui/Dialog.tsx';
export function AgentPriorityEditor({name,ids,value,save,label=defaultLabels}:{name:string;label?:Record<string,string>;ids:Live[];value:Live[];save:(a:Live[])=>void}){
  const extra=ids.filter(id=>!value.includes(id));
  const move=(n:number,d:number)=>{
    const result=[...value];
    [result[n],result[n+d]]=[result[n+d],result[n]];
    save(result);
  };
  return <fieldset className="priority-order" aria-label={name}>
    <legend>{name}</legend>
    <label>Preferred agent <Pick label="Preferred agent" disabled={ids.length===1} value={value[0]} onPick={id=>{
      save([id as Live,...value.filter(x=>x!==id)]);
    }} options={ids.map(id=>({value:id,label:label[id] ?? id}))}/></label>
    {value.length>1 && <ol>{value.map((id,i)=><li key={id}>
      <span>{(label[id] ?? id)}</span>
      <Button aria-label={'Move '+(label[id] ?? id)+' up'} disabled={!i} onClick={()=>move(i,-1)}>↑</Button>
      <Button aria-label={'Move '+(label[id] ?? id)+' down'} disabled={i===value.length-1} onClick={()=>move(i,1)}>↓</Button>
      <Button aria-label={'Remove '+(label[id] ?? id)} onClick={()=>save(value.filter(x=>x!==id))}>Remove</Button>
    </li>)}</ol>}
    {extra.length>0 && <Pick label={'Add agent for '+name} value={null} placeholder="Add agent…" onPick={id=>save([...value,id as Live])}
      options={extra.map(id=>({value:id,label:label[id] ?? id}))}/>}
  </fieldset>;
}
type TeamEdit={project?:string;patch?:Partial<Options>;expected?:Partial<Options>;reset?:boolean};
const editKey=(data:TeamEdit)=>data.reset?'reset':Object.keys(data.patch??{})[0];

export function TeamSettings({project,projects=project?[project]:[],onProject,global,save,children,startGlobal=false,label:labelProp=defaultLabels,shown}:{
  project:any;projects?:any[];onProject?:(id:string)=>void;global:Options;children?:(global:boolean)=>React.ReactNode;
  startGlobal?:boolean;label?:Record<string,string>;shown?:(project:any)=>string[];save:(data:TeamEdit)=>Promise<Options|void>;
}){
  // Names the owner knows (Claude Code, Codex, GPT); a provider without a name falls back to these, never to its raw id.
  const label:Record<string,string>={...defaultLabels,...Object.fromEntries(Object.entries(labelProp).filter(([,v])=>v))};
  const [all,setAll]=useState(!project||startGlobal);
  const panel=useId();
  const [advanced,setAdvanced]=useState(false);
  const allRoster: string[]=project?.routing?.candidates?.filter((candidate:Candidate)=>candidate.block!=='Disconnected').map((candidate:Candidate)=>candidate.id) ?? [...live];
  // Agents that are not set up (not connected, not on this team) are not offered in any picker here.
  const visible=shown?.(all?null:project);
  const roster: string[]=allRoster.filter(id=>!visible||visible.includes(id));
  const scope=all?'global':project.id;
  const [skills,setSkills]=useState<Record<string,string>>({});
  const skill=skills[scope]??'';
  const setSkill=(value:string)=>setSkills(values=>({...values,[scope]:value}));
  const [pending,setPending]=useState(0);
  const busy=pending>0;
  const [saved,setSaved]=useState(false);
  const [failed,setFailed]=useState<{data:TeamEdit;error:string;acknowledge?:()=>void;skillText?:string}|null>(null);
  const [acknowledged,setAcknowledged]=useState<Record<string,{baseline:string;options:Options}|undefined>>({});
  const outstanding=useRef(Promise.resolve());
  const remote:Options=all?global:project.routing.options;
  const baseline=JSON.stringify(remote);
  const acknowledgement=acknowledged[scope];
  const o=acknowledgement?.baseline===baseline?acknowledgement.options:remote;
  const leadOptions=o.driver==='auto' || roster.includes(o.driver) ? roster : [o.driver,...roster];   // no Auto choice: an unset lead shows the first agent until one is picked
  useEffect(()=>{
    if(acknowledgement && acknowledgement.baseline!==baseline)
      setAcknowledged(previous=>({...previous,[scope]:undefined}));
  },[scope,acknowledgement,baseline]);
  const request=(patch:Partial<Options>,expected=Object.fromEntries(
    (Object.keys(patch) as (keyof Options)[]).map(field=>[field,o[field]])
  )):TeamEdit=>({project:all?undefined:project.id,patch,expected});
  const commit=(data:TeamEdit)=>{
    setPending(n=>n+1);setSaved(false);
    const write=outstanding.current.then(async()=>{
      const options=await save(data);
      if(options)setAcknowledged(previous=>({...previous,[scope]:{baseline,options}}));
      setFailed(previous=>previous && previous.data.project===data.project &&
        (data.reset || previous.data.reset || editKey(previous.data)===editKey(data))?null:previous);
      setSaved(true);
    });
    outstanding.current=write.catch(()=>{});
    return write.finally(()=>setPending(n=>n-1));
  };
  const submit=async(data:TeamEdit,acknowledge?:()=>void,skillText?:string)=>{
    try{await commit(data);acknowledge?.();}
    catch(e:any){setFailed({data,error:e.message,acknowledge,skillText});}
  };
  const edit=(patch:Partial<Options>,acknowledge?:()=>void,skillText?:string)=>void submit(request(patch),acknowledge,skillText);
  const currentFailure=failed?.data.project===(all?undefined:project.id)?failed:null;
  const canRetry=currentFailure && !currentFailure.data.reset && (currentFailure.skillText===undefined || currentFailure.skillText===skill) &&
    Object.entries(currentFailure.data.expected??{}).every(([key,value])=>JSON.stringify(value)===JSON.stringify(o[key as keyof Options]));
  const source=(key:string)=>all?'Default':Object.hasOwn(project.teamPatch,key)?'Project':'Inherited';
  const alert=currentFailure && <Notice>{currentFailure.error} {canRetry
      ? <Button disabled={busy} onClick={()=>void submit(currentFailure.data,currentFailure.acknowledge,currentFailure.skillText)}>Retry</Button>
      : <span>Review the current setting before saving again.</span>}
      <Button disabled={busy} onClick={()=>setFailed(null)}>Dismiss</Button></Notice>;
  const activeIndex=all?0:projects.findIndex((p:any)=>p.id===project.id)+1;
  return <SettingsSection className="team-policy" title="Team & Roles">
    <ScopeSelector projects={projects} active={all?undefined:project.id} panel={panel} disabled={busy}
      onChange={id=>{
        setAll(id===undefined);
        if(id!==undefined)onProject?.(id);
        setSaved(false);
      }}/>
    <div role="tabpanel" id={panel} aria-labelledby={panel+'-tab-'+activeIndex}>
    {!advanced && alert}
    {(busy || saved) && !advanced && <p className="meta" role="status">{busy?'Saving Team & Roles…':'Team & Roles saved'}</p>}
    <p className="meta">{all?'Defaults apply to projects unless you override them.':'Changes here apply only to '+project.name+'.'} @mentions take priority.</p>
    <fieldset className="team-fields team-main" disabled={busy}>
      <label>Lead agent
        <Pick label="Lead agent" disabled={busy} value={o.driver==='auto'?leadOptions[0]:o.driver} onPick={v=>edit({driver:v as Options['driver']})}
          options={[...leadOptions.map(id=>({value:id,label:(label[id] ?? id)+(roster.includes(id)?'':' (unavailable)')}))]}/>
        {!all && <small>{source('driver')}</small>}
      </label>
      <label>Engineering workload
        <Pick label="Engineering workload" disabled={busy} value={o.preset} onPick={v=>edit({preset:v as Options['preset']})} options={plainOptions(presets)}/>
        {!all && <small>{source('preset')}</small>}
      </label>
      <label>Session routing
        <Pick label="Session routing" disabled={busy} value={o.enabled?'team':'direct'} onPick={v=>edit({enabled:v==='team'})}
          options={[{value:'team',label:'Team by default'},{value:'direct',label:'Direct only'}]}/>
        {!all && <small>{source('enabled')}</small>}
      </label>
      {o.preset==='Custom' && <label className="team-share">
        Codex {o.codexShare}% · Claude {100-o.codexShare}%
        <input type="range" value={o.codexShare} onChange={e=>edit({codexShare:+e.target.value})}/>
        {!all && <small>{source('codexShare')}</small>}
      </label>}
    </fieldset>
    {children?.(all)}
    <div className="team-footer">
      <Button onClick={()=>setAdvanced(true)}>Advanced settings</Button>
      {!all && !!Object.keys(project.teamPatch).length && <Button disabled={busy} onClick={()=>void submit({project:project.id,reset:true})}>Use global defaults</Button>}
    </div>
    {advanced && <Dialog title={'Advanced settings · '+(all?'Global':project.name)} className="advanced-team team-policy" width={760} closeLabel="Close advanced settings" onClose={()=>setAdvanced(false)}>
      {advanced&&alert}
      {advanced && (busy || saved) && <div role="status" className="meta">{busy?'Saving…':'Saved'}</div>}
    <fieldset className="team-fields" disabled={busy}>
    <details><summary>Responsibilities and skills</summary>
    <h3>Responsibilities · {source('assignments')}</h3>
    <p>First choice followed by alternatives. Engineer selection also accounts for capacity and workload.</p>
    {roles.map(role=><AgentPriorityEditor label={label} key={role} name={role} ids={role==='implementation' ? roster.filter(id=>project?.routing?.candidates.find((candidate:Candidate)=>candidate.id===id)?.edit ?? id!=='gpt') : roster} value={o.assignments[role]} save={ids=>edit({assignments:{...o.assignments,[role]:ids}})}/>)}
    <h3>Team skills · {source('skills')}</h3>
    <p>Agents can use these skills to decide who to ask for help.</p>
    {o.skills.map((x,i)=><div className="row" key={i}><AgentPriorityEditor label={label} name={x.name} ids={roster} value={x.agents} save={agents=>edit({skills:o.skills.map((s,j)=>i===j?{...s,agents}:s)})}/>
      <Button onClick={()=>edit({skills:o.skills.filter((_,j)=>i!==j)})}>Remove</Button></div>)}
    <div className="row"><input aria-label="Skill phrase" value={skill} maxLength={40} placeholder="e.g. Houdini network" onChange={e=>setSkill(e.target.value)}/>
      <Button disabled={skill.trim().length<2} onClick={()=>edit({skills:[...o.skills,{name:skill.trim(),agents:roster}]},()=>setSkills(values=>values[scope]===skill?{...values,[scope]:''}:values),skill)}>Add skill</Button></div>
    </details>
    </fieldset>
    <details><summary>Advanced agent selection</summary>
    <fieldset className="team-fields" disabled={busy}>
    <SettingsField source={source('delegate')} label="Allow delegation">
      <Checkbox checked={o.delegate} onChange={e=>edit({delegate:e.target.checked})}/>
    </SettingsField>
    {(['failover','explain'] as const).map((k,i)=><label className="permission" key={k}>
      {['Allow fallback before provider work','Show routing reasons'][i]}
      <small>{source(k)}</small><Checkbox checked={o[k]} onChange={e=>edit({[k]:e.target.checked})}/></label>)}
    <AgentPriorityEditor label={label} name={"Fallback order · "+source("fallback")} ids={roster} value={o.fallback} save={fallback=>edit({fallback})}/>
    </fieldset>
    <p>A zero share excludes automatic implementation. You can still select that engineer directly. Usage-aware falls back to equal shares with incomplete reset data.</p>
    {(['reserve','specialist','calls','minutes','parallel'] as const).map((k,i)=>{
      const name=['Owner reserve %','Specialist threshold %','Total calls','Minutes (0 = no limit)','Agents working at once'][i];
      return <div className="permission" key={k}><span>{name} · {source(k)}</span>
        <NumberInput label={name} scope={scope} min={[0,o.reserve,1,0,1][i]} max={[o.specialist,100,undefined,undefined,undefined][i]} value={o[k]} save={(n,expected)=>commit(request({[k]:n},{[k]:expected}))}/></div>;
    })}
    </details>
    {!all && <details><summary>Last seven days · {project.name}</summary>
      {project.routing.candidates.map((c:Candidate)=><p key={c.id}><strong>{(label[c.id] ?? c.id)}</strong> · {c.block || (capacity(c,o).specialist?'Conserving allowance':(c.edit?'Can edit':'Read-only'))}<br/>
        {c.accepted} accepted points · {c.pending} provisional · {c.calls} calls including {c.overhead} follow-ups<br/>
        Short {remainingText(c.short)} · Weekly {remainingText(c.week)}</p>)}
      <p>Account meters include other work. GPT shares the Codex estimate. They do not measure consumption by this session.</p></details>}
    </Dialog>}
    </div>
  </SettingsSection>;
}
