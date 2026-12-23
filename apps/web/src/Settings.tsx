import { MadsWordmark } from './logo/MadsLogo.tsx';
import { isConnected, shownAgents } from './agentFilter.ts';
import { AgentInstructions } from './AgentInstructions.tsx';
import { confirmDialog } from './dialogs.tsx';
import { pro } from './proUi.ts';
import {hasFeature} from './features.ts';
import { AccessPanel } from './AccessPanel.tsx';
import {Projects, About} from './Management.tsx';
import { AgentSignIn, Connections, agentLabels } from './Connections.tsx';
import { Privacy, Sharing } from './Privacy.tsx';
// Studio settings. Stage 1 of the GPT reviewer: Sign in with ChatGPT, model discovery and a connection test.
// This is not ChatGPT Work: Work stays the owner-launched handoff for independent reviews.
import { useEffect, useMemo, useRef, useState } from 'react';
import Select from 'react-select';
import { get, post } from './api.ts';
import { Icon, ownerIconDef, agentMark, SUGGESTED_ICONS } from './icons.tsx';
import { InfoIcon, UserIcon, XIcon } from 'lucide-react';
import { useView, setView, DEFAULT_VIEW, type ViewPrefs, enterSendsNow, setEnterSendsNow } from './view.ts';
import { agentPickList, type PickAgent } from './agentModel.ts';
import { Choice, ToggleChoice } from './ui/Choice.tsx';
import { IconButton } from './ui/IconButton.tsx';
import { Button as AntButton, Card, Checkbox, Form, Input, InputNumber, Menu, Space, Typography } from 'antd';
import { Pick } from './ui/Pick.tsx';

import { useGptSignIn } from './useGptSignIn.ts';
import { ConnectorSetup } from './ConnectorSetup.tsx';

/** View options, kept on this device. */
function ViewSettings() {
  const v = useView(); const set = (p: Partial<ViewPrefs>) => setView(p);
  return (
    <section className="card appearance">
      <h2>Display</h2>
      <div className="view-grid">
        <span>Theme</span><Choice label="Theme" value={v.theme} onPick={t => set({ theme: t })} options={[['system', 'Match Windows'], ['dark', 'Dark'], ['light', 'Light']]} />
        <span>Text size</span><Choice label="Text size" value={v.textSize} onPick={t => set({ textSize: t })} options={[[90, 'Small'], [100, 'Default'], [115, 'Large'], [130, 'Larger']]} />
        <span>Spacing</span><Choice label="Spacing" value={v.density} onPick={t => set({ density: t })} options={[['comfortable', 'Comfortable'], ['compact', 'Compact']]} />
        <span>Clock</span><Choice label="Clock" value={v.clock} onPick={t => set({ clock: t })} options={[['12', '12-hour'], ['24', '24-hour']]} />
        <span>Motion</span><Choice label="Motion" value={v.motion} onPick={t => set({ motion: t })} options={[['system', 'Match Windows'], ['reduced', 'Reduce']]} />
      </div>
      <h2>Messages</h2>
      <div className="view-grid">
        <span>Message width</span><Choice label="Message width" value={v.width} onPick={t => set({ width: t })} options={[['full', 'Full'], ['readable', 'Readable column']]} />
        <span>Reply details</span><Choice label="Reply details" value={v.details} onPick={t => set({ details: t })} options={[['hidden', 'On demand'], ['shown', 'Always shown']]} />
        <span>Notifications</span><Choice label="Notifications" value={v.notify} onPick={t => set({ notify: t })} options={[[false, 'Off'], [true, 'Background replies']]} />
      </div>
      <h2>Composer</h2>
      <div className="view-grid">
        <span>Send with</span><Choice label="Send with" value={v.enterSends} onPick={t => set({ enterSends: t })} options={[[true, 'Enter'], [false, 'Ctrl+Enter']]} />
        <span>Format as you type</span><Choice label="Format as you type" value={v.liveMarkdown} onPick={t => set({ liveMarkdown: t })} options={[[true, 'On'], [false, 'Off']]} />
        <span>Formatting in the + menu</span><Choice label="Formatting in the + menu" value={v.composerToolbar} onPick={t => set({ composerToolbar: t })} options={[[true, 'On'], [false, 'Off']]} />
        <span>Start in Markdown source</span><Choice label="Start in Markdown source" value={v.composerSource} onPick={t => set({ composerSource: t })} options={[[true, 'On'], [false, 'Off']]} />
      </div>
      <h2>Code and diagrams</h2>
      <div className="view-grid">
        <span>Syntax highlighting</span><Choice label="Syntax highlighting" value={v.highlight} onPick={t => set({ highlight: t })} options={[[true, 'On'], [false, 'Off']]} />
        <span>Wrap code lines</span><Choice label="Wrap code lines" value={v.codeWrap} onPick={t => set({ codeWrap: t })} options={[[true, 'On'], [false, 'Off']]} />
        <span>Code line numbers</span><Choice label="Code line numbers" value={v.codeLines} onPick={t => set({ codeLines: t })} options={[[true, 'On'], [false, 'Off']]} />
        <span>Draw diagrams and charts</span><Choice label="Draw diagrams and charts" value={v.diagrams} onPick={t => set({ diagrams: t })} options={[[true, 'On'], [false, 'Off']]} />
      </div>
      <div className="row"><Button onClick={() => set(DEFAULT_VIEW)}>Reset view</Button><span className="meta">Icons: <a href="https://fontawesome.com/license/free" target="_blank" rel="noopener noreferrer">Font Awesome Free</a> (CC BY 4.0).</span></div>
    </section>
  );
}

function ClaudeDefaults({defaults,refresh}: {defaults?: {model?:string;effort?:string};refresh:()=>Promise<void>}) {
  const [now,setNow] = useState(enterSendsNow);
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState('');
  const d = {model:'default',effort:'default',...defaults};
  const set = async (field:'model'|'effort', value:string) => {
    setSaving(true);setError('');
    try {
      await post('/api/claude/model-preferences',{preferences:{[field]:value}});
      await refresh();
    } catch(e:any) { setError(e.message); }
    finally { setSaving(false); }
  };
  return (
    <section className="card">
      <h2 className="claude">Claude defaults</h2>
      <fieldset className="view-grid" disabled={saving}>
        <span>Model</span><Choice label="Claude model" value={d.model} onPick={m => void set('model',m)} options={[['default', 'Default'], ['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']]} />
        <span>Enter while busy</span><Choice label="Enter while an editor is busy" value={now} onPick={v => { setNow(v); setEnterSendsNow(v); }} options={[[true, 'Send now (interrupt editor)'], [false, 'Queue (wait for editor)']]} />
        <span>Effort</span><Choice label="Claude effort" value={d.effort} onPick={m => void set('effort',m)} options={[['default', 'Default'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high'], ['max', 'Max']]} />
      </fieldset>
      <div className="meta">These settings apply to Claude runs unless overridden. Default uses Claude Code's own setting.</div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function AgentDefaults({agent,state,refresh}: {agent:PickAgent;state:any;refresh:()=>Promise<void>}) {
  const label = agent==='gpt' ? 'GPT' : 'Codex', defaults = state[agent+'ModelDefaults'];
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState('');
  const d = {model:'default',effort:'default',...defaults};
  const list = agentPickList(state,agent,d.model);
  const set = async (field:'model'|'effort', value:string) => {
    setSaving(true);setError('');
    try {
      await post(`/api/${agent}/model-preferences`,{preferences:{[field]:value}});
      await refresh();
    } catch(e:any) { setError(e.message); }
    finally { setSaving(false); }
  };
  const effortName = (e:string) => ({xhigh:'Extra high'} as Record<string,string>)[e] ?? (e.replace(/[-_]+/g,' ').trim().replace(/^./,ch=>ch.toUpperCase()));
  return (
    <section className="card">
      <h2 className={agent}>{label} defaults</h2>
      {!list.models.length ? <p className="meta">{agent==='gpt' ? 'Sign in with ChatGPT and find available models to choose a model.' : 'Connect Codex to choose a model and reasoning effort. Until then Codex uses each project\'s own setting.'}</p> : <fieldset className="view-grid" disabled={saving}>
        <span>Model</span><Choice label={label+' model'} value={d.model} onPick={m => void set('model',m)} options={[['default', 'Default'], ...list.models.map(m => [m, m] as [string,string])]} />
        {list.efforts.length>0 && <><span>Effort</span><Choice label={label+' effort'} value={d.effort} onPick={m => void set('effort',m)} options={[['default', 'Default'], ...list.efforts.map(e => [e, effortName(e)] as [string,string])]} /></>}
      </fieldset>}
      <div className="meta">{agent==='gpt' ? 'These settings apply to GPT replies unless a session overrides them. Default uses MADS’s preferred GPT model (GPT-6.3 Astra when your account has it, otherwise the first model it reports) and lets OpenAI pick the reasoning effort. Only models and efforts your ChatGPT account reports are offered.'
        : "These settings apply to Codex runs unless a session or task overrides them. Default uses the project's Codex setting. Only models and efforts Codex reports are offered."}</div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

/** What the chat calls the owner. Empty means the first name from the ChatGPT sign-in, else "You". */
type FaDef = { iconName: string; icon: [number, number, string[], string, string | string[]] };
type IconOpt = { value: string; label: string; def: FaDef };
const toOwnerIcon = (d: FaDef) => ({ name: d.iconName, w: d.icon[0], h: d.icon[1], d: d.icon[4] as string });
const optOf = (d: FaDef): IconOpt => ({ value: d.iconName, label: d.iconName.replace(/-/g, ' '), def: d });

/** Your icon: a searchable dropdown over every Font Awesome Free solid icon (loaded only when Settings opens).
 *  Empty search shows favorites; the X goes back to the default icon. */
function IconPicker({ state, refresh, onError }: { state: any; refresh: () => Promise<void>; onError: (s: string) => void }) {
  const [all, setAll] = useState<FaDef[] | null>(null); const [q, setQ] = useState('');
  useEffect(() => { void import('@fortawesome/free-solid-svg-icons').then(m => {
    const seen = new Map<string, FaDef>();
    for (const v of Object.values(m) as any[]) if (v && v.prefix === 'fas' && typeof v.icon?.[4] === 'string' && !seen.has(v.iconName)) seen.set(v.iconName, v);
    setAll([...seen.values()].sort((x, y) => x.iconName.localeCompare(y.iconName)));
  }).catch(e => onError(e.message)); }, []);
  const cur: { name: string; w: number; h: number; d: string } | null = state.owner?.icon ?? null;
  const t = q.trim().toLowerCase().replace(/\s+/g, '-');
  const options = useMemo(() => !all ? [] : !t ? SUGGESTED_ICONS.map(k => all.find(d => d.iconName === k)).filter((d): d is FaDef => !!d).map(optOf)
    : all.filter(d => d.iconName.includes(t) || d.icon[2].some(a => typeof a === 'string' && a.includes(t))).slice(0, 120).map(optOf), [all, t]);
  const value: IconOpt | null = cur ? { value: cur.name, label: cur.name.replace(/-/g, ' '), def: { iconName: cur.name, icon: [cur.w, cur.h, [], '', cur.d] } } : null;
  const pick = (o: IconOpt | null) => post('/api/settings/owner-icon', { icon: o ? toOwnerIcon(o.def) : null }).then(refresh).catch(e => onError(e.message));
  const show = (o: IconOpt) => <span className="icon-opt"><Icon icon={ownerIconDef(toOwnerIcon(o.def))} /> {o.label}</span>;
  return (<div className="icon-select">
    <label className="meta" htmlFor="owner-icon">Your icon</label>
    <Select<IconOpt, false> inputId="owner-icon" unstyled classNamePrefix="rs" className="rs" isClearable isSearchable
      isLoading={!all} options={options} value={value} onChange={o => void pick(o)} inputValue={q} onInputChange={(v, a) => { if (a.action === 'input-change' || a.action === 'set-value') setQ(a.action === 'set-value' ? '' : v); }}
      filterOption={null} formatOptionLabel={show} getOptionValue={o => o.value}
      placeholder={<span className="icon-opt"><Icon icon={UserIcon} /> Default</span>}
      noOptionsMessage={() => all ? `No icon matches "${q}"` : 'Loading icons…'}
      aria-label="Your icon" />
    <div className="meta">Type to search {all ? all.length.toLocaleString() : ''} Font Awesome Free icons. The X goes back to the default.</div>
  </div>);
}

const PRESETS: [string, { name: string; icon: string; tint: string }][] = [
  ['Default', { name: '', icon: '', tint: '' }], ['Ocean', { name: '#7cc4ff', icon: '#4fa3e0', tint: '#2a6fb0' }], ['Forest', { name: '#9fd89a', icon: '#6cbf63', tint: '#2f7a3a' }],
  ['Ember', { name: '#ffb38a', icon: '#ff8a50', tint: '#b0502a' }], ['Violet', { name: '#d0b4ff', icon: '#a98bf0', tint: '#6b46b8' }], ['Rose', { name: '#ffa8c5', icon: '#f07aa3', tint: '#a8325f' }],
  ['Gold', { name: '#f5d36b', icon: '#e5b93b', tint: '#8a6b10' }],
];
/** Your colors: name, icon, and a tint for your message background. Empty = the app's default. */
function OwnerColors({ state, refresh, onError }: { state: any; refresh: () => Promise<void>; onError: (s: string) => void }) {
  const th = { name: '', icon: '', tint: '', ...(state.owner?.theme ?? {}) };
  const save = (x: typeof th) => post('/api/settings/owner-theme', x).then(refresh).catch(e => onError(e.message));
  const field = (k: 'name' | 'icon' | 'tint', label: string, dflt: string) => (
    <label className="color-field">{label}
      <input type="color" aria-label={label} title={label} value={th[k] || dflt} onChange={e => void save({ ...th, [k]: e.target.value })} />
      {th[k] && <Button className="link" onClick={() => void save({ ...th, [k]: '' })} aria-label={`Reset ${label}`}>reset</Button>}
    </label>);
  return (<div className="owner-colors">
    <div className="row presets">{PRESETS.map(([n, p]) => <button key={n} title={n} className={`swatch ${th.name === p.name && th.icon === p.icon && th.tint === p.tint ? 'on' : ''}`} onClick={() => void save(p)}
      style={{ background: p.tint ? `color-mix(in srgb, ${p.tint} 65%, #000)` : 'var(--card)', border: '1px solid var(--border)', color: p.name || 'var(--owner)' }}>{n}</button>)}</div>
    <div className="row">{field('name', 'Name color', '#e6e9ee')}{field('icon', 'Icon color', '#e6e9ee')}{field('tint', 'Message background', '#2f6b5a')}</div>
    <div className="msg owner color-preview"><span className="who owner"><Icon icon={state.owner?.icon ? ownerIconDef(state.owner.icon) : UserIcon} className="who-mark" />{state.owner?.name || 'You'}</span><div className="meta">How your messages look.</div></div>
  </div>);
}

const SESSIONS_TIP="The maximum number of agent sessions that can work at the same time across all projects and conversations. Idle chats and queued work don't count. Additional sessions wait until a slot becomes available.";
/** MADS-047: one app-wide ceiling. Empty means no limit (the default). */
function MaxSessions({ state, refresh, onError }: { state: any; refresh: () => Promise<void>; onError: (s: string) => void }) {
  const cur=state.maxSessions?String(state.maxSessions):'';
  const [v,setV]=useState(cur);
  const [status,setStatus]=useState('');
  const save=async()=>{
    setStatus('Saving…');
    try{await post('/api/settings/max-sessions',{max:v.trim()===''?null:Number(v)});await refresh();setStatus('Saved');}
    catch(e:any){setStatus('');setV(cur);onError(e.message);}
  };
  return (
    <SettingsSection title="Max concurrent sessions">
      <SettingsRow><TextInput aria-label="Max concurrent sessions" aria-describedby="max-sessions-tip" inputMode="numeric" value={v} placeholder="No limit"
        onChange={e=>{setV(e.target.value.replace(/[^0-9]/g,''));setStatus('')}} onBlur={()=>{if(v!==cur)void save()}} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}/>
        <span className="icon-btn info-wrap hover-tip" tabIndex={0} role="button" aria-label="About Max concurrent sessions"><Icon icon={InfoIcon}/>
          <span className="info-pop meta" role="tooltip" id="max-sessions-tip">{SESSIONS_TIP}</span></span>
        <span role="status">{status}</span></SettingsRow>
    </SettingsSection>);
}

const slotsTip=()=>"How many agent turns may run at once in each project (0 for no limit; empty for the default, 5). "+(hasFeature('automation')?"Team work, board work, production and scheduled runs share them by priority. ":"Team work shares them. ")+"Your own messages in a session never wait for a project slot.";
/** Dispatcher 2C/4: per-project slots (design §6.3). Empty means no limit. */
function ProjectSlots({ state, refresh, onError }: { state: any; refresh: () => Promise<void>; onError: (s: string) => void }) {
  const projects: { id: string; name: string }[] = state.projects ?? [];
  if (!projects.length) return null;
  return (
    <SettingsSection title="Agent turns at once, per project">
      {projects.map(p => <ProjectSlotRow key={p.id} project={p} cur={state.projectSlots?.[p.id] === undefined || state.projectSlots[p.id] === 5 ? '' : String(state.projectSlots[p.id])} refresh={refresh} onError={onError} />)}
      <div className="meta">{slotsTip()}</div>
    </SettingsSection>);
}
function ProjectSlotRow({ project, cur, refresh, onError }: { project: { id: string; name: string }; cur: string; refresh: () => Promise<void>; onError: (s: string) => void }) {
  const [v, setV] = useState(cur);
  const [status, setStatus] = useState('');
  const save = async () => {
    setStatus('Saving…');
    try { await post('/api/settings/project-slots', { project: project.id, max: v.trim() === '' ? null : Number(v) }); await refresh(); setStatus('Saved'); }
    catch (e: any) { setStatus(''); setV(cur); onError(e.message); }
  };
  return (
    <SettingsRow><span>{project.name}</span>
      <TextInput aria-label={'Agent turns at once in ' + project.name} inputMode="numeric" value={v} placeholder="5 (default)"
        onChange={e => { setV(e.target.value.replace(/[^0-9]/g, '')); setStatus('') }} onBlur={() => { if (v !== cur) void save() }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
      <span role="status">{status}</span></SettingsRow>);
}

function OwnerName({ state, refresh, onError }: { state: any; refresh: () => Promise<void>; onError: (s: string) => void }) {
  const cur = state.owner?.source === 'settings' ? state.owner.name : '';
  const [v, setV] = useState(cur);
  const [status,setStatus]=useState('');
  const save=async()=>{
    if(status==='Saving…')return;
    setStatus('Saving…');
    try{await post('/api/settings/owner-name',{name:v});await refresh();setStatus('Saved');}
    catch{setStatus('Could not save display name.');}
  };
  return (
    <SettingsSection title="Display name">
      <SettingsRow><TextInput className="display-name" aria-label="Display name" disabled={status==='Saving…'} value={v} maxLength={40} placeholder={state.owner?.source === 'chatgpt' ? `${state.owner.name} (from your ChatGPT sign-in)` : 'You'}
        onChange={e => {setV(e.target.value);setStatus('')}} onBlur={() => { if (v !== cur) void save(); }} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} />
        <span role="status">{status}</span>{status.startsWith('Could') && <Button onClick={save}>Try again</Button>}</SettingsRow>
      <div className="meta">Shown on your messages. Leave it empty to use your first name from the ChatGPT sign-in.</div>
      <IconPicker state={state} refresh={refresh} onError={onError} />
      <OwnerColors state={state} refresh={refresh} onError={onError} />
    </SettingsSection>
  );
}

import {Button,TextInput,SettingsSection,SettingsLayout,SettingsRow} from './Controls.tsx';
import {remainingText,agentReadiness,assessAgent} from './readiness.ts';
import {roles,type Options} from '../../broker/src/routing.ts';
import {TeamSettings} from './TeamSettings.tsx';
const agentPages=['Agents','Permissions','Models & Usage'] as const;

/** MADS-077: every agent once, with its connection and model panels, Add agent, and Remove after a confirmation. */
function AgentsPage({state,refresh,onError,selected,page,panels}:{state:any;refresh:()=>Promise<void>;onError:(s:string)=>void;selected:any;page:string;panels:(pr:any,global:boolean)=>(panel:string)=>React.ReactNode}){
  const [status,setStatus]=useState('');
  const remove=async(pr:any)=>{
    const name=pr.name ?? agentLabels[pr.id as keyof typeof agentLabels] ?? pr.id;
    if(!await confirmDialog('Its sessions and history stay. You can add it back from Add agent.',{confirmLabel:'Remove',title:<>Remove {name} from <MadsWordmark />?</>}))return;
    try{await post('/api/agents/'+encodeURIComponent(pr.id)+'/remove',{});setStatus(name+' removed.');await refresh();}
    catch(e:any){onError(e.message)}
  };
  const add=async(id:string)=>{
    try{await post('/api/agents/'+encodeURIComponent(id)+'/add',{});setStatus((agentLabels[id as keyof typeof agentLabels]??id)+' added. Restart MADS to start it.');await refresh();}
    catch(e:any){onError(e.message)}
  };
  // Responsibilities are the global defaults here (same data as Team & Roles > Advanced > Responsibilities); order is kept, a newly added agent goes last.
  const setRole=async(agent:string,role:string,on:boolean)=>{
    const current=state.routingOptions.assignments as Record<string,string[]>,list=current[role]??[];
    const next=on?[...list.filter(x=>x!==agent),agent]:list.filter(x=>x!==agent);
    try{await post('/api/routing',{patch:{assignments:{...current,[role]:next}},expected:{assignments:current}});await refresh();}
    catch(e:any){onError(e.message)}
  };
  // Only agents that are set up show: connected, working now, or on this project's team. Add agent reaches the rest.
  const shown=shownAgents(state.providers??[],selected,(state.activeRuns??[]).map((r:any)=>r.agent));
  return <SettingsSection title="Agents">
    <p className="meta">Connect accounts here. Set roles in Team &amp; Roles.{selected && <> <AntButton type="link" onClick={()=>state.openSettings?.('Permissions')}>Review project access</AntButton></>}</p>
    <AgentSignIn addable={state.addableAgents ?? []} onAdd={add} reasons={Object.fromEntries(Object.entries(state.capabilities??{}).map(([id,c]:[string,any])=>[id,c?.blocker]))}/>
    {status && <p className="meta" role="status">{status}</p>}
    <div className="team-members">
      {!shown.length && <p className="meta" role="status">No agents are set up yet. Use Add agent above to connect one.</p>}
      {shown.map((pr:any)=><MemberCard key={pr.id} provider={pr} project={selected} state={state} page={page==='Models & Usage'?page:'Agents'} global
        pages={['Agents','Models & Usage']} onRemove={()=>void remove(pr)} onRoles={(role,on)=>void setRole(pr.id,role,on)}>{panels(pr,true)}</MemberCard>)}
    </div>
  </SettingsSection>;
}

function MemberCard({provider,project,state,page,children,global,pages=agentPages,onRemove,onRoles}:{
  provider:any; project:any; state:any; page:string; global:boolean; pages?:readonly string[];
  children:(panel:string)=>React.ReactNode; onRemove?:()=>void; onRoles?:(role:string,on:boolean)=>void;
}) {
  const id=provider.id as keyof typeof agentLabels;
  const name=provider.name ?? agentLabels[id] ?? id;
  const o:Options|undefined=global?state.routingOptions:project?.routing?.options;
  const [panel,setPanel]=useState(pages.includes(page)?page:'');
  const responsibilities=o?Object.entries(o.assignments).filter(([,ids])=>ids.includes(id)).map(([key])=>key):[];
  const role=(!global&&project?.access?.[id]?.role) || responsibilities.join(' · ') || 'Team member';
  const access=global?provider.state:agentReadiness(state,project,id);
  return <section className="member-card" aria-label={name}>
    <div className="member-heading">
      <h3 className={id}><Icon icon={agentMark(id)}/> {name}</h3>
      {o?.enabled && o.driver===id && <span className="member-lead">Lead</span>}
      <span className="member-state"><span className={provider.ready?'ready':''}/>{provider.state || (provider.ready?'Ready':'Offline')}</span>
      {onRemove && <IconButton className="member-remove" icon={<Icon icon={XIcon} />} label={'Remove '+name} title={'Remove '+name+' from MADS'} onClick={onRemove} />}
    </div>
    {o&&onRoles ? <ToggleChoice className="member-roles" label={name+" responsibilities"} isOn={key=>responsibilities.includes(key)} onToggle={key=>onRoles(key,!responsibilities.includes(key))}
        options={roles.filter(r=>r!=="implementation"||id!=="gpt").map(r=>({key:r,label:r[0].toUpperCase()+r.slice(1)}))}/>
      : <div className="member-role">{role}</div>}
    {access!==provider.state&&<p className="meta">{access}</p>}
    <ToggleChoice className="member-actions" label={name+' settings'} state="expanded" isOn={key=>panel===key} onToggle={key=>setPanel(panel===key?'':key)}
      options={agentPages.flatMap((key,i)=>pages.includes(key)&&!(global&&key==='Permissions')?[{key,label:['Connection','Role & access','Model & usage'][i]}]:[])}/>
    {agentPages.map(key=>pages.includes(key)&&!(global&&key==='Permissions')&&<div className="agent-settings" key={key} hidden={panel!==key}>
      {children(key)}
    </div>)}
  </section>;
}

export function Settings({ state, refresh, onError }: { state: any; refresh: () => Promise<void>; onError: (s: string) => void }) {
  const { g, busy, act, signIn, signInUrl } = useGptSignIn(state, refresh, onError);
  const model: string = g?.selectedModel ?? g?.preferredModel ?? g?.models?.[0]?.slug ?? '';   // the model is chosen in the GPT defaults card
  const [search,setSearch]=useState('');
  const groups=[
    ['Personal',['General','Appearance']],
    ['Agents',['Agents','Team & Roles',...(search.trim()?['Models & Usage']:[])]],
    ['Project',['Projects','Permissions','Rules',...(hasFeature('board')?['Task Board']:[])]],
    ['Automation',[...(hasFeature('automation')?['Automation Settings']:[]),...(hasFeature('scheduling')?['Schedules']:[]),...(hasFeature('jobs')?['Jobs']:[])]],
    ['System',['Privacy & Data','Connector','About']]
  ] as const;
  const names:Record<string,string>={Projects:'Project settings',Permissions:'Project access',Rules:'Agent Instructions & Memory','Automation Settings':'Behavior',Jobs:'Approved jobs',Connector:'Integrations'};
  const terms:Record<string,string>={Rules:'rules notes project memory shared markdown MADS.md AGENTS.md CLAUDE.md agent instructions instruction files guidance team guidance policy',General:'display name owner icon profile color',Appearance:'view font theme dark light windows text size width notifications motion spacing clock composer send enter format markdown source syntax highlighting wrap code line numbers diagrams charts reply details',Permissions:'editing write source access read only sharing folder permissions codex claude gpt',Agents:'agent list connections login sign in account add remove delete codex claude gpt copilot',Connector:'MCP',Schedules:'morning weekly',
    'Team & Roles':'lead agent driver priority preferred agent delegation hand offs agent selection allocation engineering workload fallback responsibilities skills reserve allowance total calls minutes concurrent helpers project defaults reviewer',
    'Automation Settings':'unattended work away owner',Jobs:'commands builds tests','Models & Usage':'allowance limits remaining reset model effort'};
  const searchTerms=search.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const matches=(text:string)=>searchTerms.every(term=>text.toLowerCase().includes(term));
  const match=(id:string)=>matches([names[id],id,terms[id]].join(' '));
  const menuItems=groups.flatMap(([group,pages])=>{
    const found=pages.filter(page=>match(page)||matches(group));
    return found.length?[{type:'group' as const,key:'group:'+group,label:group,children:found.map(page=>({key:page,label:names[page]||page}))}]:[];
  });
  const setTab=(next:string)=>{
    selectTab(next);
    state.openSettings?.(next);
    document.querySelector('main.setup')?.scrollTo(0,0);
  };
  const [localPage,selectTab]=useState<string>(state.settingsPage??'General');
  // Back and sidebar links change the page without resetting the settings project.
  const page=state.openSettings ? state.settingsPage : localPage;
  const tab=page==='Notes'?'Rules':page??'General';
  // MADS-077: Agents lists every agent once (global); Team & Roles keeps the Global/Project tabs for roles.
  const agentsPage=tab==='Agents'||tab==='Models & Usage';
  const liveAgents:string[]=(state.activeRuns??[]).map((r:any)=>r.agent);
  const teamPage=tab==='Team & Roles';
  const [project, setProject] = useState(state.currentProject ?? '');
  const selected = state.projects.find((p:any) => p.id === project) ?? state.projects[0];
  const projects = selected ? [selected] : [];
  const accessProviders = tab==='Permissions' ? state.providers.filter((pr:any)=>selected?.access[pr.id]) : [];
  const firstConnected = accessProviders.find(isConnected);
  // One agent's settings panels, shared by the Agents list and Team & Roles (MADS-077).
  const panels=(pr:any,global:boolean)=>(panel:string)=><>
          {panel==='Agents' && <Connections state={{...state,providers:[pr]}} refresh={refresh} settings/>}
          {panel==='Models & Usage' && <div className="card">{!global&&selected&&<strong>{agentReadiness(state,selected,pr.id)}</strong>}
            <p>{pr.state} · {pr.model||!global&&selected?.models?.routine&&pr.id==='codex'&&selected.models.routine||'Provider default'}</p>
            {selected?.routing?.candidates?.filter((c:any)=>c.id===pr.id).map((c:any)=><div key={c.id}>
              {pr.id==='gpt' && <p>Read-only for files. Usage is estimated from the shared ChatGPT plan.</p>}
              {[c.short,c.week].map((w,i)=><div key={i}>{i?'Weekly':'Short window'} · {remainingText(w)}{w?.reset?' · resets '+new Date(w.reset).toLocaleString():''}</div>)}
            </div>)}
            </div>}
          {panel==='Permissions' && selected?.access[pr.id] &&
            <Sharing provider={pr} p={selected} refresh={refresh} onError={onError} embedded>
              {pr.id==='gpt' ? <p className="meta">GPT can manage tasks and read shared files within its project access.</p>
                : selected.folderless ? <p>Link a project folder to enable editing.</p> : <>
                <p className="meta">{pr.id==='claude'?'Claude':'Codex'} can edit files in <strong>{selected.name}</strong> ({selected.root}) in sessions, Team work and scheduled runs while file access is on. When and what to edit is set in the project instructions (AGENTS.md, CLAUDE.md, MADS.md).</p>
              </>}
            </Sharing>}
          {panel==='Models & Usage' && pr.id==='claude' && <ClaudeDefaults defaults={state.claudeModelDefaults} refresh={refresh}/>}
          {panel==='Models & Usage' && (pr.id==='codex' || pr.id==='gpt') && <AgentDefaults agent={pr.id} state={state} refresh={refresh}/>}
          {panel==='Agents' && pr.id==='gpt' && selected?.access.gpt && <section className="card gpt-card">
            <h2 className="gpt">GPT · uses your ChatGPT plan</h2>
            <p>Sign in directly with OpenAI. This connection uses your ChatGPT plan allowance. Check your account limits before starting work.</p>
            {!g ? <div className="status bad">Not available in this version of MADS.</div> : <>
              {!g.signedIn ? <>
                <div className="status unknown" role="status">{g.signInPending ? 'Waiting for you to finish signing in, in your browser…' : 'Not connected.'}</div>
                <Button className="primary" disabled={!!busy} onClick={signIn}>Sign in with ChatGPT</Button>
                <p className="meta">Opens OpenAI’s sign-in page in your browser. You sign in there and choose whether to let MADS use your plan.</p>
                {g.signInPending && signInUrl && <p className="meta">Page didn’t open? <a href={signInUrl} target="_blank" rel="noopener noreferrer">Open OpenAI’s sign-in page</a></p>}
              </> : <>
                <div className={`status ${g.planUsageGranted ? 'ok' : 'bad'}`} role="status">
                  {g.planUsageGranted ? '✓ Connected' : '! Connected, but MADS is not allowed to use your plan'}
                  {g.account?.email ? ` · ${g.account.email}` : ''}{g.account?.plan ? ` · plan ${g.account.plan}` : ''}
                </div>
                {!g.planUsageGranted && <Button className="primary" disabled={!!busy} onClick={signIn}>Sign in again and allow plan usage</Button>}
                {g.usageExhaustedAt && <div className="status bad">Your ChatGPT plan’s usage for MADS is used up for now (since {new Date(g.usageExhaustedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}). GPT can’t reply until the limit resets. <a href={g.manageUsageUrl} target="_blank" rel="noopener noreferrer">Manage usage</a></div>}
                <div className="row">
                  <Button disabled={!!busy || !g.planUsageGranted} onClick={() => act('models', () => post('/api/gpt/models'))}>{busy === 'models' ? 'Checking…' : g.models ? 'Refresh models' : 'Find available models'}</Button>
                  {g.models && <Button className="primary" disabled={!!busy || !model} onClick={() => act('test', () => post('/api/gpt/test', { model }))}>{busy === 'test' ? 'Testing…' : 'Send a test message'}</Button>}
                </div>
                {g.models && !g.preferredModel && <p className="meta warn">GPT-6.3 Astra isn’t available on your account. Choose another model in GPT defaults.</p>}
                {g.models?.length === 0 && <p className="meta warn">No models are available on this account. Check your ChatGPT plan, then select Refresh models.</p>}
                {g.lastTest && <div className={`status ${g.lastTest.ok ? 'ok' : 'bad'}`} role="status">
                  {g.lastTest.ok ? `✓ ${g.lastTest.model} answered “${g.lastTest.text}” in ${(g.lastTest.ms / 1000).toFixed(1)} s, on your ChatGPT plan.`
                    : `! Test failed: ${g.lastTest.detail} (code: ${g.lastTest.code}). Try again or choose another model.`}</div>}
                <div className="row">
                  <a href={g.manageUsageUrl} target="_blank" rel="noopener noreferrer">Manage usage</a>
                  <span className="spacer" />
                  <Button className="danger" disabled={!!busy} onClick={() => act('signout', () => post('/api/gpt/signout'))}>Sign out</Button>
                </div>
              </>}
              {g.lastError && <p className="meta warn">GPT could not connect. Sign in again or choose another agent.</p>}
              {!g.signedIn && (g.optedOut
                ? <p className="meta">You chose to use only the ChatGPT Work handoff. <Button onClick={() => act('optout', () => post('/api/gpt/optout', { optOut: false }))}>Undo</Button></p>
                : <p className="meta">Prefer not to use GPT? <Button onClick={() => act('optout', () => post('/api/gpt/optout', { optOut: true }))}>Use the Work handoff only</Button></p>)}
              <p className="meta">Your sign-in is saved on this computer. To disconnect from OpenAI’s side: ChatGPT → Settings → Security and login → Login connections.</p>
            </>}
          </section>}
          </>;
  return <main className="main setup" aria-label="Settings">
    <header className="topic"><h1>Settings</h1>
      {state.release?.version && <span className="meta" title="Settings → About lists installed builds">Version {state.release.version}{state.currentBuild?.commit && <> · build <code>{String(state.currentBuild.commit).slice(0,7)}</code></>}</span>}
      {selected && !teamPage && !agentsPage && !['General','Appearance','About','Connector'].includes(tab) && <label>Project <Pick label="Project" value={selected.id} onPick={setProject} wide options={state.projects.map((p:any) => ({ value: p.id, label: p.name }))} /></label>}
    </header>
    <SettingsLayout page={teamPage||agentsPage?tab:tab+selected?.id} navigation={<>
        <TextInput type="search" aria-label="Search settings" placeholder="Search settings" value={search} onChange={e=>setSearch(e.target.value)}
          onKeyDown={e=>{
            if (e.nativeEvent.isComposing) return;
            if (e.key==='Escape' && search) { e.stopPropagation(); setSearch(''); }
            if (e.key==='Enter' && search.trim() && menuItems.length) setTab(menuItems[0].children[0].key);
          }}/>
        <Menu mode="inline" selectedKeys={groups.flatMap(([,pages])=>pages).filter(page=>tab===page||(!search.trim()&&agentsPage&&page==='Agents'))}
          onClick={e=>setTab(e.key)} items={menuItems}/>
        {!menuItems.length && <p role="status">No matches. Try “theme” or “model”, or press Esc to clear.</p>}
      </>}>
        {tab === 'Projects' && <Projects key={selected?.id} p={selected} state={state} refresh={refresh} onError={onError}/>}
        {tab === 'About' && <About state={state}/>}
        {tab==='Permissions' && selected && <SettingsSection title="Project access">
          <p>Choose who can reply in <strong>{selected.name}</strong> and what each agent can see. Changes take effect immediately.</p>
          {accessProviders.map((pr:any)=>
            <Sharing key={selected.id+pr.id} p={selected} provider={pr} refresh={refresh} onError={onError} showAccess expanded={pr===firstConnected}/>)}
          <AntButton onClick={()=>setTab('Agents')}>Manage agent connections</AntButton>
        </SettingsSection>}
        {tab === 'Privacy & Data' && selected && <Privacy key={selected.id} p={selected} state={state} refresh={refresh} onError={onError}/>}
        {tab==='Appearance' && <ViewSettings/>}
        {tab === 'General' && <>
        <OwnerName state={state} refresh={refresh} onError={onError} />
        <MaxSessions state={state} refresh={refresh} onError={onError} />
        <ProjectSlots state={state} refresh={refresh} onError={onError} />
        <AccessPanel access={state.appAccess}/>
        </>}
        {teamPage && <TeamSettings label={Object.fromEntries((state.providers ?? []).filter((provider:{name?:string})=>provider.name).map((provider:{id:string;name:string})=>[provider.id,provider.name]))} key={tab} project={selected} projects={state.projects} onProject={setProject}
          shown={(p:any)=>shownAgents(state.providers??[],p,liveAgents).map((x:any)=>x.id)}
          startGlobal={tab==='Team & Roles'&&project===state.currentProject} global={state.routingOptions} save={async data=>{
          const options=await post<Options>('/api/routing',data);
          await refresh();
          return options;
        }}>
          {global=><div className="team-members" key={global?"global":"project-"+selected?.id}>
          {shownAgents(state.providers??[],global?null:selected,liveAgents).map((pr:any) => <MemberCard key={pr.id} provider={pr} project={selected} state={state} page={tab} global={global} pages={global?[]:['Permissions']}>
          {panels(pr,global)}
          </MemberCard>)}
          </div>}
        </TeamSettings>}
        {agentsPage && <AgentsPage state={state} refresh={refresh} onError={onError} selected={selected} page={tab} panels={panels}/>}
        {tab === 'Rules' && <section className="card">
          <h2>Agent Instructions &amp; Memory</h2>
          <p className="meta">MADS sends Team guidance with every turn. Agents can read the rest of MADS.md as needed. Codex loads AGENTS.md and Claude Code loads CLAUDE.md. Manage access in Privacy &amp; Data.</p>
          {projects.map((p: any) => <AgentInstructions key={p.id} p={p} onError={onError} shown={shownAgents(state.providers??[],p,liveAgents).map((x:any)=>x.id)} />)}
        </section>}
        {pro && <pro.SettingsPages tab={tab} state={state} projects={projects} selected={selected} refresh={refresh} onError={onError}/>}
        {tab === 'Connector' && <>
        <ConnectorSetup onError={onError} />
        </>}
    </SettingsLayout>
  </main>;
}
