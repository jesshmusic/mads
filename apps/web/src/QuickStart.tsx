import { hasFeature } from './features.ts';
import { MadsWordmark } from './logo/MadsLogo.tsx';
import { Button, Input } from 'antd';
import { IconButton } from './ui/IconButton.tsx';
import { Pick, plainOptions } from './ui/Pick.tsx';
import { Checkbox } from 'antd';
import {useEffect,useRef,useState} from 'react';
import {Dialog} from './ui/Dialog.tsx';
import {Connections,agentLabels,ProviderLogin,loginOptions} from './Connections.tsx';
import {AccessPanel} from './AccessPanel.tsx';
import {host,post} from './api.ts';
import { Icon, BackButton, agentMark } from './icons.tsx';
import { ChevronRightIcon, FolderIcon, PlusIcon, SearchIcon, XIcon } from 'lucide-react';

type Id=string;
type Provider={id:Id;ready:boolean;state:string};
type Agent={id:Id;name:string;aliases:string[];modes:Mode[];roles:string[];canLead:boolean;guide?:string};

const roles=['Engineer','Reviewer','Researcher','Planner','Designer'];
// Older brokers expose providers without catalog metadata.
function catalogFor(state:any,preview:boolean){
  const providers:Provider[]=state.providers;
  const agents:Agent[]=state.agentCatalog?.version===1?state.agentCatalog.agents:
    state.agentCatalog?[]:providers.flatMap(({id}):Agent[]=>{
      if(!Object.hasOwn(agentLabels,id))return [];
      return [{id,name:agentLabels[id as keyof typeof agentLabels],aliases:id==='claude'?['Anthropic']:['OpenAI','ChatGPT'],
        roles:id==='gpt'?['Researcher','Reviewer','Planner','Designer']:roles,
        modes:id==='gpt'?['read-only']:['read-only','auto'],canLead:true}];
    });
  const entries=agents.filter(a=>providers.some(p=>p.id===a.id)&&a.roles.length&&a.modes.includes('read-only'));
  for(const option of loginOptions){
    if(!entries.some(a=>a.id===option.id))entries.push({...option,roles,modes:['read-only'],canLead:preview});
  }
  return entries;
}
const leaf=(path:string)=>path.split(/[\\/]/).filter(Boolean).pop()??'';
type Mode='auto'|'ask'|'read-only';
type Selection={role:string;mode:Mode};
type QuickPlan={name:string;root:string;board:boolean;driver:Id|undefined;members:{id:Id;selection?:Selection}[]};
type SetupProgress={project?:string;conversation?:string;configured?:Set<Id>;team?:boolean;board?:boolean};

export async function saveQuickStart(plan:QuickPlan,saved:SetupProgress,send=post){
  const {name,root,board,driver,members}=plan;
  const selected=members.filter(m=>m.selection);
  if(driver && !selected.some(m=>m.id===driver))throw Error('Choose a lead from your team.');
  if(!saved.project)saved.project=(await send('/api/projects',{name,root,folderless:!root})).id;
  const project=saved.project;
  const configured=saved.configured??=new Set();
  for(const {id,selection} of members){
    if(configured.has(id))continue;
    const share=!!selection,files=share && !!root;
    await send('/api/privacy',{op:'permission',project,agent:id,enabled:share,share,files,web:false,role:selection?.role??''});
    configured.add(id);
  }
  if(!board&&!saved.board&&hasFeature('board')){
    await send('/api/projects/'+project+'/board-source',{enabled:false});
    saved.board=true;
  }
  const team=selected.length>1;
  if(driver && !saved.team){
    await send('/api/routing',{project,patch:{enabled:true,driver,delegate:team,...(team?{parallel:2}:{})}});
    saved.team=true;
  }
  if(!saved.conversation)saved.conversation=(await send('/api/conversations',{projectId:project,title:'New conversation'})).id;
  await send('/api/setup/complete',{done:true});
}

export function QuickStart({state,preview=false,auth,authError,refresh,confirmWorkspace,onDone,onCancel,onDetailed,onDemo}:any){
  const providers:Provider[]=state.providers;
  const catalog=catalogFor(state,preview);
  const [connectedPreview,simulate]=useState<Id[]>([]);
  const online=(id:Id)=>providers.some(p=>p.id===id&&p.ready)||preview&&connectedPreview.includes(id);
  const [query,setQuery]=useState('');
  const [connecting,connect]=useState<Id>();
  const [root,setRoot]=useState('');
  const [name,rename]=useState('');
  const [board,toggleBoard]=useState<boolean>();
  const [chosen,setChosen]=useState<Partial<Record<Id,Selection>>>({});
  const [lead,setLead]=useState<Id>();
  const [addOpen,setAddOpen]=useState(false);
  const [error,fail]=useState('');
  const [busy,setBusy]=useState(false);
  const saved=useRef<SetupProgress>({});
  const initial=useRef<QuickPlan|undefined>(undefined);
  const applied=!!saved.current.project;
  const available=catalog.filter(a=>chosen[a.id]);
  const selected=available.filter(a=>online(a.id));
  const leaders=selected.filter(a=>a.canLead);
  const driver=leaders.find(p=>p.id===lead)??leaders[0];
  const enabledBoard=!hasFeature('board') || (board??!!root);   // Free sets nothing, so the board is there if the owner moves to Pro
  const duplicate=!!root && state.projects.some((p:any)=>p.id!==saved.current.project && p.root?.toLowerCase()===root.toLowerCase());
  const unavailable=available.some(a=>!online(a.id));
  const choices=catalog.filter(a=>chosen[a.id]?!online(a.id):!applied);
  const ready=choices.filter(a=>!a.guide&&online(a.id)&&a.canLead);
  const results=choices.filter(a=>[a.name,a.id,...a.aliases].some(s=>s.toLowerCase().includes(query.trim().toLowerCase())));
  // Only catalog entries offered by the broker can receive messages.
  const connectable = results.filter(a => !a.guide);
  const accountOnly = results.filter(a => a.guide);
  const pending=catalog.find(a=>a.id===connecting);
  const chatName=()=>{
    const used=new Set(state.projects.map((p:any)=>p.name));
    let label='Personal chats',i=2;
    while(used.has(label))label='Personal chats '+i++;
    return label;
  };
  const suggested=initial.current?.name??(root?leaf(root).slice(0,60):chatName());
  const update=(id:Id,choice?:Selection)=>{
    setChosen(prev=>({...prev,[id]:choice}));
    if(!choice && id===lead)setLead(undefined);
    if(choice && !driver)setLead(id);
  };
  const add=(agent:Agent)=>{
    if(agent.guide&&!preview)return;
    if(preview&&!online(agent.id))simulate(prev=>[...prev,agent.id]);
    if(!chosen[agent.id]&&!applied)update(agent.id,{role:agent.roles[0],mode:'read-only'});
    setAddOpen(false);connect(undefined);setQuery('');
  };
  // Once the agent connects there is nothing left to confirm: add it to the team and close.
  const connectedPending=pending&&!pending.guide&&online(pending.id)?pending:undefined;
  useEffect(()=>{if(connectedPending)add(connectedPending)},[connectedPending?.id]);
  const changeFolder=(folder:string)=>{
    if(root===folder)return;
    setRoot(folder);fail('');
    setChosen(prev=>Object.fromEntries(Object.entries(prev).map(([id,m])=>[id,m && {...m,mode:'read-only'}])));
  };
  const browse=async()=>{
    setBusy(true);fail('');
    try{
      const path=preview?'C:/Projects/Field Journal':host?await host.chooseFolder({title:'Choose a project folder'}):(await post('/api/dialogs/choose-folder')).path;
      if(path)changeFolder(path);
    }catch(e:any){fail(e.message)}finally{setBusy(false)}
  };
  const finish=async()=>{
    if(busy||duplicate||unavailable)return;
    if(preview){onDone();return}
    setBusy(true);fail('');
    const plan=initial.current??{root,name:name.trim()||suggested,board:enabledBoard,driver:driver?.id,
      members:providers.map(({id})=>({id,selection:chosen[id]}))};
    try{
      await saveQuickStart(plan,saved.current);
      await confirmWorkspace(saved.current.project,saved.current.conversation);
      onDone(saved.current.project,saved.current.conversation,false);
    }catch(e:any){
      if(saved.current.project)initial.current=plan;
      fail(e.message||'Could not finish setup. Try again.');
    }finally{setBusy(false)}
  };
  const first = !state.projects.length;
  const names=selected.map(p=>p.name).join(', ');
  return <main className="wizard quick-start">
    <div className="wizard-panel">
      <header className="row">
        <img src="/mads-small.svg" alt="" width="48" height="48" className="who-logo" />
        <div><h1>{state.projects.length?'New project':<>Welcome to <MadsWordmark /></>}</h1>
          <span>{first ? 'Work with your AI assistants together in one conversation.' : 'Choose agents for this project. Add a folder for help with files.'}</span>
        </div>
        {onCancel&&<Button className="link" disabled={busy} onClick={onCancel}>Cancel</Button>}</header>
      {preview&&<p className="meta">Preview only · Sample folder and agents. Start working returns to your sample session.</p>}
      <div className="row quick-heading"><h2>{available.length ? 'Project team' : 'Choose an agent'}</h2>
        {(choices.length>0||!applied)&&<Button type={!available.length && !ready.length?'primary':'default'} disabled={busy} aria-haspopup="dialog" onClick={()=>{
          setQuery('');connect(undefined);setAddOpen(true);
        }}><Icon icon={PlusIcon}/> {unavailable?'Reconnect agent':first && !ready.length && !available.length?'Connect an agent':'Add agent'}</Button>}
      </div>
      {addOpen&&<Dialog title={pending?.name??(unavailable?'Reconnect agent':'Add agent')} closeLabel="Close" className="quick-connections" width={450} onClose={()=>{setAddOpen(false);connect(undefined);setQuery('')}}>
        {pending?<><BackButton label="All agents" onClick={()=>connect(undefined)}/>
          {pending.guide?<ProviderLogin key={pending.id} agent={{...pending,guide:pending.guide}} preview={preview}
            onPreview={()=>add(pending)}/>:online(pending.id)?<p role="status">{pending.name} is connected. Adding it to your team…</p>:
            <Connections state={{...state,providers:providers.filter(p=>p.id===pending.id)}} auth={auth} refresh={refresh} compact/>}
          {authError&&<p role="alert">{authError}</p>}
        </>:choices.length?<><label className="activity-search"><Icon icon={SearchIcon}/>
            <Input type="search" aria-label="Search agents" name="agent-search" autoComplete="off" placeholder="Search agents…" autoFocus value={query} onChange={e=>setQuery(e.target.value)}/></label>
          <div className="quick-options">
            {!!connectable.length && <section aria-label="Available for chat">
              <h3>Available for chat</h3>
              {connectable.map(a => <Button key={a.id} onClick={() => online(a.id) || preview ? add(a) : connect(a.id)}>
                <Icon icon={agentMark(a.id)} className={a.id}/>
                <strong>{a.name}</strong><span>{online(a.id) || preview ? 'Add' : 'Connect'}</span>
              </Button>)}
            </section>}
            {!!accountOnly.length && <section aria-label="Provider account setup">
              <h3>Provider account setup</h3>
              <span className="meta">Signing in here won’t enable chat in MADS.</span>
              {accountOnly.map(a => <Button key={a.id} onClick={() => connect(a.id)}>
                <Icon icon={agentMark(a.id)} className={a.id}/>
                <strong>{a.name}</strong><span>{preview ? 'Preview' : 'Sign in'}</span>
              </Button>)}
            </section>}
            {!results.length&&<p role="status">No matching agents available to add.</p>}
          </div>
        </>:<p role="status">All available agents are on your team.</p>}
      </Dialog>}
      <fieldset disabled={busy||applied}>
        {!available.length && (ready.length ? <div className="quick-ready">
          <span className="meta">Connected on this computer · Choose who can join this project</span>
          {ready.map(a=><Button key={a.id} type={ready.length===1?'primary':'default'} onClick={()=>add(a)}><Icon icon={agentMark(a.id)} className={a.id}/> Add {a.name}</Button>)}
        </div> : <p className="meta">Connecting an account makes it available in MADS. Sharing starts when you create the project.</p>)}
        {!!available.length&&<div className="quick-team">
          <div className="quick-line quick-columns meta" aria-hidden="true"><span>Agent</span><span>Role</span><span>File access</span><span>Lead</span></div>
          {available.map(({id,name:label,roles,modes,canLead})=>{
            const member=chosen[id]!;
            const editor=!!root && modes.some(m=>m!=='read-only');
            return <div className="quick-line quick-member" key={id}>
              <span className="quick-agent"><Icon icon={agentMark(id)} className={id}/>{label}</span>
              <label><span>Role</span><Pick label={label+' role'} disabled={!member} value={member.role}
                onPick={v=>member&&update(id,{...member,role:v})} options={plainOptions(roles)}/></label>
              <span className="meta">{editor?'Can edit':root?'Read only':'Chat only'}</span>
              <label className="quick-lead"><input type="radio" name="lead" aria-label={label+' leads'} checked={driver?.id===id}
                disabled={!canLead||!online(id)} onChange={()=>setLead(id)}/><span>Lead</span></label>
              <IconButton className="quick-remove" icon={<Icon icon={XIcon}/>} label={'Remove '+label} onClick={()=>update(id)}/>
              {!online(id)&&<div role="alert">Reconnect {label}{!applied&&' or remove this agent'}.</div>}
            </div>
          })}
        </div>}
      </fieldset>
      {first && !available.length && <div className="quick-demo">
        <div><h2>Explore with sample agents and files</h2><span className="meta">No account, project access or AI usage required.</span></div>
        <Button disabled={busy||applied} onClick={onDemo}>Try the offline demo</Button>
      </div>}
      <details className="quick-settings" open={!first || undefined}>
        <summary>Project options · {root ? leaf(root) : hasFeature('board')?'Add a folder, name or task board':'Add a folder or name'}</summary>
      <fieldset disabled={busy||applied}>
        <div className="quick-project">
          <label>Project name<input type="text" value={name} placeholder={suggested} maxLength={60} onChange={e=>rename(e.target.value)}/></label>
          <Button onClick={()=>void browse()}><Icon icon={FolderIcon}/> {root?'Change folder':'Choose folder'}</Button>
          {hasFeature('board')&&<Checkbox className="quick-board" checked={enabledBoard} onChange={e=>toggleBoard(e.target.checked)}>Task Board</Checkbox>}
        </div>
        <p className="meta wizard-path">{root?<><bdi>{root}</bdi> <Button className="link" onClick={()=>changeFolder('')}>Remove folder</Button></>:'Skip the folder to chat without project files.'}</p>
        {duplicate&&<p role="alert">That folder is already linked. Choose another folder or open the existing project.</p>}
      </fieldset>
      </details>
      <AccessPanel access={state.appAccess} setup/>
      {(!first || !!selected.length) && <div className="quick-summary" aria-live="polite">
        {driver?<><strong>{driver.name} leads.</strong> {names} can receive messages, replies, shared files and project guidance.
          {!root && <> No project folder is shared.</>}
          {root&&<> All selected agents can read this folder.  {selected.filter(p=>p.modes.some(m=>m!=='read-only')).map(({id,name})=>
            <span key={id}>{name} can edit and run checks. </span>)}</>}
          {selected.length>1&&<> Agents can hand work to each other with @mentions. Each reply uses its provider’s allowance.</>}
        </>:selected.length?'Add an agent who can lead this team.':!preview?'Creating without agents saves the project. Connect an agent later to get replies.':null}
      </div>}
      {error&&<p role="alert">{error}{applied&&' The project was created. Retry to finish setup.'}</p>}
      <footer className="row">
        {(!first || !!available.length) && <Button className="link" disabled={busy||applied} onClick={onDemo}>Offline demo</Button>}
        <Button className="link" disabled={busy||applied} onClick={()=>onDetailed(root?'project':'chat')}>Detailed setup</Button>
        <Button type={driver||applied?'primary':'default'} className={driver||applied?'primary':first?'link':undefined} disabled={busy||unavailable||duplicate||!!selected.length&&!driver}
          onClick={()=>void finish()}>{busy?'Working…':applied?'Retry setup':driver?'Start working':'Create without agents'} <Icon icon={ChevronRightIcon}/></Button>
      </footer>
    </div>
  </main>;
}
