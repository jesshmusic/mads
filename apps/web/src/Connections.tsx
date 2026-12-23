import {useState} from 'react';
import {Button, Input} from 'antd';
import {Dialog} from './ui/Dialog.tsx';
import {Pick} from './ui/Pick.tsx';
import {host,post} from './api.ts';
import {BackButton,Icon,agentMark} from './icons.tsx';

export const agentLabels={claude:'Claude Code',codex:'Codex',gpt:'GPT',copilot:'GitHub Copilot'};
type Agent=keyof typeof agentLabels;
const guides={
  claude:'https://code.claude.com/docs/en/setup',
  codex:'https://developers.openai.com/codex/cli/'
};

// Login-only agents have no broker permissions. Account setup never makes them dispatchable.
export const loginOptions=[
  {id:'copilot',name:'GitHub Copilot',aliases:['GitHub','Microsoft'],guide:'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli'},
  {id:'antigravity',name:'Google Antigravity',aliases:['Gemini','agy'],guide:'https://antigravity.google/docs/install/?tab=cli'},
  {id:'opencode',name:'OpenCode',aliases:['Open Code'],guide:'https://opencode.ai/docs/cli/acp/'},
  {id:'junie',name:'JetBrains Junie',aliases:['JetBrains AI'],guide:'https://junie.jetbrains.com/docs/junie-cli.html'},
  {id:'kiro',name:'Kiro',aliases:['Amazon Q','AWS'],guide:'https://kiro.dev/docs/cli/reference/cli-commands/'},
  {id:'cline',name:'Cline',aliases:['ClinePass'],guide:'https://github.com/cline/cline/blob/main/docs/usage/acp.mdx'},
  {id:'continue',name:'Continue',aliases:['cn'],guide:'https://docs.continue.dev/cli/quickstart'},
  {id:'vibe',name:'Mistral Vibe',aliases:['Mistral AI'],guide:'https://docs.mistral.ai/vibe/code/cli/'}
];
type LoginProps={agent:{id:string;name:string;guide:string};preview?:boolean;onPreview?:()=>void;onFinish?:()=>Promise<void>};
export function ProviderLogin({agent,preview,onPreview,onFinish}:LoginProps){
  const [message,setMessage]=useState('');
  const [waiting,setWaiting]=useState(false);
  const login=async()=>{
    if(preview){onPreview?.();return}
    if(!host?.providerLogin||waiting)return;
    setWaiting(true);setMessage('');
    try{
      const result=await host.providerLogin(agent.id);
      if(result==='finished'&&onFinish)await onFinish();
      setMessage({
        missing:'Install '+agent.name+' CLI, then reopen MADS and try again.',
        cancelled:'',
        timeout:'Still waiting? Finish sign-in in the provider window.',
        busy:'Finish the other sign-in first.',
        failed:'Sign-in closed or failed. Try again.',
        unsupported:'Open MADS for Windows to sign in.',
        finished:'Setup closed. Check your account in '+agent.name+'.'
      }[result]);
    }catch{setMessage('Could not complete sign-in. Try again.')}
    finally{setWaiting(false)}
  };
  return <div className="provider-login">
    <p>{preview?'Try adding a sample agent. No account will open.':
      'Sign in with your own account in '+agent.name+'. Your provider handles credentials and billing.'}</p>
    {!onFinish&&!preview&&<p className="meta">Account setup only. Chat support is pending.</p>}
    {!preview&&agent.id==='junie'&&<p>Choose your JetBrains account and exit Junie after signing in.</p>}
    {preview||host?.providerLogin?<Button type="primary" className="primary" disabled={waiting} onClick={login}>
      {waiting?'Waiting for '+agent.name+'…':preview?'Try in preview':'Sign in with '+agent.name}
    </Button>:<p>Open the Windows app to sign in.</p>}
    {!preview&&<a className="link" href={agent.guide} target="_blank" rel="noopener noreferrer">Setup guide</a>}
    {message&&<p role="status">{message}</p>}
  </div>
}

// What is needed to connect an agent, shown where the add dialog would otherwise only say it is not connected.
const connectHint:Record<string,string>={copilot:'Needs the GitHub Copilot CLI installed and signed in (run copilot login in a terminal).'};
export function AgentSignIn({addable=[],onAdd,reasons={}}:{addable?:string[];onAdd?:(id:string)=>Promise<void>;reasons?:Record<string,string|undefined>}={}){
  const [open,setOpen]=useState(false);
  const [query,search]=useState('');
  const [agent,choose]=useState<typeof loginOptions[number]>();
  const term=query.trim().toLowerCase();
  const matches=(a:typeof loginOptions[number])=>[a.name,...a.aliases].some(s=>s.toLowerCase().includes(term));
  const options=loginOptions.filter(a=>!addable.includes(a.id)&&matches(a));
  const returning=addable.filter(id=>agentLabels[id as Agent]?.toLowerCase().includes(term)||loginOptions.some(a=>a.id===id&&matches(a)));
  return <div className="row">
    <Button onClick={()=>setOpen(true)} aria-haspopup="dialog">Add agent</Button>
    {open&&<Dialog title={agent?.name??'Add agent'} closeLabel="Close" className="quick-connections" width={450} onClose={()=>{setOpen(false);choose(undefined);search('')}}>
      {agent?<><BackButton label="All agents" onClick={()=>choose(undefined)}/>
        {(reasons[agent.id]||connectHint[agent.id])&&<p className="meta">{reasons[agent.id]||connectHint[agent.id]}</p>}
        <ProviderLogin agent={agent}/></>:<>
        <Input type="search" placeholder="Search agents" aria-label="Search agents" value={query} onChange={e=>search(e.target.value)}/>
        <div className="quick-options">
          {!!returning.length && <section aria-label="Available to add back">
          <h3>Available to add back</h3>
          {returning.map(id=><Button key={id} onClick={()=>{setOpen(false);choose(undefined);search('');void onAdd?.(id)}}>
          <Icon icon={agentMark(id)} className={id}/><strong>{agentLabels[id as Agent]??loginOptions.find(a=>a.id===id)?.name??id}</strong><span>Add back</span>{(reasons[id]||connectHint[id])&&<small className="meta">{reasons[id]||connectHint[id]}</small>}
        </Button>)}</section>}
          {!!options.length && <section aria-label="Provider account setup">
          <h3>Provider account setup</h3>
          <span className="meta">Signing in here won’t enable chat in MADS.</span>
          {options.map(a=><Button key={a.id} onClick={()=>choose(a)}>
          <Icon icon={agentMark(a.id)} className={a.id}/><strong>{a.name}</strong><span>Sign in</span>
        </Button>)}</section>}
        </div>
        {!options.length&&!returning.length&&<p role="status">No matching agents available.</p>}
      </>}
    </Dialog>}
  </div>
}

export async function checkAgents(ids:Agent[],refresh:()=>Promise<void>,send=post){
  await Promise.all(ids.map(agent=>send('/api/probe',{agent})));
  await refresh();
}

export function Connections({state,auth,refresh,preview=false,onPreviewCheck,settings=false,compact=false}:any){
  const [pending,setPending]=useState('');
  const [error,setError]=useState('');
  const g=state.gpt;
  async function check(id:Agent,model?:string){
    setPending(id);setError('');
    try{
      if(preview){onPreviewCheck?.([id]);return}
      if(model)await post('/api/gpt/model',{model});
      await checkAgents([id],refresh);
    }catch{setError('Could not check '+agentLabels[id]+'. Try again when the broker is available.')}
    finally{setPending('')}
  }
  return <>
    {!state.providers.length&&<p>This version of MADS includes no agents. You can still try the demo.</p>}
    {state.providers.map((pr:{id:Agent;ready:boolean;state:string;version?:string})=>{
      const id=pr.id;
      const name=agentLabels[id];
      const signing=id==='gpt'&&g?.signInPending;
      const needsLogin=id==='gpt'&&(!g?.signedIn||!g?.planUsageGranted);
      return <section className="wizard-item connection-item" key={id}>
        <div className="row"><strong className={id}>{name}</strong>
          <span role="status" className={pr.ready?'connection-ok':'meta'}>{pending===id?'Checking…':signing?'Waiting for browser':pr.state}</span></div>
        {id==='codex'&&!pr.ready&&!preview&&<ProviderLogin agent={{id,name,guide:guides.codex}} onFinish={()=>check(id)}/>}
        {id==='claude'&& !pr.ready&&!preview&&<p>{pr.state==='Missing software'?'Install Claude Code, then restart MADS.':['Not connected','Authentication expired'].includes(pr.state)?'Sign in directly in Claude Code, then select Check connection.':pr.state==='Usage limit reached'?'Wait for the plan to reset.':'Check the provider status and CLI version.'} <a href={guides[id]} target="_blank" rel="noopener noreferrer">{name} setup guide</a></p>}
        {id==='gpt'&&!settings&&!preview&&!pr.ready&&<>
          <p>{needsLogin?'Sign in with OpenAI and allow MADS to use your ChatGPT plan.':'Check access to the selected model with your ChatGPT plan.'}</p>
          {signing&&auth?.signInUrl&&<a href={auth.signInUrl} target="_blank" rel="noopener noreferrer">Continue sign-in in your browser</a>}
          {!needsLogin&&!!g?.models?.length&&<details open={compact?undefined:true}><summary hidden={!compact}>Advanced</summary><label>Model <Pick label="Model" disabled={!!pending} value={g.selectedModel||''} onPick={v=>check(id,v)} wide
            options={[{value:'',label:'Choose a model',disabled:true},...g.models.map((m:any)=>({value:m.slug,label:m.name}))]}/></label></details>}
          {g?.lastError&&<p role="alert">Check the account status and selected model.</p>}
        </>}
        {pr.ready&&<p className="meta">{id==='claude'?'Claude account':'ChatGPT plan'}{pr.version?' · '+pr.version:''}</p>}
        {needsLogin&&!preview&&!settings?<Button disabled={!!auth?.busy||signing} onClick={auth?.signIn}>Sign in with ChatGPT</Button>:
        <Button disabled={!!pending||signing} onClick={()=>check(id)}>{preview&&!pr.ready?'Simulate connection':pr.ready?'Check again':'Check connection'}</Button>}
      </section>
    })}
    {error&&<p role="alert">{error}</p>}
  </>
}
