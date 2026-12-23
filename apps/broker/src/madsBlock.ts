import type { Feature, Features } from './contracts.ts';
import { presets, roles, type Role } from './routing.ts';

/**
 * `mads` blocks: the operations an agent runs on MADS itself when the owner asks. The agent decides
 * from the owner's words; MADS validates the operation and its authority, runs it, and posts the result. There is no
 * wording match on the owner's message: the owner talks to agents, and agents act.
 */
export type MadsOp =
  | { op: 'inspect'; view: 'agents' | 'team' | 'settings' }
  | { op: 'models' | 'add' | 'remove' | 'join' | 'leave' | 'check'; agent: string }
  | { op: 'lead'; scope: 'chat' | 'project' | 'global'; agent: string }
  | { op: 'role'; scope: 'chat' | 'project'; agent: string; role: string }
  | { op: 'model' | 'effort'; scope: 'chat' | 'global'; agent: string; value: string }
  | { op: 'task-model' | 'task-effort'; task: string; role: Role; agent: string; value: string }
  | { op: 'responsibility'; scope: 'project' | 'global'; role: Role; agent: string; add: boolean }
  | { op: 'access'; agent: string; field: 'enabled' | 'share' | 'files' | 'web'; on: boolean }
  | { op: 'routing'; scope: 'project' | 'global'; field: 'enabled' | 'delegate' | 'failover'; on: boolean }
  | { op: 'board' | 'morning'; on: boolean }
  | { op: 'sessions'; max: number }
  | { op: 'project-slots'; max: number }
  | { op: 'history'; chars: number }
  | { op: 'connector'; mode: 'off' | 'read' | 'post' }
  | { op: 'theme'; field: 'name' | 'icon' | 'tint'; value: string }
  | { op: 'name' | 'title' | 'project-name' | 'new-chat' | 'new-project'; value: string }
  | { op: 'stop'; agent?: string }
  | { op: 'queue'; action: 'show' | 'clear' }
  | { op: 'production'; action: 'pause' | 'resume' | 'stop' | 'status' }
  | { op: 'schedule-now'; kind: 'morning' | 'weekly' }
  | { op: 'pin'; seq: number; on: boolean }
  | { op: 'collab-budget'; turns: number; tokens?: number }
  | { op: 'team-budget'; calls?: number; minutes?: number; parallel?: number }
  | { op: 'workload'; preset?: string; codexShare?: number }
  | { op: 'jobs'; action: 'list' | 'cancel' }
  | { op: 'task-history'; task: string };

type Check = (v: unknown) => boolean;
const str = (max: number): Check => v => typeof v === 'string' && !!v.trim() && v.length <= max;
const oneOf = (...xs: readonly string[]): Check => v => typeof v === 'string' && xs.includes(v);
const bool: Check = v => typeof v === 'boolean';
const int = (lo: number, hi = Number.MAX_SAFE_INTEGER): Check => v => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
const opt = (c: Check): Check => v => v === undefined || c(v);
const agent = str(40), value = str(120);

/** Each operation's fields; nothing else is accepted. */
const SPEC: Record<MadsOp['op'], Record<string, Check>> = {
  inspect: { view: oneOf('agents', 'team', 'settings') },
  models: { agent }, add: { agent }, remove: { agent }, join: { agent }, leave: { agent }, check: { agent },
  lead: { scope: oneOf('chat', 'project', 'global'), agent },
  role: { scope: oneOf('chat', 'project'), agent, role: str(200) },
  model: { scope: oneOf('chat', 'global'), agent, value }, effort: { scope: oneOf('chat', 'global'), agent, value },
  'task-model': { task: str(40), role: oneOf(...roles), agent, value }, 'task-effort': { task: str(40), role: oneOf(...roles), agent, value },
  responsibility: { scope: oneOf('project', 'global'), role: oneOf(...roles), agent, add: bool },
  access: { agent, field: oneOf('enabled', 'share', 'files', 'web'), on: bool },
  routing: { scope: oneOf('project', 'global'), field: oneOf('enabled', 'delegate', 'failover'), on: bool },
  board: { on: bool }, morning: { on: bool },
  sessions: { max: int(0) }, 'project-slots': { max: int(0) }, history: { chars: int(1) },
  connector: { mode: oneOf('off', 'read', 'post') },
  theme: { field: oneOf('name', 'icon', 'tint'), value: v => typeof v === 'string' && /^(#[0-9a-fA-F]{6})?$/.test(v) },
  name: { value: str(40) }, title: { value: str(120) }, 'project-name': { value: str(120) }, 'new-chat': { value: str(120) }, 'new-project': { value: str(80) },
  stop: { agent: opt(agent) },
  queue: { action: oneOf('show', 'clear') },
  production: { action: oneOf('pause', 'resume', 'stop', 'status') },
  'schedule-now': { kind: oneOf('morning', 'weekly') },
  pin: { seq: int(1), on: bool },
  'collab-budget': { turns: int(1), tokens: opt(int(0)) },
  'team-budget': { calls: opt(int(1)), minutes: opt(int(0)), parallel: opt(int(1)) },
  workload: { preset: opt(oneOf(...presets)), codexShare: opt(int(0, 100)) },
  jobs: { action: oneOf('list', 'cancel') },
  'task-history': { task: str(40) },
};

/** Operations that only report: any agent turn may run them. Everything else needs a turn the owner started. */
export const REPORTS = new Set<MadsOp['op']>(['inspect', 'models', 'check', 'task-history']);
export const isReport = (o: MadsOp) => REPORTS.has(o.op) || (o.op === 'queue' && o.action === 'show') || (o.op === 'production' && o.action === 'status') || (o.op === 'jobs' && o.action === 'list');

/** Fenced `mads` blocks in a reply: one operation or a list. Invalid ones are reported, never guessed at. */
export function parseMadsBlocks(reply: string): { ops: MadsOp[]; invalid: string[] } {
  const ops: MadsOp[] = [], invalid: string[] = [];
  for (const b of reply.matchAll(/^```mads[ \t]*\r?\n([\s\S]*?)^```/gm)) {
    let v: unknown;
    try { v = JSON.parse(b[1]); } catch { invalid.push('a mads block is not valid JSON'); continue; }
    for (const o of Array.isArray(v) ? v : [v]) {
      const spec = o && typeof o === 'object' && typeof (o as any).op === 'string' ? SPEC[(o as any).op as MadsOp['op']] : undefined;
      if (!spec) { invalid.push(`unknown operation ${JSON.stringify((o as any)?.op ?? o).slice(0, 40)}`); continue; }
      const extra = Object.keys(o).filter(k => k !== 'op' && !(k in spec));
      const bad = Object.entries(spec).filter(([k, c]) => !c((o as any)[k])).map(([k]) => k);
      if (extra.length || bad.length) { invalid.push(`${(o as any).op}: ${[...bad.map(k => 'invalid ' + k), ...extra.map(k => 'unknown field ' + k)].join(', ')}`); continue; }
      if ((o as any).op === 'team-budget' && Object.keys(o).length < 2) { invalid.push('team-budget: give at least one of calls, minutes, parallel'); continue; }
      if ((o as any).op === 'workload' && ((o as any).preset === undefined) === ((o as any).codexShare === undefined)) { invalid.push('workload: give preset or codexShare'); continue; }
      ops.push(o as MadsOp);
    }
  }
  return { ops, invalid };
}

/** The agents' instructions: what they can ask MADS to do. */
export const MADS_BLOCK_GUIDE = [
  'MADS OPERATIONS: when the owner asks you to change or control MADS itself, do it with a fenced `mads` block of JSON, one operation or a list. MADS checks it, runs it and posts the result. Changes need a turn the owner started; reports (inspect, models, check, task-history, queue show, production status, jobs list) work on any turn. Removing an agent asks the owner to confirm.',
  'Operations: {"op":"inspect","view":"agents|team|settings"} · {"op":"models|add|remove|join|leave|check","agent":"codex"} · {"op":"lead","scope":"chat|project|global","agent":"codex|auto|default"} · {"op":"role","scope":"chat|project","agent","role":"Lead, Researcher"} · {"op":"model|effort","scope":"chat|global","agent","value"} · {"op":"task-model|task-effort","task":"MADS-12","role":"implementation","agent","value"} · {"op":"responsibility","scope":"project|global","role","agent","add":true} · {"op":"access","agent","field":"enabled|share|files|web","on":true} · {"op":"routing","scope":"project|global","field":"enabled|delegate|failover","on":true} · {"op":"board|morning","on":true} · {"op":"sessions","max":4} · {"op":"project-slots","max":2} (agent turns at once in this project, default 2, 0 = no limit; your own messages are exempt) · {"op":"history","chars":60000} · {"op":"connector","mode":"off|read|post"} · {"op":"theme","field":"name|icon|tint","value":"#ff8800"} · {"op":"name|title|project-name|new-chat|new-project","value"} · {"op":"stop","agent"?} · {"op":"queue","action":"show|clear"} · {"op":"production","action":"pause|resume|stop|status"} · {"op":"schedule-now","kind":"morning|weekly"} · {"op":"pin","seq":12,"on":true} · {"op":"collab-budget","turns":40,"tokens"?} (hand-offs per owner request in this chat) · {"op":"team-budget","calls"?:60,"minutes"?:480,"parallel"?:2} (Team limits per owner request) · {"op":"workload","preset":"' + presets.join('|') + '"} or {"op":"workload","codexShare":60} · {"op":"jobs","action":"list|cancel"} · {"op":"task-history","task":"MADS-12"}.',
].join('\n');

/** The Pro feature an operation belongs to; the rest are part of chat. */
export const OP_FEATURE: Partial<Record<MadsOp['op'], Feature>> = { board: 'board', 'task-model': 'board', 'task-effort': 'board', 'task-history': 'board',
  morning: 'scheduling', 'schedule-now': 'scheduling', production: 'automation', jobs: 'jobs' };

/** The guide without operations this app does not include. */
export function madsBlockGuide(features?: Features): string {
  if (!features || Object.values(features).every(state => state !== 'off')) return MADS_BLOCK_GUIDE;
  const [intro, operations] = MADS_BLOCK_GUIDE.split('\n');
  const kept = operations.replace(/^Operations: /, '').replace(/\.$/, '').split(' · ')
    .map(entry => entry.replace('"board|morning"', features.board === 'off' ? '"morning"' : features.scheduling === 'off' ? '"board"' : '"board|morning"'))
    .filter(entry => { const op = /"op":"([a-z-]+)/.exec(entry)?.[1] as MadsOp['op'] | undefined, feature = op && OP_FEATURE[op]; return !feature || features[feature] !== 'off'; });
  const reports = ['inspect', 'models', 'check', ...(features.board === 'off' ? [] : ['task-history']), 'queue show',
    ...(features.automation === 'off' ? [] : ['production status']), ...(features.jobs === 'off' ? [] : ['jobs list'])];
  return intro.replace(/reports \([^)]*\)/, 'reports (' + reports.join(', ') + ')') + '\nOperations: ' + kept.join(' · ') + '.';
}
