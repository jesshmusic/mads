import {useEffect,useRef,useState} from 'react';
import { confirmDialog } from './dialogs.tsx';
import {get,post,upload,download,filePreview,forgetFile} from './api.ts';

type SharedFile={id:string;name:string;kind:string;size:number;created:string;origin?:string;task?:string;creator?:string};
type Library={files:SharedFile[];version:string};
const endpoint=(pid:string)=>'/api/projects/'+pid+'/files';
const url=(id:string)=>'/api/attachments/'+id;

export async function deleteShared(pid:string,project:string,target='all',snapshot?:Library){
  const {files,version}=snapshot??await get<Library>(endpoint(pid));
  const chosen=files.filter(f=>target==='all'||target===f.id);
  if(!chosen.length)return 'No shared files to delete.';
  const label=target==='all'?'all '+chosen.length+' shared files':chosen[0].name;
  if(!await confirmDialog('Delete '+label+' from '+project+'?\nThis removes the shared copies from every session and task in this project and can’t be undone. Your original files and session history stay as they are.',{confirmLabel:'Delete',title:'Delete shared files?'}))return 'Deletion cancelled.';
  const result=await post<{deleted:string[];failed:string[]}>(endpoint(pid)+'/delete',{target,version});
  for(const id of result.deleted)forgetFile(url(id));
  return 'Deleted '+result.deleted.length+' shared file(s) from '+project+'.'+(result.failed.length?' Could not delete '+result.failed.join(', ')+'.':'');
}

export function Files({pid,project,task}:{pid:string;project?:string;task?:string}){
  const [library,setLibrary]=useState<Library>(),[query,search]=useState(''),[busy,setBusy]=useState(false);
  const [error,fail]=useState(''),[status,report]=useState('');
  const [preview,show]=useState<{file:SharedFile;src:string}>();
  const input=useRef<HTMLInputElement>(null);
  const load=async()=>{try{setLibrary(await get<Library>(endpoint(pid)))}catch(e:any){fail(e.message)}};
  useEffect(()=>{void load()},[pid]);
  const act=async(fn:()=>Promise<void>)=>{
    if(busy)return;
    setBusy(true);fail('');report('');
    try{await fn()}catch(e:any){fail(e.message)}finally{await load();setBusy(false)}
  };
  const add=(files:File[])=>act(async()=>{
    for(const file of files)await upload('',file,pid,task);
    report('Added '+files.length+' file(s).');
  });
  const remove=(id:string)=>act(async()=>{show(undefined);report(await deleteShared(pid,project!,id,library))});
  const entries=library?.files?.filter(f=>(!task||task===f.task) && [f.name,f.task,f.origin,f.id].join(' ').toLowerCase().includes(query.toLowerCase()));
  const names = new Set<string>(), repeated = new Set<string>();
  for (const file of entries ?? []) {
    const name = file.name.toLowerCase();
    if (names.has(name)) repeated.add(name);
    names.add(name);
  }
  const panel=<section className="project-files" aria-label="Shared Files" onDragOver={e=>e.preventDefault()}
    onDrop={e=>{e.preventDefault();void add([...e.dataTransfer.files])}}>
    <header>{task ? <h2>Task files</h2> : <h1>Shared Files</h1>}
      <button className="primary" disabled={busy} onClick={()=>input.current?.click()}>{task?'Attach files':'Upload'}</button>
      <input ref={input} hidden type="file" multiple onChange={e=>{void add([...(e.target.files??[])]);e.target.value=''}}/>
      {!task&&<><input type="search" aria-label="Find files" placeholder="Find files" value={query} onChange={e=>search(e.target.value)}/>
        <button disabled={busy} onClick={()=>void act(async()=>{})}>Refresh</button>
        <button className="danger" disabled={busy||!library?.files?.length||!!query} onClick={()=>void remove('all')}>Clear all</button></>}
    </header>
    <small>Drop files here to share them across this project.{!task&&' Use + in the message box to attach a shared file.'}</small>
    {error&&<div role="alert">{error}</div>}<div role="status">{busy?'Working…':status}</div>
    {!entries?!error&&'Loading files…':entries.length===0?<span className="meta">{query?'No files match this search.':task?'No task files yet.':'No shared files yet.'}</span>:
      entries.map(f=><article key={f.id}>
        <div><strong>{f.name}</strong><div className="meta">{[f.kind,Math.ceil(f.size/1024)+' KB',f.creator,f.task||f.origin,new Date(f.created).toLocaleString()].filter(Boolean).join(' · ')}</div>
          {repeated.has(f.name.toLowerCase())&&<small>{f.id}</small>}</div>
        {f.kind!=='file'&&<button disabled={busy} onClick={()=>void act(async()=>show(preview?.file.id===f.id?undefined:{file:f,src:await filePreview(url(f.id),f.kind)}))}>{preview?.file.id===f.id?'Close preview':'Preview'}</button>}
        <button onClick={()=>void act(()=>download(url(f.id),f.name))}>Download</button>
        {!task&&<button disabled={busy} onClick={()=>void remove(f.id)}>Delete</button>}
        {preview?.file.id===f.id&&(f.kind==='image'?<img alt={f.name} src={preview.src}/>:<pre>{preview.src}</pre>)}
      </article>)}
  </section>;
  return task?panel:<main className="main files-page" aria-label="Shared Files">{panel}</main>;
}
