import {Help} from './Help.tsx';
import { MadsLogo, MadsWordmark } from './logo/MadsLogo.tsx';
import {Connections,checkAgents,agentLabels} from './Connections.tsx';
import { AccessPanel } from './AccessPanel.tsx';
import {post} from './api.ts';
import {useState} from 'react';
import {ConnectorSetup} from './ConnectorSetup.tsx';
import {BackButton} from './icons.tsx';

export function Setup({state,onStart,initialDemo=false,onExitDemo,auth,authError,refresh,onReturn,preview=false,onPreviewCheck}:any) {
  const [guide,showGuide]=useState(!!onReturn && !!state.projects.length && !initialDemo && !preview);
  const [stage,setStage]=useState(state.setup?.completedAt||state.projects.length?'ready':'welcome');
  const [checking,setChecking]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const ready=state.providers.filter((p:any)=>p.ready).map((p:any)=>agentLabels[p.id as keyof typeof agentLabels]);
  async function detect(){
    setStage('agents');setChecking(true);setError('');
    try{
      const ids=state.providers.map((p:any)=>p.id);
      if(preview)onPreviewCheck?.(ids);
      else await checkAgents(ids,refresh);
    }catch{setError('Some agents could not be checked. Use Check connection on each one, or continue without them.')}
    finally{setChecking(false)}
  }
  async function finish(){
    setSaving(true);setError('');
    try{
      if(!preview){await post('/api/setup/complete',{done:true});await refresh()}
      setStage('ready')
    }catch{setError('Could not save your setup. Make sure MADS is still running, then try again.')}
    finally{setSaving(false)}
  }
  const [demo,showDemo]=useState(initialDemo);
  const [step,setStep]=useState(()=>{
    try { const n=Number(localStorage.getItem('mads-tour'));return Number.isInteger(n)&&n>=0&&n<=8?n:0; }
    catch {return 0;}
  });

  const update=(n:number)=>{setStep(n);try{localStorage.setItem('mads-tour',String(n));}catch{}};
  const steps=[
    ['Your idea','Add a searchable index to Field Journal so readers can find stories by topic.','Create plan'],
    ['Plan','Build the search function and the results panel separately. Then check keyboard access and matching.','Assign work'],
    ['Two assignments','Engineer A takes search and matching. Engineer B takes the results panel. Neither needs to wait for the other.','Start both'],
    ['Work in parallel','Search is complete. The results panel is ready for a keyboard check.','Request review'],
    ['Independent review','A third agent compares both changes with the original request and tries a search with no matches.','See the problem'],
    ['Problem found','The reviewer discovers that an empty result is silent for screen reader users. The panel needs a correction.','Return to Engineer B'],
    ['Correction','Engineer B adds an announcement for the result count and keeps focus in the search field.','Verify again'],
    ['Verification passed','The reviewer confirms topic matching, keyboard navigation and announcements for zero results.','Open report'],
    ['Completion report','2 assignments delivered · 1 issue corrected · 3 checks passed. No changes were published.','Replay']
  ];
  if(guide)return <Help state={state} setup={()=>showGuide(false)} chat={onReturn}/>;
  if(!demo&&stage==='agents')return <main className="main wizard agent-setup">
    <div className="wizard-panel">
      <h1>Connect your agents</h1>
      <p>One agent is enough. Connections work across MADS. You choose what to share in each project.</p>
      <p className="meta">{preview?'Sample connections only. No accounts or files are used.':'Claude Code uses your Claude account. Codex and GPT use your ChatGPT plan. Anthropic and OpenAI have their own charges and usage limits, separate from MADS. Checking a connection sends no chat messages.'}</p>
      {checking?<p role="status">Checking setup…</p>:<Connections state={state} auth={auth} refresh={refresh} preview={preview} onPreviewCheck={onPreviewCheck}/>}
      {(error||authError)&&<p role="alert">{error||authError}</p>}
      <footer className="row">
        <BackButton disabled={checking||saving} onClick={()=>setStage('welcome')}/>
        <button className="primary" disabled={checking||saving} onClick={finish}>{saving?'Saving setup…':ready.length?'Continue':'Connect later'}</button>
      </footer>
    </div>
  </main>
  return <main className="main setup welcome" aria-label="Welcome">
    <div className="welcome-inner">
      <MadsLogo animate={false} />
      {!demo&&stage==='welcome'&&<>
      <h1>Welcome to <MadsWordmark /></h1>
      <p>Bring your AI agents into one session to plan, build and review work together.</p>
      <div className="welcome-actions entry-options">
        <button className="primary" onClick={detect}><strong>Set Up Agents</strong><span>Check which agent apps are installed and signed in. Live agents need an internet connection.</span></button>
        <button onClick={()=>showDemo(true)}><strong>{step>0?'Resume Demo':'Explore a Demo'}</strong><span>Follow a simulated project offline. No account or AI usage required.</span></button>
      </div>
      <AccessPanel access={state.appAccess} setup/>
      </>}
      {!demo&&stage==='ready'&&<>
      {onReturn&&state.projects.length>0&&<BackButton label="Back to Help" onClick={()=>showGuide(true)}/>}
      <h1>{ready.length?'Ready to go':'Choose how to start'}</h1>
      <p>{ready.length?'Connected agents · '+ready.join(', '):'You can create a project or start a chat now. Connect an agent before you ask for a reply.'}</p>
      <div className="welcome-actions entry-options">
        {state.projects.length>0&&<button onClick={onReturn}><strong>Return to session</strong><span>Open your current session.</span></button>}
        <button className="primary" onClick={()=>onStart('project')}><strong>Create a Project</strong><span>Choose or create a folder and decide how agents can work with your files.</span></button>
        <button onClick={()=>onStart('chat')}><strong>Start a Chat</strong><span>Talk to agents without linking a project folder. You can link one later.</span></button>
        <button onClick={detect}>Manage Agent Connections</button>
        <button onClick={()=>showDemo(true)}>{step>0?'Resume Demo':'Explore a Demo'}</button>
      </div>
      <AccessPanel access={state.appAccess} setup/>

    </>}
    {!demo&&!preview&&<details>
      <summary>Connector settings (advanced)</summary>
      <ConnectorSetup onError={setError}/>
      {error&&<p role="alert">{error}</p>}
    </details>}
    {demo&&<>
      <div className="meta">FIELD JOURNAL · OFFLINE DEMONSTRATION · {step+1} / 9</div>
      <progress value={step+1} max={9} aria-label="Sample progress"/>
      <div className="card demo" aria-live="polite">
        <h1>{steps[step][0]}</h1><p>{steps[step][1]}</p>
        {step>=2 && <div className="demo-tracks"><span className="codex">A · Search {step>=3?'✓':'…'}</span><span className="claude">B · Panel {step===5?'Needs changes':step>=3?'✓':'…'}</span></div>}
      </div>
      <p className="meta">This demo uses sample data. It won’t access your project files or use your AI allowance.</p>
      <div className="welcome-actions demo-actions">
        <button className="primary" onClick={()=>update((step+1)%steps.length)}>{steps[step][2]}</button>
        {step>0&&<BackButton label="Previous" onClick={()=>update(step-1)}/>}
        <button onClick={()=>{showDemo(false);onExitDemo?.()}}>Exit demo</button>
        {step > 0 && <button className="link demo-reset" onClick={()=>{update(0);showDemo(false);onExitDemo?.()}}>Reset progress and exit</button>}
      </div>
      </>}
    </div>
  </main>;
}
