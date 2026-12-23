import {Button, Input} from 'antd';
import {Connections} from './Connections.tsx';
import {Pick} from './ui/Pick.tsx';
import {Checkbox} from 'antd';
import {useEffect,useRef,useState} from 'react';
import {host,post} from './api.ts';
import {BackButton} from './icons.tsx';

type Id='claude'|'codex'|'gpt';
type Provider={id:Id;ready:boolean;state:string;signIn:string};
type Grant='off'|'chat'|'read';
const labels={claude:'Claude Code',codex:'Codex',gpt:'GPT'};
const levels={off:'No sharing',chat:'Conversation only',read:'Project files'};
type Plan={name:string;root:string;folderless:boolean;agents:{id:Id;grant:Grant;selected:boolean}[]};
type Saved={project?:string;conversation?:string};

export async function saveSetup(plan:Plan,saved:Saved,send=post){
  const {name,root,folderless,agents}=plan;
  if(!saved.project)saved.project=(await send('/api/projects',{name,root,folderless})).id;
  const project=saved.project;
  for(const {id,selected,grant} of agents){
    const share=selected && grant!=='off';
    const files=share && !folderless && grant==='read';
    await send('/api/privacy',{op:'permission',project,agent:id,enabled:selected,share,files,web:false});
  }
  if(!saved.conversation)saved.conversation=(await send('/api/conversations',{projectId:project,title:'New conversation'})).id;
  await send('/api/setup/complete',{done:true});
}

export function Wizard({mode,state,refresh,onDone,onCancel,auth,authError,preview=false,onPreviewCheck}:any){
  const chat=mode==='chat';
  const steps=chat?['Agents','Permissions','Review']:['Project','Agents','Permissions','Review'];
  const [index,go]=useState(0);
  const step=steps[index];
  const [root,setRoot]=useState('');
  const [name,setName]=useState(()=>{
    if(!chat)return '';
    const used=new Set(state.projects.map((p:any)=>p.name));
    let n=1;
    while(used.has(n===1?'Personal chats':'Personal chats '+n))n++;
    return n===1?'Personal chats':'Personal chats '+n;
  });
  const [chosen,choose]=useState<Partial<Record<Id,Grant>>>({});
  const [manage,setManage]=useState(false);
  const [error,fail]=useState('');
  const [busy,wait]=useState(false);
  const saved=useRef<Saved>({});
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{heading.current?.focus()},[index]);
  const providers:Provider[]=state.providers;
  const agents=providers.map(({id})=>({id,grant:chosen[id]??'off',selected:chosen[id]!==undefined}));
  const selected=agents.filter(a=>a.selected);
  const ready=providers.filter(p=>p.ready && chosen[p.id] && chosen[p.id]!=='off');
  const duplicate=!!root && state.projects.some((p:any)=>p.root?.toLowerCase()===root.toLowerCase());
  const plan={root,name:name.trim(),folderless:chat,agents};
  function grant(id:Id,value?:Grant){
    choose({...chosen,[id]:value});
  }
  async function run(action:()=>Promise<void>){
    wait(true);fail('');
    try{await action()}catch(e:any){fail(e.message||'Something went wrong. Please try again.')}
    finally{wait(false)}
  }
  async function browse(){
    const path=preview?'C:/Projects/Field Journal':host?await host.chooseFolder({title:'Choose or create a project folder'}):(await post('/api/dialogs/choose-folder')).path;
    if(!path)return;
    const leaf=(s:string)=>s.split(/[\\/]/).filter(Boolean).pop()??'';
    if(!name.trim()||name===leaf(root))setName(leaf(path).slice(0,60));
    setRoot(path);
  }
  function move(next:number){fail('');go(next)}
  async function finish(){
    if(preview){onDone();return}
    await saveSetup(plan,saved.current);
    await refresh();
    onDone(saved.current.project,saved.current.conversation);
  }
  return <main className="wizard">
    <div className="wizard-panel">
      <header className="row"><strong>{chat?'Start a Chat':'Create a Project'}</strong>
        <span className="meta">Step {index+1} of {steps.length}</span></header>
      {preview&&<p className="meta">Preview only · Uses a sample folder and simulated agents. Nothing is saved.</p>}
      <ol>{steps.map((s,i)=><li key={s} aria-current={s===step?'step':undefined} className={i<=index?'reached':''}>{s}</li>)}</ol>
      <h1 tabIndex={-1} ref={heading}>{({Project:'Where are your files?',Agents:'Choose your agents',Permissions:'What can each agent access?',Review:chat?'Review your chat':'Review your project'} as Record<string,string>)[step]}</h1>
      <fieldset disabled={busy}>
        {step==='Project' && <>
          <p>Choose a folder, or make one with New folder in the folder window. MADS uses the folder where it is; nothing is moved or copied. Choosing it gives no agent access yet.</p>
          <Button onClick={()=>run(browse)}>{root?'Change folder':'Choose folder'}</Button>
          {root&&<p className="wizard-path" dir="auto">{root}</p>}
          {duplicate&&<p role="alert">This folder is already linked to a project. Open that project from the Project list, or choose another folder.</p>}
          <label className="wizard-name">Project name<Input maxLength={60} value={name} placeholder="For example, Field Journal" onChange={e=>setName(e.target.value)}/></label>
        </>}
        {step==='Agents' && <>
          <p>Select agents for this {chat?'chat':'project'}. You’ll choose what each can access next.</p>
          {chat&&<label className="wizard-name">Chat group name<Input value={name} maxLength={60} onChange={e=>setName(e.target.value)}/></label>}
          {providers.filter(p=>p.ready||chosen[p.id]!==undefined).map(p=><div key={p.id} className="wizard-item">
            <div className="row"><Checkbox checked={chosen[p.id]!==undefined} onChange={e=>grant(p.id,e.target.checked?(chat||p.id==='gpt'?'chat':'read'):undefined)}><strong>{labels[p.id]}</strong></Checkbox>
            <span className="meta" role="status">{p.state}</span></div>
          </div>)}
          {!providers.some(p=>p.ready)&&<p>No agents are ready. Choose Manage agent connections to check them, or continue and add agents later.</p>}
          <Button aria-expanded={manage} onClick={()=>setManage(!manage)}>{manage?'Hide connections':'Manage agent connections'}</Button>
          {manage&&<>
            <p className="meta">Connections apply across MADS. Checking them grants no project access.</p>
            <Connections state={state} auth={auth} refresh={refresh} preview={preview} onPreviewCheck={onPreviewCheck}/>
            {authError&&<p role="alert">{authError}</p>}
          </>}
        </>}
        {step==='Permissions' && <>
          <p>{selected.length?'Choose access for each agent. Sharing includes messages, replies, attachments, rules and notes. Agents with “No sharing” cannot reply.':'No agents selected. You can add them later in Settings under Agents and Project access.'}</p>
          {selected.map(({id,grant:value})=><div className="wizard-item" key={id}>
            <label className="row"><strong>{labels[id]}</strong><Pick label={labels[id]+' access'} value={value} onPick={v=>grant(id,v as Grant)} wide
              options={[{value:'off',label:'No sharing'},...((chat||id==='gpt')?[{value:'chat',label:'Conversation only'}]:[]),...(!chat?[{value:'read',label:'Conversation + project files'}]:[])]}/></label>
            {!chat&&id!=='gpt'&&<p className="meta">{labels[id]} needs folder access to reply in a project that has a folder.</p>}
            {!chat&&id!=='gpt'&&value==='read'&&<p className="meta">{labels[id]} can edit shared files for authorized work.</p>}
          </div>)}
          {chat&&<p>No project folder is linked. You can link one later in Settings under Projects.</p>}
        </>}
        {step==='Review' && <>
          <div className="wizard-item"><strong>{plan.name}</strong><p className="wizard-path">{root||'Personal chat · No linked folder'}</p></div>
          {selected.map(({id,grant})=><div className="wizard-item row" key={id}><strong>{labels[id]}</strong><span>{levels[grant]}{!providers.find(p=>p.id===id)?.ready?' · Connection needed':''}</span></div>)}
          {!ready.length&&<p className="warn">No agent can reply yet. {selected.length?'Go back to Permissions and allow sharing for at least one agent.':'Choose an agent and allow sharing in Settings → Project access when you’re ready.'}</p>}
          <p>Nothing is sent and no tasks start when you finish setup.</p>
          <p className="meta">Web research and automatic submission start off.</p>
        </>}
      </fieldset>
      {error&&<p role="alert">{saved.current.project?'Your project was saved, but some setup steps did not finish. Choose Retry setup, or check the project in Settings. ':''}{error}</p>}
      <footer className="row">
        <Button disabled={busy} onClick={async()=>{if(saved.current.project){await refresh();onDone(saved.current.project,saved.current.conversation??null,false)}else onCancel()}}>{saved.current.project?'Open saved project':'Cancel'}</Button>
        {index>0&&!saved.current.project&&<BackButton disabled={busy} onClick={()=>move(index-1)}/>}
        <Button type="primary" className="primary" disabled={busy||!plan.name||step==='Project'&&(!root||duplicate)} onClick={()=>step==='Review'?run(finish):move(index+1)}>{busy?'Working…':step==='Review'?saved.current.project?'Retry setup':chat?'Start Chat':'Create Project':step==='Agents'&&!selected.length?'Continue without agents':'Continue'}</Button>
      </footer>
    </div>
  </main>
}
