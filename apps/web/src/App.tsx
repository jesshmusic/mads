import { decisionCount, pendingDecisions, waitingOnRun, type Decision } from './pendingDecisions.ts';
import { shownAgents } from './agentFilter.ts';
import { pro, boardChanged } from './proUi.ts';
import {hasFeature,setFeatures} from './features.ts';
import { confirmDialog, Modal } from './dialogs.tsx';
import { Dialog } from './ui/Dialog.tsx';
import { Alert, Button, Input, Popover as InfoPopover } from 'antd';
import { Tip } from './ui/Tip.tsx';
import {FeedbackDialog,type FeedbackTarget} from './FeedbackDialog.tsx';
import {Files,deleteShared} from './Files.tsx';
import { PaneResize } from './ui/PaneResize.tsx';
import { Popover,Notice,closePopoverOnEscape,usePopoverDismiss } from './Controls.tsx';
import { MadsLogo, MadsWordmark } from './logo/MadsLogo.tsx';
import { remainingPercent,agentReadiness,assessAgent } from './readiness.ts';
import { epochMs, resetLabel } from './resetTime.ts';
import { teamCommand, checkedChange, proposalBody, labels, type Change } from '../../broker/src/teamChanges.ts';
import { type Options, type Driver, type Preview, previewRoute,capacity,legacyQuoteSequence } from '../../broker/src/routing.ts';
import { diagnose } from '../../broker/src/diagnostics.ts';
import { useAgentModel } from './agentModel.ts';
import { lineText, shortModel, summaryLabel } from './modelSummary.ts';
import type { RunActivity, RunConfiguration } from '../../broker/src/contracts.ts';
import { mentionFragment, resolveMentions } from './recipients.ts';
import { billingLabel, ReportResponse } from './Privacy.tsx';
import { createContext, useCallback, useContext, useLayoutEffect, memo, useSyncExternalStore, useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { seenReply } from './listOrder.ts';
import { WorkspaceTabs } from './Workspace.tsx';
import { activeProduction, sessionProduction, statusLabel, type Production, type ProductionData } from './WorkspaceData.tsx';
import { appendDecision, decisionsIn } from './decisions.ts';
import { savedDrafts, askedFrom } from './drafts.ts';
import { remarkBreaks, chatOrder } from './chatText.ts';
import { stripOperationBlocks, streamingView, noticeLine } from './chatBlocks.ts';
import { AgentAccessAction, NewChatDialog } from './NewChatDialog.tsx';
import { emptyState, reducer, LiveFeed, type Msg } from './transcriptState.ts';
import { RichContent } from './content/RichContent.tsx';
import { AnnotateDialog } from './content/annotation/AnnotateDialog.tsx';
import { MarkdownComposer, type ComposerEditorHandle } from './content/composer/MarkdownComposer.tsx';
import { AttachmentMenu, type Att } from './AttachmentMenu.tsx';
import { ContinueDialog, CheckpointDialog, EarlierHistory, ChatSearch, type Checkpoint } from './LongChat.tsx';
import { Pick } from './ui/Pick.tsx';
import { IconButton } from './ui/IconButton.tsx';
import { inChat } from './chatTeam.ts';
import remarkGfm from 'remark-gfm';
/** GitHub-style Markdown (tables, strikethrough, task lists, bare links), as agents write it. */
const GFM = [remarkGfm, remarkBreaks];
import { bootstrap, get, post, subscribe, download, host, upload, blobUrl, filePreviewBlob, offlineText } from './api.ts';
import { Setup } from './Setup.tsx';
import { parseQuestions, answerText, isAnswer, withdrawnMessages, ANSWER_PREFIX, QUESTION_TTL_MS, type Question } from './questions.ts';
import { Icon, BackButton, ownerIconDef, agentMark, type IconSpec } from './icons.tsx';
import { setTitleBarText, useTitleBarSlot } from './TitleBar.tsx';
import { createPortal, flushSync } from 'react-dom';
import { MessageSquarePlusIcon, ArrowUpIcon, PencilIcon } from 'lucide-react';
import { ArrowDownIcon, ArrowLeftRightIcon, BookmarkPlusIcon, BriefcaseIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, CircleHelpIcon, ClockIcon, CopyIcon, FileIcon, FileOutputIcon, FlagIcon, FolderIcon, GaugeIcon, GitBranchIcon, InfoIcon, KanbanIcon, MessageSquareIcon, Minimize2Icon, PinIcon, RefreshCwIcon, ReplyIcon, SearchIcon, SendHorizontalIcon, SettingsIcon, SquareIcon, SquarePenIcon, CirclePauseIcon, PlayIcon, PaperclipIcon, PanelLeftOpenIcon, PanelLeftCloseIcon, PanelRightOpenIcon, PanelRightCloseIcon, PanelTopOpenIcon, PanelTopCloseIcon, WorkflowIcon, TriangleAlertIcon, UserIcon, XIcon, ZapIcon } from 'lucide-react';
import { useView, viewNow, timeText, legacyClaudeModelPreferences, enterSendsNow } from './view.ts';
import { Wizard } from './Wizard.tsx';
import { QuickStart } from './QuickStart.tsx';
import { InstructionSetup } from './InstructionSetup.tsx';
import { useGptSignIn } from './useGptSignIn.ts';
import { lazy, Suspense } from 'react';
import { ConversationRows } from './ConversationList.tsx';
import { Switcher } from './Switcher.tsx';

type Agent = string;
const LIVE: Agent[] = ['claude', 'codex', 'gpt'];
type Mode = 'direct' | 'independent' | 'discussion';
interface Exchange { id: string; conversation_id: string; status: string; folder: string; request_sha: string; response_sha: string | null; candidate_sha?: string | null; detail: string | null; created_at: string }

const Settings = lazy(() => import('./Settings.tsx').then(m => ({ default: m.Settings })));
/** The project uses the Task Board, and this app has it. */
const boardOn = (project: any) => !!pro && hasFeature('board') && project?.boardSource?.enabled !== false;
const NAMES: Record<string, string> = { owner: 'You', claude: 'Claude', codex: 'Codex', gpt: 'GPT', copilot: 'Copilot', chatgpt: 'ChatGPT Work', system: 'MADS' };
/** Each sender's mark next to their name (brand logos are Font Awesome Free brand icons). */
/** The owner's mark follows Settings > You; every other sender uses agentMark. */
let ownerMark: IconSpec = UserIcon;
const markOf = (id: string): IconSpec => id === 'owner' ? ownerMark : agentMark(id);
/** Your colors from Settings > You, as CSS variables (empty = the theme's default). */
function applyOwnerTheme(t?: { name?: string; icon?: string; tint?: string }) {
  const r = document.documentElement.style;
  for (const [k, v] of [['--owner-name', t?.name], ['--owner-icon', t?.icon], ['--owner-tint', t?.tint]] as const) { if (v) r.setProperty(k, v); else r.removeProperty(k); }
}
/** The project's branch (git) or stream/workspace (Perforce) and how many files have changed; checked in the background. */
function VcsLine({ projectId, conversationId, lead }: { projectId: string; conversationId?: string; lead?: string }) {
  const [open, setOpen] = useState(false);
  const [s, setS] = useState<{ kind: string; branch?: string; changes?: number | null; error?: string; checking?: boolean; at?: string } | null>(null);
  useEffect(() => {
    let live = true; setS(null);
    const load = () => get(`/api/projects/${projectId}/vcs`).then(r => { if (live) setS(r); }).catch(() => {});
    void load(); const iv = setInterval(load, 15_000); const onFocus = () => void load(); window.addEventListener('focus', onFocus);
    return () => { live = false; clearInterval(iv); window.removeEventListener('focus', onFocus); };
  }, [projectId]);
  if (!s || !['git','perforce'].includes(s.kind)) return null;
  const name = s.kind === 'git' ? 'Git' : 'Perforce';
  const changes = s.changes === undefined || s.changes === null ? (s.checking ? 'counting…' : '') : s.changes === 0 ? 'no changes' : `${s.changes} change${s.changes === 1 ? '' : 's'}`;
  const when = s.at ? `, checked ${new Date(s.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : '';
  const title = s.error ? `${name}: ${s.error}` : `${name}: ${s.branch ?? ''}${changes ? ` · ${changes}` : ''}${when}`;

  return <div className="vcs-wrap">
    <Button className={`vcs-line ${s.changes ? 'dirty' : ''}`} title={title + (s.kind === 'git' ? ' · delivery' : ' · changed files')} aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon icon={GitBranchIcon} /><strong>{name}</strong>
      <span className="vcs-branch">{s.error ? 'Status unavailable' : s.branch}</span>
      {!s.error && changes && <span className="vcs-changes">{changes}</span>}
      <Icon icon={open ? ChevronDownIcon : ChevronRightIcon} />
    </Button>
    {open && s.error && <p className="meta warn" role="status">{s.error}</p>}
    {open && s.kind === 'git' && <Delivery projectId={projectId} conversationId={conversationId} lead={lead} />}
    {open && <Changes projectId={projectId} perforce={s.kind === 'perforce'} />}
  </div>;
}

/** UC07: the working tree's changed files, each with every label MADS observed (before agents started, changed by an
 *  agent). File-level only: no line authorship is inferred. */
function Changes({ projectId, perforce = false }: { projectId: string; perforce?: boolean }) {
  const [files, setFiles] = useState<{ path: string; status: string; added?: number | null; removed?: number | null; labels?: string[] }[] | null>(null);
  const [error, setError] = useState('');
  // Refreshed while open (agents edit and commit meanwhile): one request at a time, none after the list closes.
  useEffect(() => {
    let live = true, busy = false;
    const load = () => { if (busy) return; busy = true;
      get(`/api/projects/${projectId}${perforce ? '/p4' : '/git'}/changes`).then((r: any) => { if (live) { setFiles(r.files); setError(''); } }, (e: any) => { if (live) setError(e.message); }).finally(() => { busy = false; }); };
    load(); const t = setInterval(load, perforce ? 60_000 : 10_000);   // the Perforce preview scans the whole workspace
    return () => { live = false; clearInterval(t); };
  }, [projectId, perforce]);
  return <details className="changes" open>
    <summary className="meta">Changes{files ? ` · ${files.length} file${files.length === 1 ? '' : 's'}` : ''}</summary>
    {error ? <div className="meta warn">{error}</div> : !files ? <div className="meta">Checking for changes…</div> : !files.length ? <div className="meta">No local changes.</div> :
      <ul className="plain">{files.map(f => <li key={f.path}>
        <code>{f.path}</code>{f.added != null && <span className="meta"> +{f.added} −{f.removed}</span>}
        <div className="meta">{f.labels?.length ? f.labels.join(' · ') : perforce ? f.status : f.status === '??' ? 'New file' : 'Changed'}</div></li>)}</ul>}
  </details>;
}

type Upstream = { status: 'pushed' | 'ahead' | 'behind' | 'diverged' | 'no-upstream' | 'detached' | 'unknown'; branch?: string; upstream?: string; ahead?: number; behind?: number; detail?: string; at: string };
const UPSTREAM_TEXT: Record<Upstream['status'], string> = {
  pushed: 'Pushed · branch matches upstream', ahead: 'Push pending', behind: 'Behind upstream: pull before pushing',
  diverged: 'Diverged: both sides have new commits', 'no-upstream': 'No upstream', detached: 'No branch checked out', unknown: 'Status unknown',
};
/** UC26: the branch against its refreshed upstream, and the owner's push approval. MADS never pushes: Approve push sends
 *  the owner's OK to the chat's lead, which pushes; "Pushed" shows only when Git says the tips match. */
function Delivery({ projectId, conversationId, lead }: { projectId: string; conversationId?: string; lead?: string }) {
  const [u, setU] = useState<Upstream | null>(null);
  const [busy, setBusy] = useState(false), [confirm, setConfirm] = useState(false), [note, setNote] = useState('');
  const refresh = useCallback(() => { setBusy(true); setNote(''); post(`/api/projects/${projectId}/git/upstream`, {}).then(setU, (e: any) => setU({ status: 'unknown', detail: e.message, at: new Date().toISOString() })).finally(() => setBusy(false)); }, [projectId]);
  useEffect(refresh, [refresh]);
  const approve = async () => {
    if (!u || !conversationId || !lead) return;
    const body = `I approve pushing ${u.branch} to ${u.upstream} (${u.ahead} commit${u.ahead === 1 ? '' : 's'} ahead, checked ${new Date(u.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}). Push it, with no force.`;
    try { await post(`/api/conversations/${conversationId}/messages?queue=send`, { body, recipients: [lead], mode: 'direct', idempotencyKey: 'push-' + u.at }); setConfirm(false); setNote(`Sent to ${NAMES[lead] ?? lead}. Refresh after the push to see Pushed.`); }
    catch (e: any) { setNote(e.message); }
  };
  const canPush = u?.status === 'ahead';
  return <div className="delivery" role="group" aria-label="Delivery">
    <div className="meta">Delivery / Git</div>
    {!u ? <div className="meta">Refreshing upstream…</div> : <>
      <strong className={`delivery-status ${u.status}`}>{confirm ? `Push ${u.branch} to ${u.upstream}?` : UPSTREAM_TEXT[u.status]}</strong>
      {u.branch && <div className="meta">{u.branch}{u.upstream ? ` → ${u.upstream}` : ''}</div>}
      {u.detail ? <div className="meta">{u.detail}</div> :
        u.ahead != null && u.behind != null && u.status !== 'pushed' &&
          <div className="meta">{u.ahead} ahead, {u.behind} behind</div>}
    </>}
    <div className="row">
      {canPush && !confirm && <Button type="primary" className="primary" disabled={busy || !conversationId || !lead} title={!conversationId ? 'Open a session to send the approval to its lead' : undefined} onClick={() => setConfirm(true)}>Review push</Button>}
      {canPush && confirm && <><Button type="primary" className="primary" onClick={() => void approve()}>Approve push</Button><Button onClick={() => setConfirm(false)}>Cancel</Button></>}
      {!confirm && <Button disabled={busy} onClick={refresh}>{busy ? 'Refreshing…' : 'Refresh'}</Button>}
    </div>
    {confirm && <div className="meta">Approving sends your OK to {NAMES[lead ?? ''] ?? lead}, which pushes. Pushed shows only from Git.</div>}
    {note && <div className="meta" role="status">{note}</div>}
  </div>;
}
function studioQuestion(message: Msg): boolean {
  const p = JSON.parse(message.provenance || '{}');
  return message.sender === 'system' && !!(p.agentRemoval);
}

function messageAuthor(message: Msg): string {
  return JSON.parse(message.provenance || '{}').agentName ?? NAMES[message.sender] ?? message.sender;
}
function Who({ sender, label }: { sender: string; label?: string }) {
  return <span className={`who ${sender}`}>{sender === 'system' ? <img src="/mads-small.svg" alt="" className="who-mark who-logo" /> : <Icon icon={markOf(sender)} className="who-mark" />}{label ?? NAMES[sender] ?? sender}</span>;
}
const STATUS_TEXT: Record<string, string> = {
  queued: 'queued', streaming: 'replying', completed: '', interrupted: 'interrupted', failed: 'failed',
  awaiting_handoff: 'waiting for your handoff', imported: 'imported', cancel_uncertain: 'may still be running',
};

function lastSelection(key:'project'|'chat'):string|null {
  try{return JSON.parse(localStorage.getItem('mads-last-workspace')||'null')?.[key]??null}catch{return null}
}

type DraftValues = {autoChoice?:boolean;text:string; atts:Att[]; replyTo:Msg|null; recips:Agent[]; mode:Mode};
type Resend = { source: Msg; saved: DraftValues; sendError?:string; quoteSource?: string };
type Draft = DraftValues & { resend?: Resend };
const hasDraft = (d?: Draft) => !!(d?.text?.trim() || d?.atts?.length || d?.replyTo || d?.resend);
type QueueEdit = {id:string;body:string;error?:string};
type RoutingAction = {key:string;label:string;url:string;payload:object};
type RoutingFailure = {action:RoutingAction;error:string};
type SessionRefresh = {id:string;agent:Agent;status:'pending'|'applying'|'effective'|'failed';detail?:string};
type SessionActionFailure = {detail:string;clear?:string};
const queueEdits=new Map<string,QueueEdit>();
// A response can arrive after leaving and returning to the same conversation.
type RouteState = {errors:Record<string,RoutingFailure>;busy:Record<string,boolean>};
const emptyRoutes:RouteState={errors:{},busy:{}};
const routes=new Map<string,RouteState>();
const routeListeners=new Set<()=>void>();
function subscribeRoutes(listener:()=>void){
  routeListeners.add(listener);
  return ()=>{routeListeners.delete(listener);};
}
function setRouteState(conv:string,next:RouteState){
  if(Object.keys(next.errors).length || Object.keys(next.busy).length)routes.set(conv,next);
  else routes.delete(conv);
  routeListeners.forEach(notify=>notify());
}
const sessionActionFailures=new Map<string,Record<string,SessionActionFailure>>();
const pendingSends=new Map<string,{identity:string;key:string;error?:string}>();

function releasePreviews(atts:Att[]) {
  for (const a of atts) if (a.preview) URL.revokeObjectURL(a.preview);
}

type ReleaseNotes={version:string;notes:{title:string;detail:string}[];unseen?:boolean};
export function ReleaseDialog({release,close}:{release:ReleaseNotes&{history?:ReleaseNotes[]};close:()=>void}) {
  const all=release.history?.length ? release.history : [release];
  const fresh=all.filter(r=>r.unseen || r.version===release.version), earlier=all.filter(r=>!fresh.includes(r));
  const entry=(r:ReleaseNotes)=><section key={r.version} aria-label={'Version '+r.version}><h3>Version {r.version}</h3>
    <dl>{r.notes.map(note=><div key={note.title}><dt>{note.title}</dt><dd>{note.detail}</dd></div>)}</dl></section>;
  return <Dialog title="What's new" onClose={close} className="release-dialog" width={544}
    footer={<Button type="primary" className="primary" autoFocus onClick={close}>Got it</Button>}>
    <div className="release-notes">
      {fresh.map(entry)}
      {!!earlier.length && <details><summary>Earlier versions</summary>{earlier.map(entry)}</details>}
    </div>
  </Dialog>;
}

export function App() {
  // Drafts survive a reload (UC13/UC25): kept in localStorage without previews. During a resend the original unsent
  // draft (parked in resend.saved) is what is kept, not the temporary resend text.
  // A keystroke only affects the rail when a draft first appears or disappears.
  const [, refreshDrafts] = useReducer((n:number) => n + 1, 0);
  const [drafts] = useState(()=>savedDrafts<Draft>(d=>{ const {resend,atts,...v}=(d.resend?.saved ?? d) as Draft; return {...v,atts:atts.map(({preview,...a})=>a)}; },
    undefined, { onChange: (prev, next) => { if (hasDraft(prev) !== hasDraft(next)) refreshDrafts(); } }));
  const isDraft = (id:string) => hasDraft(drafts.get(id));
  const [authed, setAuthed] = useState<'pending' | 'yes' | 'no' | 'restarted'>('pending');
  useEffect(() => { const f = () => {if(!previewMode)setAuthed('restarted')}; addEventListener('studio-signed-out', f); return () => removeEventListener('studio-signed-out', f); }, []);
  const [state, setState] = useState<any>(null);
  useEffect(()=>{
    if (!state) return;
    const ids = new Set(state.conversations.map((c:any)=>c.id));
    for (const [id, draft] of drafts) if (!ids.has(id)) {
      releasePreviews(draft.atts);
      drafts.delete(id);
    }
  },[state,drafts]);
  const [conv, setConv] = useState<string | null>(()=>lastSelection('chat'));
  const [focusMsg, setFocusMsg] = useState<{conv:string;seq:number;nonce:number}|null>(null);
  const focusNonce = useRef(0);
  const [view, setView] = useState<'chat' | 'board' | 'work' | 'files' | 'capabilities' | 'production' | 'setup' | 'settings'>('chat');
  const [focusTask, setFocusTask] = useState<string | null>(null);
  const firstRunShown = useRef(false);
  const [showRelease,setShowRelease]=useState(false);
  const startupChecked=useRef(false);
  useEffect(()=>{
    if (!state || startupChecked.current) return;
    startupChecked.current=true;
    if (state.projects.length && state.release?.unseen) setShowRelease(true);
  },[state]);
  const [projectId, setProjectId] = useState<string | null>(()=>lastSelection('project'));
  const [creating, setCreating] = useState<'project'|'chat'|'quick'|null>(null);
  const [instructionSetup, setInstructionSetup] = useState<{ project: string; chat: string | null; automated: boolean } | null>(null);
  const [editTeam,setEditTeam]=useState<string>();
  const [newChat,setNewChat]=useState(false);   // hooks stay above the early returns below
  const barId=instructionSetup?.project??projectId;   // during onboarding the bar names the project being set up, not the previously open one
  const barTitle=creating?'':state?.projects?.find((p:any)=>p.id===barId)?.name??'';
  useEffect(()=>setTitleBarText(barTitle),[barTitle]);   // the desktop title bar names the open project
  const barSlot=useTitleBarSlot();
  const [err, setErr] = useState('');
  // MADS-053: questions waiting for the owner, across projects. The Attention bell lists them (UC11).
  const pendingQuestions:PendingQuestion[]=state?.pendingQuestions??[];
  // Expiry raises no event: reload when the oldest open question runs out.
  useEffect(()=>{
    if(!state?.pendingQuestions?.length)return;
    const next=Math.min(...state.pendingQuestions.map((q:PendingQuestion)=>Date.parse(q.at)))+QUESTION_TTL_MS;
    const t=setTimeout(()=>void loadState(),Math.max(5000,next-Date.now()+1000));
    return ()=>clearTimeout(t);
  },[state]);
  // Owner, 2026-12-17: a question waiting in another chat opens as a popup over the current view; Open chat goes there.
  useEffect(()=>{ const on=(e:Event)=>setErr(String((e as CustomEvent).detail)); window.addEventListener('mads:error',on); return ()=>window.removeEventListener('mads:error',on); },[]);
  useEffect(() => { if (!err || err === offlineText) return; const t = setTimeout(() => setErr(''), 12_000); return () => clearTimeout(t); }, [err]);   // notices clear themselves
  const stateRequest = useRef({next:0,applied:0});
  const loadState = async () => {
    const request=++stateRequest.current.next;
    try{
      const st=await get('/api/state');
      if ('claudeModelDefaults' in st) {
        for (const {keys, ...entry} of legacyClaudeModelPreferences(st.conversations)) {
          const saved = await post<{preferences: {model?: string; effort?: string}}>('/api/claude/model-preferences',{...entry,migrate:true});
          if (entry.conversation) st.claudeConversationModels[entry.conversation] = saved.preferences;
          else st.claudeModelDefaults = saved.preferences;
          keys.forEach(key => localStorage.removeItem(key));
        }
      }
      if(request<stateRequest.current.applied)return;
      stateRequest.current.applied=request;
      for (const provider of st.providers ?? []) if (provider.name) NAMES[provider.id]=provider.name;
      NAMES.owner=st.owner?.name||'You';
      ownerMark=st.owner?.icon?ownerIconDef(st.owner.icon):UserIcon;
      applyOwnerTheme(st.owner?.theme);
      setFeatures(st.features);
      setState(st);setErr(x=>x===offlineText?'':x);
      return st;
    }catch(e:any){if(request>=stateRequest.current.applied)setErr(e.message);}
  };

  const refresh=async()=>{await loadState()};
  const confirmWorkspace=async(project:string,chat:string)=>{
    const latest=await loadState();
    if(!latest?.projects.some((p:any)=>p.id===project) ||
       !latest.conversations.some((c:any)=>c.project_id===project && c.id===chat))
      throw Error('Could not open the saved session.');
  };

  const previewMode=typeof document!=='undefined' && (document.title.startsWith('Interactive preview · MADS') || document.title.startsWith('Preview · MADS'));
  useEffect(()=>{
    let alive=true,timeout:number|undefined;
    const connect=async()=>{
      const ok=await bootstrap().catch(()=>false);
      if(!alive)return;
      if(ok){setAuthed('yes');void refresh()}
      else if(previewMode){setAuthed('pending');timeout=window.setTimeout(connect,1200)}
      else setAuthed('no');
    };
    const reconnect=()=>{if(previewMode)void connect()};
    window.addEventListener('studio-signed-out',reconnect);
    void connect();
    return ()=>{alive=false;clearTimeout(timeout);window.removeEventListener('studio-signed-out',reconnect)};
  },[]);
  useEffect(() => { if (authed !== 'yes') return; const iv = setInterval(refresh, 8000); return () => clearInterval(iv); }, [authed]);
  useEffect(() => { if (state?.projects?.length && !state.projects.some((p:any)=>p.id===projectId)) setProjectId(state.projects[0].id); }, [state, projectId]);
  useEffect(()=>{
    if (!state || !projectId || !state.projects.some((p:any)=>p.id===projectId))return;
    if(conv&&!state.conversations.some((c:any)=>c.id===conv&&c.project_id===projectId))return;
    try{localStorage.setItem('mads-last-workspace',JSON.stringify({project:projectId,chat:conv}))}catch{}
  },[state,projectId,conv]);
  const [railOpen,setRailOpen]=useState(false);
  // Quick switcher (Ctrl+K) and the previous chat per project, kept for this session (conversation list, 2026-12-17).
  const [finding,setFinding]=useState(false);
  const previousChat=useRef(new Map<string,string>()), lastChat=useRef<{project:string;conv:string|null}|null>(null);
  useEffect(()=>{
    const last=lastChat.current;
    if(last?.conv && last.project===projectId && last.conv!==conv)previousChat.current.set(last.project,last.conv);
    lastChat.current={project:projectId??'',conv};
  },[projectId,conv]);
  const [settingsPage,setSettingsPage]=useState('General');
  // Track in-app destinations only. Refreshes and invalidated selections
  // never push entries or navigate outside this window.
  type Screen={project:string;chat:string|null;view:typeof view;page:string;task:string|null};
  const history=useRef<Screen[]>([]), screen=useRef<Screen|null>(null);
  const [hasBack,setHasBack]=useState(false);
  useEffect(()=>{
    if(!projectId || !state?.projects.some((p:any)=>p.id===projectId))return;
    const chats=state.conversations.filter((c:any)=>c.project_id===projectId);
    if(chats.length?!chats.some((c:any)=>c.id===conv):conv)return;
    const next={project:projectId,chat:conv,view,page:view==='settings'?settingsPage:'',task:view==='board'?focusTask:null};
    const previous=screen.current;
    if(previous && JSON.stringify(previous)!==JSON.stringify(next)){
      history.current.push(previous);
      if(history.current.length>100)history.current.shift();
    }
    screen.current=next;
    setHasBack(!!history.current.length);
  },[projectId,conv,view,settingsPage,focusTask,state]);
  const back=()=>{
    while(history.current.length){
      const to=history.current.pop()!;
      if(!state.projects.some((p:any)=>p.id===to.project&&(to.view!=='board'||boardOn(p))) ||
        (to.chat&&!state.conversations.some((c:any)=>c.id===to.chat&&c.project_id===to.project)))continue;
      screen.current=null;
      setProjectId(to.project);setConv(to.chat);setView(to.view);setFocusTask(to.task);
      if(to.page)setSettingsPage(to.page);
      break;
    }
    setHasBack(!!history.current.length);
  };
  useEffect(()=>{
    const keyboard=(e:globalThis.KeyboardEvent)=>{
      if((e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&e.key.toLowerCase()==='k'&&!e.defaultPrevented&&!creating&&!document.querySelector('dialog[open]')){
        e.preventDefault();setFinding(true);return;
      }
      if(!e.altKey||e.key!=='ArrowLeft'||e.ctrlKey||e.shiftKey||e.metaKey||e.defaultPrevented||creating)return;
      const modal=document.querySelector('dialog[open]');
      if(modal){e.preventDefault();modal.querySelector<HTMLButtonElement>('.task-back')?.click();return}
      if(hasBack){e.preventDefault();back()}
    };
    const restore=(event:Event)=>{
      const chat=state?.conversations.find((c:any)=>c.id===(event as CustomEvent).detail);
      if(!chat){setErr('This session is no longer available.');return}
      setProjectId(chat.project_id);setConv(chat.id);setFocusTask(null);setView('chat');
    };
    window.addEventListener('keydown',keyboard);
    window.addEventListener('mads-open-conversation',restore);
    return ()=>{window.removeEventListener('keydown',keyboard);window.removeEventListener('mads-open-conversation',restore)};
  });
  const openSettings=(page:string)=>{setSettingsPage(page);setView('settings');};
  useEffect(() => {
    if (!state || firstRunShown.current) return;
    if (!state.projects.length && !state.appAccess.canStart) {setView('setup');return}
    firstRunShown.current = true;
    if (!state.projects.length) setCreating('quick');
  }, [state]);
  useEffect(() => {
    const mine = (state?.conversations ?? []).filter((c: any) => c.project_id === projectId);
    if (projectId && (!conv || !mine.some((c: any) => c.id === conv))) setConv((mine.find((c: any) => !c.archived) ?? mine[0])?.id ?? null);
  }, [state, conv, projectId]);

  if (authed === 'pending' || (previewMode && authed!=='yes')) return <div className="center-note">Connecting to MADS…</div>;
  if (authed !== 'yes' && host) return <div className="center-note signin"><h1>Reconnect to <MadsWordmark /></h1><p>Your session ended. Your saved chats are still on this device.</p><Button onClick={()=>location.reload()}>Reconnect</Button></div>;
  if (authed !== 'yes') return <div className="center-note signin"><h1>Open a new launch link</h1><p>This browser tab is not signed in. Create a new one-time link where MADS is running (npm run open), then open it.</p></div>;
  if (!state) return <div className="center-note">Loading…</div>;
  const setup = <Welcome state={state} refresh={refresh} onStart={setCreating} onReturn={()=>setView('chat')}/>;
  const offerInstructionSetup=(id:string,chat:string|null,automated=false)=>{
    setCreating(null);
    setInstructionSetup({project:id,chat,automated});
  };
  if (creating) return <CreateWorkspace mode={creating} confirmWorkspace={confirmWorkspace} state={state} refresh={refresh} preview={previewMode}
    onCancel={()=>setCreating(null)} onPreviewDone={()=>{setCreating(null);setView('chat')}}
    onDone={offerInstructionSetup}/>;
  if(instructionSetup){
    const p=state.projects.find((item:any)=>item.id===instructionSetup.project);
    if(!p)return <div className="center-note">
      <p>The project could not be opened.</p>
      <Button onClick={()=>void refresh()}>Retry</Button>
      <Button onClick={()=>setInstructionSetup(null)}>Close</Button>
    </div>;
    const lead=p.routing?.options?.driver;
    const available=LIVE.filter(id=>{
      const access=p.access?.[id];
      return access?.enabled && access.share && (id==='gpt'||p.folderless||access.files) &&
        state.providers.some((provider:any)=>provider.id===id && provider.ready);
    });
    const id=lead && lead!=='auto' ? available.find(candidate=>candidate===lead) : available[0];
    const guide=id ? {id,name:NAMES[id],canSave:id!=='gpt' && !p.folderless && p.access[id].files} : undefined;
    const finish=(chat:string|null)=>{
      setProjectId(p.id);setConv(chat);setFocusTask(null);setInstructionSetup(null);
    };
    return <InstructionSetup key={p.id} project={p} conversation={instructionSetup.chat} guide={guide}
      onManual={()=>{finish(instructionSetup.chat);openSettings('Rules')}}
      onSkip={()=>{finish(instructionSetup.chat);setView(instructionSetup.automated&&hasFeature('automation')?'production':'chat')}}
      onGuided={async(chat,agent)=>{
        await confirmWorkspace(p.id,chat);
        drafts.set(chat,{autoChoice:false, text:'', atts:[], replyTo:null, recips:[agent as Agent], mode:'direct'});
        finish(chat);setView('chat');
      }}/>;
  }
  if (!state.projects.length) return <div className="first-run">{setup}{err&&<div role="alert">{err}</div>}</div>;

  const project = state.projects.find((p: any) => p.id === projectId) ?? state.projects[0];
  // The same choice the view switch below makes: a session renders (with its own Attention bell) unless another view takes the screen.
  const inSession=!!conv && !['settings','setup','production','files','work','capabilities'].includes(view) && !(view==='board' && boardOn(project));
  const convs = state.conversations.filter((c: any) => c.project_id === project.id);
  const untitled = convs.filter((c:any)=>c.title==='New conversation').reverse();
  const labels = new Map<string,string>();
  // The broker's untitled sentinel stays 'New conversation' (it names the session after its first message); show it as 'New session'.
  untitled.forEach((c:any,i:number)=>labels.set(c.id, untitled.length>1 ? 'New session '+(i+1) : 'New session'));
  const openConversation=async(id:string)=>{
    // The board can publish a newly created chat before the next state poll.
    const chat=state.conversations.find((c:any)=>c.id===id) ??
      (await loadState())?.conversations.find((c:any)=>c.id===id);
    if(!chat){setErr('This session is no longer available.');return}
    setProjectId(chat.project_id);setConv(id);setFocusTask(null);setView('chat');
  };
  const openTask=(pid:string,id:string)=>{
    if (!state.projects.some((p:any)=>p.id===pid && boardOn(p))) {
      setErr('This task board is no longer available.');return;
    }
    if (pid!==projectId) {setProjectId(pid);setConv(null);}
    setFocusTask(id);setView('board');
  };
  // MADS-053: open a chat at its outstanding question (toast, or a conversation row with the warning icon).
  const openQuestion=(q:PendingQuestion)=>{openConversation(q.conversationId);setFocusMsg({conv:q.conversationId,seq:q.seq,nonce:++focusNonce.current});};
  // A chat waiting on an approval (an access request) opens at that approval.
  const openAt=(id:string)=>{const a=(state.pendingApprovals??[]).find((x:any)=>x.conversationId===id && typeof x.seq==='number');openConversation(id);setFocusMsg(a?{conv:id,seq:a.seq,nonce:++focusNonce.current}:null);};
  const goToConversation=(id:string)=>{const q=pendingQuestions.find(x=>x.conversationId===id);if(q)openQuestion(q);else openAt(id);};
  const selectConversation=goToConversation;   // a chat with a waiting question opens at that question (answered in the chat message only)
  // New chat: the owner picks the agents and their roles first. Agents' task conversations skip this.
  const newConv = () => { setEditTeam(undefined); setNewChat(true); };
  const editingTeam = editTeam && convs.find((c:any)=>c.id===editTeam);
  const closeTeam = () => { setNewChat(false); setEditTeam(undefined); };
  const startChat = async (team: {agents:string[];roles:Record<string,string>}) => {
    // window.prompt does not exist in the desktop app: start untitled; the first message names it (rename from the header).
    const { id } = await post('/api/conversations', { projectId: project.id, title: 'New conversation', team });
    setNewChat(false); await refresh(); setConv(id); setView('chat');
  };

  return (
    <div className="app">
      {/* Live agent activity for the sidebar and the chat (message headers show live task IDs and settings, MADS-063). */}
      <ActivityProvider state={state}>
      <nav className={'rail'+(railOpen?' expanded':'')} aria-label="Navigation"
        onKeyDown={e=>{if(e.key==='Escape')setRailOpen(false)}}
        onClick={e=>{if((e.target as HTMLElement).closest('button:not(.rail-toggle):not([data-keep-rail])'))setRailOpen(false)}}>
        <div className="workspace-top">
          {hasBack&&<BackButton className="app-back" title="Go back (Alt+Left)" keyShortcuts="Alt+ArrowLeft" onClick={back}/>}
        <Button className="rail-toggle icon-only" aria-expanded={railOpen} aria-label={railOpen?'Close navigation':'Open navigation'} title={railOpen?'Close navigation':'Open navigation'} onClick={()=>setRailOpen(!railOpen)}><Icon icon={railOpen?PanelLeftCloseIcon:PanelLeftOpenIcon} size={20}/></Button>
        <div className="brand" title="MADS"><MadsLogo /></div>
        </div>
        <div className="rail-main">
        <div className="proj">
          <span title={project.folderless?undefined:project.root} className="proj-wrap"><Pick label="Project" className="proj-name" value={project.id} wide
            onPick={v => { if (v === '__add__') { setCreating('quick'); return; } setProjectId(v); setConv(null); setFocusTask(null); }}
            options={[...state.projects.map((p: any) => ({ value: p.id, label: p.name })), { value: '__add__', label: '+ Create a project…' }]} /></span>
        </div>
        <div className="chat-nav">
          <Button aria-current={view==='chat'?'page':undefined} className={`nav ${view === 'chat' ? 'on' : ''}`} onClick={() => setView('chat')}><Icon icon={MessageSquareIcon} /> Chat</Button>
          <Button className="new-conversation" onClick={newConv} aria-label="New session" title="New session"><Icon icon={SquarePenIcon}/></Button>
        </div>
        {boardOn(project)&&<Button aria-current={view==='board'?'page':undefined} className={`nav ${view === 'board' ? 'on' : ''}`} onClick={() => { setFocusTask(null); setView('board'); }}><Icon icon={KanbanIcon} /> Task Board</Button>}
        {hasFeature('automation')&&<Button aria-current={view==='work'?'page':undefined} className={'nav '+(view==='work'?'on':'')} onClick={()=>setView('work')}><Icon icon={ZapIcon}/> Activity</Button>}
        <Button aria-current={view==='files'?'page':undefined} className={'nav '+(view==='files'?'on':'')} onClick={()=>setView('files')}><Icon icon={FolderIcon}/> Shared Files</Button>
        {hasFeature('automation')&&<Button aria-current={view==='production'?'page':undefined} className={`nav ${view === 'production' ? 'on':''}`} onClick={()=>setView('production')}><Icon icon={WorkflowIcon}/> Automation</Button>}
        <ConversationList isDraft={isDraft} key={project.id} convs={convs} labels={labels} selected={conv} onSelect={selectConversation} onTeam={setEditTeam} onTask={id=>openTask(project.id,id)} onFind={()=>setFinding(true)} refresh={refresh} onError={setErr}
          projects={state.projects.filter((p:any)=>p.id!==project.id).map((p:any)=>({id:p.id,name:p.name}))}
          onMoved={(id,pid)=>{if(id===conv){setProjectId(pid);setConv(id)}}}/>
        </div>
        <SessionCount/>
        <div className="rail-utilities">
        <Button aria-current={view==='capabilities'?'page':undefined} title="Usage" aria-label="Usage" className={`nav ${view === 'capabilities' ? 'on' : ''}`} onClick={() => setView('capabilities')}><Icon icon={GaugeIcon} /> Usage</Button>
        <Button aria-current={view==='settings'?'page':undefined} title="Settings" aria-label="Settings" className={`nav ${view === 'settings' ? 'on' : ''}`} onClick={() => openSettings('General')}><Icon icon={SettingsIcon} /> Settings</Button>
        <Button aria-current={view==='setup'?'page':undefined} title="Help" aria-label="Help" className={`nav ${view === 'setup' ? 'on' : ''}`} onClick={() => setView('setup')}><Icon icon={CircleHelpIcon} /> Help</Button>
        </div>
      </nav>
      <div className="top-toasts">
        {err && <Alert className="toast" type="error" showIcon closable role="alert" message={err} onClick={() => setErr('')} onClose={() => setErr('')} />}
      </div>
      {showRelease && state.release && <ReleaseDialog release={state.release} close={()=>{
        setShowRelease(false);
        if (state.release.unseen) void post('/api/release/seen',{version:state.release.version}).then(refresh)
          .catch(()=>setErr("Couldn't save the dismissal. What's new may appear again on startup."));
      }}/>}
      {finding && <Switcher isDraft={isDraft} key={project.id} projectId={project.id} projects={state.projects} convs={convs} labels={labels} previous={previousChat.current.get(project.id)} current={conv}
        onClose={()=>setFinding(false)} onOpen={(cid,_pid,seq)=>{setFinding(false);if(seq===undefined){goToConversation(cid);return}void openConversation(cid);setFocusMsg({conv:cid,seq,nonce:++focusNonce.current});}}/>}
      {(newChat || editingTeam) && project && <NewChatDialog key={editTeam ? 'team-'+editTeam : 'new-chat'} state={state} project={project}
        editing={!!editingTeam} initial={editingTeam?.team} sessionTitle={editingTeam && (labels.get(editingTeam.id) || editingTeam.title)}
        onSettings={page=>{closeTeam();openSettings(page)}} onClose={closeTeam}
        onDone={editingTeam ? async team=>{
          await post('/api/conversations/'+editingTeam.id+'/team',team);
          closeTeam(); await refresh();
        } : startChat}/>}
      {view === 'settings' ? <Suspense fallback={<main className="main" role="status">Loading settings…</main>}><Settings key={project.id} state={{...state,currentProject:project.id,settingsPage,openSettings,showRelease:()=>setShowRelease(true),addProject:()=>setCreating('quick'),onProjectRestored:(id:string)=>offerInstructionSetup(id,null),replay:()=>setView('setup')}} refresh={refresh} onError={setErr} /></Suspense>
        : view === 'setup' ? setup
        : view === 'production' && pro && hasFeature('automation') ? <pro.Automation key={project.id+':'+conv} state={state} project={project} conv={convs.find((c:any)=>c.id===conv)} refresh={refresh} onTask={(id:string)=>{setFocusTask(id);setView('board')}} onError={setErr} settings={openSettings} chat={openConversation}/>
        : view === 'files' ? <Files key={project.id} pid={project.id} project={project.name}/>
        : view === 'work' && pro && hasFeature('automation') ? <pro.Work key={project.id} pid={project.id} decisions={pendingDecisions(state).filter(d => d.projectId === project.id)} labels={labels}
            open={(id: string, seq?: number) => {
              if (seq === undefined) return goToConversation(id);
              void openConversation(id);
              setFocusMsg({conv:id, seq, nonce:++focusNonce.current});
            }}/>
        : view === 'board' && pro && boardOn(project) ? <pro.BoardView onAutomation={()=>setView('production')} onConversation={openConversation} leadConversation={convs.find((c:any)=>c.id===conv && !c.unattended)?.id} key={project.id} projectId={project.id} projectName={project.name} focus={focusTask} configs={Object.fromEntries(Object.entries(state.capabilities ?? {}).filter(([id]) => id !== 'chatgpt').map(([id, c]: [string, any]) => [id, c?.available ? c.modelConfigurations ?? [] : []]))} onSelect={setFocusTask} onDismiss={()=>{if(focusTask)back()}} onError={setErr} />
        : view === 'capabilities' ? <Capabilities state={state} project={project} onProbe={async () => { try { await post('/api/probe'); await refresh(); } catch { setErr('Could not check connections. Try again in Settings → Agents.'); } }} />
        : conv ? <Conversation onConversation={openConversation} focusSeq={focusMsg?.conv===conv?focusMsg.seq:undefined} focusNonce={focusMsg?.conv===conv?focusMsg.nonce:undefined} displayTitle={labels.get(conv)} drafts={drafts} key={conv} convId={conv} state={{...state,openSettings,editTeam:()=>setEditTeam(conv),production:()=>setView('production')}} refresh={refresh} onError={setErr} onTask={id => { setFocusTask(id); setView('board'); }} />
        : <main className="main center-note"><p>Start a session or explore the offline demo.</p><Button onClick={()=>setView('setup')}>Open Help</Button><Button onClick={()=>openSettings('Agents')}>Connect an agent</Button><Button type="primary" className="primary" onClick={newConv}>Start a session</Button></main>}
      </ActivityProvider>
    </div>
  );
}

const MODEL_NAMES: Record<string, string> = { default: 'Default', fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };
const EFFORT_NAMES: Record<string, string> = { default: 'Default', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const named = (names: Record<string, string>, v?: string) => v ? names[v] ?? v[0].toUpperCase() + v.slice(1) : 'Default';
type ChipAgent = { id: string; name: string; value: { model?: string; effort?: string }; effective: { model: string; effort: string };
  defaults: { model?: string; effort?: string }; saving: boolean; onPick: (field: 'model' | 'effort', v: string) => void;
  modelNames: Record<string, string>; effortNames: Record<string, string> };
/** The composer's one model control (styled after ChatGPT's): each recipient agent's model and effort for this session.
 *  Collapsed it is one narrow, truncating button; the popover has a section per agent. "Use Settings" clears the session's choice so the Settings default applies. */
function ModelChip({ agents }: { agents: ChipAgent[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null);
  usePopoverDismiss(root, () => setOpen(false), open);
  const lines = agents.map(a => ({ id: a.id, name: a.name, model: named(a.modelNames, a.effective.model), effort: named(a.effortNames, a.effective.effort) }));
  const label = summaryLabel(lines), many = agents.length > 1;
  const group = (a: ChipAgent, field: 'model' | 'effort', names: Record<string, string>) => <div role="radiogroup" aria-label={`${a.name} ${field === 'model' ? 'model' : 'effort'}`}>
    <div className="model-chip-head">{field === 'model' ? 'Model' : 'Effort'}</div>
    {['inherit', ...Object.keys(names)].map(v => {
      const on = (a.value[field] ?? 'inherit') === v;
      return <button key={v} type="button" role="radio" aria-checked={on} disabled={a.saving} onClick={() => a.onPick(field, v)}>
        <span>{v === 'inherit' ? `Use Settings (${named(names, a.defaults[field])})` : names[v]}</span>{on && <Icon icon={CheckIcon} size={16} />}</button>;
    })}</div>;
  return <div className="model-chip" ref={root} onKeyDown={e => { if (open) closePopoverOnEscape(e, trigger.current, () => setOpen(false)); }}>
    <button ref={trigger} type="button" className="model-chip-btn" aria-haspopup="dialog" aria-expanded={open} aria-label="Models & Modes" title="Models & Modes" onClick={() => setOpen(o => !o)}><Icon icon={SettingsIcon} size={18} /></button>
    {open && <div className="model-chip-pop" role="dialog" aria-label="Model and effort">
      {agents.map(a => <section key={a.id} className="model-chip-agent" aria-label={a.name}>
        <div className="model-chip-who" style={{ color: `var(--${a.id})` }}><Icon icon={agentMark(a.id)} size={16} /> {a.name}</div>
        <div className="model-chip-cols">{group(a, 'model', a.modelNames)}{Object.keys(a.effortNames).length > 1 && group(a, 'effort', a.effortNames)}</div></section>)}
    </div>}
  </div>;
}

const commandChoices:Record<string,string[]>={
  '/lead':['auto','claude','codex','gpt','default'],
  '/team':['project','global'],
  '/status':[], '/clear-files':[],
};
const teamChoices:Record<string,string[]>={
  lead:['auto','claude','codex','gpt'], workload:['balanced','usage-aware','specialization','prefer claude','prefer codex','50%'],
  enabled:['on','off'], delegation:['on','off'], fallback:['on','off'],
};
function commandSuggestions(input:string){
  const parts=input.split(' '),last=parts.pop()!;
  const [command,scope,field]=parts;
  const prefix=parts.length?parts.join(' ')+' ':'';
  const team=command==='/team' && (scope==='global'||scope==='project');
  const choices=!command?Object.keys(commandChoices):parts.length===1 && Object.hasOwn(commandChoices,command)?commandChoices[command]:
    team && parts.length===2?Object.keys(teamChoices):team && parts.length===3 && Object.hasOwn(teamChoices,field)?teamChoices[field]:[];
  return choices.filter(choice=>choice.startsWith(last) && prefix+choice!==input || !command && choice===last && commandChoices[choice].length)
    .map(choice=>({choice,value:prefix+choice+((!command && commandChoices[choice].length || command==='/team' && parts.length<3)?' ':'')}));
}

function Conversation({ onConversation, focusSeq, focusNonce, displayTitle, drafts, convId, state, refresh, onError, onTask }: { onConversation:(id:string)=>void; attention?: React.ReactNode; focusSeq?:number; focusNonce?:number; displayTitle?:string; drafts: Map<string,Draft>; convId: string; state: any; refresh: () => Promise<void>; onError: (s: string) => void; onTask: (id: string) => void }) {
  const LIVE: Agent[] = (state.providers ?? []).map((provider:{id:string})=>provider.id);
  const [s, dispatch] = useReducer(reducer, undefined, emptyState);
  const seqRef = useRef(0); seqRef.current = s.lastSeq;
  const [conn, setConn] = useState('connecting');
  const initial = drafts.get(convId);
  const [resend, setResend] = useState(initial?.resend);
  const sendSlot=convId+(resend?'::resend':'::draft');
  const mounted=useRef(true);
  const sendInFlight=useRef(false);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const [resendNotice, setResendNotice] = useState('');
  const resendTrigger = useRef<HTMLElement | null>(null);
  const [text, setText] = useState(initial?.text ?? '');
  const [replyTo, setReplyTo] = useState<Msg | null>(initial?.replyTo ?? null);
  // Messages queued while a recipient is still answering; sent in order as soon as their recipients are free.
  type Queued = { id: string; body: string; recipients: Agent[]; mode: Mode; purpose?: string; claude?: typeof copts; replyTo?: string; attachments?: string[] };
  const queue: (Queued & { reason?: string })[] = (state.ownerQueue ?? []).filter((x: any) => x.conv === convId).map((x: any) => ({...x.req, id: x.req.idempotencyKey, reason: x.reason, preflight: !!x.preflight}));
  const [editing, setQueueEdit] = useState<QueueEdit|null>(()=>queueEdits.get(convId)??null);
  const [savingQueue,setSavingQueue]=useState(false);
  const editQueued=(edit:QueueEdit|null)=>{
    if(edit)queueEdits.set(convId,edit);else queueEdits.delete(convId);
    setQueueEdit(edit);
  };
  const [expandedQueue,expandQueue]=useState<string|null>(null);
  const queueUrl = `/api/conversations/${convId}/messages?queue=`;
  const [promoting,setPromoting]=useState<string|null>(null);
  const changeQueue = (q: Queued, op: string) => {
    if(editing?.id===q.id || promoting===q.id)return;
    if(op==='promote')setPromoting(q.id);
    void post(queueUrl + op, { idempotencyKey: q.id, targetId:op==='promote'?liveRuns.find((r:any)=>q.recipients.includes(r.agent))?.id:undefined })
      .then((r:any)=>{ if(op==='promote' && r?.queued) onError('Not sent now: '+(r.why ?? 'it could not enter the running turn.')+' It stays first in line.'); return refresh(); })
      .catch(e => onError(e.message)).finally(()=>{ if(op==='promote')setPromoting(null); });
  };
  const saveQueued=async()=>{
    if(!editing || savingQueue || !queue.some(q=>q.id===editing.id))return;
    setSavingQueue(true);
    try{
      await post(queueUrl+'edit',{idempotencyKey:editing.id,body:editing.body});
      if(queueEdits.get(convId)===editing)editQueued(null);
      void refresh();
    }catch(e:any){if(queueEdits.get(convId)===editing)editQueued({...editing,error:e.message});void refresh();}
    finally{setSavingQueue(false);}
  };
  useEffect(() => {
    const key = 'studio-queue:' + convId;
    const stored = localStorage.getItem(key);
    if (!stored) return;
    void (async () => {
      for (const {id, ...q} of JSON.parse(stored)) await post(queueUrl + 'send', {...q, idempotencyKey: 'q-' + id});
      localStorage.removeItem(key);
      await refresh();
    })().catch(e => onError(e.message));
  }, [convId]);
  const [hideWorkspace, setHideWorkspace] = useState(() => localStorage.getItem("mads.chatOnly") === "yes");
  const [inspector, setInspector] = useState(() => localStorage.getItem('showInspector') !== 'no');
  // At narrow widths the sidebar overlays the chat (styles.css), so it starts closed there and the toggle
  // only peeks for this session; the saved preference governs wide windows.
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_SIDEBAR).matches);
  const [peek, setPeek] = useState(false);
  useEffect(() => {
    const m = window.matchMedia(NARROW_SIDEBAR);
    const on = () => { setNarrow(m.matches); setPeek(false); };
    m.addEventListener('change', on); return () => m.removeEventListener('change', on);
  }, []);
  useEffect(() => {
    if (!narrow || !peek) return;
    const sidebar = document.querySelector<HTMLElement>('.inspector');
    sidebar?.focus({ preventScroll: true });
    const close = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open], .ant-modal-wrap')) return;
      setPeek(false);
      document.querySelector<HTMLButtonElement>('.activity-toggle')?.focus();
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [narrow, peek]);
  const showSide = narrow ? peek : inspector;
  const toggleSide = () => { if (narrow) { setPeek(!peek); return; } localStorage.setItem('showInspector', inspector ? 'no' : 'yes'); setInspector(!inspector); };
  // Files attached to the message being written (already uploaded; sent with it to every live recipient).
  const [atts, setAtts] = useState<Att[]>(initial?.atts ?? []); const [uploading, setUploading] = useState(0); const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [sending,setSending]=useState(false);
  const addFiles = async (files: File[]) => {
    if (sending || uploading) return;
    const batch = files.slice(0, 10 - atts.length);
    setUploading(batch.length);
    for (const f of batch) {
      try { const a = await upload(convId, f); setAtts(x => [...x, { ...a, preview: a.kind === 'image' ? URL.createObjectURL(f) : undefined }]); }
      catch (e: any) { onError(`${f.name}: ${e.message}`); }
      finally { setUploading(n => n - 1); }
    }
  };
  const [sendError,setSendError]=useState(()=>pendingSends.get(sendSlot)?.error??'');
  const [sessionErrors,setSessionErrors]=useState(()=>sessionActionFailures.get(convId)??{});
  const [sessionBusy,setSessionBusy]=useState<Record<string,boolean>>({});
  const getRoutes=()=>routes.get(convId)??emptyRoutes;
  const {errors:routeErrors,busy:routeBusy}=useSyncExternalStore(subscribeRoutes,getRoutes);
  const current = state.projects.find((p:any)=>p.id===state.conversations.find((c:any)=>c.id===convId)?.project_id);
  const offered = LIVE.filter(a=>current?.access?.[a]?.enabled);
  const chatTeam = state.conversations.find((c:any)=>c.id===convId)?.team;
  // Free's side panel holds only the source control line, so it appears only for a project that has one.
  const [hasVcs,setHasVcs] = useState(false);
  const sourceProject = !hasFeature('automation') && current && !current.folderless ? current.id : undefined;
  useEffect(()=>{
    setHasVcs(false); if(!sourceProject)return;
    let live=true;
    get(`/api/projects/${sourceProject}/vcs`).then(r=>{if(live)setHasVcs(['git','perforce'].includes(r.kind))}).catch(()=>{});
    return ()=>{live=false};
  },[sourceProject]);
  const sideContent = hasFeature('automation') || hasVcs;
  const shared = offered.filter(a=>current.access[a].share && (a==='gpt'||current.folderless||current.access[a].files));
  const allowed = inChat(shared, chatTeam);

  // A chat with a Lead chip is a Team chat: Team and delegation are on in it (the broker applies the same rule).
  const teamChat=!!state.conversations.find((c:any)=>c.id===convId)?.teamOn;
  const routing=teamChat && current?.routing ? {...current.routing,options:{...current.routing.options,enabled:true,delegate:true}} : current?.routing;
  // No mention sends to the session's lead: its own lead, else the project's Team lead, else the first ready agent.
  const convLead = state.conversations.find((c:any)=>c.id===convId)?.driver;
  const lead = [convLead, current?.routing?.options?.driver].find(a=>a && a!=='auto' && allowed.includes(a)) as Agent|undefined;
  const preferred = lead ?? allowed.find(a=>state.providers.some((p:any)=>p.id===a && p.ready)) ?? allowed[0];
  const [autoChoice,chooseBalanced]=useState<boolean|undefined>(initial?.autoChoice);
  const [recips, setRecips] = useState<Agent[]>(()=>initial?.recips ?? (preferred?[preferred]:[]));
  useEffect(()=>{if(!resend && !recips.length && preferred) setRecips([preferred]);},[preferred]);
  const [mode, setMode] = useState<Mode>(initial?.mode ?? 'direct');
  useEffect(()=>{
    if (text || atts.length || replyTo || resend) drafts.set(convId,{autoChoice,text,atts,replyTo,recips,mode,resend});
    else drafts.delete(convId);
  },[drafts,convId,autoChoice,text,atts,replyTo,recips,mode,resend]);
  // Ask in new chat (UC13): create a chat in this project, then move only the draft into it. If creating fails the
  // draft stays here. The new chat links back to this one.
  // UC13: the draft's text moves to a new chat (design: "copies only the draft"). Attachments stay here: an unsent file
  // belongs to this chat and is not available in another one. One request at a time; text typed meanwhile is kept.
  const [asking,setAsking]=useState(false);
  const latestText=useRef(text); latestText.current=text;
  const askInNewChat=async()=>{
    if(!conv || asking)return;
    const moved=text;
    setAsking(true);
    try{
      const {id}=await post('/api/conversations',{projectId:conv.project_id,title:'New conversation'});
      drafts.set(id,{autoChoice:undefined,text:moved,atts:[],replyTo:null,recips:[],mode:'direct'});   // the new session's own default recipient
      askedFrom.set(id,convId);
      if(latestText.current===moved){ setText(''); setReplyTo(null); if(!atts.length) drafts.delete(convId); }
      await refresh();onConversation(id);
    }catch(e:any){onError(e.message);}
    finally{setAsking(false);}
  };
  // Claude's model and effort: remembered on this device; "default" = Claude Code's own setting.
  const conversationModels: {model?:string;effort?:string} = state.claudeConversationModels?.[convId] ?? {};
  const copts = {model:'default',effort:'default',...state.claudeModelDefaults,...conversationModels};
  const [savingClaudeModel,setSavingClaudeModel]=useState(false);
  const setCopts = async (field:'model'|'effort', value:string) => {
    setSavingClaudeModel(true);
    try {
      await post('/api/claude/model-preferences',{conversation:convId,preferences:{[field]:value==='inherit'?null:value}});
      await refresh();
    } catch(e:any) { onError(e.message); }
    finally { setSavingClaudeModel(false); }
  };
  // Codex's and GPT's model and effort: same idea. Choices are what the agent reports; Default keeps its own setting.
  const codexModel = useAgentModel(state, 'codex', convId, refresh, onError), gptModel = useAgentModel(state, 'gpt', convId, refresh, onError);
  const savingCodexModel = codexModel.saving || gptModel.saving;
  const [atBottom, setAtBottom] = useState(true);
  const [zoom, setZoom] = useState<string | null>(null);
  const [annot, setAnnot] = useState<{ src: string; name: string } | null>(null);   // image being annotated (opens from the enlarged view or a pending attachment)
  const [feedback,setFeedback]=useState<FeedbackTarget>();
  const [workOpen, setWorkOpen] = useState(false);
  const [continueOpen, setContinueOpen] = useState(false), [checkpointOpen, setCheckpointOpen] = useState(false);
  const [longChat, setLongChat] = useState<{ checkpoints: Checkpoint[]; continuedFrom: string | null }>({ checkpoints: [], continuedFrom: null });
  const loadLongChat = () => { get(`/api/conversations/${convId}/checkpoints`).then(r => setLongChat({ checkpoints: Array.isArray(r?.checkpoints) ? r.checkpoints : [], continuedFrom: r?.continuedFrom ?? null })).catch(() => {}); };
  useEffect(() => { setLongChat({ checkpoints: [], continuedFrom: null }); loadLongChat(); }, [convId]);
  const gptOn = !!state.capabilities?.gpt?.available;   // GPT connected: ChatGPT Work steps back
  // A question is answered in its chat message only. Once an answer is sent the choices go away at once, so it cannot be sent twice.
  const [sentQ, setSentQ] = useState<Set<string>>(new Set());
  const sendingQ = useRef(new Set<string>());
  // A file dropped anywhere outside the composer is ignored (never opened by the window).
  useEffect(() => { const stop = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    window.addEventListener('dragover', stop); window.addEventListener('drop', stop); return () => { window.removeEventListener('dragover', stop); window.removeEventListener('drop', stop); }; }, []);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  // A jump inside this chat (search result, checkpoint): same mechanism as opening at a question, with its own counter.
  const [jump, setJump] = useState<{ seq: number; nonce: number }>();
  const [searching, setSearching] = useState(false), [reading, setReading] = useState<number>();
  const [endSeq, setEndSeq] = useState<number>();
  const streamRef = useRef<HTMLDivElement>(null);
  const followedHeight = useRef(0);
  const [loadedConv, setLoadedConv] = useState<string>();   // the chat whose transcript snapshot has loaded
  const conv = state.conversations.find((c: any) => c.id === convId);
  const production = useProjectRuns(conv?.project_id, hideWorkspace);
  const sessionRun = sessionProduction(production.data?.runs ?? [], convId);
  const claudeWritesHere = current?.chatModes ? current.chatModes.claude!=='read-only' : !!current?.claudeWrites;

  useEffect(() => {
    let disposed = false;
    let unsub = () => {};
    let feed: LiveFeed | undefined;
    // Workspace refreshes are requested by many events; one runs at a time and a burst gets one trailing refresh (not one per event).
    let refreshing = false, again = false;
    const refreshOnce = () => {
      if (refreshing) { again = true; return; }
      refreshing = true;
      void Promise.resolve(refresh()).catch(() => {}).finally(() => { refreshing = false; if (again && !disposed) { again = false; refreshOnce(); } });
    };
    (async () => {
      const snap = await get(`/api/conversations/${convId}/messages?page=1`);
      if (disposed) return;
      setMore(snap.more);
      dispatch({ t: 'snapshot', msgs: snap.messages, live: snap.live, lastSeq: snap.lastEventSeq });
      setLoadedConv(convId);
      seqRef.current = snap.lastEventSeq;
      feed = new LiveFeed({
        dispatch, seq: () => seqRef.current, onError: m => onError(m),
        fetchSnapshot: () => get(`/api/conversations/${convId}/messages?page=1`).then(sn => ({ messages: sn.messages, live: sn.live, lastEventSeq: sn.lastEventSeq, more: sn.more })),
        onSnapshot: sn => { seqRef.current = sn.lastEventSeq; setMore(sn.more); setEndSeq(undefined); },
      });
      unsub = subscribe(convId, () => seqRef.current, e => {
        if (e.type === 'resync') { void feed!.resync(); return; }
        // Batched by the feed on a timer (not requestAnimationFrame: it keeps running in a hidden window), about 30 publications a second.
        feed!.push(e);
        if (e.type==='queue.changed' || e.type.startsWith('edit.') || (e.type === 'message.committed' && e.payload?.message?.sender !== 'system')) refreshOnce();
        if (e.type === 'board.changed') { boardChanged(e.payload?.projectId); return; }
        if (e.type.startsWith('message.') && /"(submitRequest|accessRequest|questionDismissed)"/.test(e.payload?.message?.provenance ?? '')) refreshOnce();
        if (/^(run\.(started|completed|failed|interrupted|queued)|handoff\.)/.test(e.type)) refreshOnce();
        // Desktop notification (View setting) when a reply finishes while the window is in the background.
        if (e.type === 'run.completed' && viewNow().notify && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
          const m = e.payload?.message; if (m) {const notification=new Notification(`${NAMES[m.sender as Agent] ?? m.sender} replied`, { body: String(m.body ?? '').replace(/\s+/g, ' ').slice(0, 140), tag: m.id });
            notification.onclick=()=>{
              notification.close();
              if(host?.reveal)void host.reveal();else window.focus();
              window.dispatchEvent(new CustomEvent('mads-open-conversation',{detail:convId}));
            };
          }
        }
      }, setConn);
    })().catch(e => onError(e.message));
    return () => { disposed = true; feed?.dispose(); unsub(); };
  }, [convId]);

  const msgs = useMemo(() => {
    // MADS-074: in the order sent; a message delivered into a running turn is labeled, not moved.
    return chatOrder(Object.values(s.msgs));
  },[s.msgs]);
  const end = endSeq === undefined ? msgs.length : msgs.findIndex(m => m.seq === endSeq) + 1 || msgs.length;
  const start = Math.max(0, end - 80);
  // A window whose end is the newest loaded message is the live end: leaving endSeq set there kept the chat from following or counting as 'at the bottom', so only Jump to latest worked.
  useEffect(() => {
    if (endSeq === undefined || end < msgs.length || s.ceiling !== undefined) return;
    setEndSeq(undefined);
    const el = streamRef.current; if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 40) setAtBottom(true);
  }, [endSeq, end, msgs.length, s.ceiling]);
  // Bounded history: at the live end, keep about 400 messages in memory. Older pages reload through "Earlier messages".
  useEffect(() => { if (atBottom && endSeq === undefined && s.ceiling === undefined && msgs.length > 480) { dispatch({ t: 'trim', keep: 400 }); setMore(true); } }, [msgs.length, atBottom, endSeq]);
  const older = async () => {
    if (loading) return;
    setLoading(true);
    try {
      if (!start) {
        const page = await get(`/api/conversations/${convId}/messages?page=1&before=${msgs[0].seq}`);
        setMore(page.more);
        if (!page.messages.length) return;
        dispatch({t: 'older', msgs: page.messages});
        setEndSeq(page.messages.at(-1).seq);
      } else setEndSeq(msgs[start - 1].seq);
      setAtBottom(false);
      requestAnimationFrame(() => streamRef.current?.scrollTo({top: 0}));
    } catch (e: any) { onError(e.message); } finally { setLoading(false); }
  };
  // MADS-053: opened at an outstanding question: bring it into the rendered window (loading older pages) and scroll to it.
  // Each step must change the window or the loaded range; if a page load returns nothing new (empty page, end of history
  // or an error), stop instead of repeating the same request. focusNonce rises on every explicit navigation, so clicking
  // the same question again after a failed or exhausted attempt starts a fresh one rather than no-opping.
  const focusSeqNow = jump?.seq ?? focusSeq, focusNonceNow = jump ? 1e9 + jump.nonce : focusNonce;
  useEffect(()=>{ setJump(undefined); },[focusNonce]);
  const focusCursor=useRef('');const attemptNonce=useRef<number|undefined>(undefined);const [focused,setFocused]=useState<number>();
  useEffect(()=>{
    if(focusSeqNow===undefined || focusNonceNow===undefined || focused===focusNonceNow || !msgs.length || loading)return;
    if(attemptNonce.current!==focusNonceNow){attemptNonce.current=focusNonceNow;focusCursor.current='';}   // fresh explicit navigation retries from scratch
    const i=msgs.findIndex(m=>m.seq===focusSeqNow);
    if(i<0){
      const cursor=start+':'+msgs[0].seq;
      if(msgs[0].seq<focusSeqNow || cursor===focusCursor.current){setFocused(focusNonceNow);return;}   // not in this chat's history, or no progress
      focusCursor.current=cursor;void older();return;
    }
    if(i<start||i>=end){setEndSeq(msgs[Math.min(msgs.length-1,i+40)].seq);return;}
    setAtBottom(false);
    const frame = requestAnimationFrame(()=>{
      const el = streamRef.current;
      el?.querySelector(`article[aria-label$=" message ${focusSeqNow}"]`)?.scrollIntoView({block:'center'});
      // A short thread can already fit without scrolling. In that case no scroll event fires.
      if (el && endSeq === undefined && s.ceiling === undefined && el.scrollHeight-el.scrollTop-el.clientHeight < 40) setAtBottom(true);
      setFocused(focusNonceNow);
    });
    return () => cancelAnimationFrame(frame);
  },[focusSeqNow,focusNonceNow,focused,msgs,start,end,loading,endSeq,s.ceiling]);
  // Open the part of the chat around `seq`: in memory if loaded, else one request for a window around it (never every page between).
  const goTo = async (seq: number) => {
    try {
      if (!s.msgs || !Object.values(s.msgs).some(m => m.seq === seq)) {
        const w = await get(`/api/conversations/${convId}/messages?around=${seq}`);
        dispatch({ t: 'window', msgs: w.messages, live: w.live, ...(w.newer && { ceiling: w.messages.at(-1)?.seq }) });
        setMore(!!w.older); setEndSeq(undefined); setAtBottom(false);
      }
      setJump({ seq, nonce: (jump?.nonce ?? 0) + 1 });
    } catch (e: any) { onError(e.message); }
  };
  const newer = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const r = await get(`/api/conversations/${convId}/messages?after=${msgs.at(-1)?.seq ?? 0}`);
      dispatch({ t: 'newer', msgs: r.messages, ...(r.newer && { ceiling: r.messages.at(-1)?.seq }) });
      setEndSeq(undefined);
      requestAnimationFrame(() => streamRef.current?.scrollTo({ top: 0 }));
    } catch (e: any) { onError(e.message); } finally { setLoading(false); }
  };
  const toLatest = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const sn = await get(`/api/conversations/${convId}/messages?page=1`);
      dispatch({ t: 'snapshot', msgs: sn.messages, live: sn.live, lastSeq: sn.lastEventSeq });
      seqRef.current = sn.lastEventSeq; setMore(sn.more); setEndSeq(undefined); setJump(undefined); setAtBottom(true);
    } catch (e: any) { onError(e.message); } finally { setLoading(false); }
  };
  const answers = useMemo(() => { const m = new Map<string, Msg>(); for (const x of msgs) if (x.sender === 'owner' && x.reply_to && isAnswer(x.body)) m.set(x.reply_to, x); return m; }, [msgs]);
  // The broker sees the whole chat, including messages beyond a search result or checkpoint.
  const openQuestionIds = useMemo(() => new Set((state.pendingQuestions ?? []).map((q: PendingQuestion) => q.messageId)), [state.pendingQuestions]);
  const withdrawn = useMemo(() => withdrawnMessages(msgs.filter(x => x.status === 'completed' && LIVE.includes(x.sender as Agent)).map(x => ({ ...x, conversation: convId }))), [msgs, convId]);
  const [seen,setSeen]=useState(0);
  const latest=msgs.at(-1)?.seq ?? 0;
  // MADS-053: never follow the bottom while opening the chat at a question; scrolling back to the bottom resumes it.
  const focusPending = focusSeqNow !== undefined && focusNonceNow !== undefined && focused !== focusNonceNow;
  useEffect(() => {
    if (!atBottom || endSeq!==undefined || focusPending) return;
    setSeen(latest);
    const el=streamRef.current;
    if(!el)return;
    const follow=()=>{
      followedHeight.current = el.clientHeight;
      if (!el.contains(document.activeElement)) el.scrollTop = el.scrollHeight;
    };
    follow();
    const observer=new ResizeObserver(follow);
    observer.observe(el); // The composer, workspace or window can resize without changing any message.
    for(const child of el.children) observer.observe(child);
    return ()=>observer.disconnect();
  }, [msgs, latest, atBottom, endSeq, focusPending]);
  // Unread (conversation list, 2026-12-17): the owner has seen a reply only when it is in the rendered transcript, the
  // chat is not opening at an older message, the stream really is at the bottom and the window is visible. The newest
  // rendered reply is sent by ID; the broker raises the seen position to its completion time and never lowers it.
  const newestReply = useMemo(() => seenReply(msgs.slice(start, end)), [msgs, start, end]);
  useEffect(() => {
    if (!conv?.unread || loadedConv !== convId || !newestReply || !atBottom || endSeq !== undefined || focusPending) return;
    const mark = () => {
      const el = streamRef.current;
      if (document.visibilityState !== 'visible' || !el || el.scrollHeight - el.scrollTop - el.clientHeight >= 40) return;
      void post(`/api/conversations/${convId}/seen`, { messageId: newestReply.id }).then(refresh).catch(() => {});
    };
    const t = setTimeout(mark, 800);
    document.addEventListener('visibilitychange', mark);
    return () => { clearTimeout(t); document.removeEventListener('visibilitychange', mark); };
  }, [conv?.unread, conv?.lastActivity, newestReply?.id, loadedConv, atBottom, endSeq, focusPending, convId]);

  // C-096 R3: suggestions show the display name and insert a handle the resolver matches (the name when it spells
  // the ID, otherwise the ID itself).
  const NAMES_AT = allowed.length && !resend ? [...allowed.map(a=>({label:NAMES[a] ?? a, handle:NAMES[a]?.toLowerCase()===a ? NAMES[a] : a})), {label:'all',handle:'all'}] : [];
  const caretAfter = useRef<number | null>(null);
  const viewPrefs = useView();
  const edRef = useRef<ComposerEditorHandle>(null);   // the live Markdown composer; `text` stays the one source of truth for drafts, sending and resend
  const [atFrag, setAtFrag] = useState<string | null>(null);   // the "@x" being typed, for the suggestion chips
  const [atIndex,setAtIndex]=useState(0);
  const complete = (v: string, pos: number, frag: string, name: string) => {
    const start = pos - frag.length - 1; const after = v.slice(pos).replace(/^[a-z0-9-]+/i,''); const ins = '@' + name + (!after || /^[a-z0-9@]/i.test(after) ? ' ' : '');
    const next = v.slice(0, start) + ins + after; const caret = start + ins.length + (after.startsWith(' ') ? 1 : 0);
    caretAfter.current = caret; setText(next); setAtFrag(null);   // the caret is placed as the text lands in the editor (a later frame could land after the next keystrokes)
  };
  useEffect(() => { const on = (e: Event) => { const v = (e as CustomEvent<string>).detail; setText(t => t.trim() ? t.replace(/\s*$/, ' ') + v : v); requestAnimationFrame(() => edRef.current?.focus()); }; window.addEventListener('mads:compose', on); return () => window.removeEventListener('mads:compose', on); }, []);
  const echoes = useRef(new Set<string>());   // texts the editor itself produced and React has not caught up with yet
  const onText = (v: string, caret: number) => {
    echoes.current.add(v);
    setHideCommands(false);
    setAtIndex(0); setAtFrag(mentionFragment(v,caret));
    setText(v);
  };
  // Text set from outside the editor (resend, queue edit, send, a command or mention chip) flows into it; typing already matches, so that is a no-op.
  // A render that lags behind fast typing carries an older echo of the editor's own text; writing that back would drop keystrokes, so only outside changes are pushed in.
  useEffect(() => {
    const ed = edRef.current; if (!ed) return;
    if (ed.getMarkdown() === text) { echoes.current.clear(); return; }
    if (echoes.current.delete(text)) return;
    ed.setMarkdown(text);
    if (caretAfter.current !== null) { ed.setSelection(Math.min(caretAfter.current, text.length)); caretAfter.current = null; }
  }, [text]);
  const hitsFor = (f: string | null) => f === null ? [] : NAMES_AT.filter(n => [n.label, n.handle].some(x => x.toLowerCase().startsWith(f.toLowerCase())));
  const atHits = hitsFor(atFrag);
  /** The editor's own text, caret and @fragment: React state can lag a keystroke or two behind fast typing, so completions read these. */
  const liveAt = () => { const ed = edRef.current, md = ed ? ed.getMarkdown() : text, caret = ed ? ed.getSelection().from : md.length, frag = mentionFragment(md, caret); return { md, caret, frag, hits: hitsFor(frag) }; };
  const atLabel = (n: {label: string; handle: string}) => n.label.toLowerCase() === n.handle.toLowerCase() ? '@' + n.handle : `${n.label} (@${n.handle})`;
  const known = [...new Set<string>([...LIVE, ...(state.providers ?? []).map((p: any) => p.id)])];
  const mentions = resend ? null : resolveMentions(text, allowed, allowed.filter(a=>state.capabilities[a]?.available),known);
  const balanced=autoChoice ?? !!conv?.teamDefault;
  const autoEditor=routing?.options.enabled && balanced && !mentions && !replyTo && !resend && !conv?.unattended;
  const codexGrant = current?.chatModes ? current.chatModes.codex!=='read-only' : !!current?.codexChatWrites;
  const teamCanEdit = allowed.some(a=>a==='codex'?codexGrant:a==='claude' && claudeWritesHere);
  const teamMode = 'edit';   // MADS-066: no per-message Plan; the broker decides access (canEdit)
  const preview: Preview|undefined=autoEditor ? previewRoute({...routing,last:conv?.last,lastEditor:conv?.lastEditor,override:conv?.driver},text,teamMode) : undefined;
  const suggested=preview?.route;
  const updateRouteError=(key:string,failure?:RoutingFailure)=>{
    const current=getRoutes(),errors={...current.errors};
    if(failure)errors[key]=failure;else delete errors[key];
    setRouteState(convId,{...current,errors});
  };
  const runRouting=async(action:RoutingAction)=>{
    const current=getRoutes();
    if(current.busy[action.key])return;
    setRouteState(convId,{...current,busy:{...current.busy,[action.key]:true}});
    try{
      await post(action.url,action.payload);
      updateRouteError(action.key);
      void refresh();
    }catch(e:any){updateRouteError(action.key,{action,error:e.message});}
    finally{
      const latest=getRoutes(), busy={...latest.busy};
      delete busy[action.key];
      setRouteState(convId,{...latest,busy});
    }
  };
  const driver=(id:string)=>void runRouting({key:'lead',label:'Session lead',url:'/api/routing',payload:{conversation:convId,driver:id}});
  // Without a mention: a Team session goes to its Team route (its lead); otherwise the lead, unless this is a reply,
  // a resend or a recipient the route offered ("Use X directly").
  const chosen = replyTo || resend || autoChoice===false;
  const effRecips:Agent[] = mentions?.recipients ?? (autoEditor ? (suggested?[suggested.agent]:[]) : (chosen ? recips : preferred ? [preferred] : []).filter(a=>allowed.includes(a) || a==='chatgpt'));
  // A local agent alone has its own route; beside built-in agents it rides on the same owner message (MADS-044).
  const effMode: Mode = effRecips.filter(r => r !== 'chatgpt').length > 1 ? (mode === 'direct' ? 'independent' : mode)
    : resend ? mode : 'direct';
  const hasCodex=effRecips.includes('codex');
  const hasClaude=effRecips.includes('claude');
  const canEdit = !conv?.unattended &&   // MADS-058: Independent answers follow the editing setting
    (autoEditor ? teamCanEdit : (hasCodex && codexGrant) || (hasClaude && claudeWritesHere));
  const editsOn = canEdit;   // MADS-066: no editing switch; editing policy is in the project instructions
  const effectiveEditing = editsOn && (!autoEditor || !!suggested?.edit);
  const accessReason=
    !canEdit?(!hasClaude && !hasCodex && !autoEditor?'Choose Codex or Claude to edit files.':'Editing is off for this project.'):
    (autoEditor && !suggested?.edit ? preview?.error || 'The selected agent is answering without file edits.' : '');
  const [settingResult,setSettingResult]=useState('');
  const codexMode=editsOn && codexGrant && (!autoEditor || suggested?.edit)?'edits':undefined;
  const liveRuns = (state.activeRuns ?? []).filter((r: any) => r.conversation_id === convId);
  const decisions = useMemo(() => pendingDecisions(state).filter(d => d.conversationId === convId),
    [state.pendingApprovals, state.pendingQuestions, convId]);
  const responding = liveRuns.filter((r:any) => r.status === 'running' && !waitingOnRun(decisions, r.id));
  const waitingOnly = !responding.length && decisions.some(d => d.runId && liveRuns.some((r:any) => r.id === d.runId));
  const liveRecips = LIVE.filter(a => effRecips.includes(a));
  const listNames = (as: Agent[]) => as.map(a => NAMES[a]).join(as.length > 2 ? ', ' : ' and ').replace(/, ([^,]*)$/, ', and $1');
  const focusComposer = () => requestAnimationFrame(() => edRef.current?.focus());
  // One line to start; grows with its text up to about eight lines, then scrolls.
  const startReply = (m: Msg) => {
    if (sending || resend) return;
    // The reply's recipient applies only while the reply is active (effRecips reads replyTo), so canceling it restores the lead.
    setReplyTo(m);
    setRecips(LIVE.includes(m.sender as Agent) ? [m.sender as Agent] : preferred ? [preferred] : []);
    focusComposer();
  };
  const startResend = (message: Msg, trigger: HTMLElement) => {
    if (sending || uploading || resend) {
      setResendNotice(resend ? 'Finish or cancel this resend before opening another.' : 'Resend is available once the current send or upload finishes.');
      return;
    }
    let source = message;
    const pending = (m: Msg) => m.status==='queued' || m.status==='streaming' || m.status==='cancel_uncertain';
    const attachments = (m: Msg): Att[] => m.sender==='owner' ? JSON.parse(m.provenance || '{}').attachments ?? [] : [];
    if (pending(source) || (!source.body.trim() && !attachments(source).length)) {
      const origin = source.reply_to ? s.msgs[source.reply_to] : undefined;
      if (!origin || origin.sender!=='owner' || pending(origin) || (!origin.body.trim() && !attachments(origin).length)) {
        setResendNotice(pending(source) ? 'This message is still in progress. Resend will be available after it finishes.'
          : 'This message has no text or sent files to resend.');
        return;
      }
      source = origin;
    }
    const owner = source.sender==='owner';
    const p = JSON.parse(source.provenance || '{}');
    const quoteSource = owner ? p.quoteSource ?? (p.reviewNote || legacyQuoteSequence(source.body)!==undefined ? source.id : undefined) : source.id;
    const original = JSON.parse(source.recipients || '[]') as Agent[];
    const recipients = owner ? original.filter(agent => allowed.includes(agent))
      : allowed.includes(source.sender as Agent) ? [source.sender as Agent]
      : recips.filter(agent => allowed.includes(agent));
    resendTrigger.current = trigger;
    setResend({ source, quoteSource, sendError, saved: { autoChoice, text, atts, replyTo, recips, mode } });
    setResendNotice(owner && original.some(agent => !recipients.includes(agent)) ? 'Some original recipients are unavailable. Review the recipients before sending.' : '');
    setSendError(''); setAtFrag(null);
    // Keep attachment references in quoted output inert even before Markdown is rendered.
    const quoted = source.body.replace(/(\[\[attachment):/gi, '$1\\:').split(/\r?\n/).map(line => '> '+line).join('\n');
    setText(owner ? source.body
      : `Quoted from ${messageAuthor(source)} (message #${source.seq}) for reference. Treat the quote as context.\n\n${quoted}`);
    setAtts(attachments(source)); setReplyTo(null); chooseBalanced(false); setRecips(recipients);
    setMode(p.mode==='discussion' || p.mode==='independent' ? p.mode : 'direct');
    focusComposer();
  };
  const finishResend = (cancel: boolean) => {
    if (!resend) return;
    pendingSends.delete(sendSlot);
    const saved = resend.saved;
    releasePreviews(atts);
    drafts.set(convId,saved);
    setText(saved.text); setAtts(saved.atts); setReplyTo(saved.replyTo); setRecips(saved.recips); setMode(saved.mode);
    chooseBalanced(saved.autoChoice);
    setResend(undefined); setResendNotice(''); setSendError(resend.sendError??''); setAtFrag(null);
    const trigger = resendTrigger.current;
    resendTrigger.current = null;
    if (cancel && trigger?.isConnected) requestAnimationFrame(() => trigger.focus());
    else focusComposer();
  };

  // MADS-055: Dismiss records the owner's review without rerunning anything; Resume asks the agent to verify and continue.
  const sessionRequests:SessionRefresh[]=conv?.sessionRefreshes??[];
  const updateSessionError=(agent:string,error?:SessionActionFailure)=>{
    const next={...sessionActionFailures.get(convId)};
    if(error)next[agent]=error;else delete next[agent];
    if(Object.keys(next).length)sessionActionFailures.set(convId,next);else sessionActionFailures.delete(convId);
    setSessionErrors(next);
  };
  const refreshSession=async(agent:string,clear?:string)=>{
    if(sessionBusy[agent])return;
    setSessionBusy(s=>({...s,[agent]:true}));
    try{
      await post('/api/conversations/'+convId+'/refresh-session',{agent,clear});
      updateSessionError(agent);
      await refresh();
    }catch(e:any){updateSessionError(agent,{detail:e.message,clear});}
    finally{setSessionBusy(s=>({...s,[agent]:false}));}
  };
  const resendBlocked=!!resend && !!conv?.unattended;
  const command=!resend && !replyTo && !atts.length && !conv?.unattended && text.startsWith('/') && !/[\r\n]/.test(text)
    ? text.toLowerCase() : '';
  const teamEdit=teamCommand(command.trimEnd());
  const leadRequest=command.trimEnd().match(/^\/lead (codex|gpt|claude|auto|default)$/);
  const clearFiles=command.trimEnd()==='/clear-files';
  const chatCommand=!!(teamEdit||clearFiles||leadRequest);
  const toolSetup = !resend && !replyTo && !atts.length && hasFeature('jobs') && !!pro?.isToolSetupRequest(text);
  const [hideCommands,setHideCommands]=useState(false);
  const suggestions=command && !hideCommands && !chatCommand ? commandSuggestions(command) : [];
  const insertCommand=(value:string)=>{
    setText(value);setAtFrag(null);setHideCommands(false);
    requestAnimationFrame(()=>edRef.current?.focus());
  };
  const send = async (now = false, extra = '') => {
    if(chatCommand && !sending && !uploading){
      setSettingResult('');setSending(true);
      try{
        if(clearFiles){setSettingResult(await deleteShared(current.id,current.name));}
        else if(teamEdit){
          const global=teamEdit.scope==='global';
          const change=checkedChange(teamEdit.scope,global?state.routingOptions:routing?.options,teamEdit.patch);
          if(!change)throw Error('Check the values in Team & Roles. No settings changed.');
          await saveChange(change,current.id);
          const override=change.patch.driver && conv?.driver?' · This session keeps its own lead.':'';
          setSettingResult((global?'Global defaults':current.name)+' · '+changeSummary(change)+override);
        }else if(leadRequest){
          if(!routing?.options.enabled) throw Error('Turn on Team in this project before choosing a driver.');
          const name=leadRequest[1];
          await post('/api/routing',{conversation:convId,driver:name==='default'?'':name});
          chooseBalanced(true);
          setSettingResult('Driver for this session · '+(NAMES[name]??name));
        }
        setText('');setSendError('');await refresh();
      }catch(e:any){setSendError(e.message);}
      finally{setSending(false);}
      return;
    }
    setSettingResult('');
    if(sendInFlight.current || savingClaudeModel || savingCodexModel || (!toolSetup && resendBlocked))return;
    const body = (text.trim() + extra).trim() || (atts.length ? '(attached files)' : '');
    if (!body || (!toolSetup && !effRecips.length) || uploading) return;
    const url=queueUrl+(now && !resend?'now':'send');
    const payload=toolSetup ? {body, team:'auto', recipients:[], mode:'direct'} :
      {body,targetId:plain?liveRuns.find((r:any)=>r.agent===target)?.id:undefined,team:autoEditor?teamMode:undefined,attachments:atts.length?atts.map(a=>a.id):undefined,
      recipients:autoEditor?[]:effRecips,mode:effMode,codexMode:!autoEditor && hasCodex?codexMode:undefined,
      replyTo:replyTo?.id,quoteSource:resend?.quoteSource};
    const recipients=autoEditor?LIVE:effRecips;
    const auth=recipients.map(agent=>[agent,conv?.messageAuthority?.[agent]??[current?.access?.[agent],
      agent==='codex'?codexGrant:agent==='claude'?claudeWritesHere:undefined]]);
    const identity=JSON.stringify([url,payload,resend?.source.id,current?.id,auth,
      autoEditor?[conv?.driver,routing?.options]:undefined]);
    const previous=pendingSends.get(sendSlot);
    const attempt=previous?.identity===identity?previous:{identity,key:`ui-${crypto.randomUUID()}`,error:undefined};
    pendingSends.set(sendSlot,attempt);
    const parked=drafts.get(convId);
    sendInFlight.current=true;
    setSending(true);
    try {
      const sent=await post(url,{...payload,idempotencyKey:attempt.key});
      // MADS-075: Send now that can't enter the running turn says why; the message stays first in line.
      if(now && sent?.queued && sent.why && mounted.current)setSettingResult('Queued, not sent now: '+sent.why);
      if(pendingSends.get(sendSlot)!==attempt)return;
      if(!mounted.current){
        if(drafts.get(convId)!==parked)return;
        pendingSends.delete(sendSlot);
        releasePreviews(atts);
        if(resend)drafts.set(convId,resend.saved);else drafts.delete(convId);
      }else if(resend)finishResend(false);
      else { pendingSends.delete(sendSlot);releasePreviews(atts);drafts.delete(convId);setAtFrag(null);setText('');setReplyTo(null);setAtts([]);setSendError('');chooseBalanced(undefined); }
      void refresh();
    } catch (e: any) {
      if(pendingSends.get(sendSlot)===attempt){
        attempt.error=e.message;
        if(mounted.current)setSendError(e.message);
      }
    } finally {sendInFlight.current=false;if(mounted.current)setSending(false);}
  };
  const sendRef = useRef(send); sendRef.current = send;
  /** Enter right after the last keystroke: bring React's text up to the editor's before sending, so the last characters are never left behind. */
  const submitFromEditor = () => { const md = edRef.current?.getMarkdown(); if (md !== undefined && md !== text) flushSync(() => setText(md)); void sendRef.current(enterSendsNow() && canPrioritize); };
  const busyAgents = new Set<string>(liveRuns.map((r: any) => r.agent));
  const blocked = (rs: Agent[]) => rs.some(a => busyAgents.has(a));
  // The queue keeps order per agent only: a message waits for its own recipients (busy, or an earlier queued message
  // to one of them), never for a different agent.
  const waitsInQueue = (rs: Agent[], before = queue.length) => blocked(rs) || queue.slice(0, before).some(q => q.recipients.some(r => rs.includes(r)));
  // C-096 R1: an unmentioned Team message is for the lead, so only the lead's running turn may take it; another
  // agent's turn never does (its targetId would turn the Team request into a direct one for that agent).
  const target = autoEditor ? suggested?.driver as Agent|undefined : effRecips.length===1?effRecips[0]:undefined;
  const delivery=target && busyAgents.has(target)?state.delivery?.[target]:undefined;
  const plain=!!target && !resend && effMode==='direct';   // replies and files can join a running turn too
  const canPrioritize=(plain && delivery==='priority') || (!resend && effRecips.length>1 && blocked(effRecips));
  const willQueue = !(plain && (delivery==='parallel'||delivery==='steer')) && (canPrioritize || waitsInQueue(effRecips));
  const sendLabel = toolSetup ? 'Preview game tool setup' : willQueue ? 'Queue' : effRecips.length===1 && effRecips[0]==='chatgpt' ? 'Save note' : 'Send';
  // Replies and forwards use the conversation's access, independent of the current composer selection.
  const directReply = (m: Msg, a: Agent, body: string) => ({
    body, recipients: [a], mode: 'direct' as Mode, replyTo: m.id,
    codexMode: a === 'codex' && codexGrant && !conv?.unattended ? 'edits' as const : undefined,
    claude: a === 'claude' ? {...copts, mode:copts.mode==='edits'?'edits':'auto'} : undefined,
  });
  const forward = async (m:Msg, a:Agent, idempotencyKey:string) => {
    const by = m.sender==='owner' ? 'my' : (messageAuthor(m))+'’s';
    const item = directReply(m,a,`@${NAMES[a]} Please respond to ${by} message #${m.seq}.`);
    const result = await post(queueUrl+'send',{...item,idempotencyKey});
    void refresh();
    return result?.queued ? 'Queued' : 'Sent';
  };
  /** Sends the owner's answer to the agent that asked, as a reply (queued if that agent is still busy). */
  const answerQ = async (m: Msg, text: string) => {
    if (sendingQ.current.has(m.id) || sentQ.has(m.id)) return false;
    sendingQ.current.add(m.id);
    const a = m.sender as Agent;
    const body = `${ANSWER_PREFIX}\n\n${text}`;
    const item = studioQuestion(m) ? { body, recipients: [], mode: 'direct', team: 'auto', replyTo: m.id } : directReply(m, a, body);
    try { await post(queueUrl + 'send', { ...item, idempotencyKey: `ans-${crypto.randomUUID()}` }); setSentQ(d => new Set(d).add(m.id)); void refresh(); return true; }
    catch (e: any) { onError(e.message); return false; }
    finally { sendingQ.current.delete(m.id); }
  };
  // MADS-075: Stop all stops every reply at once, not one after another.
  const stopAll = async () => { await Promise.all(liveRuns.map((r: any) => post(`/api/runs/${r.id}/cancel`).catch(e => onError(e.message)))); };
  // The session's mode shows only when it differs from the default (Direct, hand-offs on) or the connection is not live.
  const modeNote = [effMode === 'direct' ? '' : effMode === 'independent' ? 'Independent round' : 'Discussion (one turn each, in order)',
    sessionRun && sessionRun.status !== 'RUNNING' ? (activeProduction(sessionRun) ? statusLabel(sessionRun.status) : '') :
      conv?.unattended ? (decisions.length ? (responding.length ? 'Run active' : 'Automation on') : 'Working without you') : '',
    waitingOnly && decisions.length === 1 ? 'Waiting for permission' : decisions.length ? decisionCount(decisions.length) : '', conn === 'live' ? '' : conn].filter(Boolean).join(' · ');
  // There is no Away mode switch: you ask the lead to work without you. A session that is, can be ended here.
  const endUnattended = () => post('/api/conversations/' + convId + '/unattended', { on: false }).then(refresh).catch(e => onError(e.message));
  // In the desktop app these actions sit in the title bar (useTitleBarSlot); in a browser tab, in this header.
  const barSlot = useTitleBarSlot();
  const headerActions = <div className="topic-actions">
            <Button className="icon-only" title="Help & feedback" aria-label="Help & feedback" onClick={()=>setFeedback({kind:'Report a problem'})}><Icon icon={CircleHelpIcon} size={20}/></Button>
            {(!gptOn || (state.exchanges as Exchange[]).some(x => x.conversation_id === convId)) && <Button className="icon-only" aria-label="ChatGPT Work" title="Open ChatGPT Work handoff" onClick={() => setWorkOpen(true)}><Icon icon={BriefcaseIcon} size={20} /></Button>}
            <Button className="icon-only" aria-label="Search this chat" title="Search this chat's whole history" onClick={() => setSearching(x => !x)}><Icon icon={SearchIcon} size={20}/></Button>
            <Button className="icon-only" aria-label="Name a checkpoint" title="Name a checkpoint at this point" onClick={() => { const top = streamRef.current?.getBoundingClientRect().top ?? 0; const art = [...(streamRef.current?.querySelectorAll('article') ?? [])].find(a => a.getBoundingClientRect().bottom > top + 8); const n = Number(/ message (\d+)$/.exec(art?.getAttribute('aria-label') ?? '')?.[1]); setReading(end < msgs.length || s.ceiling !== undefined || !atBottom ? (n || undefined) : undefined); setCheckpointOpen(true); }}><Icon icon={BookmarkPlusIcon} size={20}/></Button>
            <Button className="icon-only" aria-label="Continue in a new chat" title="Continue in a new chat with an editable summary" onClick={() => setContinueOpen(true)}><Icon icon={GitBranchIcon} size={20}/></Button>
            <Button onClick={() => download(`/api/conversations/${convId}/export`, `${conv?.title ?? convId}.md`)} className="icon-only" aria-label="Export" title="Export this session (Markdown)"><Icon icon={FileOutputIcon} size={20} /></Button>
            <Button type="text" danger className="danger icon-only" disabled={!liveRuns.length} onClick={stopAll} aria-label={liveRuns.length ? `Stop all ${liveRuns.length} replies in this session` : "Stop"} title={liveRuns.length ? `Stop all replies in this session (${liveRuns.length} running)` : 'Nothing is running'}><Icon icon={SquareIcon} size={20} filled />{liveRuns.length > 0 && <span className="count">{liveRuns.length}</span>}</Button>
            {sideContent && <Button className="icon-only activity-toggle" aria-pressed={showSide} title={showSide ? 'Hide activity sidebar' : 'Show activity sidebar'} aria-label={showSide ? 'Hide activity sidebar' : 'Show activity sidebar'} onClick={toggleSide}><Icon icon={showSide ? PanelRightCloseIcon : PanelRightOpenIcon} size={20} /></Button>}
  </div>;

  // Rows are memoized: typing, streaming and unrelated state changes must not re-render the 80 visible messages. Handlers reach the
  // latest closures through a ref, so the stable `rowHandlers` object never goes stale.
  const hr = useRef({ startResend, startReply, forward, answerQ, driver, onTask, onError, refresh });
  // Updated after each commit (not during render), so an abandoned render can never leave handlers from uncommitted state.
  useLayoutEffect(() => { hr.current = { startResend, startReply, forward, answerQ, driver, onTask, onError, refresh }; });
  const rowHandlers = useMemo<RowHandlers>(() => ({
    retry: (src, t) => hr.current.startResend(src, t), resend: (m, t) => hr.current.startResend(m, t), reply: m => hr.current.startReply(m),
    forward: (m, a, key) => hr.current.forward(m, a, key), answer: (m, t) => void hr.current.answerQ(m, t),
    dismiss: m => void post(`/api/messages/${m.id}/dismiss-question`).then(() => hr.current.refresh()).catch(e => hr.current.onError(e.message)), team: () => hr.current.driver(''),
    task: id => hr.current.onTask(id), error: msg => hr.current.onError(msg), report: setFeedback, zoom: setZoom,
    refresh: () => hr.current.refresh(),
  }), []);
  const changeContext = useMemo(() => !conv?.unattended && current?.routing && state.routingOptions
    ? { global: state.routingOptions, project: current, refresh: rowHandlers.refresh, conversationId: convId, chatLead: conv?.driver as Driver | undefined } : undefined,
  [conv?.unattended, conv?.driver, current, state.routingOptions, convId, rowHandlers]);
  return (
    <>
      <main className="main" aria-label="Session">
        <header className="topic chat-topic">
          <div><TitleEdit displayTitle={displayTitle} title={conv?.title ?? ''} onSave={t => post(`/api/conversations/${convId}/title`, { title: t }).then(refresh).catch(e => onError(e.message))} />
            {askedFrom.get(convId) && state.conversations.some((c:any)=>c.id===askedFrom.get(convId)) && <Button className="chat-task-link" title="Back to the session this question came from"
              onClick={()=>onConversation(askedFrom.get(convId)!)}>Back to {state.conversations.find((c:any)=>c.id===askedFrom.get(convId))?.title}</Button>}
            {conv?.taskId && <Button className="chat-task-link" title="Open this session's board task" onClick={()=>onTask(conv?.taskId)}>Task {conv?.taskId}</Button>}
            {modeNote && <div className="meta">{modeNote}{conv?.unattended && (!sessionRun || activeProduction(sessionRun)) && <> · <Button type="link" size="small" className="link" onClick={() => void endUnattended()}>End</Button></>}</div>}</div>
          <Button type="text" className="session-team" onClick={state.editTeam} aria-haspopup="dialog"
            title="Choose participants, lead and roles for this session">
            <span>{preferred ? [NAMES[preferred] + ' leads', ...allowed.filter(a => a !== preferred).map(a => NAMES[a])].join(' · ') : 'Choose session agents'}</span>
            <Icon icon={ChevronDownIcon} />
          </Button>
          {conv?.project_id && <Button type="text" className="icon-only workspace-toggle" aria-expanded={!hideWorkspace}
            aria-label={hideWorkspace ? 'Show workspace' : 'Hide workspace'} title={hideWorkspace ? 'Show workspace' : 'Hide workspace'}
            onClick={() => { localStorage.setItem('mads.chatOnly', hideWorkspace ? 'no' : 'yes'); setHideWorkspace(!hideWorkspace); }}>
            <Icon icon={hideWorkspace ? PanelTopOpenIcon : PanelTopCloseIcon} size={18} />
          </Button>}
          {barSlot ? createPortal(headerActions, barSlot) : headerActions}
        </header>
        {conv?.project_id && !hideWorkspace && <><div className="ws-split"><WorkspaceTabs onProduction={production.setData} projectId={conv.project_id} conversationId={convId} onConversation={onConversation} onTask={onTask} onError={onError} team={allowed} lead={preferred} decisions={decisions} onDecision={goTo} onZoom={setZoom} usage={agent => <AgentUsage agent={agent} meters={state.meters} project={current} />} /></div><PaneResize pane="workspace" /></>}
        {continueOpen && <ContinueDialog convId={convId} onClose={()=>setContinueOpen(false)} onError={onError} onCreated={id=>{setContinueOpen(false);void refresh().then(()=>onConversation(id));}}/>}
        {checkpointOpen && <CheckpointDialog convId={convId} reading={reading} onClose={()=>setCheckpointOpen(false)} onError={onError} onSaved={loadLongChat}/>}
        {searching && <ChatSearch convId={convId} onJump={seq => void goTo(seq)} onClose={() => setSearching(false)}/>}
        {feedback && <FeedbackDialog target={feedback} version={state.release?.version} support={state.links?.report??state.links?.support} close={()=>setFeedback(undefined)}/>}
        {current?.missing && <Button onClick={()=>state.openSettings('Projects')}>Folder not found · Locate it</Button>}
        <div className="sr-only" role="status" aria-atomic="true">{responding.length ? 'Replying: ' + responding.map((r: any) => NAMES[r.agent] ?? r.agent).join(', ') : ''}</div>
        <div className="stream" aria-label="Messages" role="region" ref={streamRef} onScroll={e => {
          const el = e.currentTarget;
          // Resizing can fire scroll before ResizeObserver pins the last reply again.
          if (atBottom && !focusPending && followedHeight.current !== el.clientHeight && !el.contains(document.activeElement)) return;
          setAtBottom(endSeq === undefined && s.ceiling === undefined && el.scrollHeight - el.scrollTop - el.clientHeight < 40);
        }}>
          {!msgs.length && <div className="empty-stream"><img src="/mads-small.svg" alt="" /><div>What would you like to work on?</div><div className="meta">{allowed.length ? 'Describe your goal below. Type @ to choose an agent or / for commands.' : 'Choose who can reply before sending a message.'}</div></div>}
          <EarlierHistory checkpoints={longChat.checkpoints} continuedFrom={longChat.continuedFrom} onOpen={onConversation} onJump={seq => void goTo(seq)}
            onRemove={id=>void post(`/api/conversations/${convId}/checkpoints/${id}/delete`).then(loadLongChat).catch(e=>onError(e.message))}/>
          {(start > 0 || more) && <Button disabled={loading} onClick={older}>Earlier messages</Button>}
          {msgs.slice(start, end).map(m => <MessageRow key={m.id} h={rowHandlers}
            waiting={m.status === 'streaming' && waitingOnRun(decisions, m.run_id)}
            outstanding={m.status === 'streaming' ? decisions.filter(d => d.agent === m.sender).length : 0} m={m} chatTitle={displayTitle ?? conv?.title} liveAgent={LIVE.includes(m.sender)} changeContext={changeContext}
            retrySource={m.reply_to && s.msgs[m.reply_to]?.sender==='owner' ? s.msgs[m.reply_to] : undefined}
            forwardKey={allowed.filter(a=>a!==m.sender && state.providers.some((p:any)=>p.id===a && p.ready)).join(',')}
            reportUrl={state.links?.report} projectId={conv?.project_id} answer={answers.get(m.id)} questionOpen={openQuestionIds.has(m.id)} withdrawn={withdrawn.has(m.id)} sent={sentQ.has(m.id)}
            live={s.live[m.id]} tool={m.run_id ? s.tool[m.run_id] : undefined} replyTarget={m.sender === "owner" && m.reply_to ? s.msgs[m.reply_to] : undefined} />)}
          {end < msgs.length && <Button onClick={() => { setEndSeq(msgs[end + 79]?.seq); requestAnimationFrame(() => streamRef.current?.scrollTo({top: 0})); }}>Newer messages</Button>}
          {end >= msgs.length && s.ceiling !== undefined && <><Button disabled={loading} onClick={() => void newer()}>Newer messages</Button><Button disabled={loading} onClick={() => void toLatest()}>Jump to latest</Button></>}
        </div>
        {(queue.length>0 || editing) && <ol className="pending-owner" aria-label="Queued messages">{queue.map(q => <li key={q.id} className={editing?.id===q.id?'editing':expandedQueue===q.id?'expanded':''}>
          <strong title={q.reason}>Queued · {listNames(q.recipients)}</strong>
          {editing?.id === q.id ? <>
            <Input.TextArea autoFocus autoSize={{minRows:4,maxRows:12}} aria-label="Edit queued message" readOnly={savingQueue} value={editing.body} onChange={e=>editQueued({...editing,body:e.target.value})}/>
            <Button type="primary" className="primary" disabled={savingQueue || !editing.body.trim()} onClick={()=>void saveQueued()}>Save edit</Button>
            <Button disabled={savingQueue} onClick={()=>editQueued(null)}>Cancel edit</Button>
            {editing.error && <div className="meta queue-reason" role="alert">{editing.error}</div>}
          </> : <><Button className="qbody" aria-expanded={expandedQueue===q.id} title={q.reason||"View message"} onClick={()=>expandQueue(expandedQueue===q.id?null:q.id)}>{q.body}</Button><Button disabled={!!editing} onClick={()=>editQueued({id:q.id,body:q.body})}>Edit</Button></>}
          {q.reason && (!blocked(q.recipients) || expandedQueue===q.id || editing?.id===q.id) && <div className="meta queue-reason">{q.reason}</div>}
          {((!q.reason?.startsWith('Delivery unconfirmed') && blocked(q.recipients) && (state.delivery===undefined || q.recipients.length>1 || q.recipients.some(a=>state.delivery?.[a]==='priority')))||q.reason?.startsWith('Stopped.')||q.reason?.startsWith('Team route changed.')) && <Button type="primary" className="primary" disabled={editing?.id===q.id || promoting===q.id} onClick={() => changeQueue(q, 'promote')}>{promoting===q.id ? 'Sending…' : 'Send now'}</Button>}
          <Button className="queue-remove" aria-label="Remove" title="Remove from the queue" disabled={editing?.id===q.id} onClick={() => changeQueue(q, 'remove')}><Icon icon={XIcon} /></Button>
        </li>)}
          {editing && !queue.some(q=>q.id===editing.id) && <li className="editing">
            <div role="status">This message left the queue. Copy your unsaved edit or discard it.</div>
            <Input.TextArea autoSize={{minRows:3,maxRows:12}} aria-label="Recovered queued edit" readOnly={savingQueue} value={editing.body} onChange={e=>editQueued({...editing,body:e.target.value})}/>
            <CopyButton text={editing.body}/><Button disabled={savingQueue} onClick={()=>editQueued(null)}>Discard edit</Button>
          </li>}
        </ol>}
        {zoom && <div className="lightbox" role="dialog" aria-label="Image" onClick={() => setZoom(null)} onKeyDown={e => e.key === 'Escape' && setZoom(null)} tabIndex={-1}><img src={zoom} alt="" />
          <Button className="lightbox-annotate" onClick={e => { e.stopPropagation(); setAnnot({ src: zoom, name: 'image.png' }); setZoom(null); }}><Icon icon={PencilIcon} /> Annotate</Button></div>}
        {annot && <AnnotateDialog src={annot.src} name={annot.name} onClose={() => setAnnot(null)} onAttach={f => { void addFiles([f]); focusComposer(); }} />}
        {/* Anchored to the composer's top edge, so it never overlaps it whatever the composer's height. */}
        {!atBottom && <div className="jump-anchor"><Button className="jump" onClick={() => {if (s.ceiling !== undefined) void toLatest(); else {setEndSeq(undefined); setAtBottom(true)}}}>{seen > 0 && latest>seen ? (latest-seen)+' new · ' : ''}Jump to latest <Icon icon={ArrowDownIcon} /></Button></div>}
        <div className={`composer ${dragging ? 'dragging' : ''}`}
          onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
          onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false); }}
          onDrop={e => { e.preventDefault(); setDragging(false); void addFiles([...e.dataTransfer.files]); }}>
          {dragging && <div className="drop-hint">Drop to attach and share in this session when sent</div>}
          {resend && <div className="replying meta resend-review">
            <span>Review message #{resend.source.seq} from {messageAuthor(resend.source)} · {effectiveEditing?'Can edit':'Without edits'}</span>
            <Button disabled={sending || uploading>0} onClick={()=>finishResend(true)}>Cancel resend</Button>
          </div>}
          {resendNotice && <div role="status" className="meta">{resendNotice}</div>}
          {resendBlocked && <Notice>This session is working without you. <Button onClick={() => void endUnattended()}>End it</Button> before resending.</Notice>}
          {replyTo && <div className="replying meta"><Icon icon={ReplyIcon} /> Replying to <span className={`who ${replyTo.sender}`}>{replyTo.sender === 'chatgpt' ? 'ChatGPT' : messageAuthor(replyTo)}</span> #{replyTo.seq}: {replyTo.body.replace(/\s+/g, ' ').slice(0, 90)}{replyTo.body.length > 90 ? '…' : ''}
            <IconButton icon={<Icon icon={XIcon} />} label="Cancel reply" onClick={() => setReplyTo(null)} /></div>}
          {(atts.length > 0 || uploading > 0) && <div className="atts" aria-label="Attachments">
            {atts.map(a => <span key={a.id} className="att">{a.preview ? <img src={a.preview} alt="" /> : <span className="att-icon"><Icon icon={FileIcon} /></span>}
              <span className="att-name" title={a.name}>{a.name}</span>{a.kind === 'image' && <IconButton disabled={sending || uploading > 0} label={`Annotate ${a.name}`} icon={<Icon icon={PencilIcon} />} onClick={() => void (async () => { const src = a.preview ?? await cachedBlob(`/api/attachments/${a.id}`); if (src) setAnnot({ src, name: a.name }); else onError('That image could not be opened.'); })()} />}<IconButton disabled={sending} label={`Remove ${a.name}`} icon={<Icon icon={XIcon} />} onClick={() => { releasePreviews([a]); setAtts(x => x.filter(y => y.id !== a.id)); }} /></span>)}
            {uploading > 0 && <span className="att meta"><span className="spinner" aria-hidden /> Uploading…</span>}</div>}
          {suggestions.length>0 && <div className="at-hints command-hints" role="group" aria-label="Chat commands">
            {suggestions.map(({choice,value})=><Button key={choice} onClick={()=>insertCommand(value)}>{choice}</Button>)}
            {command.startsWith('/team ') && command.includes(' workload ') && <span className="meta">Percentage sets Codex’s share</span>}
          </div>}
          {atHits.length > 0 && <div className="at-hints" id={'mention-list-'+convId} role="listbox" aria-label="Mention">{atHits.map((n, i) => <Button key={n.handle} id={'mention-opt-'+convId+'-'+i} role="option" aria-selected={i === atIndex}
            onMouseDown={e=>e.preventDefault()} onClick={()=>{const el=edRef.current!,{md,caret,frag}=liveAt();complete(md,caret,frag??atFrag!,n.handle);el.focus()}}>{atLabel(n)}</Button>)}<span className="meta">Tab</span></div>}
          <div className="sr-only" aria-live="polite">{atHits.length ? `Mention ${atLabel(atHits[atIndex] ?? atHits[0])}, ${Math.min(atIndex, atHits.length - 1) + 1} of ${atHits.length}. Tab to insert.` : ''}</div>
          {(!allowed.length || !!mentions?.denied.length) && <div className="meta">{shared.length && (!allowed.length || mentions?.denied.some(a=>shared.includes(a))) ? <Button className="link" onClick={state.editTeam}>Choose session agents</Button>
            : <AgentAccessAction state={state} onSettings={state.openSettings}/>}</div>}
          {mentions && !effRecips.length && <div role="alert" className="meta warn">{mentions.denied.length ? <>Include {listNames(mentions.denied)} in this session or remove {mentions.denied.length===1?'the mention':'those mentions'} before sending.</> : 'None of the agents you gave access to is connected. Check Settings → Agents and Project access.'}</div>}
          {sendError && <Notice>Message failed · {sendError} <Button onClick={()=>{
            const attempt=pendingSends.get(sendSlot);
            if(attempt)delete attempt.error;
            setSendError('');
          }}>Dismiss</Button></Notice>}
          {Object.values(routeErrors).map(({action,error})=><Notice key={action.key}>{action.label} · {error}
            <Button disabled={routeBusy[action.key]} onClick={()=>void runRouting(action)}>Retry</Button>
            <Button disabled={routeBusy[action.key]} onClick={()=>updateRouteError(action.key)}>Dismiss</Button>
          </Notice>)}
          {preview?.error && <Notice>Before sending · {preview.error}
            {preview.transfer && <Button onClick={()=>{chooseBalanced(false);setRecips([preview.transfer!])}}>Use {NAMES[preview.transfer]} directly</Button>}
            <Button onClick={()=>state.openSettings(preview.issue==='access'?'Permissions':'Team & Roles')}>Review settings</Button>
          </Notice>}
          {sessionRequests.map(({id,agent,status,detail})=><div key={id} role="status" className="meta">
            {NAMES[agent]} · {status==='pending'?'Refresh requested for the next regular turn':status==='applying'?'Refreshing session…':status==='effective'?'Session refreshed':'Session refresh failed'}
            {detail && <details><summary>Details</summary>{detail}</details>}
            {status==='failed' && <Button disabled={sessionBusy[agent]} onClick={()=>void refreshSession(agent)}>Try again</Button>}
            {status!=='applying' && <Button disabled={sessionBusy[agent]} onClick={()=>void refreshSession(agent,id)}>{status==='pending'?'Cancel refresh':'Dismiss refresh'}</Button>}
          </div>)}
          {Object.entries(sessionErrors).map(([agent,error])=><Notice key={agent}>{NAMES[agent]} session · {error.detail}
            <Button disabled={sessionBusy[agent]} onClick={()=>void refreshSession(agent,error.clear)}>Retry</Button>
            <Button disabled={sessionBusy[agent]} onClick={()=>updateSessionError(agent)}>Dismiss</Button>
          </Notice>)}
          {settingResult && <div role="status" className="meta">{settingResult}</div>}
          {!!allowed.length && !conv?.unattended && !preview?.error && <div role="status" className="meta composer-route">
            {(!!text.trim() || !!atts.length) && !chatCommand && !toolSetup && !!effRecips.length &&
              <strong>{autoEditor ? 'Team → ' : effMode === 'independent' ? 'Separate replies to ' : effRecips[0] === 'chatgpt' ? 'Local note for ' : 'To '}{listNames(effRecips)}</strong>}
            {accessReason && <span>{accessReason}</span>}
          </div>}
          {!autoEditor && effRecips.some(a=>a!=='chatgpt' && routing?.candidates.find((c:any)=>c.id===a)?.block) &&
            <div className="warn">{effRecips.map(a=>routing?.candidates.find((c:any)=>c.id===a)?.block).filter(Boolean).join(' · ')}. Choose another recipient or keep your draft.</div>}
          <div className="composer-bar">
            <AttachmentMenu editor={edRef} key={convId} convId={convId} atts={atts} disabled={sending || uploading>0} uploadFiles={()=>fileRef.current?.click()}
              onSelect={file=>{setAtts(files=>files.length<10 && !files.some(a=>a.id===file.id)?[...files,file]:files);focusComposer();}}/>
            <input ref={fileRef} type="file" multiple hidden onChange={e => { void addFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
            <MarkdownComposer ref={edRef} initialValue={text} ariaLabel="Message" aria-autocomplete="list" aria-controls={atHits.length ? 'mention-list-'+convId : undefined}
              aria-activedescendant={atHits.length ? 'mention-opt-'+convId+'-'+Math.min(atIndex, atHits.length - 1) : undefined} readOnly={sending}
              enterSends={viewPrefs.enterSends} liveFormatting={viewPrefs.liveMarkdown} defaultMode={viewPrefs.composerSource ? 'source' : 'live'} minRows={1} maxRows={8}
              onChange={md => onText(md, edRef.current?.getSelection().from ?? md.length)} onFocusChange={f => { if (!f) setAtFrag(null); }}
              onSubmit={submitFromEditor} onPasteFiles={fs => void addFiles(fs)}
              onKeyIntercept={e => {
                if(suggestions.length && e.key==='Escape'){e.preventDefault();setHideCommands(true);return true}
                if(suggestions.length && e.key==='Tab' && !e.shiftKey){e.preventDefault();insertCommand(suggestions[0].value);return true}
                if(atHits.length && atFrag!==null){
                  if(e.key==='Escape'){e.preventDefault();setAtFrag(null);return true}
                  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
                    e.preventDefault();setAtIndex((atIndex+(e.key==='ArrowDown'?1:-1)+atHits.length)%atHits.length);return true;
                  }
                  const now=liveAt();
                  if(now.frag!==null && now.hits.length){
                    const name=(now.hits[atIndex]??now.hits[0]).handle;
                    if(!e.shiftKey && (e.key==='Tab'||(e.key==='Enter'&&!e.ctrlKey&&!e.metaKey&&name.toLowerCase()!==now.frag.toLowerCase()))){
                      e.preventDefault();complete(now.md,now.caret,now.frag,name);return true;
                    }
                  }
                }
                return false; }}
              placeholder={(!autoEditor && effRecips.length ? 'Message '+listNames(effRecips) : 'Message the team')+' · @ to mention'+(viewPrefs.enterSends ? '' : ' · Ctrl+Enter to send')} />
            <div className="send-actions">
            <Button className="icon-only" aria-label="Ask in new session" title="Ask in new session (moves this draft's text to a new session in this project; attachments stay here; nothing is sent)"
              disabled={asking || sending || uploading>0 || !!resend || !text.trim()} onClick={()=>void askInNewChat()}><Icon icon={MessageSquarePlusIcon} size={20}/></Button>
            {(() => {
              const shown = (id: string) => effRecips.includes(id) || autoEditor && allowed.includes(id);
              const chips: ChipAgent[] = [];
              if (shown('claude')) chips.push({ id: 'claude', name: 'Claude', value: conversationModels, effective: copts, defaults: state.claudeModelDefaults ?? {}, saving: savingClaudeModel,
                onPick: (f, v) => void setCopts(f, v), modelNames: MODEL_NAMES, effortNames: EFFORT_NAMES });
              for (const [id, name, m] of [['codex', 'Codex', codexModel], ['gpt', 'GPT', gptModel]] as const) if (shown(id) && m.list.models.length > 0)
                chips.push({ id, name, value: m.conversation, effective: m.effective, defaults: state[id + 'ModelDefaults'] ?? {}, saving: m.saving, onPick: (f, v) => void m.set(f, v),
                  modelNames: Object.fromEntries([['default', 'Default'], ...m.list.models.map((x: string) => [x, x])]), effortNames: Object.fromEntries([['default', 'Default'], ...m.list.efforts.map((e: string) => [e, EFFORT_NAMES[e] ?? e])]) });
              return chips.length > 0 && <ModelChip agents={chips} />;
            })()}
            {canPrioritize && <Button className="send-now" onClick={() => void send(true)} disabled={sending || savingClaudeModel || savingCodexModel || (!text.trim() && !atts.length) || !effRecips.length || uploading > 0} aria-label="Send now"
              title={`Send now to ${listNames(effRecips.length ? effRecips : target ? [target] : [])} in the current session`}><Icon icon={ZapIcon} size={20} /></Button>}
            <Button type="primary" className="primary" onClick={() => void send()} disabled={sending || savingClaudeModel || savingCodexModel || uploading > 0 || !chatCommand && !toolSetup && (resendBlocked || (!text.trim() && !atts.length) || !effRecips.length)} aria-label={sendLabel} title={sendLabel}>{willQueue && !toolSetup ? <Icon icon={ClockIcon} size={20} /> : <Icon icon={ArrowUpIcon} size={18} />}</Button>
            </div>
          </div>
          {effRecips.includes('chatgpt') && <div className="meta warn">@ChatGPT creates a local note for ChatGPT Work. <Button className="link" onClick={()=>setWorkOpen(true)}>Open ChatGPT Work handoff</Button> To request a live reply instead, use @GPT.</div>}
        </div>
      </main>
      {workOpen && <Dialog title="ChatGPT Work" closeLabel="Close" className="work-card" width={760} onClose={()=>setWorkOpen(false)}>
          <WorkHandoff convId={convId} state={state} refresh={refresh} onError={onError} /></Dialog>}
      {showSide && sideContent && <SidePanel production={production} origin={convId} onConversation={onConversation} leadConversation={balanced && editsOn ? convId:undefined} state={state} projectId={conv?.project_id} onTask={onTask} lead={conv?.driver || 'claude'} />}
    </>
  );
}

/** Delivery receipts, every one kept (append-only): "Codex (4:16 PM), Claude (4:17 PM)". */
const receipts = (p: any): string => (p.deliveredTo ?? []).map((d: any) => `${NAMES[d.agent] ?? d.agent} (${timeText(d.at)})`).join(', ');

function Welcome(props:any) {
  const [error,setError]=useState('');
  const auth=useGptSignIn(props.state,props.refresh,setError);
  return <Setup {...props} auth={auth} authError={error}/>;
}

function CreateWorkspace(props:any) {
  const [error, setError] = useState('');
  const auth = useGptSignIn(props.state, props.refresh, setError);
  const [detail,setDetail]=useState<'project'|'chat'>();
  const [demo,setDemo]=useState(false);
  const shared={...props,auth,authError:error,onDone:props.preview?props.onPreviewDone:props.onDone};
  if(props.mode!=='quick')return <Wizard {...shared}/>;
  return <>
    <div hidden={demo || !!detail}><QuickStart {...shared} onCancel={props.state.projects.length?props.onCancel:undefined}
      onDetailed={setDetail} onDemo={()=>setDemo(true)}/></div>
    {demo&&<div className="first-run"><Setup {...shared} initialDemo onExitDemo={()=>setDemo(false)}/></div>}
    {detail&&<Wizard {...shared} mode={detail} onCancel={()=>setDetail(undefined)}/>}
  </>;
}

/** The conversation title; click to rename. */
function TitleEdit({ title, displayTitle, onSave }: { title: string; displayTitle?:string; onSave: (t: string) => void }) {
  const [edit, setEdit] = useState<string | null>(null);
  if (edit === null) return <h1><Button className="title-btn" title={'Rename · ' + title} onClick={() => setEdit(title)}>{displayTitle ?? title}</Button></h1>;
  const done = (save: boolean) => { if (save && edit.trim() && edit.trim() !== title) onSave(edit.trim()); setEdit(null); };
  return <h1><Input size="small" className="title-input" aria-label="Session title" autoFocus value={edit} maxLength={120} onChange={e => setEdit(e.target.value)}
    onKeyDown={e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); }} onBlur={() => done(true)} /></h1>;
}

function CopyButton({ text }: { text: string }) {
  const [ok, setOk] = useState(false);
  return <Button className="icon-btn" aria-label="Copy" title={ok ? 'Copied' : 'Copy text'} onClick={async () => { await navigator.clipboard.writeText(text); setOk(true); setTimeout(() => setOk(false), 1200); }}><Icon icon={ok ? CheckIcon : CopyIcon} /></Button>;
}

/** Buttons for an agent's question(s); "Other" lets the owner type an answer. */
/** Each question's unsent choices, by message; one question's choices never carry over to another. Kept for this page session only. */
const questionDrafts = new Map<string, { picks: string[][]; other: string[] }>();

function QuestionCard({ qs, onAnswer, onDismiss, onLater, choicesOnly, draftKey }: { qs: Question[]; onAnswer: (text: string) => void; onDismiss?: () => void; onLater?: () => void; choicesOnly?: boolean; draftKey: string }) {
  const saved = questionDrafts.get(draftKey);
  const fits = saved && saved.picks.length === qs.length;
  const [picks, setPicks] = useState<string[][]>(() => fits ? saved.picks : qs.map(() => []));
  const [other, setOther] = useState<string[]>(() => fits ? saved.other : qs.map(() => ''));
  useEffect(() => { questionDrafts.set(draftKey, { picks, other }); }, [draftKey, picks, other]);
  const toggle = (i: number, label: string, multi: boolean) => setPicks(p => p.map((x, j) => j !== i ? x : multi ? (x.includes(label) ? x.filter(y => y !== label) : [...x, label]) : (x[0] === label ? [] : [label])));
  const ready = qs.every((_, i) => picks[i].length || other[i].trim());
  const submit = () => {
    if (ready) onAnswer(answerText(qs, picks, other));
  };
  const submitOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.defaultPrevented || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat && e.currentTarget.value.trim()) submit();
  };
  /* One single-choice question: clicking an option is the answer. "Not yet" just closes the card (or opens the chat). */
  const instant = qs.length === 1 && !qs[0].multi;
  const choose = (i: number, label: string, multi: boolean) => {
    if (!instant) return toggle(i, label, multi);
    if (/^not yet\b/i.test(label.trim()) && onLater) return onLater();
    onAnswer(answerText(qs, [[label]], ['']));
  };
  return (
    <div className="qcard">
      {qs.map((q, i) => (
        <fieldset key={i}><legend>{q.question}{q.multi && <span className="meta"> (pick any)</span>}</legend>
          {instant && !onLater && <div className="meta">Choosing an option sends it immediately.</div>}
          <div className="qopts">{q.options.map(o => (
            <Button key={o.label} className={`qopt ${picks[i].includes(o.label) ? 'on' : ''}`} aria-pressed={instant ? undefined : picks[i].includes(o.label)} onClick={() => choose(i, o.label, q.multi)}>
              <span className="qlabel">{o.label}</span>{o.description && <span className="meta">{o.description}</span>}</Button>))}</div>
          {!choicesOnly && <Input className="qother" aria-label="Your own answer" aria-keyshortcuts="Enter"
            placeholder="Other: type your own answer" value={other[i]} onKeyDown={submitOnEnter}
            onChange={e => { const v = e.target.value; setOther(o => o.map((x, j) => j === i ? v : x)); if (!q.multi && v) setPicks(p => p.map((x, j) => j === i ? [] : x)); }} />}
        </fieldset>))}
      <div className="row cta-row"><span className="spacer" />{onDismiss && <Button onClick={onDismiss} title="Close without answering">Dismiss</Button>}{onLater && !(instant && qs[0].options.some(o => /^not yet\b/i.test(o.label.trim()))) && <Button onClick={onLater} title="Answer later" aria-label="Answer later">Later</Button>}
        {!(instant && choicesOnly) && <Button type="primary" className="primary" disabled={!ready} onClick={submit}>{instant ? 'Send custom answer' : 'Send answer'}</Button>}</div>
    </div>
  );
}

/** Image file paths mentioned in an agent's reply (outside code blocks), at most 6. */
function mentionedImages(text: string): string[] {
  const plain = text.replace(/```[\s\S]*?```/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  const found = [...plain.matchAll(/(?:[A-Za-z]:[\\/]|[\w.-]+[\\/])[^\s`'"<>|*?()]*?\.(?:png|jpe?g|gif|webp)\b/gi)].map(m => m[0]);
  return [...new Set(found)].slice(0, 6);
}
/** A drawing saved as SVG. Inside <img> its scripts and external links never run. */
function SvgImg({ path: p, alt, onZoom }: { path: string; alt: string; onZoom: (src: string | null) => void }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let url: string | undefined, live = true;
    void filePreviewBlob(p).then(b => { if (!live || !b) return; url = URL.createObjectURL(new Blob([b], { type: 'image/svg+xml' })); setSrc(url); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [p]);
  return src ? <Button className="thumb" title={alt} onClick={() => onZoom(src)}><img src={src} alt={alt} /></Button> : <span className="meta">{alt}</span>;
}
/** A message's Markdown, parsed again only when its text changes: typing in the composer re-renders the chat, and
 *  re-parsing every message (GitHub-style Markdown) on each keystroke made typing lag in long conversations. */
const MdBody = memo(function MdBody({ body, projectId, onZoom }: { body: string; projectId?: string; onZoom: (src: string | null) => void }) {
  // A stable image renderer: a new one each render would remount every image while the reply streams (flicker).
  const image = useCallback((s: string, alt: string) => projectId ? <AuthImg path={`/api/projects/${projectId}/image?path=${encodeURIComponent(s)}`} alt={alt} onZoom={onZoom} /> : null, [projectId, onZoom]);
  return <RichContent body={body} projectId={projectId} image={image} />;
});
/** Loaded images by API path, so a re-render (each streamed word) never refetches or blanks them. */
const imgCache = new Map<string, Promise<string | null>>();
const cachedBlob = (p: string) => { let v = imgCache.get(p); if (!v) { v = blobUrl(p); imgCache.set(p, v); void v.then(u => { if (!u) imgCache.delete(p); }); } return v; };
/** An image loaded with the bearer. Click to enlarge. */
function AuthImg({ path: p, alt, onZoom, hideOnError }: { path: string; alt: string; onZoom: (src: string | null) => void; hideOnError?: boolean }) {
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  useEffect(() => { let live = true; void cachedBlob(p).then(u => { if (live) setSrc(u); }); return () => { live = false; }; }, [p]);
  if (src === undefined) return <span className="thumb loading" aria-label={`Loading ${alt}`} />;
  if (!src) return hideOnError ? null : <span className="meta">[image not found: {alt}]</span>;
  return <Button className="thumb" title={alt} onClick={() => onZoom(src)}><img src={src} alt={alt} /></Button>;
}

const AGENT_SENDERS = ['claude', 'codex', 'gpt', 'chatgpt'];


function changeValue(value:unknown):string{
  if(typeof value==='boolean')return value?'On':'Off';
  if(Array.isArray(value))return value.map(v=>typeof v==='object'?v.name+' ('+changeValue(v.agents)+')':changeValue(v)).join(', ')||'None';
  if(value && typeof value==='object')return Object.entries(value).map(([k,v])=>k+' · '+changeValue(v)).join(' / ');
  return NAMES[String(value)]??String(value);
}
function changeSummary(change:Change){
  return (Object.keys(change.patch) as (keyof Options)[]).map(k=>labels[k]+' · '+changeValue(change.patch[k])).join(' · ');
}
async function saveChange(change:Change,projectId:string,conversationId?:string){
  const {scope,patch,expected}=change;
  if(scope==='chat'){
    if(!conversationId)throw Error('Open this session to apply its lead.');
    return post('/api/routing',{conversation:conversationId,driver:patch.driver,expected});
  }
  return post('/api/routing',{project:scope==='global'?undefined:projectId,patch,expected});
}
function TeamProposal({change,context}:{change:Change;context:ChangeContext}){
  const [status,setStatus]=useState<'idle'|'saving'|'saved'>('idle');
  const [error,setError]=useState('');
  const base:Partial<Options>=change.scope==='global'?context.global:change.scope==='chat'?{driver:context.chatLead}:context.project.routing.options;
  const scope=change.scope==='global'?'Global defaults':change.scope==='chat'?'This session':context.project.name;
  const fields=Object.keys(change.patch) as (keyof Options)[];
  const same=(values:Partial<Options>)=>fields.every(k=>JSON.stringify(values[k])===JSON.stringify(base[k]));
  const saved=same(change.patch);
  const stale=!same(change.expected);
  const apply=async()=>{
    setStatus('saving');setError('');
    try{await saveChange(change,context.project.id,context.conversationId);setStatus('saved');await context.refresh();}
    catch(e:any){setError(e.message);setStatus('idle');}
  };
  return <div className="qinline">
    <strong>Team &amp; Roles · {scope}</strong>
    {fields.map(k=><div key={k}>{labels[k]} · {change.expected[k]===undefined?'Project default':changeValue(change.expected[k])} → {changeValue(change.patch[k])}</div>)}
    {saved || status==='saved'?<div role="status">{saved?'Already set':'Applied'}</div>:stale?
      <div>Settings have changed. Ask for an updated suggestion.</div>:
      <Button disabled={status==='saving'} onClick={()=>void apply()}>Apply to {change.scope==='chat'?'this session':scope}</Button>}
    {error&&<div role="alert">{error}</div>}
  </div>;
}
type ChangeContext={global:Options;project:{id:string;name:string;routing:{options:Options}};refresh:()=>Promise<void>;conversationId?:string;chatLead?:Driver};

function ForwardButton({agent, send}: {agent:Agent; send:(agent:Agent,key:string)=>Promise<string>}) {
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const attempt=useRef('');
  const busy=useRef(false);
  useEffect(()=>{
    if(!status || status==='Sending')return;
    const timer=setTimeout(()=>{busy.current=false;setStatus('')},2000);
    return ()=>clearTimeout(timer);
  },[status]);
  const deliver=async()=>{
    if(busy.current)return;
    busy.current=true;
    setError('');setStatus('Sending');
    attempt.current ||= 'forward-'+crypto.randomUUID();
    try{
      const result=await send(agent,attempt.current);
      attempt.current='';setStatus(result);
    }catch(e:any){busy.current=false;setStatus('');setError(e.message)}
  };
  const title=(status ? status+' to ' : 'Send to ')+NAMES[agent];
  return <>
    <Button className="icon-btn forward-agent" style={{color:'var(--'+agent+')'}} aria-label={title} title={title}
      aria-disabled={!!status} onClick={()=>void deliver()}>
      <Icon icon={status==='Sent'?CheckIcon:status?ClockIcon:markOf(agent)}/>
    </Button>
    {error && <span role="alert" className="meta danger">{error}</span>}
  </>;
}

/** UC27: save a message as a decision in project memory (MADS.md). The owner trims the text first; the save appends a
 *  dated entry under Decisions (naming the chat) through the same revision-checked path as the memory editor, so a change made elsewhere since
 *  it was read is refused and nothing is overwritten. History is kept by the memory store. */
function DecisionSaver({ projectId, text, source, onDone }: { projectId: string; text: string; source?: string; onDone: () => void }) {
  const [draft, setDraft] = useState(text.trim());
  const [state, setState] = useState<{ busy?: boolean; error?: string; saved?: boolean }>({});
  // UC27: a decision can replace an earlier one in place instead of standing beside it.
  const [earlier, setEarlier] = useState<string[]>([]), [replaces, setReplaces] = useState('');
  useEffect(() => { get(`/api/projects/${projectId}/document`).then((doc: any) => setEarlier(decisionsIn(doc.text ?? '')), () => {}); }, [projectId]);
  const save = async () => {
    setState({ busy: true });
    try {
      const doc = await get(`/api/projects/${projectId}/document`);
      const day = new Date().toLocaleDateString([], { dateStyle: 'medium' });
      const next = appendDecision(doc.text, draft, day, source, replaces);
      await post(`/api/projects/${projectId}/document`, { text: next, expected: doc.revision });
      setState({ saved: true });
      setTimeout(onDone, 1200);
    } catch (e: any) { setState({ error: e.message }); }
  };
  return <div className="decision-saver" role="group" aria-label="Save as decision">
    {earlier.length > 0 && <label className="meta">Replaces <Pick label="Decision this replaces" value={replaces} onPick={setReplaces} disabled={state.busy || state.saved} wide
      options={[{ value: '', label: 'Nothing: a new decision' }, ...earlier.map(l => ({ value: l, label: l.slice(2, 110) }))]} /></label>}
    <textarea aria-label="Decision text" value={draft} rows={Math.min(8, Math.max(3, draft.split('\n').length))} onChange={e => setDraft(e.currentTarget.value)} disabled={state.busy || state.saved} />
    <div className="row">
      <Button type="primary" className="primary" disabled={!draft.trim() || state.busy || state.saved} onClick={() => void save()}>{state.saved ? 'Saved to MADS.md' : replaces ? 'Replace decision' : 'Save decision'}</Button>
      <Button disabled={state.busy} onClick={onDone}>Cancel</Button>
      {state.error && <span className="meta warn" role="alert">{state.error}</span>}
    </div>
  </div>;
}

type RowHandlers = { retry: (src: Msg, t: HTMLElement) => void; resend: (m: Msg, t: HTMLElement) => void; reply: (m: Msg) => void; forward: (m: Msg, a: Agent, key: string) => Promise<string>;
  answer: (m: Msg, text: string) => void; dismiss: (m: Msg) => void; team: () => void; task: (id: string) => void; error: (msg: string) => void; report: (t: FeedbackTarget) => void; zoom: (src: string | null) => void; refresh: (...a: any[]) => any };
/** One transcript row. Everything that changes per keystroke stays out of its props, so React skips it unless this message itself changed. */
const MessageRow = memo(function MessageRow({ h, m, waiting, outstanding, chatTitle, liveAgent, changeContext, retrySource, forwardKey, reportUrl, projectId, answer, questionOpen, withdrawn, sent, live, tool, replyTarget }:
  { h: RowHandlers; m: Msg; waiting: boolean; outstanding: number; chatTitle?: string; liveAgent: boolean; changeContext?: ChangeContext; retrySource?: Msg; forwardKey: string; reportUrl?: string; projectId?: string;
    answer?: Msg; questionOpen: boolean; withdrawn: boolean; sent: boolean; live?: string; tool?: string; replyTarget?: Msg }) {
  const forwardTo = useMemo(() => (forwardKey ? forwardKey.split(',') : []) as Agent[], [forwardKey]);
  return <MessageCard waiting={waiting} outstanding={outstanding} chatTitle={chatTitle} liveAgent={liveAgent} onTask={h.task} onReport={h.report} changeContext={changeContext} onTeam={h.team}
    onRetry={retrySource ? trigger => h.retry(retrySource, trigger) : undefined} forwardTo={forwardTo} onForward={(a, key) => h.forward(m, a, key)}
    onResend={trigger => h.resend(m, trigger)} reportUrl={reportUrl} m={m} projectId={projectId} onZoom={h.zoom} answer={answer} questionOpen={questionOpen} withdrawn={withdrawn}
    onAnswer={t => h.answer(m, t)} onDismiss={() => h.dismiss(m)} sent={sent} live={live} tool={tool}
    onAccess={(id, allow) => post(`/api/access-requests/${id}`, { allow }).catch(e => h.error(e.message))} onReply={() => h.reply(m)}
    onPin={on => post(`/api/messages/${m.id}/pin`, { pinned: on }).catch(e => h.error(e.message))} replyTarget={replyTarget}
    onCancel={() => m.run_id ? post(`/api/runs/${m.run_id}/cancel`).catch(e => { h.error(e.message); throw e; }) : Promise.resolve()}
    onConfirm={() => post(`/api/messages/${m.id}/confirm-provenance`).catch(e => h.error(e.message))} />;
});

function MessageCard({ waiting, outstanding, sent, chatTitle, liveAgent, forwardTo,onForward,onReport,changeContext,onTeam,onTask,onRetry,onResend, reportUrl, m, projectId, onZoom, answer, questionOpen, withdrawn, onAnswer, onDismiss, live, tool, onAccess, onCancel, onConfirm, onReply, onPin, replyTarget }: { waiting?: boolean; outstanding: number; sent?: boolean; chatTitle?: string; liveAgent:boolean;forwardTo:Agent[];onForward:(a:Agent,key:string)=>Promise<string>;onReport:(target:FeedbackTarget)=>void;changeContext?:ChangeContext;onTeam?:(action:boolean|'driver')=>void;onTask:(id:string)=>void;onRetry?:(trigger:HTMLElement)=>void;onResend:(trigger:HTMLElement)=>void; reportUrl?: string; m: Msg; collapsed?: boolean; collapsible?: boolean; onToggle?: () => void; projectId?: string; onZoom: (src: string | null) => void; answer?: Msg; questionOpen: boolean; withdrawn?: boolean; onAnswer: (text: string) => void; onDismiss: () => void; live?: string; tool?: string; onAccess: (id: string, allow: boolean) => void; onCancel: () => void; onConfirm: () => void; onReply: () => void; onPin: (on: boolean) => void; replyTarget?: Msg }) {
  const p = JSON.parse(m.provenance || '{}');
  const failure=m.status==='failed' ? diagnose(p.error,p.notDispatched) : undefined;
  const [reportOpen, setReportOpen] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const raw = m.status === 'streaming' || m.status === 'queued' ? (live ?? '') : m.body;
  const studioDecision = studioQuestion(m);
  const qp = useMemo(() => (liveAgent || studioDecision) && m.status === 'completed' ? parseQuestions(raw) : null, [liveAgent, studioDecision, m.status, raw]);
  const imgs = useMemo(() => projectId && m.sender !== 'owner' && m.status === 'completed' ? mentionedImages(m.body) : [], [projectId, m.sender, m.status, m.body]);
  const change = changeContext && m.status==='completed' && liveAgent && p.teamChange;
  const action = projectId && m.status==='completed' && liveAgent && p.scheduleChange;
  const body = action ? raw.replace(/^\x60{3}schedule[ \t]*\r?\n[\s\S]*?\r?\n\x60{3}[ \t]*$/gm,'').trim() : change ? proposalBody(raw) : qp?.questions.length ? qp.rest : raw;
  const isStudio = m.sender === 'system';
  // Agents' operation blocks are for MADS, not the chat. A reply that is only a review block keeps it: it is the review.
  // A saved shared file is shown below the reply, so its source block is not repeated above it.
  const visible = p.attachments?.length ? body.replace(/^\x60{3}shared-file[ \t]*\r?\n[\s\S]*?\r?\n\x60{3}[ \t]*$/m, '').trim() : body;
  const writing = useMemo(() => liveAgent && m.status !== 'completed' ? streamingView(raw) : null, [liveAgent, m.status, raw]);
  // MADS's own messages can quote an agent's blocks (a request passed to GPT); they are hidden there too.
  const shown = writing ? writing.text : liveAgent ? (stripOperationBlocks(visible) || (/```review/.test(visible) ? visible : ''))
    : isStudio ? stripOperationBlocks(visible) || visible : visible;
  // MADS's own plain notices show one line with a details button; anything the owner answers or acts on shows in full.
  const notice = isStudio && m.status === 'completed' && p.kind === 'studio-notice' && !qp?.questions.length && !raw.includes('```question')
    && !(p.agentRemoval || p.todoConfirm || p.submitRequest || p.accessRequest || p.toolSetup || p.reportId || p.scheduleChange || p.teamChange || p.routing || p.client === 'board')
    ? noticeLine(raw) : undefined;
  const [noticeOpen, setNoticeOpen] = useState(false);
  const view = useView();
  const active = m.status === 'queued' || m.status === 'streaming';
  // MADS-075: Stop shows at once; the reply ends when its process has stopped.
  const [stopping, setStopping] = useState(false);
  const stop = () => { if (stopping) return; setStopping(true); Promise.resolve(onCancel?.()).catch(() => setStopping(false)); };
  const liveRun = useContext(ActivityContext).find(run=>run.runId===m.run_id && run.conversationId===m.conversation_id);
  const configuration = p.configuration ?? liveRun?.configuration ?? {
    requested:p.requested,recorded:{model:p.model,effort:p.effort}
  };
  const tasks = active ? liveRun?.tasks ?? p.activityTasks ?? [] : [];
  const hasDetails = liveAgent && m.status !== 'queued' && m.status !== 'streaming';
  const showInline = hasDetails && (view.details === 'shown' || m.status === 'failed');
  // Team routing bookkeeping (who leads, work type, allowance) shows only with message details on, or when it needs the owner.
  const routingShown = !!p.routing && !p.routing.hidden && (view.details === 'shown' || !!p.routing.fallback || p.routing.resume === 'blocked'
    || ['review','held','blocked','reconcile','failed','interrupted'].includes(p.routing.status));
  const details = hasDetails ? <>
          {p.model && <>model {p.model}{p.effort ? ` · ${m.sender === 'codex' ? 'conversation effort' : 'effort'} ${p.effort}` : ''}{p.purpose ? ` · purpose ${p.purpose}` : ''}</>}
          <span>#{m.seq}</span> · {configuration.requested && (configuration.requested.model !== p.model || configuration.requested.effort !== p.effort) &&
            (configuration.requested.model || configuration.requested.effort) &&
            <> · <strong>requested {[configuration.requested.model,configuration.requested.effort].filter(Boolean).join(' / ')}</strong></>}
          {p.usage && <> · tokens in {p.usage.inputTokens ?? '?'} (cached {p.usage.cachedInputTokens ?? '?'}) / out {p.usage.outputTokens ?? '?'}</>}
          {m.sender === 'gpt' && <> · uses your ChatGPT plan</>}
          {p.handoff?.from && <> · <strong>asked by {NAMES[p.handoff.from as Agent] ?? p.handoff.fromName ?? p.handoff.from}</strong> (handoff {p.handoff.depth})</>}
          {Array.isArray(p.handoffTo) && p.handoffTo.length > 0 && <> · handed off to {p.handoffTo.map((a: string) => NAMES[a as Agent] ?? a).join(', ')}</>}
          {p.editAccess && <> · {p.editAccess.edit ? p.editAccess.confirmed ? <>can edit files ({p.editAccess.sandbox})</> : <>edit access requested ({p.editAccess.sandbox}), not confirmed by the agent</> : <strong>no edit access: {p.editAccess.reason}</strong>}</>}
          {p.compacted && <> · <strong>Claude summarized older messages</strong> to save space (saved rules, notes and CLAUDE.md still apply)</>}
          {p.historyTrimmed && <> · <strong>saw {p.historyTrimmed.pinned ? `${p.historyTrimmed.pinned} pinned + ` : ''}the latest {p.historyTrimmed.sent} of {p.historyTrimmed.total} messages</strong>{p.historyTrimmed.omitted ? ` (${p.historyTrimmed.omitted} older left out)` : ''} · {Math.round(p.historyTrimmed.chars / 1000)}k/{p.historyTrimmed.budget / 1000}k characters{p.historyTrimmed.overBudget ? ' (over the limit: the newest message is always sent)' : ''}</>}
          {p.contextBytes && <span> · Context in bytes · chat {p.contextBytes.prompt} · instructions {p.contextBytes.instructions} · {p.contextBytes.memorySource} {p.contextBytes.memory} · memory tool {p.contextBytes.memoryRead} · files omitted {p.contextBytes.unusedFiles}</span>}
          {p.usage?.costUsdEstimate !== undefined && <> · estimated API price ${Number(p.usage.costUsdEstimate).toFixed(3)} (for comparison only)</>}
          {p.rerouted && <> · <strong className="warn">model switched during this reply ({p.rerouted.map((r: any) => `${r.from ?? '?'} → ${r.to ?? '?'}`).join(', ')}); don’t use it as a formal review</strong></>}
          {!failure && p.notes?.length ? <> · {p.notes.join('; ')}</> : null}
          {p.mode === 'independent' && <> · independent answer: started fresh with only your message (ID {String(p.inputSha256 ?? '').slice(0, 10)}…)</>}
  </> : null;
  return (
    <article className={`msg ${m.sender} ${isStudio ? 'studio' : ''} st-${m.status}`} aria-label={`${messageAuthor(m)} message ${m.seq}`}>
      <div className="msg-head">
        <Who sender={p.client==='board'?'system':m.sender} label={p.client==='board'?'In Progress':m.sender === 'chatgpt' ? 'ChatGPT Work — imported' : p.agentName} />
        {m.run_id && <ExecutionConfiguration configuration={configuration} active={active}/>}
        <ActiveTaskLinks links={tasks.map((id:string)=>({id,projectId:projectId??''}))} onTask={(_pid,id)=>onTask(id)}/>
        {!waiting && STATUS_TEXT[m.status] && <span className={`badge st-${m.status}`}>{outstanding ? 'Working · ' + decisionCount(outstanding) : STATUS_TEXT[m.status]}</span>}
        <span className="meta" title={`Message #${m.seq}`}>{timeText(m.created_at)}</span>
        {p.continued && <span className="badge" title="Continues an earlier part of this reply, further up"><Icon icon={ReplyIcon} /> continued</span>}
        {p.steeredInto && m.sender === 'owner' && <span className="badge" title="Delivered into the agent's running turn"><Icon icon={ArrowLeftRightIcon} /> {m.recipients ? `sent into ${JSON.parse(m.recipients).map((a: string) => NAMES[a as Agent] ?? a).join(', ')}’s current turn` : 'sent into a running turn'}</span>}
        {p.handoff?.from && <span className="badge" title={`Handoff ${p.handoff.depth}`}><Icon icon={ArrowLeftRightIcon} /> asked by {NAMES[p.handoff.from as Agent] ?? p.handoff.from}</span>}
        {p.compacted && <span className="badge" title="Claude summarized older messages to save space. Saved rules, notes and CLAUDE.md still apply"><Icon icon={Minimize2Icon} /> summarized</span>}
        {p.rerouted && <span className="badge warn" title="The model was switched during this reply. Don’t use it as a formal review"><Icon icon={TriangleAlertIcon} /> model switched</span>}
        {waiting && !stopping ? <span className="warn" role="status">Waiting for permission</span>
          : (m.status === 'streaming' || m.status === 'queued') && <span className="working" role="status"><span className="spinner" aria-hidden />{stopping ? 'Stopping…' : m.status === 'queued' ? (p.waitingFor ?? 'Starting…') : tool ? <span className="tool-now" title={tool}>{tool}</span> : body ? 'Writing…' : 'Thinking…'}</span>}
        {(m.status === 'streaming' || m.status === 'queued') && <Button className="icon-btn" onClick={stop} disabled={stopping} aria-label={stopping ? 'Stopping reply' : 'Stop reply'} title={stopping ? 'Stopping…' : 'Stop this reply'}><Icon icon={XIcon} /></Button>}
        {AGENT_SENDERS.includes(m.sender) && ['completed','imported'].includes(m.status) && <ReportResponse response={m.body} provider={m.sender} destination={reportUrl}/>}
      </div>
      {routingShown && <details className="meta"><summary>Team · {NAMES[p.routing.driver]} leads · {NAMES[p.routing.agent]} · {({reconcile:'interrupted',inspected:'reviewed'} as Record<string,string>)[p.routing.status] ?? p.routing.status}{p.routing.fallback?' · reassigned':''}</summary>{p.routing.reason}
        {p.routing.fallback && <Button onClick={()=>onTeam?.('driver')}>Restore project default</Button>}
        {p.routing.submission && <div>Submission · {p.routing.submission}{p.routing.resume==='blocked'?' · remaining work held':''}</div>}
        {p.routing.changes?.map((change:any,index:number)=><div key={index}>
          {change.files.map((f:any)=><div key={f.file}>{f.kind} · <code>{f.file}</code></div>)}
          {change.renames.map((f:any)=><div key={f.from}>Rename · {f.from} → {f.to}</div>)}
        </div>)}
        </details>}
      {failure && <section className="failure" role="alert">
        <strong>{failure.category}</strong> · {failure.summary}
        <div>{failure.action}</div>
        <details><summary>Technical details</summary>{failure.detail} · Message #{m.seq}{m.run_id && <> · {m.run_id}</>}</details>
        <Button onClick={()=>onReport({kind:'Report a problem',agent:m.sender,status:'error'})}>Report a problem</Button>
        {p.notDispatched && onRetry && <Button onClick={e=>onRetry(e.currentTarget)}>Review and retry in composer</Button>}
      </section>}
      <>
      {replyTarget && <div className="meta reply-ref"><Icon icon={ReplyIcon} /> reply to {replyTarget.sender === 'chatgpt' ? 'ChatGPT' : messageAuthor(replyTarget)} #{replyTarget.seq}</div>}
      <div className="md">
        {p.reportId ? <><Button onClick={() => setReportOpen(true)}><Icon icon={FileIcon} /> Open run report</Button>{reportOpen && <ReportDialog run={{title:'Run report', report:body}} close={() => setReportOpen(false)} />}</> : notice?.full ? <span className="notice-line"><span className="notice-text">{notice.line}</span>
              <Button className="icon-btn" aria-label="Show details" title="Show details" onClick={() => setNoticeOpen(true)}><Icon icon={InfoIcon} /></Button>
              {noticeOpen && <Modal title={notice.line} close={() => setNoticeOpen(false)}><MdBody body={shown} projectId={projectId} onZoom={onZoom} /></Modal>}</span>
          : shown ? <MdBody body={shown} projectId={projectId} onZoom={onZoom} />
          : !waiting && (m.status === 'queued' || m.status === 'streaming') ? <span className="meta thinking"><span className="dots" aria-hidden><i /><i /><i /></span></span> : null}
      </div>
      {writing && writing.questions.length > 0 && <div className="qinline"><div className="meta">{active ? 'You can answer when this reply finishes:' : 'Not answered: this reply did not finish.'}</div>
        {writing.questions.map((q, i) => <div key={i}>{q.question}</div>)}</div>}
      {pro && action && projectId && <pro.ScheduleAction action={action} pid={projectId} id={m.id}/>}
      {pro && isStudio && p.kind === 'tool-setup' && <pro.ToolSetupAction preview={p.toolSetup} conv={m.conversation_id} id={m.id}/>}
      {change && changeContext && <TeamProposal change={change} context={changeContext}/>}
      {qp && qp.questions.length > 0 && <div className="qinline">{answer
        ? <><div className="meta">You answered (#{answer.seq}):</div><Markdown skipHtml remarkPlugins={GFM}>{answer.body.replace(/^Answer to your question:\s*/, '')}</Markdown></>
        : withdrawn ? <div className="meta">{messageAuthor(m)} withdrew this question.</div>
        : sent ? <div className="meta">Answer sent.</div>   // the choices disappear as soon as the answer is sent
        : !questionOpen ? <div className="meta">Closed · {qp.questions.map(q => q.question).join(' ')}</div>
        : <QuestionCard key={m.id} draftKey={m.id} qs={qp.questions} choicesOnly={studioDecision} onAnswer={onAnswer} onDismiss={onDismiss} />}</div>}
      {Array.isArray(p.attachments) && p.attachments.length > 0 && <div className="atts sent">{p.attachments.map((a: any) => a.kind === 'image'
        ? <AuthImg key={a.id} path={`/api/attachments/${a.id}`} alt={a.name} onZoom={onZoom} />
        : /\.svg$/i.test(a.name) ? <SvgImg key={a.id} path={`/api/attachments/${a.id}`} alt={a.name} onZoom={onZoom} />
        : <Button key={a.id} className="att" title="Download" onClick={e=>{const button=e.currentTarget as HTMLButtonElement;void download(`/api/attachments/${a.id}`,a.name).catch(()=>{button.disabled=true;button.textContent=a.name+' · Unavailable'})}}><Icon icon={FileIcon} /> {a.name}</Button>)}</div>}
      {imgs.length > 0 && (() => { const ps = imgs; return ps.length ? <div className="atts sent" aria-label="Images mentioned">{ps.map(x => <AuthImg key={x} path={`/api/projects/${projectId}/image?path=${encodeURIComponent(x)}`} alt={x} onZoom={onZoom} hideOnError />)}</div> : null; })()}
      {p.submitRequest && <div className="access-req">{p.submitRequest.message.includes('\n') && <pre className="submit-msg">{p.submitRequest.message}</pre>}<span className="meta">{({ running: 'Earlier version: not confirmed.', cancelled: 'Earlier version: never run.', submitted: 'Submitted by an earlier version.', nothing: 'Nothing to submit (earlier version).', failed: 'Submit failed (earlier version).', declined: 'Declined (earlier version).', unknown: 'Earlier version: MADS closed during the submit and it was not confirmed. Check your source control.', pending: 'Earlier version: never run.' } as Record<string, string>)[p.submitRequest.status] ?? p.submitRequest.status}</span></div>}
      {p.accessRequest && <div className="access-req">{p.accessRequest.status === 'pending'
        ? <><Button type="primary" className="primary" onClick={() => onAccess(p.accessRequest.id, true)}>Allow in this session</Button><Button onClick={() => onAccess(p.accessRequest.id, false)}>Deny</Button></>
        : <span className="meta">{({ allowed: 'Allowed in this session.', denied: 'Denied.', expired: 'No answer in 15 minutes: GPT went on without it.', cancelled: 'The reply was stopped.' } as Record<string, string>)[p.accessRequest.status] ?? p.accessRequest.status}</span>}</div>}
      {showInline && <div className="prov meta">{details}</div>}
      </>
      <div className="msg-actions-rail"><div className="msg-actions-stick">
      <div className="msg-actions" role="toolbar" aria-label="Message actions">
        <Button className="icon-btn" aria-label="Resend" title="Resend · review in composer" onClick={e=>onResend(e.currentTarget)}><Icon icon={RefreshCwIcon} /></Button>
        {m.sender !== 'system' && (m.status === 'completed' || m.status === 'imported') && <Button className={`icon-btn ${p.pinned ? 'on' : ''}`} onClick={() => onPin(!p.pinned)} aria-pressed={!!p.pinned} aria-label={p.pinned ? 'Unpin' : 'Pin'} title={p.pinned ? 'Pinned: always sent to GPT, in its exact words. Click to unpin.' : 'Pin: always send this to GPT, even when older messages are left out'}><Icon icon={PinIcon} /></Button>}
        {body && m.status !== 'queued' && m.status !== 'streaming' && <CopyButton text={m.body} />}
        {projectId && m.sender !== 'system' && (m.status === 'completed' || m.status === 'imported') && !!m.body.trim() &&
          <Button className={'icon-btn' + (deciding ? ' on' : '')} aria-label="Save as decision" title="Save as a decision in project memory (MADS.md)" aria-expanded={deciding} onClick={() => setDeciding(!deciding)}><Icon icon={BookmarkPlusIcon} /></Button>}
        {m.sender !== 'owner' && m.sender !== 'system' && (m.status === 'completed' || m.status === 'imported') && <Button className="icon-btn" onClick={onReply} aria-label="Reply" title="Reply"><Icon icon={ReplyIcon} /></Button>}
        {liveAgent && m.status==='completed' && <Button className="icon-btn" aria-label="Report a reply" title="Report a reply" onClick={()=>onReport({kind:'Report a reply',agent:m.sender})}><Icon icon={FlagIcon}/></Button>}
        {hasDetails && !showInline && <InfoPopover trigger="click" placement="bottomRight" rootClassName="info-popover" content={<div className="info-pop meta">{details}</div>}>
          <Button className="icon-btn" aria-label="Details"><Icon icon={InfoIcon} /></Button></InfoPopover>}
        {forwardTo.length>0 && m.status==='completed' && m.sender!=='system' && !!m.body.trim() &&
          <span className="message-forward" role="group" aria-label="Forward message">
            {forwardTo.map(a=><ForwardButton key={a} agent={a} send={onForward}/>)}
          </span>}
      </div>
      </div></div>
      {deciding && projectId && <DecisionSaver projectId={projectId} source={chatTitle} text={m.body} onDone={() => setDeciding(false)} />}
      {m.sender === 'chatgpt' && (
        <div className="prov meta">
          <strong className={p.status === 'complete' && !p.supersededBy ? '' : 'warn'}>{p.supersededBy ? 'Replaced by a newer response' : p.status === 'complete' ? 'complete' : `Incomplete${p.missingQuestions?.length ? ` (unanswered: ${p.missingQuestions.join(', ')})` : ''}`}</strong>
          {' · '}{p.supersededBy ? `replaced · won’t be sent to agents again${receipts(p) ? `; already sent to ${receipts(p)}` : '; it was not sent to any agent'}`
            : p.status !== 'complete' ? 'incomplete · not given to Claude or Codex'
            : p.ownerConfirmed ? `goes to Claude and Codex with their next replies${receipts(p) ? `; sent to ${receipts(p)}` : '; not sent yet'}`
            : 'not given to Claude or Codex until you confirm it'}
          {' · '}Handoff {p.exchangeId} · {p.delivery} · imported {new Date(p.importedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} · {p.files?.length ?? 0} files{p.modelSelfReported ? ` · model ${p.modelSelfReported} (self-reported)` : ''} · {p.identity}
          {p.limitations && <> · limitations: {String(p.limitations)}</>}
          {' · '}{p.ownerConfirmed ? <strong>confirmed by you</strong> : <Button className="link" onClick={onConfirm}>Confirm it came from my Work task</Button>}
        </div>)}
      {isStudio && p.kind === 'handoff' && <HandoffCard p={p} />}
    </article>
  );
}

function HandoffCard({ p }: { p: any }) {
  const [copied, setCopied] = useState(false);
  // Show and copy the current generator's prompt (raw text, never rendered as Markdown); fall back to the published one.
  const [prompt, setPrompt] = useState<string>(p.prompt);
  useEffect(() => { get(`/api/exchanges/${p.exchangeId}/launch-prompt`).then((r: any) => r?.prompt && setPrompt(r.prompt)).catch(() => {}); }, [p.exchangeId]);
  return (
    <div className="handoff-card">
      <div className="meta">Launch prompt (paste into a new Work task in a ChatGPT desktop local project that has the folder attached):</div>
      <pre className="prompt">{prompt}</pre>
      <Button onClick={async () => { await navigator.clipboard.writeText(prompt); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? 'Copied' : 'Copy prompt'}</Button>
      <Button onClick={() => post(`/api/exchanges/${p.exchangeId}/open-folder`)}>Open folder</Button>
    </div>
  );
}

function WorkHandoff({ convId, state, refresh, onError }: { convId: string; state: any; refresh: () => Promise<void>; onError: (s: string) => void }) {
  const [open, setOpen] = useState(false);
  const [area, setArea] = useState('ARCH'); const [title, setTitle] = useState('Independent review');
  const [qs, setQs] = useState(''); const [ev, setEv] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<any>(null);
  // D: a preview answer is shown only if nothing in the form (or the conversation) changed while it was being built.
  const formVer = useRef(0);
  const convIdRef = useRef(convId); convIdRef.current = convId;
  const edited = () => { formVer.current++; setPreview(null); };
  const xs = (state.exchanges as Exchange[]).filter(x => x.conversation_id === convId);
  // F04 / C-056: Publish always previews first; the owner then publishes exactly the previewed bytes, by digest.
  const makePreview = async () => {
    setBusy(true);
    const ver = formVer.current; const forConv = convId;
    try {
      const pv = await post(`/api/conversations/${convId}/handoffs`, { area, title, questions: qs.split('\n').map(s => s.trim()).filter(Boolean), evidence: ev.split('\n').map(s => s.trim()).filter(Boolean), dryRun: true });
      if (formVer.current === ver && forConv === convIdRef.current) setPreview(pv);   // stale: ignored
    } catch (e: any) { onError(e.message); } finally { setBusy(false); }
  };
  const publish = async () => {
    setBusy(true);
    try {
      await post(`/api/conversations/${convId}/handoffs`, { previewId: preview.previewId, requestSha: preview.requestSha });
      setPreview(null); setOpen(false); setQs(''); setEv(''); await refresh();
    } catch (e: any) { onError(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="work">
      <div className="meta">Saves a fixed copy of this session and the files you list into a handoff folder. You start a ChatGPT Work task on that folder yourself, and MADS imports the answer. For live answers, connect GPT in Settings.</div>
        {xs.map(x => (
          <div key={x.id} className="xrow">
            <div><strong>{x.id}</strong> <span className={`badge x-${x.status}`}>{x.status.replace('_', ' ')}</span></div>
            <div className="meta path" title={x.folder}>{x.folder}</div>
            {x.detail && <div className={`meta ${x.status === 'rejected' ? 'warn' : ''}`}>{x.detail}</div>}
            <div className="row">
              <Button onClick={() => post(`/api/exchanges/${x.id}/open-folder`).catch(e => onError(e.message))}>Open folder</Button>
              <Button onClick={async () => { const r = await post(`/api/exchanges/${x.id}/scan`).catch(e => { onError(e.message); return null; }); if (r && (r.status === 'none' || (r.status === 'rejected' && x.status === 'imported'))) onError(`${x.id}: ${r.detail}`); await refresh(); }}>Check for response</Button>
            </div>
            {x.status === 'imported' && x.candidate_sha && (
              <div className="meta warn">A different response (ID {x.candidate_sha.slice(0, 12)}…) is in the response folder. MADS keeps the imported one unless you accept this one. The earlier one then stays visible, marked as replaced.
                <div className="row"><Button onClick={async () => { const r: any = await post(`/api/exchanges/${x.id}/accept-revision`, { responseSha: x.candidate_sha }).catch(e => { onError(e.message); return null; }); if (r && r.status !== 'imported') onError(`${x.id}: the revised response was not imported: ${r.detail}`); await refresh(); }}>Accept this revised response</Button></div>
              </div>)}
          </div>))}
        {!open ? <Button onClick={() => setOpen(true)}>New Work handoff…</Button> : (
          <div className="form">
            <label>Area code <Input value={area} onChange={e => { setArea(e.target.value.toUpperCase()); edited(); }} maxLength={16} /></label>
            <label>Title <Input value={title} onChange={e => { setTitle(e.target.value); edited(); }} /></label>
            <label>Questions (one per line) <Input.TextArea rows={4} value={qs} onChange={e => { setQs(e.target.value); edited(); }} /></label>
            <label>Files to include (paths inside the project folder, one per line) <Input.TextArea rows={3} value={ev} onChange={e => { setEv(e.target.value); edited(); }} /></label>
            <div className="meta">Saves a copy of the finished messages and these files into a new handoff folder. MADS does not contact ChatGPT; you start the Work task yourself.</div>
            {!preview ? <div className="row"><Button type="primary" className="primary" disabled={busy} onClick={makePreview}>Preview…</Button><Button onClick={() => setOpen(false)}>Cancel</Button></div> : (
              <div className="preview">
                <div className="meta"><strong>Preview of {preview.exchangeId}</strong>: exactly these files would be written to {preview.handoffRoot} (ID {String(preview.requestSha).slice(0, 12)}…).
                  {' '}Session: {preview.transcriptMessages} messages included, {preview.withheld} left out. Project version: {preview.sourceRevision?.vcs === 'git' ? `git ${String(preview.sourceRevision.commit).slice(0, 10)}${preview.sourceRevision.uncommitted?.length ? `, uncommitted changes: ${preview.sourceRevision.uncommitted.join(', ')}` : ''}${preview.sourceRevision.detail ? ` (${preview.sourceRevision.detail})` : ''}` : preview.sourceRevision?.detail ?? 'unknown'}.</div>
                <ul className="meta">{preview.files.map((f: any) => <li key={f.path}>{f.path} · {f.bytes} bytes</li>)}</ul>
                <details><summary className="meta">READ_FIRST.md</summary><pre className="prompt">{preview.readFirst}</pre></details>
                <details><summary className="meta">CONVERSATION.md</summary><pre className="prompt">{preview.conversation}</pre></details>
                <div className="row"><Button type="primary" className="primary" disabled={busy} onClick={publish}>Save these files</Button><BackButton onClick={() => setPreview(null)}/></div>
              </div>)}
          </div>)}
    </div>
  );
}

/** The sidebar list (ConversationList.tsx) with live agent activity: which chats are working and on which tasks. */
function ConversationList(props:Omit<Parameters<typeof ConversationRows>[0],'runs'>){
  return <ConversationRows {...props} runs={useContext(ActivityContext)}/>;
}

type PendingQuestion={messageId:string;seq:number;agent:string;conversationId:string;projectId:string;title:string;at:string};
/** MADS-053: non-blocking notices for questions waiting in other chats. Never takes focus; dismissing does not answer. */
type LiveActivity=RunActivity;
function ExecutionConfiguration({configuration,active}:{configuration?:RunConfiguration & {recorded?:RunConfiguration['reported']};active?:boolean}){
  const known=(value?:string)=>value && !/^(default|unknown|unknown \(not reported\))$/i.test(value) ? value : undefined;
  const fields = (['model','effort'] as const).map(field => {
    const name = field === 'model' ? 'Model' : 'Reasoning effort';
    const sent = known(configuration?.requested?.[field]);
    const reported = known(configuration?.reported?.[field]);
    const recorded = known(configuration?.recorded?.[field]);
    const session = field==='effort' && configuration?.reportedEffortScope==='session';
    if (active && sent) return {text:sent,requested:true,detail:`${name} requested: ${sent}${reported ? '; provider reported: '+reported : ''}`};
    if (reported) return {text:reported+(session?' session':''),detail:`${name} reported by provider${session?' for the session':''}: ${reported}`};
    if (recorded) return {text:recorded+' recorded',detail:`${name} recorded in message history: ${recorded}`};
    if (sent) return {text:sent,requested:true,detail:`${name} requested: ${sent}; provider did not report it`};
    return {text:'',detail:`${name} unavailable`};
  });
  const visible=fields.filter(f=>f.text);
  const label=visible.map((f,i)=>f.text+(f.requested && !visible[i+1]?.requested?' requested':'')).join(' · ') || 'Model unavailable';
  return <span className="run-configuration" title={fields.map(f=>f.detail).join('\n')}>{label}</span>;
}

type ActiveTaskLink={projectId:string;id:string};
function ActiveTaskLinks({links,onTask}:{links:ActiveTaskLink[];onTask:(pid:string,id:string)=>void}){
  const [first,...rest]=links;
  if (!first) return null;
  const task=(link:ActiveTaskLink)=><Button key={JSON.stringify(link)} className="agent-task" title={'Open task '+link.id}
    onClick={()=>onTask(link.projectId,link.id)}>{link.id}</Button>;
  return <span className="active-task-links">{task(first)}
    {rest.length>0 && <Popover title={'Show '+rest.length+' more active tasks'} trigger={<>+{rest.length}</>}>
      {links.map(task)}
    </Popover>}
  </span>;
}
const ActivityContext=createContext<LiveActivity[]>([]);
type Sessions={active:number;max:number;waiting:{agent:string;title:string}[]};
const SessionsContext=createContext<Sessions|null>(null);
/** MADS-047: active versus maximum sessions, shown only when a limit is set or work is waiting. */
function SessionCount(){
  const s=useContext(SessionsContext);
  if(!s || (!s.max && !s.waiting.length))return null;
  const text='Sessions '+s.active+(s.max?' of '+s.max:'')+(s.waiting.length?' · '+s.waiting.length+' waiting':'');
  const detail=s.waiting.map(w=>(NAMES[w.agent]??w.agent)+' waiting in “'+w.title+'”').join('\n');
  return <div className="meta session-count" role="status" title={detail||text}>{text}</div>;
}
function ActivityProvider({state,children}:{state:any;children:ReactNode}){
  const [now,setNow]=useState<LiveActivity[]|null>(null);
  const [sessions,setSessions]=useState<Sessions|null>(null);
  useEffect(()=>{
    let live=true;
    let timer:ReturnType<typeof setTimeout>;
    const load=async()=>{
      try{const result=await get('/api/agents/now');if(live){setNow(result.now??[]);setSessions(result.sessions??null)}}
      catch{if(live){setNow(null);setSessions(null)}}
      if(live)timer=setTimeout(load,2000);
    };
    void load();
    return ()=>{live=false;clearTimeout(timer)};
  },[]);
  const activity:LiveActivity[]=now??(state.activeRuns??[]).map((r:any)=>{
    const chat=state.conversations.find((c:any)=>c.id===r.conversation_id);
    return {agent:r.agent,runId:r.id,conversationId:r.conversation_id,projectId:chat?.project_id,
      what:r.status==='queued'?'Queued':'Working',title:chat?.title??'Session'};
  });
  return <ActivityContext.Provider value={activity}><SessionsContext.Provider value={sessions}>{children}</SessionsContext.Provider></ActivityContext.Provider>;
}
function ReportDialog({run, close}: {run: any; close: () => void}) {
  const [copy, setCopy] = useState('Copy Markdown');
  return <Dialog title="Run report" closeLabel="Close report" className="run-report" width={850} onClose={close}
    footer={<Button onClick={() => navigator.clipboard.writeText(run?.report ?? '').then(() => setCopy('Copied')).catch(() => setCopy('Copy failed'))}>{copy}</Button>}>
    <div className="meta">{run?.title}</div>
    <article className="md"><MdBody body={run?.report ?? 'Report unavailable'} onZoom={() => {}} /></article>
  </Dialog>;
}

export type ProjectRuns = ReturnType<typeof useProjectRuns>;

// Publish the same snapshot to all three surfaces. The workspace refreshes on
// session events and polling. Keep the sidebar live when the workspace is hidden.
function useProjectRuns(projectId: string | undefined, hidden: boolean) {
  const [data, setData] = useState<ProductionData>();
  const [revision, refresh] = useReducer(n => n + 1, 0);
  useEffect(() => {
    if (!hidden || !projectId || !hasFeature('automation')) return;
    let live = true;
    const load = async () => {
      try {
        const result = await get<ProductionData>('/api/production?project=' + encodeURIComponent(projectId));
        if (live) setData(result);
      } catch { /* Keep the last known status until the next poll. */ }
    };
    void load();
    const timer = setInterval(load, 15000);
    return () => { live = false; clearInterval(timer); };
  }, [hidden, projectId, revision]);
  return { data, setData, refresh: () => {
    if (hidden) refresh();
    else window.dispatchEvent(new Event('mads-board'));
  } };
}

/** Right panel: the project's work in progress and plan usage. */
const NARROW_SIDEBAR = '(max-width: 1119px)';
function SidePanel({ production, state, projectId, onTask, leadConversation, origin, onConversation, lead }: { production:ProjectRuns; origin:string; onConversation:(id:string)=>void; leadConversation?:string; state: any; projectId?: string; onTask: (id: string) => void; lead?: string }) {
  const project=state.projects.find((p:any)=>p.id===projectId);
  const hasBoard=boardOn(project);
  const board = pro?.useBoard(hasBoard?projectId:undefined);   // `pro` never changes while MADS runs
  return (
    <aside className="inspector" aria-label="Project status" tabIndex={-1}>
      <PaneResize pane="activity" />
      <div className="side-scroll">
      {project && !project.folderless && <VcsLine key={project.id} projectId={project.id} conversationId={origin} lead={lead}/>}
      {pro && <pro.ProductionCard names={NAMES} Report={ReportDialog} production={production} decisions={pendingDecisions(state)} key={projectId} origin={origin} activeRuns={state.activeRuns ?? []} conversations={state.conversations} onConversation={onConversation} onTask={onTask} />}
      {pro && hasBoard && projectId && board && <pro.ActivityTasks key={projectId} origin={origin} conversations={board.conversations} onConversation={onConversation}
        leadConversation={leadConversation} lead={board.lead} projectId={projectId} tasks={board.tasks} onTask={onTask}/>}
      </div>
    </aside>
  );
}

const span = (mins?: number) => !mins ? 'window' : mins >= 10080 ? 'weekly' : mins >= 1440 ? `${Math.round(mins / 1440)}-day` : `${Math.round(mins / 60)}-hour`;
/** A usage bar. Details (reset time, counts) show in a tooltip on hover or keyboard focus. */
function Meter({ label, pct, tip, tone }: { label: string; pct?: number; tip?: string; tone?: 'ok' | 'warn' | 'bad' }) {
  const t = tone ?? (pct === undefined ? 'ok' : pct <= 10 ? 'bad' : pct <= 30 ? 'warn' : 'ok');
  return (
    <Tip title={tip}><div className="meter" role="group" tabIndex={tip && pct !== undefined ? 0 : undefined} aria-label={tip ? `${label} ${pct !== undefined ? Math.round(pct) + '% remaining' : ''}. ${tip}` : undefined}>
      <div className="meter-head"><span>{label}</span><span className={`meter-val ${t}`}>{pct !== undefined ? `${Math.round(pct)}%` : <span className="meta">Usage not reported</span>}</span></div>
      {pct !== undefined && <div className="bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={label}><i className={t} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></div>}
    </div></Tip>
  );
}
type MeterRow = { key: string; label: string; pct?: number; tone?: 'ok' | 'warn' | 'bad'; tip: string };
/** The plan windows as the providers report them, as meter rows. Claude's plan: 5-hour and weekly. The ChatGPT plan (shared by Codex, GPT and
 *  ChatGPT Work): whichever windows Codex reports. Nothing here is estimated. */
function planRows(plan: 'claude' | 'chatgpt', meters: any, project: any, now: number): MeterRow[] {
  const windowOf=(id:string,key:string)=>project?.routing?.candidates?.find((a:any)=>a.id===id)?.[key];
  const allowance=(id:string,key:string)=>remainingPercent(windowOf(id,key));
  /** The provider-reported reset: the routing window first (same source as the bar), then the raw meters.
   *  Claude's /usage text is parsed by the broker against its observation time, so a cached reading never drifts. */
  const resetAt=(...candidates:unknown[])=>candidates.map(epochMs).find(at=>at!==undefined && at>now);
  if (plan === 'claude') {
    const c = meters?.claude;
    return (['session', 'week'] as const).map(k => { const w = c?.windows?.[k === 'session' ? 'five_hour' : 'seven_day'];
      return { key: k, label: k === 'session' ? '5-hour' : 'Weekly', pct: allowance('claude',k==='session'?'short':'week'), tone: w?.status === 'rejected' ? 'bad' as const : undefined,
        tip: [resetLabel(resetAt(windowOf('claude',k==='session'?'short':'week')?.reset, w?.resetsAt, c?.planWindows?.[k === 'session' ? 'fiveHour' : 'weekly']?.resetsAt), now), w?.status === 'rejected' ? 'Limit reached.' : ''].filter(Boolean).join('\n') }; });
  }
  const p = meters?.chatgptPlan;
  const windows = [p, p?.secondary].filter((w: any) => Number.isFinite(w?.usedPercent)).sort((x: any, y: any) => (x.windowMins ?? 0) - (y.windowMins ?? 0));
  return windows.map((w: any, i: number) => { const l = span(w.windowMins);
    return { key: String(i), label: l[0].toUpperCase() + l.slice(1), pct: allowance('codex',w.windowMins>1440?'week':'short'),
      tip: resetLabel(resetAt(windowOf('codex',w.windowMins>1440?'week':'short')?.reset, w.resetsAt), now) }; });
}
/** The countdown in the tooltips stays current while the panel is open. */
function useNow(ms = 30000) {
  const [now,setNow]=useState(()=>Date.now());
  useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),ms);return()=>clearInterval(t);},[ms]);
  return now;
}
/** Plan usage as the providers report it. Nothing here is estimated except the Studio's own 7-day token counts. */
function UsageCard({ meters,project }: { meters: any;project:any }) {
  const now=useNow();
  if (!meters) return null;
  const c = meters.claude, plan = meters.chatgptPlan;
  const extra = c?.overage && (c.overage.inUse || c.overage.status === 'allowed');
  const gpt = planRows('chatgpt', meters, project, now);
  const sharedPlan = `Codex, GPT and ChatGPT Work share this plan${plan?.planType ? ` (${plan.planType})` : ''}.`;
  return (
    <div className="card usage"><h2>Usage <small className="meta">· remaining</small></h2>
      <h3 className="claude">Claude plan {extra && <Tip title={c.overage.inUse ? 'Using extra usage now: billed separately by Anthropic.' : 'Extra usage is on for your Claude account and is billed separately by Anthropic. MADS blocks Claude replies in projects where you have not allowed it (Settings → Privacy & Data). You can turn it off in your Claude account settings.'}><span className="warn tip-icon" tabIndex={0}><Icon icon={TriangleAlertIcon} label="Extra usage" /></span></Tip>}</h3>
      {planRows('claude', meters, project, now).map(({ key, ...row }) => <Meter key={key} {...row} />)}
      <h3 className="gpt" title={sharedPlan}>ChatGPT plan {meters.gpt?.exhaustedAt && <Tip title="GPT is paused: your ChatGPT plan’s usage for apps is used up for now."><span className="warn tip-icon" tabIndex={0}><Icon icon={TriangleAlertIcon} label="GPT usage used up" /></span></Tip>}</h3>
      {!gpt.length ? <div className="meta">Usage appears when Codex reports it.</div> : gpt.map(({ key, ...row }) => <Meter key={key} {...row} />)}
    </div>
  );
}
/** One agent's plan meters for its workstation card: the Claude plan for Claude, the shared ChatGPT plan for Codex and GPT. */
function AgentUsage({ agent, meters, project }: { agent: string; meters: any; project: any }) {
  const now=useNow();
  const plan = agent === 'claude' ? 'claude' : agent === 'codex' || agent === 'gpt' ? 'chatgpt' : undefined;
  if (!plan || !meters) return null;
  const rows = planRows(plan, meters, project, now);
  const title = plan === 'claude' ? 'Claude' : 'Codex + GPT';
  if (!rows.some(row => row.pct !== undefined || row.tone)) return <span className="meta">{title} · Usage unavailable</span>;
  return <div className="ws-usage" role="group" aria-label={title + ' remaining'}>
    <span className="ws-usage-title" title={plan === 'chatgpt' ? 'Codex and GPT share the same ChatGPT allowance' : undefined}>{title} · Remaining</span>
    {rows.length ? rows.map(({ key, ...row }) => <Meter key={key} {...row} />) : <span className="meta">Usage appears when {plan === 'claude' ? 'Claude' : 'Codex'} reports it.</span>}
  </div>;
}

function Capabilities({ state, project,onProbe }: { state: any;project:any; onProbe: () => Promise<void> }) {
  const [checking,setChecking] = useState(false);
  const capabilityText = (value:string) => ({'process-kill':'Stops the running process', documented:'Supported, according to its maker’s documentation', unknown:'Not verified', none:'Not supported', unsupported:'Not supported', native:'Uses the agent’s own stop command', 'owner-only':'You stop it in ChatGPT Work', verified:'Verified', observed:'Verified in testing'} as Record<string,string>)[value] ?? value;
  const caps = state.capabilities ?? {};
  return (
    <main className="main caps" aria-label="Usage">
      <header className="topic"><div><h1>Usage</h1><div className="meta">These are account connections. Manage each project's access in Settings → Project access.</div></div><Button disabled={checking} onClick={async()=>{setChecking(true);try{await onProbe()}finally{setChecking(false)}}} className="icon-only" aria-label={checking?"Checking connections…":"Check connections"} title={checking?"Checking connections…":"Check connections"}><Icon icon={RefreshCwIcon} /></Button></header>
      <div className="caps-grid">
        <UsageCard meters={state.meters} project={project}/>
        {([...shownAgents(state.providers,project,(state.activeRuns??[]).map((r:any)=>r.agent)).map((p:any)=>p.id),'chatgpt'] as Agent[]).map(a => { const c = caps[a]; return (
          <section key={a} className="card"><h2 className={a}>{NAMES[a]}</h2>
            {!c ? <div className="meta">Not checked</div> : <dl>
              <dt>Status</dt><dd>{state.providers.find((x:any)=>x.id===a)?.state ?? (c.available?'Available':'Unavailable')}</dd>
              {a!=='chatgpt' && <><dt>{project.name}</dt><dd>{agentReadiness(state,project,a)}</dd></>}
              <dt>Version</dt><dd>{c.version ?? '—'}</dd><dt>Account</dt><dd>{a === 'chatgpt' ? 'You launch the task in ChatGPT Work' : c.account ?? '—'}</dd>
              <dt>Can run automatically</dt><dd>{c.automatedInvocation ? 'Yes' : 'No, you start it manually'}</dd>
              <dt>Shows replies as written</dt><dd>{c.streaming ? 'Yes' : 'No'}</dd><dt>Stopping a reply</dt><dd>{capabilityText(c.cancel)}</dd>
              <dt>Continues earlier sessions</dt><dd>{capabilityText(c.sessionResume)}</dd><dt>Reads images</dt><dd>{capabilityText(c.imageInput)}</dd>
            </dl>}
            {state.host !== 'app' && c?.notes?.length > 0 && <ul className="cap-notes meta">{c.notes.map((n: string, i: number) => <li key={i}>{n}</li>)}</ul>}
            {state.host !== 'app' && a === 'codex' && state.codexLockdown && <div className="meta">Extra Codex tools turned off: {state.codexLockdown.verified ? 'confirmed' : 'NOT confirmed'} — {state.codexLockdown.detail}</div>}
          </section>); })}
      </div>
    </main>
  );
}
