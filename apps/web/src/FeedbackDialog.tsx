import {useState} from 'react';
import {Pick,plainOptions} from './ui/Pick.tsx';
import {Button,Checkbox} from 'antd';
import {Dialog} from './ui/Dialog.tsx';
import {feedbackText} from './feedback.ts';
import {host} from './api.ts';

// Keep the report and any screenshots out of URLs, browser history and server logs.
const issues = 'https://github.com/jesshmusic/mads/issues/new';

const topics=['Report a problem','Request a feature','Report a reply'] as const;
type Topic=typeof topics[number];
export type FeedbackTarget={kind:Topic;agent?:string;status?:string};
type Draft={description:string;kind:Topic;diagnostics:boolean;image?:string};

// Only user-selected pixels are exported. Re-encoding drops file names and metadata.
async function screenshot(file:File){
  if(!['image/png','image/jpeg'].includes(file.type)||file.size>8*1024*1024)throw Error();
  const bitmap=await createImageBitmap(file);
  try{
    if(bitmap.width*bitmap.height>20000000)throw Error();
    const canvas=document.createElement('canvas');
    canvas.width=bitmap.width;canvas.height=bitmap.height;
    const ctx=canvas.getContext('2d');
    if(!ctx)throw Error();
    ctx.drawImage(bitmap,0,0);
    return canvas.toDataURL('image/png');
  }finally{bitmap.close()}
}

function download(report:string,image?:string){
  const content=document.createElement('pre');
  content.textContent=report;
  const data=image?'<!doctype html><meta charset="utf-8"><title>MADS feedback</title>'+content.outerHTML+'<img style="max-width:100%" alt="Screenshot" src="'+image+'">':report;
  const href=URL.createObjectURL(new Blob([data],{type:image?'text/html':'text/plain'}));
  const link=document.createElement('a');
  link.download='MADS-feedback.'+(image?'html':'txt');
  link.href=href;link.click();
  setTimeout(()=>URL.revokeObjectURL(href),60000);
}

export function FeedbackDialog({target,version,support,close}:{target:FeedbackTarget;version?:string;support?:string;close:()=>void}){
  const [draft,setDraft]=useState<Draft>({kind:target.kind,description:'',diagnostics:false});
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [retry,setRetry]=useState<'copy'|'save'|'issue'>();
  const report=feedbackText(draft.kind,draft.description,draft.diagnostics?
    {version:version??'unknown',agent:target.agent,status:target.status}:undefined);
  function update(fields:Partial<Draft>){
    setDraft(old=>({...old,...fields}));setNotice('');setRetry(undefined);
  }
  async function attach(file:File){
    setBusy(true);
    try{update({image:await screenshot(file)})}
    catch{setNotice('Choose a PNG or JPEG up to 8 MB and 20 megapixels.')}
    finally{setBusy(false)}
  }
  async function output(action:'copy'|'save'|'issue'){
    if(busy||!draft.description.trim())return;
    setBusy(true);setRetry(undefined);
    try{
      if(action==='save'){
        download(report,draft.image);
        setNotice('Download requested');
      }else{
        await navigator.clipboard.writeText(report);
        if(action==='issue'){
          try {
            if (host?.openExternal) await host.openExternal(issues);
            else window.open(issues, '_blank', 'noopener,noreferrer');
            setNotice('Text copied. Paste it into the issue body on GitHub, review it and submit there.');
          } catch {
            setNotice('Text copied. Couldn’t open GitHub. Use the issue link below.');
          }
        }else setNotice('Text copied');
      }
    }catch{
      setNotice(action==='save'?'Could not download. Your draft is here.':'Could not copy. Your draft is here.');
      setRetry(action);
    }finally{setBusy(false)}
  }
  return <Dialog title="Help & feedback" closeLabel="Close feedback" className="feedback" width={580} onClose={close}
    footer={<>
      <Button disabled={busy||!draft.description.trim()} onClick={()=>void output('copy')}>{retry==='copy'?'Retry copy':'Copy text'}</Button>
      <Button disabled={busy||!draft.description.trim()} onClick={()=>void output('save')}>{retry==='save'?'Retry download':'Download report'}</Button>
      <Button type="primary" disabled={busy||!draft.description.trim()} onClick={()=>void output('issue')}>{retry==='issue'?'Retry copy & open':'Copy & open GitHub'}</Button>
    </>}>
    <div className="feedback-body">
      <Pick label="Feedback type" value={draft.kind} onPick={v=>update({kind:v as Topic})} options={plainOptions(topics)}/>
      <label>{draft.kind==='Request a feature'?'What would you like to do?':'What happened?'}
        <textarea rows={4} maxLength={8000} value={draft.description} onChange={e=>update({description:e.target.value})}/>
      </label>
      <Checkbox checked={draft.diagnostics} onChange={e=>update({diagnostics:e.target.checked})}>Include app version{target.agent?' and agent':''}{target.status?' status':''}</Checkbox>
      {draft.image?<><img alt="Screenshot preview" src={draft.image}/><button onClick={()=>update({image:undefined})}>Remove screenshot</button></>:
        <label>Optional screenshot<input type="file" accept="image/png,image/jpeg" disabled={busy}
          onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void attach(file)}}/></label>}
      <strong>Preview</strong>
      <pre>{report}</pre>
      <div className="meta">Anyone can read a GitHub issue. Paste the preview into a new GitHub issue and submit it there. Session history stays local.{draft.image?' Only the download includes your screenshot. Attach it separately on GitHub if needed.':''}</div>
      {support?.startsWith('https://')&&<a href={support} target="_blank" rel="noopener noreferrer">Open support at {support.split('/')[2]} · share manually</a>}
      {notice&&<span role="status">{notice}</span>}
      {notice && <a href={issues} target="_blank" rel="noopener noreferrer">Open a new issue in jesshmusic/mads</a>}
    </div>
  </Dialog>
}
