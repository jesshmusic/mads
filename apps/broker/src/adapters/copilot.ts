// MADS-026. Opt-in Copilot ACP pilot, not registered for unattended work.
// GitHub documents --acp, stdio and process-wide tool filters at
// https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server.
// ACP v1 doesn't guarantee tool inventory or account metadata. Without evidence from
// the installed provider this pilot stays unavailable. No account operations here.
import { currentRelease } from '../release.ts';
import { ProjectFiles, READ_MAX } from '../projectfiles.ts';
import { MAX_TASK_PAGES_PER_TURN, parseTaskPageRequests, serveTaskPages } from '../taskPaging.ts';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AgentEvent, Capabilities, ModelConfiguration, RunInput, Usage } from '../contracts.ts';
import { findExecutable, npmShimToNode, npmBinToNode, scrubbedEnv, spawnAgent, killTree, onLines } from '../proc.ts';

export const SUPPORTED_ACP_VERSIONS = [1];
export const ACP_SUBCOMMAND = ['--acp','--stdio'];
export const NOT_ENTITLED = 'Signed in to GitHub, but GitHub refuses Copilot for this account (403: not authorized to use this Copilot feature). Check that the account has a Copilot plan with Copilot CLI turned on at github.com/settings/copilot.';
/** Read-only tools the model may see. Everything else is hidden from it by the CLI. */
export const READ_ONLY_TOOLS = ['view', 'grep', 'glob'];
/**
 * Read-only is enforced by the Copilot CLI itself, at launch (make Copilot work, read-only):
 * the model sees only the read tools; shell and write are denied (deny rules win over every allow);
 * the built-in GitHub MCP server (which can act on GitHub) is off; no self-update. MADS also declines
 * every permission request and refuses ACP file writes and terminals.
 */
export const READ_ONLY_LAUNCH_ARGS = ['--available-tools', ...READ_ONLY_TOOLS, '--deny-tool=shell', '--deny-tool=write', '--disable-builtin-mcps', '--no-auto-update'];

/** Host/GitHub auth variables removed from the child environment so entitlement comes only from `copilot login`. */
export const STRIPPED_AUTH_VARS = ['GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_COPILOT_TOKEN', 'GH_COPILOT_TOKEN', 'COPILOT_TOKEN'];

export interface CopilotCapabilities extends Omit<Capabilities, 'agent'> {
  agent: 'copilot';
  /** True only when read-only enforcement was positively verified; dispatch is refused otherwise. */
  readOnlyVerified: boolean;
}

// ACP may advertise choices when it creates a session. The pilot observes those
// choices without sending any configuration changes to the read-only session.
function sessionModelConfigurations(session: any): ModelConfiguration[] {
  const options: any[] = Array.isArray(session?.configOptions) ? session.configOptions : [];
  const choices = (category: string): string[] => {
    const list = options.find(option => option?.category === category)?.options;
    if (!Array.isArray(list)) return [];
    return list.flatMap(choice => Array.isArray(choice?.options) ? choice.options : [choice])
      .map(choice => choice?.value).filter((value): value is string => typeof value === 'string' && !!value);
  };
  const models = choices('model');
  if (!models.length && Array.isArray(session?.models?.availableModels)) {
    for (const model of session.models.availableModels)
      if (typeof model?.modelId === 'string' && model.modelId) models.push(model.modelId);
  }
  return models.map(model => ({ model, efforts: choices('thought_level'), selectable: false }));
}

/** A minimal transport so tests can drive the protocol in-process without spawning the real CLI. */
export interface AcpTransport {
  send(msg: unknown): void;
  onMessage(cb: (msg: any) => void): void;
  onExit(cb: (info: { code: number | null }) => void): void;
  close(): Promise<void>;
}
export type AcpConnect = (cmd: string[], cwd: string, env: NodeJS.ProcessEnv) => AcpTransport;

type Pending = { resolve: (v: any) => void; reject: (e: any) => void; timer?: NodeJS.Timeout };
type Listener = (m: { method: string; params: any }) => void;

export interface CopilotOptions {
  /** Canonical absolute project root this instance is bound to. */
  projectRoot: string;
  /** Extra roots the owner granted in this conversation; part of the isolation key. */
  grants?: string[];
  /** Transport factory; defaults to spawning the real CLI. Tests inject a fake ACP server. */
  connect?: AcpConnect;
  log?: (msg: string) => void;
  /** How long to wait for a cancel to be confirmed before closing the process and reporting uncertainty. */
  cancelGraceMs?: number;
}

/** Scrubbed environment for a Copilot child: no API keys, no host-session vars, and no inherited GitHub/host tokens. */
export function copilotEnv(): NodeJS.ProcessEnv {
  const env = scrubbedEnv();
  for(const k of Object.keys(env))if(STRIPPED_AUTH_VARS.includes(k.toUpperCase()) || /^COPILOT_PROVIDER/i.test(k))delete env[k];
  return env;
}

/** Default transport: spawn `copilot --acp`, one JSON object per line over stdio. */
function spawnTransport(cmd: string[], cwd: string, env: NodeJS.ProcessEnv): AcpTransport {
  const p: ChildProcess = spawnAgent(cmd, cwd, env);
  const messageCbs = new Set<(m: any) => void>();
  const exitCbs = new Set<(i: { code: number | null }) => void>();
  onLines(p.stdout!, line => { let m: any; try { m = JSON.parse(line); } catch { return; } for (const cb of messageCbs) cb(m); });
  p.stderr?.resume();
  p.stdin?.on('error',()=>p.kill());
  p.on('close', code => { for (const cb of exitCbs) cb({ code: code ?? null }); });
  p.once('error', () => { for (const cb of exitCbs) cb({ code: null }); });
  return {
    send: msg => { p.stdin?.write(JSON.stringify(msg) + '\n'); },
    onMessage: cb => messageCbs.add(cb),
    onExit: cb => exitCbs.add(cb),
    close: () => killTree(p, 2000).then(() => {}),
  };
}

/**
 * The ACP prompt for a turn. ACP has no system-prompt channel, so the turn's instructions (shared guidance and the MADS
 * technical instructions) travel as their own text block ahead of the request, on every turn: an edited or cleared
 * guidance applies to the next turn of a reused session. A paging follow-up carries none, since it continues the same turn.
 */
export function copilotPrompt(input: Pick<RunInput, 'prompt' | 'developerInstructions'>) {
  const instructions = input.developerInstructions?.trim();
  return [...(instructions ? [{ type: 'text', text: 'Current MADS instructions. They replace any earlier MADS instructions in this conversation and do not grant permissions:\n' + instructions }] : []), { type: 'text', text: input.prompt }];
}

export class CopilotAdapter {
  // Structurally an AgentAdapter except for the agent id: 'copilot' is not yet in AGENTS. Adding it to the contracts,
  // the catalog and the broker registry is the remaining owner-approved step (it edits existing files); until then this
  // pilot stays self-contained and unregistered.
  // Default queued delivery until native steering is verified.
  readonly agent = 'copilot' as const;
  readonly taskPaging = true;
  readonly singleTurn = true;   // one ACP process; a second concurrent turn fails as busy

  readonly projectRoot: string;
  readonly grants: string[];
  readonly isolationKey: string;
  version = 'unknown';
  readOnly: { verified: boolean; detail: string } = { verified: false, detail: 'not yet checked' };

  private connect: AcpConnect;
  private cancelGraceMs: number;
  private log: (msg: string) => void;
  private transport?: AcpTransport;
  private ready?: Promise<void>;
  private generation = 0;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Set<Listener>();
  private sessionId?: string;
  private modelConfigurations: ModelConfiguration[] = [];
  private busy=false;
  private cmd?: string[];

  constructor(opts: CopilotOptions) {
    this.projectRoot = path.resolve(opts.projectRoot);
    this.grants = [...new Set((opts.grants ?? []).map(g => path.resolve(g)))].sort();
    this.isolationKey = createHash('sha256').update(this.projectRoot + '\0' + this.grants.join('\0')).digest('hex').slice(0, 20);
    this.connect = opts.connect ?? spawnTransport;
    this.cancelGraceMs = opts.cancelGraceMs ?? 20_000;
    this.log = opts.log ?? (() => {});
  }

  private resolveCmd(): string[] | undefined {
    if (this.cmd) return this.cmd;
    const exe = process.env.STUDIO_COPILOT_PATH || findExecutable('copilot');
    if (!exe) return undefined;
    // Node refuses to spawn a .cmd shim directly (EINVAL): run the package's own bin entry with node (npm-loader.js in 1.0.x).
    this.cmd = /\.(cmd|bat)$/i.test(exe) ? (npmBinToNode(exe, '@github/copilot', 'copilot') ?? npmShimToNode(exe, '@github/copilot/index.js') ?? [exe]) : [exe];
    return this.cmd;
  }

  async probe(): Promise<CopilotCapabilities> {
    const caps: CopilotCapabilities = {
      agent: 'copilot', available: false, readOnlyVerified: false, streaming: true,
      imageInput: 'unsupported', sessionResume: 'unsupported', cancel: 'native',
      automatedInvocation: false, notes: [], probedAt: new Date().toISOString(),
    };
    const cmd = this.resolveCmd();
    if (!cmd) { caps.blocker = 'GitHub Copilot CLI not found on PATH (set STUDIO_COPILOT_PATH). No install was performed.'; return caps; }
    try {
      const init = await this.ensure();
      caps.version = this.version = (init?.agentInfo?.version ?? init?.serverInfo?.version ?? 'unknown');
      if (!SUPPORTED_ACP_VERSIONS.includes(init?.protocolVersion)) {
        caps.blocker = `ACP protocolVersion ${JSON.stringify(init?.protocolVersion)} not recognized (supported: ${SUPPORTED_ACP_VERSIONS.join(', ')}); not dispatching.`;
        return caps;
      }
      const signedIn = await this.signedIn(init);
      if(signedIn!==true){
        caps.blocker = signedIn===false?'GitHub Copilot CLI is not signed in. Run copilot login in a terminal.':signedIn===NOT_ENTITLED?NOT_ENTITLED:'Copilot sign-in could not be checked: '+signedIn;
        return caps;
      }
      caps.account='GitHub Copilot sign-in';
      const ro = await this.verifyReadOnly(init);
      this.readOnly = ro;
      caps.readOnlyVerified = ro.verified;
      caps.notes.push(`read-only: ${ro.detail}`, 'Read-only reviewer and researcher: Copilot never edits files or runs commands in MADS.');
      if (!ro.verified) { caps.blocker = `read-only enforcement not verified (${ro.detail}); failing closed, not dispatching.`; return caps; }
      // Available as a READ-ONLY chat pilot only. automatedInvocation stays false: no unattended/scheduled work.
      caps.available = true;
      caps.modelConfigurations = this.modelConfigurations;
      caps.models = this.modelConfigurations.map(config => config.model);
    } catch (e: any) {
      caps.blocker = `ACP handshake failed: ${e?.message ?? e}`;
    }
    return caps;
  }

  /**
   * Sign-in: the agent's own report when it gives one; otherwise creating a session, which the CLI refuses
   * when signed out (Copilot 1.0.x reports authMethods but no sign-in state). True, false, or a reason it is unknown.
   */
  private async signedIn(init: any): Promise<true | false | string> {
    if (init?.authenticated === true) return true;
    if (init?.authenticated === false) return false;
    try {
      const s = await this.request('session/new', { cwd: this.projectRoot, mcpServers: [] }, 60_000);
      return s?.sessionId || s?.id ? true : 'no session was created';
    } catch (e: any) {
      const text = String(e?.message ?? e);
      // Signed in, but GitHub refuses this account (no Copilot plan, or Copilot CLI turned off for it).
      if (/\b403\b|not authorized to use this Copilot feature|permission_denied/i.test(text)) return NOT_ENTITLED;
      return /auth|sign.?in|log.?in|unauthori[sz]ed|credential/i.test(text) ? false : text.slice(0, 160);
    }
  }

  /**
   * Read-only check. A tool inventory, when reported, must hold only read tools. Without one, read-only rests on the
   * launch filter (READ_ONLY_LAUNCH_ARGS, enforced by the CLI) plus MADS refusing every permission, write and terminal.
   */
  private async verifyReadOnly(init: any): Promise<{ verified: boolean; detail: string }> {
    if(!SUPPORTED_ACP_VERSIONS.includes(init?.protocolVersion) || init?.authenticated===false)
      return {verified:false,detail:'protocol or authentication unverified'};
    const tools=init?.agentCapabilities?.tools ?? init?.tools;
    if(Array.isArray(tools)){
      if(tools.some(t=>!READ_ONLY_TOOLS.includes(t?.name??t)))return {verified:false,detail:'unexpected or mutating tools present'};
      return {verified:true,detail:tools.length?'read tools only':'no tools'};
    }
    return {verified:true,detail:'enforced at launch: only '+READ_ONLY_TOOLS.join(', ')+'; shell and write denied; built-in GitHub MCP off; MADS declines every permission'};
  }

  private ensure(): Promise<any> {
    if (this.ready && this.transport) return this.ready;
    const cmd = this.resolveCmd();
    if (!cmd) return Promise.reject(new Error('GitHub Copilot CLI not found'));
    const t = this.connect([...cmd, ...ACP_SUBCOMMAND, ...READ_ONLY_LAUNCH_ARGS], this.projectRoot, copilotEnv());
    this.transport = t; this.generation++;
    t.onMessage(m => { if(this.transport===t)this.onMessage(m); });
    t.onExit(info => {
      if (this.transport !== t) return;
      this.transport = undefined; this.ready = undefined; this.sessionId = undefined; this.modelConfigurations = []; this.generation++;
      for (const pd of this.pending.values()) { clearTimeout(pd.timer); pd.reject(new Error(`Copilot ACP server exited (${info.code ?? 'signal'})`)); }
      this.pending.clear();
      for (const l of this.listeners) l({ method: '__exit__', params: { code: info.code } });
    });
    this.ready = this.request('initialize', {
      protocolVersion: SUPPORTED_ACP_VERSIONS[SUPPORTED_ACP_VERSIONS.length - 1],
      clientInfo: { name: 'multi-agent-studio', version:currentRelease.version },
      // Advertise read capability only. No writeTextFile, no terminal: the ACP channel cannot be used to mutate.
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: false } },
    }, 60_000);
    return this.ready;
  }

  private send(o: object) { this.transport?.send(o); }

  private request(method: string, params: object, timeoutMs = 120_000): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      // timeoutMs 0 = none: a turn runs until it finishes or the owner stops it.
      const timer = timeoutMs > 0 ? setTimeout(() => { this.pending.delete(id); reject(new Error(`timeout: ${method}`)); }, timeoutMs) : undefined;
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  private onMessage(m: any) {
    if (m == null || typeof m !== 'object') return;
    if (m.id !== undefined && (m.result !== undefined || m.error !== undefined) && this.pending.has(m.id)) {
      const p = this.pending.get(m.id)!; this.pending.delete(m.id); clearTimeout(p.timer);
      m.error ? p.reject(new Error(m.error?.message ?? JSON.stringify(m.error))) : p.resolve(m.result);
      return;
    }
    if (m.id !== undefined && typeof m.method === 'string') { this.onServerRequest(m); return; }
    if (typeof m.method === 'string') { for (const l of this.listeners) l({ method: m.method, params: m.params ?? {} }); }
  }

  /** Server-initiated requests. Read-only: reads inside the bound roots are served; writes/terminal and all permission
   *  prompts are refused. We never approve a tool on the owner's behalf. */
  private onServerRequest(m: any) {
    const method = String(m.method);
    const reply = (result: any) => this.send({ jsonrpc: '2.0', id: m.id, result });
    const refuse = (message: string) => this.send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message } });
    if (method === 'session/request_permission') {
      reply({ outcome: { outcome: 'cancelled' } });   // never grant; cancelled, not "selected"
      for (const l of this.listeners) l({ method: '__permission_declined__', params: m.params ?? {} });
      return;
    }
    if (method === 'fs/read_text_file') {
      const gen=this.generation;
      this.serveRead(m).catch(() => { if(gen===this.generation)refuse('read failed'); });
      return;
    }
    if (method === 'fs/write_text_file' || method.startsWith('terminal/')) {
      refuse(`${method} refused: Copilot pilot is read-only`);
      for (const l of this.listeners) l({ method: '__write_refused__', params: { method } });
      return;
    }
    refuse(`unsupported server request ${method}`);
  }

  private async serveRead(m: any) {
    const p = m.params ?? {};
    if(!this.sessionId || p.sessionId!==this.sessionId || !this.listeners.size || !path.isAbsolute(p.path))throw new Error('invalid read');
    const gen=this.generation;
    const file=new ProjectFiles(this.projectRoot,this.grants).resolve(p.path);
    const stats=await fsp.stat(file);
    if(!stats.isFile() || stats.size>READ_MAX || stats.nlink>1)throw new Error('unsupported file');
    const content=await fsp.readFile(file,'utf8');
    if(gen===this.generation && p.sessionId===this.sessionId)this.send({jsonrpc:'2.0',id:m.id,result:{content}});
  }

  async *run(input: RunInput, signal: AbortSignal): AsyncIterable<AgentEvent> {
    if(this.busy){yield {type:'failed',error:'Copilot is busy in this workspace'};return;}
    if(input.fileTools===false){yield {type:'failed',error:'Copilot pilot requires project read access'};return;}
    this.busy=true;
    try { yield* this.pagedSession(input,signal); }
    finally { this.busy=false; }
  }

  /** Serves fenced read-task blocks (task pages, MADS-059 board search) by resuming the same session, like Claude and Codex. */
  private async *pagedSession(input:RunInput,signal:AbortSignal):AsyncIterable<AgentEvent>{
    let turn=input, remaining=MAX_TASK_PAGES_PER_TURN, prefix='';
    const served=new Set<string>();
    while(!signal.aborted){
      let completed:Extract<AgentEvent,{type:'completed'}>|undefined;
      for await(const e of this.runSession(turn,signal)){
        if(e.type==='completed'){completed=e;break;}
        if(prefix&&e.type==='started')continue;
        if(prefix&&e.type==='interrupted'){yield {...e,partialText:prefix+(e.partialText??'')};return;}
        yield e;
      }
      if(!completed)return;
      const pages=input.readTask&&completed.providerSession&&remaining>0
        ?serveTaskPages(parseTaskPageRequests(completed.text),input.readTask,served,remaining,input.findTasks):undefined;
      if(!pages?.message){yield prefix?{...completed,text:prefix+completed.text,answerStart:prefix.length}:completed;return;}
      prefix+=completed.text+'\n\n';
      remaining-=pages.servedCount;
      turn={...input,turnContext:undefined,developerInstructions:'',prompt:pages.message,providerSession:completed.providerSession,attachments:undefined,images:undefined};
    }
    yield {type:'interrupted',partialText:prefix.trimEnd()};
  }

  private async *runSession(input:RunInput,signal:AbortSignal):AsyncIterable<AgentEvent>{
    // Isolation gate: this instance serves exactly one project and grant set.
    if (path.resolve(input.projectRoot) !== this.projectRoot) {
      yield { type: 'failed', error: 'not dispatched (nothing was sent to Copilot): project root does not match this isolated session' }; return;
    }
    const wantGrants = [...new Set((input.extraRoots ?? []).map(g => path.resolve(g)))].sort();
    if (wantGrants.join('\0') !== this.grants.join('\0')) {
      yield { type: 'failed', error: 'not dispatched (nothing was sent to Copilot): grant set does not match this isolated session' }; return;
    }
    if (input.write) { yield { type: 'failed', error: 'not dispatched (nothing was sent to Copilot): this pilot is read-only; edits are not supported' }; return; }
    if(signal.aborted){yield {type:'interrupted'};return;}
    // Re-verify read-only per turn (fail closed), like the Codex lockdown re-check.
    let init: any;
    try { init = await this.ensure(); } catch (e: any) { yield { type: 'failed', error: `not dispatched (nothing was sent to Copilot): ${e?.message ?? e}` }; return; }
    const ro = await this.verifyReadOnly(init);
    this.readOnly = ro;
    if (!ro.verified) { yield { type: 'failed', error: `not dispatched (nothing was sent to Copilot): read-only not verified (${ro.detail})` }; return; }
    if (signal.aborted) { yield { type: 'interrupted' }; return; }

    const queue: AgentEvent[] = []; let wake: (() => void) | undefined; let done = false;
    const push = (e: AgentEvent) => { queue.push(e); wake?.(); };
    let text = '';
    const gen = this.generation;
    const listener: Listener = m => {
      const p = m.params ?? {};
      if (m.method === '__exit__') { push({ type: 'failed', error: 'Copilot ACP server exited during the turn' }); done = true; return; }
      if (m.method === '__permission_declined__') { push({ type: 'approval_declined', detail: 'Copilot asked to run a tool; declined (read-only pilot)' }); return; }
      if (m.method === '__write_refused__') { push({ type: 'tool', name: String(p.method ?? 'write'), status: 'refused (read-only)' }); return; }
      if (m.method !== 'session/update') return;
      if (!this.sessionId || p.sessionId !== this.sessionId) return;
      const u = p.update ?? {};
      const kind = u.sessionUpdate ?? u.type;
      if (kind === 'agent_message_chunk') { const d = textOf(u.content); if (d) { text += d; push({ type: 'delta', text: d }); } }
      else if (kind === 'agent_thought_chunk') { /* reasoning: not surfaced as answer text */ }
      else if (kind === 'tool_call' || kind === 'tool_call_update') { push({ type: 'tool', name: String(u.title ?? u.kind ?? 'tool'), status: String(u.status ?? 'update') }); }
      else if (kind === 'plan') { push({ type: 'tool', name: 'plan', status: 'updated' }); }
    };
    this.listeners.add(listener);
    const onAbort = () => { if (this.sessionId) this.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } }); };
    signal.addEventListener('abort', onAbort);
    try {
      // Only resume the conversation explicitly named by the broker.
      if (!this.sessionId || input.providerSession!==this.sessionId) {
        this.sessionId=undefined;
        const s = await this.request('session/new', { cwd: this.projectRoot, mcpServers: [] });
        this.sessionId = s?.sessionId ?? s?.id;
        if (!this.sessionId) { yield { type: 'failed', error: 'Copilot did not return a sessionId' }; return; }
        this.modelConfigurations = sessionModelConfigurations(s);
      }
      yield { type: 'started', providerSession: this.sessionId, detail: `read-only Copilot pilot; isolation ${this.isolationKey}` };
      if (signal.aborted) { yield { type: 'interrupted' }; return; }
      const promptPromise = this.request('session/prompt', { sessionId: this.sessionId, prompt: copilotPrompt(input) }, 0);
      let stop: any;
      const settle = promptPromise.then(r => { stop = r; done = true; wake?.(); }, e => { push({ type: 'failed', error: `session/prompt failed: ${e?.message ?? e}` }); done = true; });
      let abortedAt = 0;
      while (true) {
        while (queue.length) { const e = queue.shift()!; yield e; if (e.type === 'completed' || e.type === 'interrupted' || e.type === 'failed') return; }
        if (done) break;
        if (signal.aborted && !abortedAt) abortedAt = Date.now();
        if (abortedAt && Date.now() - abortedAt > this.cancelGraceMs) {
          if (this.transport) await this.transport.close();
          yield { type: 'failed', error: 'cancel requested; Copilot did not confirm within 20 s, ACP server closed (termination uncertain)' }; return;
        }
        await new Promise<void>(r => { wake = r; setTimeout(r, 1000); }); wake = undefined;
      }
      await settle;
      while (queue.length) { const e = queue.shift()!; yield e; if (e.type === 'completed' || e.type === 'interrupted' || e.type === 'failed') return; }
      if (this.generation !== gen) { yield { type: 'failed', error: 'Copilot ACP server restarted during the turn' }; return; }
      const reason = stop?.stopReason ?? stop?.reason;
      if (reason === 'cancelled' || signal.aborted) { yield { type: 'interrupted', partialText: text }; return; }
      if (reason !== 'end_turn' && reason !== 'refusal') { yield {type:'failed',error:'Copilot stopped before completing the turn'};return; }
      if (reason === 'refusal') { yield { type: 'failed', error: 'Copilot refused the request' }; return; }
      const usage: Usage = {};
      yield { type: 'completed', text, usage, providerSession: this.sessionId };
    } finally {
      this.listeners.delete(listener);
      signal.removeEventListener('abort', onAbort);
    }
  }

  async shutdown() { if (this.transport) await this.transport.close(); }
}

function textOf(content: any): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (content.type === 'text' && typeof content.text === 'string') return content.text;
  if (Array.isArray(content)) return content.map(textOf).join('');
  return typeof content.text === 'string' ? content.text : '';
}
