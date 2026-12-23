import { hasFeature } from './features.ts';
import {useEffect, useState} from 'react';
import {Button, Input} from 'antd';
import {Dialog} from './ui/Dialog.tsx';
import { confirmDialog } from './dialogs.tsx';
import { Icon } from './icons.tsx';
import { Pick, plainOptions } from './ui/Pick.tsx';
import { Checkbox } from 'antd';
import {post,download} from './api.ts';

export const billingLabel = (billing:string) => billing==='Billing unverified' ? 'Usage plan not confirmed' : billing;
const names:Record<string,string>={claude:'Claude',codex:'Codex',gpt:'GPT'};
function save(name:string,data:unknown) {
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  a.download=name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
export function ReportResponse({response,provider,destination}:{response:string;provider:string;destination?:string}) {
  const [open,setOpen]=useState(false);
  const [category,choose]=useState('Unsafe advice');
  const [description,describe]=useState('');
  const [include,attach]=useState(false);
  const [status,setStatus]=useState('');
  const payload={category,description,provider,...(include?{response}:{})};
  const preview=JSON.stringify(payload,null,2);
  return <>
    <Button className="icon-btn flag" title="Report this reply" aria-label="Report this reply" onClick={()=>setOpen(true)}>⚑</Button>
    {open&&<Dialog title="Report this reply" closeLabel="Close" className="run-report" width={850} onClose={()=>setOpen(false)}>
      <article>
        <p>The report contains only what you see in the preview below. Leave out personal information and project files.</p>
        <label>Category <Pick label="Category" value={category} onPick={choose} options={plainOptions(['Unsafe advice','Harassment or hate','Sexual content','Privacy','Incorrect information','Other'])}/></label>
        <textarea aria-label="Optional description" placeholder="Optional description" value={description} onChange={e=>describe(e.target.value)} maxLength={3000} />
        <Checkbox checked={include} onChange={e=>attach(e.target.checked)}>Include the full text of this reply. Check it for private information first.</Checkbox>
        <h3>Report preview</h3><pre>{preview}</pre>
        <p>{destination ? 'Destination: '+destination : 'This version of MADS has nowhere to send reports, so nothing is sent. You can save the report as a file.'}</p>
        <div className="row">
          <Button onClick={()=>save('MADS-report.json',payload)}>Save report</Button>
          {destination && <Button onClick={async()=>{
            try { await navigator.clipboard.writeText(preview); setStatus('Copied. Paste this into the developer form and submit it there.'); }
            catch { setStatus('Copy failed. Save the report instead.'); }
          }}>Copy report</Button>}
          {destination && <a href={destination} rel="noopener noreferrer" target="_blank">Open developer form</a>}
        </div><p role="status">{status}</p>
      </article>
    </Dialog>}
  </>;
}

export function Sharing({provider,p,refresh,onError,embedded=false,showAccess=false,expanded=false,children}:any) {
  const id=provider.id;
  const name=provider.name ?? names[id] ?? id;
  const a=p.access[id];
  const [draftRole,setRole]=useState<string>();
  const role=draftRole??a.role??'';
  const [busy,setBusy]=useState(false);
  const change=async(patch:Record<string,unknown>)=>{
    setBusy(true);
    try { await post('/api/projects/'+p.id+'/permissions',{agent:id,...patch}); await refresh(); if('role' in patch)setRole(undefined); }
    catch {onError('Could not change access. Make sure MADS is running, then try again.');}
    finally {setBusy(false);}
  };
  const toggle=(key:string,text:string,disabled=false)=><Checkbox className="permission" disabled={busy||disabled} checked={a[key]} onChange={e=>void change({[key]:e.target.checked})}>{text}</Checkbox>;
  const edits = id==='claude' ? p.claudeWrites : id==='codex' && p.codexChatWrites;
  const status=!a.enabled?'Off':!a.share?'Sharing off':p.folderless?'Chat only':a.files?(edits?'Read, edit and run commands':'Read files only'):id==='gpt'?'Chat only':'File access needed';
  return <section className={showAccess?'project-access-agent':'card'}>
    {!showAccess && <>
    {!embedded && <h2 className={id}>{name}</h2>}
    <div className="row"><label className="member-role-input">Project role
      <Input aria-label={name+' project role'} placeholder="Describe this agent’s responsibilities" maxLength={400} value={role} disabled={busy} onChange={e=>setRole(e.target.value)}/>
    </label><Button disabled={busy||role===(a.role??'')} onClick={()=>void change({role})}>Save role</Button></div>
    {children}
    </>}
    <details open={expanded || undefined}>
    <summary>{showAccess ? <><strong className={id}>{name}</strong> · {status}</> : 'Project sharing'}{a.paidOverage?' · Extra usage on':''}</summary>
    <p className="meta">{billingLabel(provider.billing)}. {id==='claude'?'MADS uses the sign-in you set up in Claude Code.':'MADS signs in with your account, not a paid API key.'}</p>
    <p>Connecting an account is separate from sharing this project. Sharing can include messages, replies, attachments, rules and notes. {id==='gpt'?'Web research can send searches to outside services.':p.folderless?'':'This agent also needs file access to reply in a project with a folder.'}</p>
    {toggle('enabled','Turn on in this project')}
    {toggle('share','Share sessions and project information',!a.enabled)}
    {!p.folderless && toggle('files','Allow access to project files',!a.share)}
    {id==='claude' && <Checkbox className="permission" disabled={busy||!a.share} checked={!!a.paidOverage} onChange={e=>{
        const yes=e.target.checked;
        void (async()=>{if(!yes||await confirmDialog('Claude usage in this project may be billed separately, including during automatic work. With a subscription, this applies after your included allowance runs out. With any other sign-in, it can apply to every reply.',{confirmLabel:'Allow extra usage',title:'Allow extra usage for this project?'}))await change({paidOverage:yes});})();
      }}>Allow Claude usage that is billed separately (extra usage, or a sign-in without a subscription)</Checkbox>}
    {provider.web && toggle('web','Allow web research',!a.share)}
    <p className="meta">Turning off access stops future sharing. Queued messages wait for your review. It can’t take back anything already sent.</p>
    </details>
  </section>;
}
export function Privacy({state,p,refresh,onError}:any) {
  const chats=state.conversations.filter((c:any)=>c.project_id===p.id);
  const [chat,select]=useState('');
  const id=chats.find((c:any)=>c.id===chat)?.id ?? chats[0]?.id;
  const act=async(op:string,conversation?:string)=>{
    const warning=op==='reset'?'Delete all MADS projects and sessions on this device, reset your preferences and sign GPT out?':conversation?'Delete this session and its messages from this device?':'Remove this project from MADS, including its sessions and task board?';
    if (op!=='export' && !await confirmDialog(warning+' This can’t be undone. Your project folders and their files stay where they are.',{confirmLabel:op==='reset'?'Delete everything':'Delete',title:'Delete?'})) return;
    try {
      const data=await post('/api/privacy',{op,project:p.id,conversation,confirm:op==='reset'?'CLEAR LOCAL DATA':p.id});
      if(op==='export')return save(p.id+'-export.json',data);
      for(const key of data.removed??[])localStorage.removeItem('studio-queue:'+key);
      if(op==='reset')localStorage.clear();
      await refresh();
    }catch(e:any){onError(e.message);}
  };
  return <>
    <section className="card"><h2>Privacy &amp; Data</h2>
      <p>MADS stores sessions, attachments, project settings, work records and activity logs on this device. Anthropic and OpenAI have their own rules for how long they keep what you send. Choosing a folder lets MADS open it on this computer. Choose below which agents can receive content.</p>
      <div className="row">{['privacy','terms'].map(k=>state.links?.[k]?<a key={k} href={state.links[k]} target="_blank" rel="noopener noreferrer">{k==='terms'?'Terms':'Privacy policy'}</a>:null)}</div>
    </section>
    <section className="card"><h2>What agents can do in this project</h2>
      <p>Editing · {p.claudeWrites?'Claude can edit':'Claude cannot edit (no file access)'} · {p.codexChatWrites?'Codex can edit':'Codex cannot edit (no file access)'}. When and what to edit is set in the project instructions.</p>
      <p>Commands · {hasFeature('jobs')?(p.jobCount||0)+' approved jobs. ':''}{p.claudeWrites||p.codexChatWrites?'Agents that can edit can also run allowed checks on this computer.':'No agent can edit files right now.'}</p>
      {hasFeature('automation')&&<p>Automation · {state.automationPaused?'Paused':chats.some((c:any)=>c.unattended)?'Working without you':'On'}</p>}
      <p>Folders outside the project · {chats.reduce((n:number,c:any)=>n+(c.extraFolders??0),0)} allowed. GPT asks in the session before opening a new one.</p>
      {chats.some((c:any)=>c.extraFolders)&&<Button onClick={()=>post('/api/privacy',{op:'revokeFolders',project:p.id}).then(refresh).catch(e=>onError(e.message))}>Remove access to those folders and stop GPT</Button>}
    </section>
    {state.providers.map((pr:any)=><Sharing key={p.id+pr.id} p={p} provider={pr} refresh={refresh} onError={onError}/>)}
    <section className="card"><h2>Your data on this device</h2>
      <p>Exported files contain private text. A project export includes sessions,{hasFeature('board')?' the task board,':''} rules and notes, and work summaries. It does not include your project files, attachments or sign-ins.</p>
      {id&&<div className="row"><Pick label="Session" value={id} onPick={select} wide options={chats.map((c:any)=>({value:c.id,label:c.title}))}/><Button onClick={()=>download('/api/conversations/'+id+'/export','conversation.md')}>Export session</Button><Button onClick={()=>act('remove',id)}>Delete session</Button></div>}
      <div className="row"><Button onClick={()=>act('export')}>Export project</Button><Button onClick={()=>act('remove')}>Remove project</Button><Button danger onClick={()=>act('reset')}>Clear all local records</Button></div>
      <p className="meta">These buttons remove MADS’s own records. They don’t delete your project files, board files, handoff folders, logs, backups, or the history kept by Anthropic and OpenAI.</p>
      <Button onClick={()=>save('MADS-diagnostics.json',{host:state.host,providers:state.providers.map(({id}:any)=>({id,available:!!state.capabilities[id]?.available})),activeCount:state.activeRuns.length})}>Save diagnostic summary</Button>
      <p className="meta">Contains only the app type, which agents are available and how many replies are running. MADS doesn’t upload it.</p>
    </section>
  </>;
}
