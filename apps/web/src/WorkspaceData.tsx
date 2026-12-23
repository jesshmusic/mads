import { parseReview, type ReviewVerdict } from '../../broker/src/reviewPolicy.ts';
import { parseQuestions, QUESTION_SENDERS } from '../../broker/src/questions.ts';

export interface Message {
  id: string; sender: string; seq: number; status: string; body: string; provenance: string;
  created_at: string; completed_at?: string | null; reply_to?: string | null;
}
export interface AgentRun {
  id: string; agent: string; status: string; input_message_id: string; output_message_id: string;
  created_at: string; started_at?: string | null; ended_at?: string | null;
  model?: string | null; effort?: string | null; error?: string | null; attempt?: number;
  modelSelection?: { assignmentId?: string; taskId?: string; capability?: string };
}
export interface PlanItem {
  id: string; task?: string; agent?: string; title: string; status: string; result?: string | null; kind?: string;
  /** UC23: the blocked item this one replaces, or the item replacing this one. */
  replaces?: string; replacedBy?: string;
}
export interface Production {
  id: string; conversation_id: string; title: string; status: string; tasks: string[];
  report?: string | null; end_reason?: string | null; ends_at?: string | null;
  state?: { open: string[]; blocked: string[] };
  schedule_id?: string | null; created_at: string; started_at?: string | null; ended_at?: string | null;
  events: { type: string; detail: string; at: string }[]; work: PlanItem[];
}
export type ProductionData = { runs: Production[]; pools: Record<string, { label: string; status: string; until?: number }> };
export interface Assignment {
  id: string; workflow: string; kind: string; assignee: string; state: string; title: string;
  reason?: string; task?: string; conversation?: string; since?: string;
}
export interface WorkView {
  workflows: { id: string; conversation?: string; production?: string }[];
  working: Assignment[]; waiting: Assignment[]; forYou: Assignment[];
  refreshError?: string;
}
export interface Task {
  id: string; title: string; status: string; assignee?: string; blockedBy?: string | null; statusNote?: string; notes?: string;
}
export interface BoardView { tasks: Task[]; conversations: Record<string, string> }
export interface TaskEvent { actor: string; op: string; detail: string; at: string }
export interface Job {
  id: string; conversation_id?: string | null; task_id?: string | null; job_name: string; status: string;
  requested_by: string; created_at: string; started_at?: string | null; ended_at?: string | null;
  exit_code?: number | null; detail?: string | null; git_head?: string | null; git_dirty?: number | null;
}
export interface Schedule { id: string; title?: string; on: boolean; next?: string | null; continues?: string }
export interface Snapshot {
  messages: Message[]; runs: AgentRun[]; lastEventSeq: number; production: Production[];
  work: WorkView; board: BoardView; jobs: Job[]; schedules: Schedule[];
  history: Record<string, TaskEvent[]>;
}
export const emptySnapshot: Snapshot = {
  messages: [], runs: [], lastEventSeq: 0, production: [],
  work: { workflows: [], working: [], waiting: [], forYou: [] },
  board: { tasks: [], conversations: {} }, jobs: [], schedules: [], history: {},
};

export const agentName = (id?: string) => ({ claude: 'Claude', codex: 'Codex', gpt: 'GPT', copilot: 'Copilot', chatgpt: 'ChatGPT Work', owner: 'You', lead: 'Lead', system: 'MADS' }[id ?? ''] ?? id ?? '');
export const clock = (at: string) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
export const statusLabel = (status: string) => ({
  'IN PROGRESS': 'In progress', 'waiting_approval': 'Waiting for approval', 'waiting_handoff': 'Waiting for teammate',
  'cancel_uncertain': 'Stop unconfirmed', 'completed': 'Run finished', 'queued': 'Starting', 'AwaitingReview': 'Awaiting review',
  'OwnerHold': 'Waiting for you', 'awaiting-review': 'Awaiting review', 'review': 'In review',
  'WAITING_FOR_ALLOWANCE': 'Waiting for allowance', 'COMPLETED_WITH_BLOCKERS': 'Completed with blockers',
}[status] ?? status.toLowerCase().replace(/[_-]/g, ' ').replace(/^./, s => s.toUpperCase()));

export function provenance(message?: Message): Record<string, unknown> {
  try { return JSON.parse(message?.provenance || '{}') ?? {}; } catch { return {}; }
}

export function itemFor(run: AgentRun, messages: Message[], items: PlanItem[]) {
  const input = messages.find(m => m.id === run.input_message_id);
  const id = provenance(input).workItem ?? run.modelSelection?.assignmentId;
  return items.find(item => item.id === id);
}

export const activeProduction = (p: Production) => ['RUNNING', 'PAUSED', 'WAITING_FOR_ALLOWANCE'].includes(p.status);
export function sessionProduction(runs: Production[], conversationId: string) {
  const current = runs.filter(p => p.conversation_id === conversationId);
  return current.find(activeProduction) ?? current.at(0);
}
export function scopeWorkspace(s: Snapshot, conversationId: string) {
  const productions = s.production.filter(p => p.conversation_id === conversationId);
  const production = sessionProduction(productions, conversationId);
  const flowIds = new Set(s.work.workflows.filter(f => f.conversation === conversationId).map(f => f.id));
  const assignments = [...s.work.working, ...s.work.waiting, ...s.work.forYou]
    .filter(a => a.conversation === conversationId || flowIds.has(a.workflow));
  const taskIds = new Set([
    ...Object.entries(s.board.conversations).filter(([, conv]) => conv === conversationId).map(([task]) => task),
    ...productions.flatMap(p => p.tasks),
    ...assignments.flatMap(a => a.task ? [a.task] : []),
    ...s.runs.flatMap(r => r.modelSelection?.taskId ? [r.modelSelection.taskId] : []),
    ...s.jobs.flatMap(j => j.conversation_id === conversationId && j.task_id ? [j.task_id] : []),
  ]);
  const tasks = s.board.tasks.filter(t => taskIds.has(t.id));
  // The production view exposes active work only. A linked board task is the fallback for plain or finished chats.
  const items = production?.work ?? [];
  const jobs = s.jobs.filter(j => j.conversation_id === conversationId || (!j.conversation_id && !!j.task_id && taskIds.has(j.task_id)));
  return { production, productions, assignments, tasks, items, jobs };
}

export interface Desk {
  agent: string; lead: boolean;
  /** The agent's current turn, else its latest in this session; none means Idle. */
  run?: AgentRun;
  /** How many of the agent's turns are running now. */
  running: number;
  /** Work assigned to the agent that its card isn't showing. */
  next?: Assignment;
}
export const isRunning = (r: AgentRun) => r.status === 'running' && !!r.started_at;
/** One desk per agent in the session's team, always shown, in a stable order: the lead first, then the roster.
 *  An agent outside the roster that ran in this session keeps a desk after them. The strip keeps only
 *  assignments for nobody with a desk (never the owner's: those are in the Attention bell). */
export function agentDesks(runs: AgentRun[], roster: string[], lead: string | undefined, assignments: Assignment[], blocked: ReadonlySet<string> = new Set()) {
  const agents = [...new Set([lead, ...roster, ...runs.map(r => r.agent)].filter((a): a is string => !!a))];
  const desks: Desk[] = agents.map(agent => {
    const own = runs.filter(r => r.agent === agent).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    const active = own.filter(isRunning);
    // A permission wait does not stop the process. Prefer a separate working
    // turn for task details, keeping a blocked turn available to stop if alone.
    const run = active.find(r => !blocked.has(r.id)) ?? active[0] ?? own[0];
    const next = assignments.find(a => a.assignee === agent && a.id !== 'as_run_' + run?.id && !own.some(r => 'as_run_' + r.id === a.id && r.ended_at));
    return { agent, lead: agent === lead, run, running: active.length, next };
  });
  const waiting = assignments.filter(a => a.assignee !== 'owner' && !agents.includes(a.assignee));
  return { desks, waiting };
}

export function planProgress(items: PlanItem[]) {
  const active = items.filter(i => !['superseded', 'cancelled'].includes(i.status.toLowerCase()));
  return { done: active.filter(i => i.status.toLowerCase() === 'done').length, total: active.length };
}

export interface ToolRecord { name: string; status: string }
export type ToolsByRun = Record<string, ToolRecord[]>;
export function toolText(tool: ToolRecord) {
  const names: Record<string, string> = { list_files: 'Listing files', find_files: 'Finding files', read_file: 'Reading', search_files: 'Searching', view_image: 'Viewing image', request_access: 'Requesting access', commandExecution: 'Command', fileChange: 'File change', Bash: 'Command', PowerShell: 'Command', Edit: 'Editing', Write: 'Writing', Read: 'Reading' };
  const name = names[tool.name] ?? tool.name;
  return tool.status === 'started' ? name : name + (tool.status ? ' · ' + tool.status : '');
}

export interface ReviewRecord {
  run: AgentRun; message: Message; verdict: ReviewVerdict; target?: PlanItem; key: string;
}
export function recordedReviews(s: Snapshot, items: PlanItem[]): ReviewRecord[] {
  const records: ReviewRecord[] = [];
  for (const run of s.runs) {
    if (run.status !== 'completed') continue;
    const message = s.messages.find(m => m.id === run.output_message_id);
    if (!message || message.status !== 'completed') continue;
    // The broker uses the same parser for production and Team review results.
    const verdict = parseReview(message.body);
    if (!verdict) continue;
    const target = items.find(i => i.id === verdict.item);
    const key = verdict.item ? 'item:' + verdict.item : verdict.changelist ? 'change:' + verdict.changelist : run.id;
    records.push({ run, message, verdict, target, key });
  }
  return records.sort((a, b) => a.message.seq - b.message.seq);
}

export function activeReviewRuns(s: Snapshot, items: PlanItem[]) {
  return s.runs.filter(r => !r.ended_at && (itemFor(r, s.messages, items)?.kind === 'review' || r.modelSelection?.capability === 'review'));
}

export function reviewGroups(reviews: ReviewRecord[]) {
  const groups = new Map<string, ReviewRecord[]>();
  for (const record of reviews) groups.set(record.key, [...(groups.get(record.key) ?? []), record]);
  return [...groups.values()].sort((a, b) =>
    Number(needsChanges(b)) - Number(needsChanges(a)) || b[b.length - 1].message.seq - a[a.length - 1].message.seq);
}

function needsChanges(group: ReviewRecord[]) {
  return group[group.length - 1].verdict.verdict !== 'approve';
}

export function reviewSummary(groups: ReviewRecord[][], active: AgentRun[]) {
  const changes = groups.filter(needsChanges).length;
  const approved = groups.length - changes;
  const queued = active.filter(r => !isRunning(r)).length;
  const running = active.length - queued;
  const label = [changes && (changes + (changes === 1 ? ' needs changes' : ' need changes')),
    running && running + ' in progress', queued && queued + ' queued', approved && approved + ' approved'].filter(Boolean).join(', ');
  const outcome = changes ? 'changes' : running ? 'running' : queued ? 'queued' : 'approved';
  return { outcome, label, count: groups.length + active.length, changes };
}

export type TimelineKind = 'started' | 'finished' | 'failed' | 'cancelled' | 'queued' | 'approval' | 'job' | 'notice' | 'event';
export interface TimelineEntry { id: string; at: string; text: string; detail?: string; task?: string; kind: TimelineKind; agent?: string }
/** How a finished run or job reads on the timeline. */
export function endKind(status: string): TimelineKind {
  const st = status.toLowerCase();
  return ['completed', 'passed', 'done', 'succeeded'].includes(st) ? 'finished' : ['failed', 'error', 'errored', 'timed_out'].includes(st) ? 'failed' : 'cancelled';
}
export function timelineEntries(s: Snapshot, scope: ReturnType<typeof scopeWorkspace>): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const add = (id: string, at: string | null | undefined, kind: TimelineKind, text: string, detail?: string, task?: string, agent?: string) => {
    if (at && Number.isFinite(Date.parse(at))) entries.push({ id, at, text, detail, task, kind, agent });
  };
  for (const r of s.runs) {
    const name = agentName(r.agent);
    const item = itemFor(r, s.messages, scope.items);
    const title = item?.title ? ' · ' + item.title : '';
    add(r.id + ':start', r.started_at, 'started', name + ' started' + title, undefined, item?.task, r.agent);
    add(r.id + ':end', r.ended_at, endKind(r.status), name + ' · ' + statusLabel(r.status) + title, r.error ?? undefined, item?.task, r.agent);
    if (!r.started_at && !r.ended_at) add(r.id + ':queue', r.created_at, 'queued', name + ' queued' + title, undefined, undefined, r.agent);
  }
  for (const p of scope.productions) p.events.forEach((e, i) => add(p.id + ':' + i, e.at, 'event', e.detail));
  for (const t of scope.tasks) (s.history[t.id] ?? []).forEach((e, i) =>
    add(t.id + ':' + i, e.at, 'event', agentName(e.actor) + ' · ' + e.op + ' · ' + t.title, e.detail, t.id, e.actor));
  for (const j of scope.jobs) {
    add(j.id + ':start', j.started_at, 'job', j.job_name + ' started', undefined, j.task_id ?? undefined);
    const duration = j.started_at && j.ended_at && Date.parse(j.ended_at) >= Date.parse(j.started_at)
      ? Math.floor((Date.parse(j.ended_at) - Date.parse(j.started_at)) / 1000) + ' seconds elapsed' : undefined;
    add(j.id + ':end', j.ended_at, 'job', j.job_name + ' · ' + statusLabel(j.status), [duration, j.detail].filter(Boolean).join(' · ') || undefined, j.task_id ?? undefined);
    if (!j.started_at && !j.ended_at) add(j.id + ':queue', j.created_at, 'job', j.job_name + ' · ' + statusLabel(j.status), undefined, j.task_id ?? undefined);
  }
  for (const m of s.messages) {
    const p = provenance(m);
    if (p.submitRequest || p.accessRequest) add(m.id + ':approval', m.created_at, 'approval', 'Approval requested', undefined, undefined, m.sender);
    else if (QUESTION_SENDERS.some(sender => sender === m.sender) && m.status === 'completed' && parseQuestions(m.body).questions.length)
      add(m.id + ':question', m.completed_at ?? m.created_at, 'approval', agentName(m.sender) + ' asked a question', undefined, undefined, m.sender);
    else if (m.sender === 'system' && p.kind === 'studio-notice') add(m.id + ':notice', m.created_at, 'notice', m.body.split('\n')[0].slice(0, 160));
  }
  for (const r of recordedReviews(s, scope.items)) {
    const v = r.verdict;
    add(r.message.id + ':review', r.message.completed_at ?? r.message.created_at, v.verdict === 'approve' ? 'finished' : 'failed',
      agentName(r.run.agent) + ' · review ' + (v.verdict === 'approve' ? 'approved' : 'returned'),
      [v.blocking.length + ' blocking', v.advisory.length + ' advisory'].join(' · '), r.target?.task, r.run.agent);
  }
  return entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Splits entries at the owner's last message. Without a boundary everything is "before". */
export function splitTimeline(entries: TimelineEntry[], boundary?: number) {
  return {
    before: entries.filter(e => boundary === undefined || Date.parse(e.at) < boundary),
    after: boundary === undefined ? [] : entries.filter(e => Date.parse(e.at) >= boundary),
  };
}
/** Agents with a live run, for the trailing "Working..." item. */
export const liveAgents = (runs: AgentRun[]) => [...new Set(runs.filter(r => !r.ended_at && (isRunning(r) || r.status === 'queued')).map(r => r.agent))];

export type StepStatus = 'finish' | 'process' | 'error' | 'wait';
/** Checklist item state for the Steps list; "running" only counts as in-process when a run is really on it. */
export function stepStatus(status: string, actuallyRunning: boolean): StepStatus {
  const st = status.toLowerCase();
  return st === 'done' ? 'finish' : st === 'blocked' ? 'error' : st === 'running' && actuallyRunning ? 'process' : 'wait';
}

export function lastOwnerMessage(messages: Message[]) {
  return messages.filter(m => m.sender === 'owner' && provenance(m).client !== 'schedule')
    .sort((a, b) => b.seq - a.seq)[0];
}


