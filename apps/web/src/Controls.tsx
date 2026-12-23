import {useEffect,useId,useRef,useState,type ReactNode,type ComponentPropsWithoutRef,type KeyboardEvent} from 'react';
import {ChevronDownIcon} from 'lucide-react';
import {Icon} from './icons.tsx';
import {Alert,Button as AntButton,Input,InputNumber} from 'antd';
import {Pop} from './ui/Pop.tsx';

type Contents={children:ReactNode};

/** The app's button: an Ant Design button. className "primary" / "danger" / "link" pick the matching look. */
export function Button({busy,disabled,children,className,...rest}:Omit<ComponentPropsWithoutRef<'button'>,'type'> & {busy?:boolean}){
  const words=(className??'').split(/\s+/);
  return <AntButton htmlType="button" type={words.includes('primary')?'primary':words.includes('link')?'link':'default'} danger={words.includes('danger')}
    loading={busy} disabled={disabled} aria-busy={busy||undefined} className={className} {...(rest as object)}>{children}</AntButton>;
}
export function TextInput({type='text',...props}:Omit<ComponentPropsWithoutRef<'input'>,'size'|'prefix'> & {'aria-label':string}){
  return <Input type={type} {...props}/>;
}
export function SettingsLayout({navigation,children,page}:Contents & {navigation:ReactNode;page:string}){
  return <div className="settings-layout">
    <nav aria-label="Settings pages">{navigation}</nav>
    <div className="settings-body" key={page}>{children}</div>
  </div>;
}
export function SettingsSection({title,children,className=''}:Contents & {title:string;className?:string}){
  const id=useId();
  return <section className={('card '+className).trim()} aria-labelledby={id}><h2 id={id}>{title}</h2>{children}</section>;
}
export function SettingsRow({children}:Contents){
  return <div className="row settings-row">{children}</div>;
}
export function SettingsField({label,source,children}:Contents & {label:string;source?:string}){
  return <label className="permission">{label}{source && <small>{source}</small>}{children}</label>;
}

/** A button that opens a panel next to it (Ant Design Popover, see ui/Pop.tsx). The button is named by `title`. */
export function Popover({title,trigger,children,onOpen,chevron=true,className}:{title:string;trigger:ReactNode;children:ReactNode;onOpen?:()=>void;chevron?:boolean;className?:string}){
  return <Pop className={'control-pop'+(className?' '+className:'')} label={title} onOpen={onOpen} placement="topLeft" content={<div className="control-menu">{children}</div>}
    trigger={<button type="button" data-keep-rail className="control-pop-btn" aria-label={title} title={title}>{trigger}{chevron && <> <Icon icon={ChevronDownIcon} size={12} /></>}</button>}/>;
}

export function usePopoverDismiss(root:{current:HTMLElement|null},close:()=>void,enabled=true){
  const dismiss=useRef(close);
  dismiss.current=close;
  useEffect(()=>{
    if(!enabled)return;
    const outside=(event:Event)=>{if(root.current && !root.current.contains(event.target as Node))dismiss.current();};
    document.addEventListener('pointerdown',outside);
    document.addEventListener('focusin',outside);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('focusin',outside);};
  },[root,enabled]);
}

export function closePopoverOnEscape(event:KeyboardEvent, trigger:HTMLElement|null, close:()=>void){
  if(event.key!=='Escape' || event.defaultPrevented)return;
  event.preventDefault();
  event.stopPropagation();
  close();
  trigger?.focus();
}

export function ScopeSelector({projects,active,onChange,disabled,panel}:{
  projects:{id:string;name:string}[];active?:string;onChange:(id?:string)=>void;disabled:boolean;panel:string;
}){
  const tabs=[{id:undefined,name:'Global'},...projects];
  return <div className="scope" role="tablist" aria-label="Team settings for">
    {tabs.map(({id,name},i)=><Button key={i} role="tab" className={id===active?'primary':undefined} id={panel+'-tab-'+i} aria-controls={panel}
      aria-selected={id===active} tabIndex={id===active?0:-1} disabled={disabled}
      onClick={()=>onChange(id)} onKeyDown={e=>{
        const k=e.key, count=tabs.length;
        const next=k==='ArrowRight'?(i+1)%count:k==='ArrowLeft'?(i+count-1)%count:k==='Home'?0:k==='End'?count-1:-1;
        if(next<0||e.altKey||e.metaKey||e.ctrlKey)return;
        e.preventDefault();
        (e.currentTarget.parentElement?.children[next] as HTMLElement)?.focus();
        onChange(tabs[next].id);
      }}>{name}</Button>)}
  </div>;
}

export function NumberInput({value,min,max,save,scope,label}:{value:number;min:number;max?:number;save:(v:number,expected:number)=>Promise<void>;scope:string;label:string}){
  type Draft={text:string;expected:number;dirty:boolean;busy?:boolean;error?:string};
  const [drafts,setDrafts]=useState<Record<string,Draft|undefined>>({});
  const draft=drafts[scope];
  const id=useId();
  const change=(next?:Draft)=>setDrafts(previous=>({...previous,[scope]:next}));
  useEffect(()=>{if(draft && !draft.dirty)change();},[scope,value]);
  const submit=async()=>{
    if(!draft?.dirty || draft.busy)return;
    const n=Number(draft.text);
    if(!draft.text || !Number.isInteger(n) || n<min || (max!==undefined && n>max)){
      change({...draft,error:max===undefined?'Use a whole number of '+min+' or more.':'Use a whole number from '+min+' to '+max+'.'});
      return;
    }
    if(n===value){change();return;}
    if(draft.expected!==value){
      change({...draft,error:'This value changed elsewhere. Review it before saving again.'});
      return;
    }
    change({...draft,busy:true,error:undefined});
    try{await save(n,draft.expected);change({text:String(n),expected:n,dirty:false});}
    catch(e:any){change({...draft,busy:false,error:e.message});}
  };
  return <span className="number-field"><InputNumber aria-label={label} min={String(min)} max={max===undefined?undefined:String(max)} stringMode controls={false} value={draft?.text??String(value)} readOnly={draft?.busy}
    status={draft?.error?'error':undefined} aria-invalid={!!draft?.error} aria-describedby={draft?.error?id:undefined} style={{width:'7em'}}
    onChange={v=>change({text:v==null?'':String(v),expected:draft && !draft.error?draft.expected:value,dirty:true})} onKeyDown={e=>{
      if(e.key==='Escape' && !draft?.busy)change();
      if(e.key==='Enter'){
        e.preventDefault();
        if(draft?.error)void submit();else e.currentTarget.blur();
      }
    }}
    onBlur={()=>{if(!draft?.error)void submit();}}/>
    {draft?.busy && <small role="status">Saving…</small>}
    {draft?.error && <span><small id={id} role="alert">{draft.error}</small> {draft.expected===value && <Button onClick={()=>void submit()}>Retry</Button>}</span>}
  </span>;
}

/** A warning in the chat that needs the owner's attention, with any buttons it offers. Ant Design Alert. */
export function Notice({children}:{children:ReactNode}){
  return <Alert className="action-notice" type="warning" showIcon={false} role="alert" message={children}/>;
}
