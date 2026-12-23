import { hasFeature } from './features.ts';
import { MadsWordmark } from './logo/MadsLogo.tsx';
import {useState} from 'react';
import { confirmDialog } from './dialogs.tsx';
import {host,post} from './api.ts';

export function Projects({p,state,refresh,onError}:any) {
  const [name,rename]=useState(p.name);
  const [result,setResult]=useState('');
  const update=async(folder?:string)=>{
    try {
      await post('/api/privacy',{op:'update',project:p.id,name,folder});
      await refresh();setResult('Project updated.');
    }catch(e:any){onError(e.message);}
  };
  const locate=async()=>{
    const path=host?await host.chooseFolder({title:'Locate project'}):(await post('/api/dialogs/choose-folder')).path;
    if(path&&await confirmDialog('Sharing, editing and schedules will be turned off until you turn them back on for the new folder.',{confirmLabel:'Use this folder',title:'Use this folder?'})) await update(path);
  };
  const backup=async()=>{
    const data=await post('/api/privacy',{op:'export',project:p.id});
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    a.download=p.id+'-backup.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };
  const restore=async(file?:File)=>{
    if(!file||!await confirmDialog('Sessions come back as text copies. Files, access permissions, commands and running work are not restored.',{confirmLabel:'Restore',title:'Restore this backup as a new project?'}))return;
    try {
      if(file.size>64*1024*1024)throw new Error('Backup too large');
      const {id}=await post<{id:string}>('/api/projects/restore',JSON.parse(await file.text()));
      await refresh();
      if(state.onProjectRestored)state.onProjectRestored(id);
      else setResult('Restored. Choose the new project in the Project list.');
    }catch{onError('Could not restore. Choose a MADS backup file no larger than 64 MB, then try again.');}
  };
  return <>
    <section className="card"><h2>Project</h2>
      <div className="row"><input aria-label="Project name" value={name} maxLength={60} onChange={e=>rename(e.target.value)}/><button disabled={!name.trim()||name===p.name} onClick={()=>update()}>Rename</button></div>
      <p>{p.missing?'MADS can’t find this folder. Choose Locate moved folder to continue.':p.folderless?'No linked folder.':p.root}</p>
      <div className="row"><button onClick={locate}>{p.folderless?'Link folder':'Locate moved folder'}</button><button onClick={state.addProject}>Create a Project</button></div>
    </section>
    <section className="card"><h2>Backup and restore</h2>
      <p>Save this project’s sessions, agent roles, tasks, work summaries, reports, rules and notes. The backup contains private text. It does not include sign-ins, attachments, your project files or commands.</p>
      <button onClick={()=>backup().catch(()=>onError('Could not save the backup. Make sure MADS is running, then try again.'))}>Save project backup</button>
      <p><label>Restore a copy <input type="file" accept=".json" onChange={e=>void restore(e.target.files?.[0])}/></label></p>
      <p className="meta">Open Privacy &amp; Data to remove this project or export an individual session.</p>
      <div role="status">{result}</div>
    </section>
  </>;
}

type Build = {commit:string|null;dirty:boolean;builtAt:string;installedAt:string;digest?:string;included?:string[];unknown?:string[]};
function InstalledBuilds({current,builds}:{current?:Build;builds:Build[]}){
  const when=(iso:string)=>new Date(iso).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  const identity=(b:Build)=><>
    {b.digest&&<>payload <code>{b.digest.slice(0,12)}</code> · </>}
    {b.commit?<>commit <code>{b.commit.slice(0,7)}</code></>:'unknown revision'}{b.dirty&&' (uncommitted or mixed source)'} · built {when(b.builtAt)}
    {!!b.included?.length&&<div className="meta">Confirmed included tasks · {b.included.join(', ')}</div>}
  </>;
  return <>
    <h3>Installed build</h3>
    {current?<div><strong>Now</strong> · {identity(current)} · installed {when(current.installedAt)}</div>:<p>Current desktop build unknown</p>}
    {current&&<details><summary>Task inclusion unknown ({current.unknown?.length??0} completed)</summary>
      <p>{current.unknown?.join(', ')}</p>
      <p className="meta">Only explicit commit records on completed tasks can confirm inclusion in a clean build. Other tasks have unknown inclusion.</p>
    </details>}
    {!!builds.length&&<details><summary>Install history</summary>
      <ul className="installed-builds">{builds.map((b,i)=><li key={b.installedAt+i}>
        <strong>{when(b.installedAt)}</strong> · {identity(b)}{!b.digest&&' (legacy record, unverified)'}
      </li>)}</ul>
    </details>}
  </>;
}

export function About({state}:any){
  return <section className="card">
    <h2>About <MadsWordmark /></h2>
    <p>MADS · {state.release?.version ?? host?.version ?? 'Browser version'}{state.appAccess?.channel && ' · '+state.appAccess.channel}</p>
    <p>Use a session to talk with one or more agents.{hasFeature('automation')?' Use Automation for longer work shared across agents.':''} Your Claude and ChatGPT usage limits are separate from MADS.</p>
    {state.release && <button onClick={state.showRelease}>What's new</button>}
    <InstalledBuilds current={state.currentBuild} builds={state.installedBuilds??[]}/>
    <h3>Keyboard shortcuts</h3>
    <p>Enter sends by default. Shift + Enter adds a line. Tab completes a suggested mention. Escape closes a dialog. Change the send shortcut in Settings → Appearance → Composer.</p>
    <button onClick={state.replay}>Open Setup &amp; help</button>
    <h3>Get help</h3>
    <p>Check agent connections in Settings → Agents. Save a diagnostic summary in Settings → Privacy &amp; Data. Use the flag on a reply to preview a report.</p>
    <div className="row">{Object.entries({licenses:'Third-party licenses',updates:'Check for updates',support:'Report a problem',privacy:'Privacy policy',terms:'Terms'}).map(([key,label])=>state.links?.[key]?<a key={key} href={state.links[key]} target="_blank" rel="noopener noreferrer">{label}</a>:null)}</div>
  </section>;
}
