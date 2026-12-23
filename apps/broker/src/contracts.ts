// Shared contracts: agents, message/run states, normalized adapter events, and request validation.
// Transport metadata only. Bodies are Markdown (UTF-8). The server assigns sender, timestamps and sequence.

/** gpt: a GPT model on the owner's ChatGPT plan (Sign in with ChatGPT). chatgpt: ChatGPT Work, reached only through handoffs. */
export const AGENTS = ['claude', 'codex', 'gpt', 'chatgpt'] as const;
export type AgentId = string;
export type Sender = AgentId | 'owner' | 'system';

export const MODES = ['direct', 'independent', 'discussion'] as const;
export type Mode = typeof MODES[number];

export type MessageStatus =
  | 'completed' | 'queued' | 'streaming' | 'interrupted' | 'failed'
  | 'awaiting_handoff' | 'imported' | 'cancel_uncertain';

export type RunStatus = 'queued' | 'running' | 'waiting_approval' | 'waiting_handoff' | 'completed' | 'failed' | 'interrupted' | 'cancel_uncertain';
export const TERMINAL_RUN: ReadonlySet<RunStatus> = new Set(['completed', 'failed', 'interrupted', 'cancel_uncertain']);

export interface Capabilities {
  agent: AgentId;
  available: boolean;
  version?: string;
  account?: string;              // non-identifying: plan / auth method only
  separateBilling?: boolean;     // this sign-in may be billed outside a subscription; needs the project's extra-usage permission
  blocker?: string;              // why not available, in plain words
  streaming: boolean;
  imageInput: 'verified' | 'documented' | 'unsupported';
  sessionResume: 'verified' | 'documented' | 'unsupported';
  cancel: 'native' | 'process-kill' | 'owner-only';
  automatedInvocation: boolean;  // false for ChatGPT Work: owner-launched only
  notes: string[];
  models?: string[];             // model IDs the account reports
  modelConfigurations?: ModelConfiguration[];
  generation?: number;           // the adapter process generation this probe was made against (C-057)
  probedAt: string;
}

export interface ModelSettings { model?: string; effort?: string }
export interface RunConfiguration { requested?: ModelSettings; reported?: ModelSettings; reportedEffortScope?: 'session' }
export interface RunActivity {
  agent: string;
  conversationId: string;
  projectId: string;
  runId: string;
  title: string;
  what: string;
  since?: string;
  waiting?: number;
  tasks?: string[];
  configuration?: RunConfiguration;
}
export interface ModelConfiguration {
  model: string;
  efforts: string[];
  defaultEffort?: string;
  selectable: boolean;
}
export type AgentModelSettings = Record<string, ModelSettings>;
export type TaskModelSettings = Partial<Record<Role, AgentModelSettings>>;
export interface ModelSelection {
  recommended?: ModelSettings;
  source: 'assignment' | 'task' | 'owner-task' | 'owner-message' | 'owner-settings';
  requested: ModelSettings;
  reason?: string;
}
export interface AssignmentModelSelection extends ModelSelection {
  assignmentId: string;
  capability: Role;
  taskId?: string;
}

export interface Usage {
  inputTokens?: number; cachedInputTokens?: number; outputTokens?: number; reasoningTokens?: number;
  costUsdEstimate?: number;      // Claude CLI API-equivalent estimate (not a subscription charge)
  rateLimit?: { usedPercent?: number; windowMins?: number; resetsAt?: number; planType?: string; secondary?: { usedPercent?: number; windowMins?: number; resetsAt?: number } };
  raw?: unknown;
}

// Normalized events an adapter yields for one run.
export type AgentEvent =
  | { type: 'started'; model?: string; effort?: string; effortScope?: 'session'; requested?: ModelSettings; providerSession?: string; detail?: string }
  | { type: 'delta'; text: string }
  /** A finished message written before the final answer (between tool calls); its @mentions are delivered at once. */
  | { type: 'remark'; text: string }
  | { type: 'tool'; name: string; status: string; changedPaths?:string[]; snippets?: Record<string,string> }
  /** Files a tool call changed, reported once the call succeeded (UC07 attribution and the Changes labels). */
  | { type: 'edited'; paths: string[]; snippets?: Record<string,string> }
  /** A picture the agent generated, base64 PNG. */
  | { type: 'image'; data: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'approval_declined'; detail: string }
  | { type: 'completed'; text: string; answerStart?: number; usage?: Usage; model?: string; effort?: string; providerSession?: string; reroutes?: Reroute[] }
  | { type: 'discarded'; length: number }   // the last `length` streamed characters were an abandoned draft
  | { type: 'interrupted'; partialText?: string }
  | { type: 'failed'; error: string };

export interface RunInput {
  runId: string;
  conversationId: string;
  projectRoot: string;           // canonical absolute project root (per device)
  agentCwd: string;              // canonical working dir inside the project root
  prompt: string;                // what this agent is sent for this turn
  developerInstructions: string; // role preamble
  turnContext?: string; // current broker facts, separate from the saved message and session instructions
  purpose?: string;              // Codex policy purpose (architecture, routine, ...)
  model?: string;                // resolved by the broker from the project's policy
  effort?: string;
  providerSession?: string;      // native session/thread to resume
  fullPrompt?: string;           // the complete eligible history, used if resuming providerSession fails (F07)
  images?: string[];             // absolute paths of images to show the agent (Codex: localImage)
  fullImages?: string[];         // images from the eligible history when a Codex thread is rebuilt
  attachments?: AttachmentRef[]; // files the owner attached to the message that started this run
  webSearch?: boolean;           // GPT: the Responses API's built-in web search (research lead; per project, default on)
  // Registered only for regular chats with a live, addressable provider turn.
  // `images` are the image files the follow-up carries; text files are already part of its body.
  onSteer?: (send: (body:string,now:boolean,images?:AttachmentRef[])=>Promise<boolean>)=>void;
  previewBoard?: (json:string)=>string;
  readTask?: (id:string,offset:number)=>string;
  findTasks?: (query:Record<string,unknown>)=>string;   // MADS-059: search every task on the board (board.ts searchTasks)
  readMemory?: (heading:string,offset:number)=>string;
  fileTools?: boolean;           // GPT: read-only project file tools (owner decision 2026-12-12; per project, default on)
  extraRoots?: string[];         // GPT: paths outside the project the owner allowed in this conversation
  askAccess?: (path: string, reason: string, signal: AbortSignal) => Promise<boolean>;   // GPT: ask the owner for one of those
  write?: boolean;               // Claude: may edit files in the project. Codex: authorized chat edit or production item
  extraCommands?: string[];      // Claude only, with write: the project's own extra allowed commands (config claudeCommands)
  auto?: boolean;                // Claude only, with write: Claude Code's auto permission mode instead of dontAsk
}

export interface AgentAdapter {
  readonly delivery?: 'parallel'|'steer'|'priority';
  /** The adapter can run only one turn at a time (a single provider process). MADS never starts a second one. */
  readonly singleTurn?: boolean;
  readonly displayName?: string;
  readonly aliases?: readonly string[];
  readonly stateless?: boolean;
  /** Workspace this adapter can edit through the production dispatcher. Omit for read-only adapters. */
  readonly productionWorkspace?: 'project';
  /** The adapter serves fenced read-task blocks (task pages and board search) inside the turn. */
  readonly taskPaging?: boolean;
  readonly agent: AgentId;
  probe(): Promise<Capabilities>;
  run(input: RunInput, signal: AbortSignal): AsyncIterable<AgentEvent>;
}

// ---------- request validation (hand-written, no dependency) ----------
export class BadRequest extends Error {}

function str(v: unknown, name: string, max: number, min = 0): string {
  if (typeof v !== 'string') throw new BadRequest(`${name} must be a string`);
  if (v.length < min || v.length > max) throw new BadRequest(`${name} length must be ${min}..${max}`);
  return v;
}

// client: what the poster declared (X-Studio-Client), for labeling only; it is not proof of who typed the message (F08).
/** A model switch Codex reported for this turn (model/rerouted), kept in order (ChatGPT C-057 review, I1). */
export interface Reroute { from: string | null; to: string | null; reason: string | null }

/** Per-message choices for Claude. Model and effort go to Claude Code as --model / --effort; omitted = Claude Code's own default. */
/** Claude Code permission modes offered in the Studio: auto (Claude Code's classifier), edits (edits + the fixed command list), plan (read-only). */
export const CLAUDE_MODES = ['auto', 'edits', 'plan'] as const;
export const CLAUDE_MODELS = ['fable', 'opus', 'sonnet', 'haiku'] as const;
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export interface ClaudeOptions { mode?: typeof CLAUDE_MODES[number]; model?: typeof CLAUDE_MODELS[number] | 'default'; effort?: typeof CLAUDE_EFFORTS[number] | 'default' }
export type ClaudeModelPreferences = Pick<ClaudeOptions, 'model' | 'effort'>;
export function parseClaudeModelPreferences(value: unknown): ClaudeModelPreferences {
  const entries = modelSettingsEntries(value, 'Claude model preferences');
  const parsed: ClaudeModelPreferences = {};
  for (const [key, setting] of entries) {
    if (key === 'model' && (setting === 'default' || CLAUDE_MODELS.includes(setting as typeof CLAUDE_MODELS[number])))
      parsed.model = setting as ClaudeOptions['model'];
    else if (key === 'effort' && (setting === 'default' || CLAUDE_EFFORTS.includes(setting as typeof CLAUDE_EFFORTS[number])))
      parsed.effort = setting as ClaudeOptions['effort'];
    else throw new BadRequest('Unsupported Claude model preference.');
  }
  return parsed;
}
/** The owner's Codex or GPT defaults (Settings, per session). Model and effort are whatever the agent reports; 'default' = the agent's own setting. */
export type CodexModelPreferences = { model?: string; effort?: string };
export type AgentModelPreferences = CodexModelPreferences;
export function parseAgentModelPreferences(value: unknown, agent: string): AgentModelPreferences {
  const parsed: AgentModelPreferences = {};
  for (const [key, setting] of modelSettingsEntries(value, `${agent} model preferences`)) {
    if ((key !== 'model' && key !== 'effort') || typeof setting !== 'string' || setting.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(setting))
      throw new BadRequest(`Unsupported ${agent} model preference.`);
    parsed[key] = setting;
  }
  return parsed;
}
export const parseCodexModelPreferences = (value: unknown) => parseAgentModelPreferences(value, 'Codex');
export const parseGptModelPreferences = (value: unknown) => parseAgentModelPreferences(value, 'GPT');
export interface AttachmentRef { id: string; name: string; mime: string; kind: 'image' | 'text' | 'file'; size: number; path: string }
import { roles, type Decision, type ModeChoice, type Live, type Role } from './routing.ts';
import { addressedAgents } from './mentions.ts';
import { AGENT_HANDLE, reservedAgentHandle } from './agentAliases.ts';
export type FrozenRoute=Decision & {revision:string;scope:Partial<Record<Live,string>>;mode:ModeChoice;project:string;conversation:string;failover:boolean};

function modelSettingsEntries(value: unknown, field: string): [string, unknown][] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequest(field + ' must be an object');
  return Object.entries(value);
}

export function parseAgentModelSettings(value: unknown): AgentModelSettings {
  const agents = modelSettingsEntries(value, 'Model settings by agent');
  return Object.fromEntries(agents.map(([agent, value]) => {
    if (!AGENT_HANDLE.test(agent) || reservedAgentHandle(agent) || Object.hasOwn(Object.prototype, agent))
      throw new BadRequest('Invalid model settings agent ID');
    const settings = modelSettingsEntries(value, 'Model settings for ' + agent);
    if (!settings.length || settings.some(([key]) => key !== 'model' && key !== 'effort'))
      throw new BadRequest('Specify model or reasoning effort for ' + agent);
    return [agent, Object.fromEntries(settings.map(([key, value]) => {
      const setting = str(value, key, 128, 1);
      if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(setting)) throw new BadRequest('Invalid ' + key);
      return [key, setting];
    }))];
  }));
}

export function parseTaskModelSettings(value: unknown): TaskModelSettings {
  return Object.fromEntries(modelSettingsEntries(value, 'Model settings by capability').map(([capability, settings]) => {
    if (!(roles as readonly string[]).includes(capability)) throw new BadRequest('Unknown model settings capability: ' + capability);
    return [capability, parseAgentModelSettings(settings)];
  }));
}
export interface PostMessage {
  sameAs?:string;   // one agent's share of an owner message sent to several: the message it belongs to (its idempotency key)
  assignedTasks?:string[]; todo?:{id:string;by:string;event:string;created:string}[]; queuedScope?:Partial<Record<Live,string>>;team?:ModeChoice; routing?:FrozenRoute; codexMode?: "edits" | "plan"; body: string; recipients: AgentId[]; mode: Mode; idempotencyKey: string; purpose?: string; client?: 'web-ui' | 'api' | 'schedule' | 'connector' | 'board'; replyTo?: string; quoteSource?: string; claude?: ClaudeOptions; attachments?: string[]; }
export function parsePostMessage(x: any, allowed:readonly string[]=AGENTS): PostMessage {
  if (!x || typeof x !== 'object') throw new BadRequest('body must be a JSON object');
  const body = str(x.body, 'body', 256 << 10, 1);
  if (!Array.isArray(x.recipients) || x.recipients.length < (x.team?0:1) || x.recipients.length > allowed.length) throw new BadRequest(`recipients must list 1..${allowed.length} agents`);
  const recipients = [...new Set(x.recipients)] as AgentId[];
  for (const r of recipients) if (!allowed.includes(r)) throw new BadRequest(`unknown recipient ${String(r)}`);
  const mode = (x.mode ?? 'direct') as Mode;
  if (!MODES.includes(mode)) throw new BadRequest('unknown mode');
  if (x.team!==undefined && (!['auto','edit','plan'].includes(x.team) || mode!=='direct' || recipients.length || addressedAgents(body).length))
    throw new BadRequest('Choose Team or explicit recipients, not both.');
  if (!x.team && mode === 'direct' && recipients.length !== 1) throw new BadRequest('direct mode takes exactly one recipient');
  const idempotencyKey = str(x.idempotencyKey, 'idempotencyKey', 100, 8);
  if (!/^[A-Za-z0-9_\-:.]+$/.test(idempotencyKey)) throw new BadRequest('idempotencyKey has invalid characters');
  const purpose = x.purpose === undefined ? undefined : str(x.purpose, 'purpose', 40, 1);
  const replyTo = x.replyTo === undefined || x.replyTo === null ? undefined : str(x.replyTo, 'replyTo', 64, 4);
  if (replyTo && !/^msg_[a-z0-9]+$/.test(replyTo)) throw new BadRequest('replyTo is not a message id');
  const quoteSource = x.quoteSource === undefined ? undefined : str(x.quoteSource, 'quoteSource', 64, 4);
  if (quoteSource && !/^msg_[a-z0-9]+$/.test(quoteSource)) throw new BadRequest('quoteSource is not a message id');
  let claude: ClaudeOptions | undefined;
  if (x.claude !== undefined && x.claude !== null) {
    const c = x.claude; if (typeof c !== 'object') throw new BadRequest('claude must be an object');
    const pick = <T extends readonly string[]>(v: any, list: T, name: string): T[number] | undefined => {
      if (v === undefined || v === null || v === '' || v === 'default') return undefined;
      if (!list.includes(v)) throw new BadRequest(`unknown Claude ${name} ${String(v)}`); return v;
    };
    // MADS-066: there is no per-message Plan. 'plan' is accepted from older clients and ignored; access comes from canEdit.
    const mode = pick(c.mode === 'write' ? 'edits' : c.mode, CLAUDE_MODES, 'mode');
    claude = { mode: mode === 'plan' ? undefined : mode, model: c.model === 'default' ? 'default' : pick(c.model, CLAUDE_MODELS, 'model'),
      effort: c.effort === 'default' ? 'default' : pick(c.effort, CLAUDE_EFFORTS, 'effort') };
  }
  let attachments: string[] | undefined;
  if (x.attachments !== undefined && x.attachments !== null) {
    if (!Array.isArray(x.attachments) ) throw new BadRequest('attachments must be a list of ids');
    attachments = x.attachments.map((a: any) => { const s = str(a, 'attachment', 64, 4); if (!/^att_[a-z0-9]+$/.test(s)) throw new BadRequest('bad attachment id'); return s; });
  }
  if (x.codexMode !== undefined && !['edits','plan'].includes(x.codexMode)) throw new BadRequest('Unknown Codex mode');
  if (x.autoRoute) throw new BadRequest('Refresh MADS and choose Team or a direct recipient.');
  // MADS-066: codexMode 'plan' and team 'plan' are likewise ignored, so no caller can make a turn read-only per message.
  if (x.local || x.registeredTeam) throw new BadRequest('The local agent was removed. Choose recipients and resend this message.');
  return { body, recipients, mode, idempotencyKey, purpose, replyTo, quoteSource, claude, attachments, codexMode: x.codexMode === 'edits' ? 'edits' : undefined,
    team:x.team === 'plan' ? 'auto' : x.team };
}

export const EXCHANGE_ID = /^[A-Z]{2,6}-[A-Z0-9]{2,16}-R\d{3}$/;

// The Free/Pro switches (features.ts holds the policy; the types live here so the web app can share them).
export const FEATURES = ['board', 'scheduling', 'automation', 'jobs'] as const;
export type Feature = typeof FEATURES[number];
/** on: everything. view: read and export only (subscription ended). off: not in this app. */
export type FeatureState = 'on' | 'view' | 'off';
export type Features = Readonly<Record<Feature, FeatureState>>;
