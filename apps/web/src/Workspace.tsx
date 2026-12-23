import { decisionCount, waitingOnRun, type Decision } from './pendingDecisions.ts';
import { useEffect, useId, useRef, useState, type JSX } from 'react';
import { Progress, Steps, Tag, Timeline as AntTimeline } from 'antd';
import type { TimelineItemProps } from 'antd/es/timeline';
import { confirmDialog } from './dialogs.tsx';
import { CheckCircle2Icon, CircleIcon, CirclePauseIcon, ClockIcon, GitCompareIcon, ListChecksIcon, FileTextIcon, MonitorIcon, PlayIcon, RotateCcwIcon, TriangleAlertIcon, CircleXIcon, ShieldQuestionIcon, WrenchIcon, SquareIcon, InfoIcon, UserIcon, Loader2Icon } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { blobUrl, get, post, subscribe } from './api.ts';
import { extractDetails } from './chatBlocks.ts';
import { Icon, agentMark, type IconSpec } from './icons.tsx';
import { agentNoticeLine, assignedTask, baseName, changeSnippets, deskBody, touchedFiles, turnImages, turnReport, type DeskBody, type Thumb } from './deskBody.ts';
import {
  activeReviewRuns, agentDesks, agentName, clock, emptySnapshot, isRunning, itemFor, lastOwnerMessage, liveAgents, planProgress, reviewSummary, provenance,
  recordedReviews, reviewGroups, scopeWorkspace, splitTimeline, statusLabel, stepStatus, timelineEntries, toolText,
  type AgentRun, type Assignment, type BoardView, type Job, type PlanItem, type ProductionData, type ReviewRecord, type Schedule,
  type Snapshot, type TaskEvent, type TimelineEntry, type TimelineKind, type ToolsByRun, type WorkView,
} from './WorkspaceData.tsx';
import { inProgressChecklists } from './taskChecklist.ts';
import { hasFeature } from './features.ts';
import './workspace.css';

type Props = {
  onProduction: (data: ProductionData) => void;
  projectId: string; conversationId: string | null; onConversation: (id: string) => void;
  onTask: (taskId: string) => void; onError: (message: string) => void;
  /** The session's team roster and lead: one workstation each, always shown. */
  decisions?: Decision[]; onDecision?: (seq: number) => void;
  team?: string[]; lead?: string;
  /** Opens an image in the chat's viewer (the same lightbox the chat's images use). */
  onZoom?: (src: string) => void;
  /** The plan meters shown at the foot of an agent's card (the app owns the usage data). */
  usage?: (agent: string) => React.ReactNode;
};
type Tab = 'Workstations' | 'Checklist' | 'Timeline' | 'Jobs' | 'Reviews';
const allTabs = [{ name: 'Workstations', icon: MonitorIcon }, { name: 'Checklist', icon: ListChecksIcon }, { name: 'Timeline', icon: ClockIcon }, { name: 'Jobs', icon: WrenchIcon }, { name: 'Reviews', icon: GitCompareIcon }] as const;
const running = isRunning;

function useWorkspace(projectId: string, conversationId: string, onError: Props['onError'], timeline: boolean, onProduction: Props['onProduction']) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [tools, setTools] = useState<ToolsByRun>({});
  const [error, setError] = useState('');
  const errorHandler = useRef(onError);
  errorHandler.current = onError;
  const historyWanted = useRef(timeline);
  historyWanted.current = timeline;
  const reload = useRef<() => void>(() => {});
  useEffect(() => {
    let live = true, busy = false, pending = false, cursor = 0, latestSnapshotSeq = 0, lastError = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const base = '/api/projects/' + encodeURIComponent(projectId);
    const conv = '/api/conversations/' + encodeURIComponent(conversationId);
    const load = async () => {
      if (!live) return;
      if (busy) { pending = true; return; }
      busy = true;
      try {
        const [chat, production, work, board, jobs, schedules] = await Promise.all([
          get<Pick<Snapshot, 'messages' | 'runs' | 'lastEventSeq'>>(conv + '/messages'),
          hasFeature('automation') ? get<ProductionData>('/api/production?project=' + encodeURIComponent(projectId)) : { runs: [], pools: {} },
          hasFeature('automation') || hasFeature('board') ? get<WorkView>(base + '/work') : { workflows: [], working: [], waiting: [], forYou: [] } as WorkView,
          hasFeature('board') ? get<BoardView>(base + '/board') : { tasks: [], conversations: {} },
          hasFeature('jobs') ? get<{ runs: Job[] }>(base + '/jobs') : { runs: [] as Job[] },
          hasFeature('scheduling') ? get<{ schedules: Schedule[] }>(base + '/schedules') : { schedules: [] as Schedule[] },
        ]);
        const next: Snapshot = { ...chat, production: production.runs, work, board, jobs: jobs.runs, schedules: schedules.schedules, history: {} };
        latestSnapshotSeq = chat.lastEventSeq;
        if (historyWanted.current) {
          const tasks = scopeWorkspace(next, conversationId).tasks;
          const histories = await Promise.all(tasks.map(async t => [
            t.id, (await get<{ history: TaskEvent[] }>(base + '/board/' + encodeURIComponent(t.id) + '/history')).history,
          ] as const));
          next.history = Object.fromEntries(histories);
        }
        if (live) {
          onProduction(production);
          setSnapshot(next);
          setError(work.refreshError ?? '');
          lastError = '';
        }
      } catch (e) {
        if (live) {
          const message = e instanceof Error ? e.message : String(e);
          setError(message);
          if (lastError !== message) errorHandler.current(message);
          lastError = message;
        }
      } finally {
        busy = false;
        if (pending && live) { pending = false; queueLoad(); }
      }
    };
    const queueLoad = () => {
      if (!live || timer !== undefined) return;
      timer = setTimeout(() => { timer = undefined; void load(); }, 250);
    };
    reload.current = queueLoad;
    // Replay persisted tool events as well as listening for new ones. Other views are refreshed from snapshots.
    const stop = subscribe(conversationId, () => cursor, e => {
      if (!live) return;
      if (e.type === 'resync') {
        cursor = Math.max(cursor, latestSnapshotSeq);
        queueLoad();
        return;
      }
      if (e.seq && e.seq <= cursor) return;
      if (e.seq) cursor = e.seq;
      if (e.type === 'tool.status' && e.payload?.runId && e.payload?.name) {
        const { runId, name, status } = e.payload;
        if (['session', 'context', 'api', 'model'].includes(name)) return;
        setTools(old => ({ ...old, [runId]: [...(old[runId] ?? []), { name, status: String(status ?? '') }].slice(-24) }));
      } else if (e.type !== 'message.delta') queueLoad();
    }, state => { if (state === 'live') queueLoad(); });
    void load();
    const interval = setInterval(load, 5000);
    const onBoard = () => queueLoad();   // a task saved in MADS (a step ticked in the task dialog) shows at once, not on the next poll
    window.addEventListener('mads-board', onBoard);
    return () => { live = false; stop(); clearInterval(interval); window.removeEventListener('mads-board', onBoard); clearTimeout(timer); reload.current = () => {}; };
  }, [projectId, conversationId, onProduction]);
  useEffect(() => { if (timeline) reload.current(); }, [timeline]);
  return { snapshot, tools, error, reload: () => reload.current() };
}

export function WorkspaceTabs(props: Props): JSX.Element {
  return props.conversationId
    ? <ConversationWorkspace key={JSON.stringify([props.projectId, props.conversationId])} {...props} conversationId={props.conversationId} />
    : <WorkspaceFrame tab="Workstations" onTab={() => {}} disabled><Empty>Select a session to see its workspace.</Empty></WorkspaceFrame>;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="ws-empty">{children}</div>;
}
function WorkspaceFrame({ tab, onTab, children, disabled = false, counts = {}, reviews, hide = [] }: {
  reviews?: ReturnType<typeof reviewSummary>;
  tab: Tab; onTab: (tab: Tab) => void; children: React.ReactNode; disabled?: boolean; counts?: Partial<Record<Tab, number>>; hide?: Tab[];
}) {
  const id = useId();
  const [details, setDetails] = useState(false);
  const tabs = allTabs.filter(t => !hide.includes(t.name));
  return <section className="mads-workspace" aria-label="Session workspace">
    <div className="ws-tab-row">
    <div className="ws-tabs" role="tablist" aria-label="Workspace tabs" onKeyDown={e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) || disabled) return;
      e.preventDefault();
      const i = tabs.findIndex(t => t.name === tab);
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      onTab(tabs[next].name);
      (e.currentTarget.children[next] as HTMLButtonElement).focus();
    }}>
      {tabs.map(t => <button id={id + t.name} type="button" key={t.name} role="tab" aria-selected={t.name === tab}
        aria-description={t.name === 'Reviews' ? reviews?.label : undefined} title={t.name === 'Reviews' ? reviews?.label : undefined}
        aria-controls={id + 'panel'} tabIndex={t.name === tab ? 0 : -1} disabled={disabled} onClick={() => onTab(t.name)}>
        <Icon icon={t.icon} size={20} />{t.name}{!!counts[t.name] && <span className="ws-tab-count">
          {t.name === 'Reviews' && reviews && <Icon className={'ws-outcome ws-outcome-' + reviews.outcome} size={14}
            icon={reviews.outcome === 'changes' ? TriangleAlertIcon : reviews.outcome === 'approved' ? CheckCircle2Icon : reviews.outcome === 'running' ? Loader2Icon : ClockIcon} />}
          {counts[t.name]}</span>}
      </button>)}
    </div>
    {tab === 'Workstations' && <button type="button" className="ws-toggle-details"
      aria-expanded={details} aria-controls={id + 'panel'} onClick={() => setDetails(v => !v)}>
      {details ? 'Less detail' : 'Details'}
    </button>}
    </div>
    <div key={tab} className={details ? 'ws-body ws-expanded' : 'ws-body'} role="tabpanel" id={id + 'panel'} aria-labelledby={id + tab} tabIndex={0}>{children}</div>
  </section>;
}

function ConversationWorkspace({ onProduction, projectId, conversationId, onTask, onConversation, onError, team = [], lead, onZoom, usage, decisions = [], onDecision }: Props & { conversationId: string }) {
  const [tab, setTab] = useState<Tab>('Workstations');
  const [now, setNow] = useState(Date.now());
  const [controlling, setControlling] = useState(false);
  const { snapshot, tools, error, reload } = useWorkspace(projectId, conversationId, onError, tab === 'Timeline', onProduction);
  const controllingRef = useRef(false);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const s = snapshot ?? emptySnapshot;
  const scope = scopeWorkspace(s, conversationId);
  const p = scope.production;
  const plan = scope.items.length ? scope.items : scope.tasks.map(t => ({
    id: t.id, task: t.id, title: t.title, agent: t.assignee, status: t.status,
    result: t.blockedBy || undefined,
  }));
  const schedules = s.schedules.filter(s => s.on && s.continues === conversationId && s.next)
    .sort((a, b) => Date.parse(a.next!) - Date.parse(b.next!));
  const paused = p?.status === 'PAUSED';
  const pausedAt = paused && p.events.find(e => e.type === 'paused')?.at;
  const allowance = p?.events.find(e => e.type === 'allowance')?.detail;
  const groups = reviewGroups(recordedReviews(s, scope.items));
  const activeReviews = activeReviewRuns(s, scope.items);
  const control = async (op: 'pause' | 'resume') => {
    if (!p || controllingRef.current) return;
    controllingRef.current = true;
    setControlling(true);
    try { await post('/api/production/' + encodeURIComponent(p.id) + '/' + op); reload(); }
    catch (e) { onError(e instanceof Error ? e.message : String(e)); }
    finally { controllingRef.current = false; setControlling(false); }
  };
  const linkedTasks = new Set(s.board.tasks.map(t => t.id));
  const openTask = (id?: string) => id && linkedTasks.has(id) ? () => onTask(id) : undefined;
  // The Checklist tab exists only while there is a checklist to show: an automation plan, or an In progress task with checklist steps.
  const hasChecklist = scope.items.length > 0 || inProgressChecklists(s.board.tasks, new Set(scope.tasks.map(t => t.id))).length > 0;
  const hidden: Tab[] = [];
  if (!hasChecklist) hidden.push('Checklist');
  if (!scope.jobs.length && !schedules.length) hidden.push('Jobs');
  const reviews = reviewSummary(groups, activeReviews);
  if (!reviews.count) hidden.push('Reviews');
  const shown = hidden.includes(tab) ? 'Workstations' : tab;
  // A disappearing tab must not take the user back when new data arrives.
  useEffect(() => { if (shown !== tab) setTab(shown); }, [shown, tab]);
  return <WorkspaceFrame tab={shown} onTab={setTab} counts={{ Jobs: scope.jobs.length, Reviews: reviews.count }} reviews={reviews} hide={hidden}>
    {error && <p className="ws-error" role="alert">Could not refresh workspace. {error}</p>}
    {!snapshot ? <Empty>{error ? 'Workspace unavailable' : 'Loading workspace…'}</Empty> : <>
      {p && (paused || p.status === 'WAITING_FOR_ALLOWANCE') && <div className="ws-runhead">
        <div>
          <strong className="ws-state ws-warn"><Icon icon={paused ? CirclePauseIcon : ClockIcon} />{statusLabel(p.status)}{pausedAt && ' at ' + clock(pausedAt)}</strong>
          <span>{paused ? 'Current work may finish. New work is paused.' : allowance || p.title}</span>
        </div>
        <button type="button" disabled={controlling} onClick={() => void control(paused ? 'resume' : 'pause')}>
          <Icon icon={paused ? PlayIcon : CirclePauseIcon} />{paused ? 'Resume' : 'Pause run'}
        </button>
      </div>}
      {shown === 'Reviews' && <Reviews changes={reviews.changes} groups={groups} activeReviews={activeReviews} s={s} items={scope.items} openTask={openTask} />}
      {shown === 'Workstations' && <div className="ws-desk-layout">
        <div className="ws-desks">
          <Desks decisions={decisions} onDecision={onDecision} s={s} scope={scope} tools={tools} now={now} openTask={openTask} onConversation={onConversation} conversationId={conversationId} team={team} lead={lead} reload={reload} onError={onError} onZoom={onZoom} projectId={projectId} usage={usage}/>
        </div>
      </div>}
      {shown === 'Checklist' && (scope.items.length ? <Checklist items={plan} openTask={openTask} s={s} isBoard={false} />
        : <TaskChecklists s={s} linked={new Set(scope.tasks.map(t => t.id))} openTask={openTask} />)}
      {shown === 'Jobs' && <>
        {!!schedules.length && <section className="ws-plan"><header><strong>Scheduled work</strong></header>
          <ul>{schedules.map(schedule => <li key={schedule.id} className="ws-plan-row">
            <Icon icon={ClockIcon} /><span>{schedule.title || 'Scheduled run'}</span>
            <time dateTime={schedule.next!}>{Date.parse(schedule.next!) <= now ? 'Starting' :
              new Date(schedule.next!).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
          </li>)}</ul>
        </section>}
        {!!scope.jobs.length && <Jobs jobs={scope.jobs} onTask={openTask} reload={reload} onError={onError} />}
      </>}
      {tab === 'Timeline' && <Timeline s={s} scope={scope} openTask={openTask} />}
    </>}
  </WorkspaceFrame>;
}

type OpenTask = (id?: string) => (() => void) | undefined;
function TaskTitle({ item, openTask }: { item: { task?: string; title: string }; openTask: OpenTask }) {
  const action = openTask(item.task);
  return action ? <button type="button" className="ws-text-link" onClick={action}><small>{item.task}</small>{item.title}</button> : <span>{item.title}</span>;
}
function Agent({ id }: { id: string }) {
  return <span title={agentName(id)} className={'ws-agent ws-agent-' + id}><Icon icon={agentMark(id)} />{agentName(id)}</span>;
}
function elapsed(at: string, now: number) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(at)) / 1000));
  const minutes = Math.floor(seconds / 60);
  return String(minutes).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0') + ' elapsed';
}

/** Stops one agent's running turn (the owner's per-agent Stop; the composer's Stop ends every turn in the session). */
function StopRun({ run, name, onError, reload }: { run: string; name: string; onError: Props['onError']; reload: () => void }) {
  const [stopping, setStopping] = useState(false);
  const stop = () => {
    if (stopping) return;
    setStopping(true);
    post('/api/runs/' + encodeURIComponent(run) + '/cancel').then(() => reload(), (e: unknown) => { setStopping(false); onError(e instanceof Error ? e.message : String(e)); });
  };
  const label = (stopping ? 'Stopping ' : 'Stop ') + name;
  return <button type="button" className="ws-stop" aria-label={label} title={label} disabled={stopping} onClick={stop}><Icon icon={SquareIcon} size={12} filled /></button>;
}
/** The body area of one card: files (with code samples on request), thumbnails, reply or task. */
function DeskBodyView({ body, taskId, boardTitle, titleShown, boardStatus, openTask, onZoom, open, setOpen }: {
  body: DeskBody; taskId?: string; titleShown: boolean; boardTitle?: string; boardStatus?: string; openTask: OpenTask;
  onZoom?: Props['onZoom']; open: string[]; setOpen: (files: string[]) => void;
}) {
  const sample = (c: { file: string; snippet: string }) => <figure className="ws-sample" key={c.file}><figcaption title={c.file}>{baseName(c.file)}</figcaption><pre>{c.snippet}</pre></figure>;
  const strip = body.images?.length ? <div className="ws-thumbs">{body.images.map(t => <Thumbnail key={t.key} thumb={t} onZoom={onZoom} />)}</div> : null;
  return <>
    {strip}
    {body.kind === 'task' ? (taskId
      ? <div className="ws-body-task">{!titleShown && <TaskTitle item={{ task: taskId, title: boardTitle ?? taskId }} openTask={openTask} />}{boardStatus && <small>{statusLabel(boardStatus)}</small>}</div>
      : null)
      : body.kind === 'reply' ? <p className="ws-body-reply">{body.reply}</p>
      : <>
        <ul className="ws-body-files">{body.files.map(f => <li key={f} title={f}><span>{baseName(f)}</span>
          {body.withSnippet?.includes(f) && <button type="button" className="ws-text-link ws-show-change" aria-label={(open.includes(f) ? "Hide change for " : "Show change for ") + f} aria-expanded={open.includes(f)}
            onClick={() => setOpen(open.includes(f) ? open.filter(x => x !== f) : [...open, f])}>{open.includes(f) ? 'Hide change' : 'Show change'}</button>}</li>)}
          {body.more > 0 && <li className="ws-body-more">+{body.more} more</li>}</ul>
        {body.changes?.map(sample)}
        {body.kind === 'files+reply' && <p className="ws-body-reply">{body.reply}</p>}
      </>}
  </>;
}

/** A small image from the turn; a click opens it in the chat's image viewer. */
function Thumbnail({ thumb, onZoom }: { thumb: Thumb; onZoom?: Props['onZoom'] }) {
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  useEffect(() => { let live = true; void blobUrl(thumb.path).then(u => { if (live) setSrc(u); }); return () => { live = false; }; }, [thumb.path]);
  if (src === undefined) return <span className="ws-thumb ws-thumb-loading" aria-label={'Loading ' + thumb.alt} />;
  if (!src) return null;
  return <button type="button" className="ws-thumb" title={thumb.alt} onClick={() => onZoom?.(src)}><img src={src} alt={thumb.alt} /></button>;
}
const noImages = { img: ({ alt }: { alt?: string }) => <span>{alt}</span>, a: ({ href, children }: { href?: string; children?: React.ReactNode }) => <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a> };

function Desks({ decisions, onDecision, s, scope, tools, now, openTask, onConversation, conversationId, team, lead, reload, onError, onZoom, projectId, usage }: {
  decisions: Decision[]; onDecision?: Props['onDecision'];
  s: Snapshot; scope: ReturnType<typeof scopeWorkspace>; tools: ToolsByRun; now: number; openTask: OpenTask;
  onConversation: Props['onConversation']; conversationId: string; team: string[]; lead?: string;
  reload: () => void; onError: Props['onError']; onZoom?: Props['onZoom']; projectId: string; usage?: Props['usage'];
}) {
  // One desk per team agent, always shown in the same place, so cards don't pop on and off as turns start and end.
  const blocked = new Set(decisions.flatMap(p => p.runId ? [p.runId] : []));
  const { desks, waiting } = agentDesks(s.runs, [...team, ...decisions.map(d => d.agent)], lead, scope.assignments, blocked);
  const quiet = !decisions.length && !waiting.length && desks.every(d => !d.running && !d.next);
  // Files whose recorded change the owner opened with "Show change", by agent.
  const [shownChanges, setShownChanges] = useState<Record<string, string[]>>({});
  const nextText = (a: Assignment) => 'Next: ' + a.title + ' · ' + (a.state === 'Running' ? 'Assigned' : statusLabel(a.state)) + (a.reason ? ' · ' + a.reason : '');
  return <>
    {!desks.length && !waiting.length && <Empty>No agents are on this team yet.</Empty>}
    {desks.length > 0 && <div className={quiet ? 'ws-desk-grid ws-quiet' : 'ws-desk-grid'}>{desks.map(d => {
      const pending = decisions.filter(item => item.agent === d.agent);
      const r = d.run;
      const live = !!r && running(r);
      const working = live && !waitingOnRun(pending, r.id);
      const mixed = working && pending.length > 0;
      const item = r && itemFor(r, s.messages, scope.items);
      const assignment = r && scope.assignments.find(a => a.id === 'as_run_' + r.id);
      const input = r && s.messages.find(m => m.id === r.input_message_id);
      const summary = assignment?.title ?? item?.title;
      const title = r && summary && (assignment?.task || item?.task || !['Turn', 'Your message'].includes(summary)) ? summary : '';   // run info only: never text from the chat
      const events = (r && tools[r.id]) || [];
      const handoff = r?.status === 'waiting_handoff'
        ? scope.assignments.find(a => a.kind === 'consult' && a.id.startsWith('as_handoff_' + conversationId + ':' + r.output_message_id + ':'))
        : undefined;
      const status = r?.status === 'completed' && r.ended_at ? 'Finished ' + clock(r.ended_at)
        : r?.status === 'waiting_handoff' ? 'Waiting for ' + (handoff ? agentName(handoff.assignee) : 'a teammate') : !r ? 'Idle' : statusLabel(r.status) + (d.running > 1 ? ' · ' + d.running + ' turns' : '');
      const latest = events.at(-1);
      const activity = quiet && r?.status === 'completed' && assignment?.reason === 'Run finished' ? '' : r?.status === 'waiting_handoff' ? (handoff?.reason ?? '') : live ? (latest?.name === 'request_access' ? '' : latest ? toolText(latest) : 'Working…')
        : d.next ? nextText(d.next) : r ? (assignment?.reason ?? r.error ?? '') : '';
      const output = r && s.messages.find(m => m.id === r.output_message_id);
      const detail = d.lead && output?.status === 'completed' ? extractDetails(output.body) : undefined;
      const linked = item?.task ?? assignment?.task ?? r?.modelSelection?.taskId;
      const taskId = linked ?? assignedTask(s.board.tasks, d.agent)?.id;
      const boardTask = taskId ? s.board.tasks.find(t => t.id === taskId) : undefined;
      const notice = agentNoticeLine(s.messages, d.agent, { since: r?.started_at ?? undefined, now });
      const images = turnImages([input, output], projectId);
      const snippets = changeSnippets(output?.provenance);
      const open = shownChanges[d.agent];
      const report = r?.ended_at && r.status === 'completed' ? turnReport({ startedAt: r.started_at, endedAt: r.ended_at, provenance: output?.provenance, files: touchedFiles(output?.provenance).length }) : undefined;
      const body = d.lead ? deskBody({ live, files: touchedFiles(output?.provenance), reply: output?.body, hasTask: !!taskId, maxFiles: d.lead ? 8 : 3, maxReply: d.lead ? 360 : 140, notice, images, snippets, open }) : null;
      return <article key={d.agent} className={'ws-desk' + (d.lead ? ' ws-desk-lead' : '') + (!r ? ' ws-desk-idle' : r.ended_at ? ' ws-desk-done' : '')}>
        <header><span className="ws-desk-who"><Agent id={d.agent} />{d.lead && <small className="ws-lead-tag">Lead</small>}</span>
          <span className="ws-desk-status" title={quiet && r ? [r.model, r.effort, report].filter(Boolean).join(' · ') : undefined}>
            {pending.length && !mixed ? <button type="button" className="ws-needed" onClick={() => onDecision?.(pending[0].seq)}>
              Needs you{pending.length > 1 && ' · ' + pending.length}
            </button> : <><span className={'ws-dot' + (working ? ' ws-pulse' : '')} />{mixed ? 'Working' : status}</>}
            {live && r && <StopRun run={r.id} name={agentName(d.agent)} onError={onError} reload={reload} />}
          </span>
        </header>
        {pending.map(p => {
          const since = p.at ?? s.messages.find(m => m.seq === p.seq)?.created_at;
          return <button type="button" className="ws-decision" key={p.assignment} onClick={() => onDecision?.(p.seq)}
            title={agentName(d.agent) + ' ' + p.description}>
            <span className="ws-long">{mixed && pending.length === 1 ? decisionCount(pending.length)
              : p.action === 'Review' ? 'Waiting for permission' : 'Waiting for your answer'}</span>
            <span className="ws-short">{p.action === 'Review' ? 'Review access' : 'Answer question'}</span>
            <span className="sr-only"> · {agentName(d.agent)} {p.description}</span>
            {pending.length > 1 && <span className="ws-request-note" aria-hidden="true">{p.description}</span>}
            {since && !mixed && <span className="ws-request-note">{elapsed(since, now)}</span>}
          </button>;
        })}
        {title && <div className="ws-desk-title" title={title}>{r ? <TaskTitle item={{ title, task: item?.task ?? assignment?.task ?? r.modelSelection?.taskId }} openTask={openTask} /> : <span>{title}</span>}</div>}
        <div className="ws-desk-main">
        {(!pending.length || mixed) && (activity || live) && <div className="ws-activity" title={activity}>{activity}{live && r?.started_at && <span className="ws-elapsed">{elapsed(r.started_at, now)}</span>}</div>}
        {r && !pending.length && !(quiet && r.status === 'completed') && <div className="ws-desk-meta">{[r.model, r.effort, r.ended_at ? 'Finished ' + clock(r.ended_at) : r.started_at && 'Started ' + clock(r.started_at)].filter(Boolean).join(' · ')}</div>}
        {body && <div className="ws-desk-body">
          {!live && !taskId && (body.kind === 'reply' || body.kind === 'task') ? null : <DeskBodyView body={body} taskId={taskId} titleShown={!!linked && !!title && title === boardTask?.title} boardTitle={boardTask?.title} boardStatus={boardTask?.status} openTask={openTask}
            onZoom={onZoom} open={open ?? []} setOpen={files => setShownChanges(o => ({ ...o, [d.agent]: files }))} />}
        </div>}
        {d.lead && detail && <div className="ws-details" tabIndex={0}>{detail.title && <strong>{detail.title}</strong>}<Markdown skipHtml remarkPlugins={[remarkGfm]} components={noImages}>{detail.body}</Markdown></div>}
        </div>
        <footer className="ws-desk-foot">
          {report && !quiet && <div className="ws-turn-report">{report}</div>}
          {usage?.(d.agent)}
        </footer>
      </article>;
    })}</div>}
    {waiting.length > 0 && <div className="ws-waitstrip">{waiting.map(a => <div className="ws-wait" key={a.id}>
      <Agent id={a.assignee} /><span>{a.title} · {a.state === 'Running' ? 'Assigned' : statusLabel(a.state)}{a.reason && ' · ' + a.reason}</span>
      {openTask(a.task) && <button type="button" className="ws-text-link" onClick={openTask(a.task)}>{a.task}</button>}
      {a.conversation && a.conversation !== conversationId && <button type="button" onClick={() => onConversation(a.conversation!)}>Open session</button>}
    </div>)}</div>}
  </>;
}


/** Read-only: the checklist inside each task that is In progress (Markdown `- [ ]` / `- [x]` lines in the task's detail, kept by the agents). */
export function TaskChecklists({ s, linked, openTask }: { s: Snapshot; linked: Set<string>; openTask: OpenTask }) {
  const groups = inProgressChecklists(s.board.tasks, linked);
  if (!groups.length) return <Empty>No task is in progress. When a task is put In progress and has a checklist, it appears here and is checked off as the agents finish each step.</Empty>;
  return <>{groups.map(({ task, items }) => {
    const done = items.filter(i => i.done).length, open = openTask(task.id);
    return <section className="ws-plan ws-task-checklist" key={task.id} aria-label={'Checklist for ' + task.id}>
      <header><strong>{open ? <button type="button" className="link" onClick={open}>{task.id}</button> : task.id} · {task.title}</strong>
        <small>{items.length ? `${done} of ${items.length} steps complete` : 'No checklist in this task yet. The agents add one when a task has several steps.'}</small></header>
      {items.length > 0 && <Progress size="small" percent={Math.round(done / items.length * 100)} aria-label={'Completed steps in ' + task.id} format={() => done + '/' + items.length} />}
      {items.length > 0 && <ul className="ws-checks">{items.map((it, i) => <li key={i} className={it.done ? 'done' : ''}>
        <Icon icon={it.done ? CheckCircle2Icon : CircleIcon} size={16} /><span>{it.text}</span><span className="sr-only">{it.done ? ' (done)' : ' (not done)'}</span></li>)}</ul>}
    </section>;
  })}</>;
}

export function Checklist({ items, openTask, s, isBoard }: { items: PlanItem[]; openTask: OpenTask; s: Snapshot; isBoard: boolean }) {
  if (!items.length) return <Empty>No plan for this session. Tasks appear here when the session is linked to Task Board tasks or an Automation run.</Empty>;
  const { done, total } = planProgress(items);
  const steps = items.map(item => {
    const state = item.status.toLowerCase();
    const actual = s.runs.some(r => running(r) && itemFor(r, s.messages, items)?.id === item.id);
    const label = (state === 'running' && !actual ? 'Assigned' : statusLabel(item.status)) + (item.replacedBy ? ` · replaced by ${item.replacedBy}` : '');
    return {
      key: item.id, status: stepStatus(item.status, actual),
      className: 'ws-item-' + state.replace(/\s+/g, '-'),
      title: <span className="ws-step-title"><TaskTitle item={item} openTask={openTask} /></span>,
      description: <>
        <Tag bordered={false}>{label}</Tag>
        {!isBoard && <small className="ws-item-id">{item.id}</small>}
        {item.agent && <small><Agent id={item.agent} /></small>}
        {item.result && <small className="ws-plan-reason">{item.result}</small>}
        {item.replaces && <small className="ws-plan-reason">Replaces {item.replaces}{state === 'done' ? '' : `; ${item.replaces} stays blocked until this finishes`}</small>}
      </>,
    };
  });
  return <section className="ws-plan">
    <header><strong>{isBoard ? 'Linked tasks' : 'Plan'}</strong><small>{done} of {total} {isBoard ? 'tasks' : 'active items'} complete</small></header>
    {total > 0 && <Progress size="small" percent={Math.round(done / total * 100)} aria-label="Completed plan items" format={() => done + '/' + total} />}
    <Steps className="ws-steps" direction="vertical" size="small" items={steps} />
  </section>;
}

function Jobs({ jobs, onTask, reload, onError }: { jobs: Job[]; onTask: OpenTask; reload: () => void; onError: Props['onError'] }) {
  const [cancelling, setCancelling] = useState<string[]>([]);
  const cancel = async (j: Job) => {
    if (!await confirmDialog('Cancel ' + j.job_name + ' (' + j.id + ')?', { confirmLabel: 'Cancel job', title: 'Cancel this job?' }) || cancelling.includes(j.id)) return;
    setCancelling(ids => [...ids, j.id]);
    try { await post('/api/job-runs/' + encodeURIComponent(j.id) + '/cancel'); reload(); }
    catch (e) {
      onError(e instanceof Error ? e.message : String(e));
      setCancelling(ids => ids.filter(id => id !== j.id));
    }
  };
  return <section className="ws-plan"><header><strong>Jobs</strong></header><ul>{jobs.map(j => <li className="ws-plan-row" key={j.id}>
    <Icon icon={j.status === 'passed' ? CheckCircle2Icon : ClockIcon} /><div><TaskTitle item={{ title: j.job_name, task: j.task_id ?? undefined }} openTask={onTask} />
      <small>{j.id}{j.git_head && ' · ' + j.git_head.slice(0, 12)}{j.git_dirty == null ? '' : j.git_dirty ? ' · Dirty worktree' : ' · Clean worktree'}</small>
      {j.detail && <small>{j.detail}</small>}</div><div className="ws-plan-status">{statusLabel(j.status)}{j.exit_code != null && <small>Exit {j.exit_code}</small>}
        {['queued', 'running'].includes(j.status) && <button type="button" disabled={cancelling.includes(j.id)} onClick={() => void cancel(j)}>{cancelling.includes(j.id) ? 'Cancel requested' : 'Cancel job'}</button>}</div>
  </li>)}</ul></section>;
}

function reviewDiff(run: AgentRun, s: Snapshot) {
  const input = s.messages.find(m => m.id === run.input_message_id);
  if (!input || input.sender !== 'system' || provenance(input).kind !== 'mads-work') return undefined;
  // The production reviewer receives an exact diff in its recorded input packet, when one is available.
  const match = input.body.match(/(?:^|\n)(CHANGE(?: \(files in the owner's workspace[^\n]*\):|: Codex's changelist[^\n]*))\n([\s\S]*?)(?=\n\n(?:RE-REVIEW after correction|Check the change against the deliverable))/);
  return match ? match[1] + '\n' + match[2] : undefined;
}
/** One finding, clamped to a few lines; select it to read all of it. */
function Finding({ text }: { text: string }) {
  const [full, setFull] = useState(false);
  return <span className={'ws-finding' + (full ? ' ws-finding-full' : '')} role="button" tabIndex={0} title={full ? 'Show less' : 'Show all'} onClick={() => setFull(f => !f)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFull(f => !f); } }}>{text}</span>;
}
function Findings({ record }: { record: ReviewRecord }) {
  const { blocking, advisory, verdict } = record.verdict;
  return <div className="ws-findings">
    {blocking.map((finding, i) => <div key={'b' + i}><span className="ws-severity ws-blocking">Blocking</span><Finding text={finding} /></div>)}
    {verdict === 'changes' && !blocking.length && <div><span className="ws-severity ws-blocking">Returned</span><span>See the recorded review in the session.</span></div>}
    {advisory.map((finding, i) => <div key={'a' + i}><span className="ws-severity ws-advisory">Advisory</span><Finding text={finding} /></div>)}
  </div>;
}

function Reviews({ changes, groups, activeReviews, s, items, openTask }: { changes: number; groups: ReviewRecord[][]; activeReviews: AgentRun[]; s: Snapshot; items: PlanItem[]; openTask: OpenTask }) {
  return <>
    {activeReviews.map(r => {
      const item = itemFor(r, s.messages, items);
      const diff = reviewDiff(r, s);
      return <article className="ws-review" key={r.id}>
        <header><Icon icon={GitCompareIcon} /><strong>{running(r) ? 'Review started' : 'Review queued'}</strong><Agent id={r.agent} /></header>
        {diff && <details><summary>Recorded review diff</summary><pre>{diff}</pre></details>}
        {item && <TaskTitle item={item} openTask={openTask} />}
      </article>;
    })}
    {groups.length > 0 && <details className="ws-reviews" open>
      <summary>{groups.length} reviewed · {changes ? 'Changes requested on ' + changes : 'All approved'}</summary>
    {groups.map(group => {
      const latest = group[group.length - 1];
      const previous = group.slice(0, -1);
      const lastApproval = previous.findLastIndex(r => r.verdict.verdict === 'approve');
      const returns = previous.slice(lastApproval + 1).filter(r => r.verdict.verdict === 'changes').length;
      const approved = latest.verdict.verdict === 'approve';
      const header = approved ? (returns ? 'Correction approved' : 'Review approved') : 'Changes requested';
      const diff = reviewDiff(latest.run, s);
      return <article className={'ws-review' + (!approved ? ' ws-returned' : '')} key={latest.key}>
        <header><Icon icon={approved ? CheckCircle2Icon : RotateCcwIcon} /><strong>{header}</strong><Agent id={latest.run.agent} /></header>
        {diff && <details><summary>Recorded review diff</summary><pre>{diff}</pre></details>}
        {latest.target && <div className="ws-review-target"><Agent id={latest.target.agent ?? ''} /><TaskTitle item={latest.target} openTask={openTask} /></div>}
        {!latest.target && <small>{latest.verdict.item ?? (latest.verdict.changelist && 'Changelist ' + latest.verdict.changelist)}</small>}
        <Findings record={latest} />
        {group.length > 1 && <details><summary>Review history ({group.length})</summary>{previous.map(r => <div className="ws-review-history" key={r.message.id}>
          <strong>{agentName(r.run.agent)} · {r.verdict.verdict === 'approve' ? 'Approved' : 'Returned'} · {clock(r.message.completed_at ?? r.message.created_at)}</strong><Findings record={r} />
        </div>)}</details>}
      </article>;
    })}
    </details>}
  </>;
}
const TIMELINE_ICON: Record<TimelineKind, IconSpec> = {
  started: PlayIcon, finished: CheckCircle2Icon, failed: CircleXIcon, cancelled: CirclePauseIcon, queued: ClockIcon,
  approval: ShieldQuestionIcon, job: WrenchIcon, notice: InfoIcon, event: CircleIcon,
};
export function Timeline({ s, scope, openTask }: { s: Snapshot; scope: ReturnType<typeof scopeWorkspace>; openTask: OpenTask }) {
  const entries = timelineEntries(s, scope);
  const last = lastOwnerMessage(s.messages);
  const { before, after } = splitTimeline(entries, last ? Date.parse(last.created_at) : undefined);
  const live = liveAgents(s.runs);
  const end = useRef<HTMLDivElement>(null);
  const count = entries.length + live.length;
  // New activity keeps the newest entry (and the Working item) in view.
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'nearest' }); }, [count]);
  const item = (e: TimelineEntry, fresh: boolean): TimelineItemProps => ({
    key: e.id,
    className: 'ws-tl-' + e.kind,
    label: <time dateTime={e.at} title={new Date(e.at).toLocaleString('en-US')}>{clock(e.at)}</time>,
    dot: <span className={'ws-tl-dot ws-tl-dot-' + e.kind}><Icon icon={TIMELINE_ICON[e.kind]} size={14} /></span>,
    children: <div className={fresh ? 'ws-timeline-new' : undefined}>
      {e.agent && <span className={'ws-agent ws-agent-' + e.agent}><Icon icon={agentMark(e.agent)} size={14} /></span>}
      {openTask(e.task) ? <button type="button" className="ws-text-link" onClick={openTask(e.task)}>{e.text}</button> : e.text}
      {e.detail && <small>{e.detail}</small>}
    </div>,
  });
  const items: TimelineItemProps[] = [
    ...before.map(e => item(e, false)),
    ...(last ? [{ key: 'boundary', className: 'ws-boundary', dot: <span className="ws-tl-dot ws-tl-dot-boundary"><Icon icon={UserIcon} size={14} /></span>,
      children: <strong>Since your last message ({clock(last.created_at)})</strong> } as TimelineItemProps] : []),
    ...after.map(e => item(e, true)),
  ];
  return <section className="ws-timeline"><header><strong>Timeline</strong></header>
    {!entries.length && !last && <Empty>No recorded activity.</Empty>}
    <AntTimeline mode="left" items={items}
      pending={live.length ? <span role="status">Working… {live.map(agentName).join(', ')}</span> : undefined}
      pendingDot={<Icon icon={Loader2Icon} size={14} className="ws-spin" />} />
    {last && !after.length && <small>No recorded activity since your last message.</small>}
    <div ref={end} />
  </section>;
}
