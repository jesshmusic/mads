// Codex adapter: `codex app-server` over stdio (JSON-RPC, one JSON object per line). Protocol verified on codex-cli 0.177.0
// (docs/gate-a/probes). Broker-selected sandbox, approvals never, API-key env stripped, recursion guard set.
// Model + effort come from the project's codex_model_policy (same purpose table as tools/ai_collab/consult_codex.py).
import type { ChildProcess } from 'node:child_process';
import path from 'node:path';
import { addSnippet, codexChangeSnippet } from '../changeSnippets.ts';
import { currentRelease } from '../release.ts';
import type { AgentAdapter, AgentEvent, Capabilities, RunInput, Usage, Reroute } from '../contracts.ts';
import { findExecutable, npmShimToNode, scrubbedEnv, spawnAgent, killTree, onLines, capture } from '../proc.ts';
import { MAX_TASK_PAGES_PER_TURN, parseTaskPageRequests, serveTaskPages } from '../taskPaging.ts';

export interface CodexPolicy { purposes: Record<string, { model: string; effort: string }>; defaultPurpose: string }

type Pending = { resolve: (v: any) => void; reject: (e: any) => void; timer: NodeJS.Timeout };
type Listener = (m: { method: string; params: any }) => void;
type TurnInput = { type: 'text'; text: string } | { type: 'localImage'; path: string };

class CodexRpcError extends Error {
  readonly code: unknown;
  readonly data: { codexErrorInfo?: { activeTurnNotSteerable?: unknown } } | undefined;

  constructor(error: { message?: string; code?: unknown; data?: CodexRpcError['data'] }) {
    super(error.message ?? JSON.stringify(error));
    this.code = error.code;
    this.data = error.data;
  }
}

function steerRejected(error: unknown): boolean {
  if (!(error instanceof CodexRpcError)) return false;
  if (error.code === -32601 || error.data?.codexErrorInfo?.activeTurnNotSteerable) return true;
  // Invalid requests can describe several failures. Only queue known pre-delivery rejections.
  return /no active turn|turn (?:is )?(?:not active|completed)|turn id mismatch|method not found|unknown method/i.test(error.message)
    || /expected active turn id\s+.+?\s+but found\s+\S/i.test(error.message)
    || /turns? (?:(?:is |are )?(?:not steerable|non-steerable)|cannot be steered|does not support steering)/i.test(error.message)
    || /cannot steer (?:an? )?(?:active )?(?:review|compact(?:ion)?) turn/i.test(error.message);
}

export class CodexAdapter implements AgentAdapter {
  readonly delivery = 'steer' as const;
  readonly taskPaging = true;
  readonly agent = 'codex' as const;
  readonly productionWorkspace = 'project' as const;
  private proc?: ChildProcess;
  /** Bumped whenever the app-server process starts or exits: a probe of another generation is not dispatch authority (C-057). */
  generation = 0;
  private probedGeneration = -1;
  private ready?: Promise<void>;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Set<Listener>();
  private cmd?: string[];
  version = 'unknown';
  meterAt?:string;
  lastRateLimit?: Usage['rateLimit'];

  private policyModels: () => string[];
  private log: (msg: string) => void;
  constructor(policyModels: () => string[], log: (msg: string) => void = () => {}) { this.policyModels = policyModels; this.log = log; }

  /** A registered identity uses the project checkout and the same verified sandbox as a Codex chat turn. */
  projectAgent(id:string, policyForRoot:(root:string)=>CodexPolicy):AgentAdapter {
    return {
      agent:id, delivery:this.delivery, taskPaging:this.taskPaging, productionWorkspace:'project',
      probe:async()=>({...await this.probe(),agent:id}),
      run:(input,signal)=>{
        const policy=policyForRoot(input.projectRoot);
        const options=policy.purposes[input.purpose ?? ''] ?? policy.purposes[policy.defaultPurpose];
        return this.run({...input,model:input.model ?? options.model,effort:input.effort ?? options.effort},signal);
      },
    };
  }

  private resolveCmd(): string[] | undefined {
    if (this.cmd) return this.cmd;
    const exe = process.env.STUDIO_CODEX_PATH || findExecutable('codex');
    if (!exe) return undefined;
    // npm installs a .cmd shim on Windows; spawn node + codex.js directly instead of going through cmd.exe.
    this.cmd = /\.(cmd|bat)$/i.test(exe) ? (npmShimToNode(exe, '@openai/codex/bin/codex.js') ?? undefined) : [exe];
    if (!this.cmd && !/\.(cmd|bat)$/i.test(exe)) this.cmd = [exe];
    return this.cmd;
  }

  async probe(): Promise<Capabilities> {
    const caps: Capabilities = {
      agent: 'codex', available: false, streaming: true, imageInput: 'documented', sessionResume: 'documented',
      cancel: 'native', automatedInvocation: true, notes: [], probedAt: new Date().toISOString(),
    };
    const cmd = this.resolveCmd();
    if (!cmd) { caps.blocker = 'Codex CLI not found on PATH (set STUDIO_CODEX_PATH).'; return caps; }
    const v = await capture([...cmd, '--version']);
    this.version = caps.version = v.out.trim() || 'unknown';
    try {
      await this.ensure();
      const gen = this.generation;   // the process this probe is about (ChatGPT C-057 review, A)
      const acct = await this.request('account/read', {}, 30_000);
      caps.account = `${acct?.account?.type ?? 'unknown'} sign-in, plan ${acct?.account?.planType ?? 'unknown'}`;
      if (acct?.account?.type !== 'chatgpt') { caps.blocker = 'Codex is not signed in with ChatGPT (refusing API-key billing).'; return caps; }
      const rl = await this.request('account/rateLimits/read', {}, 30_000).catch(() => undefined);
      this.meterAt=new Date().toISOString();
      this.lastRateLimit = rl?.rateLimits ? toRateLimit(rl.rateLimits) : undefined;   // a failed read is unknown, not the old reading
      const ml = await this.request('model/list', {}, 30_000).catch(() => undefined);
      const models: any[] = Array.isArray(ml?.data) ? ml.data : [];
      const ids = models.map(m => m?.id).filter((id): id is string => typeof id === 'string' && !!id);
      const wanted = [...new Set(this.policyModels())];
      const missing = wanted.filter(w => !ids.includes(w));
      caps.models = ids;
      caps.modelConfigurations = models.filter(m => typeof m?.id === 'string' && !!m.id && m.hidden !== true).map(m => ({
        model: m.id,
        efforts: Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts.map((entry: any) =>
          entry?.reasoningEffort ?? entry).filter((effort: unknown): effort is string => typeof effort === 'string' && !!effort) : [],
        defaultEffort: typeof m.defaultReasoningEffort === 'string' ? m.defaultReasoningEffort : undefined,
        selectable: true,
      }));
      caps.notes.push(`models available: ${ids.join(', ') || 'unknown'}`);
      if (missing.length) caps.notes.push(`policy models NOT available: ${missing.join(', ')} (no silent fallback)`);
      if (this.lastRateLimit) caps.notes.push(`weekly window ${this.lastRateLimit.usedPercent ?? '?'}% used`);
      if (this.generation !== gen) { caps.blocker = 'Codex app-server restarted during the probe; not verified'; return caps; }
      caps.available = true;
      caps.generation = this.probedGeneration = gen;   // stamped only by a fully successful probe of this same process
    } catch (e: any) {
      caps.blocker = `app-server handshake failed: ${e?.message ?? e}`;
    }
    return caps;
  }

  /**
   * Lockdown (Gate A probe, docs/gate-a/probes/appserver_lockdown_probe.mjs): the owner's global config enables plugins,
   * ChatGPT connector apps (114 tools), computer use and an MCP REPL. A read-only sandbox does not bound those, so the
   * Studio's app-server runs with these features disabled and every configured MCP server turned off, and verifies the
   * resulting inventory before any turn is dispatched. The owner's config.toml is never modified.
   */
  static readonly DISABLED_FEATURES = ['apps', 'plugins', 'computer_use', 'browser_use', 'browser_use_external', 'in_app_browser',
    'hooks', 'multi_agent', 'goals'];
  private mcpOff: string[] = [];
  lockdown: { verified: boolean; detail: string } = { verified: false, detail: 'not yet checked' };

  private ensure(): Promise<void> {
    if (this.ready && this.proc && this.proc.exitCode === null) return this.ready;
    const cmd = this.resolveCmd();
    if (!cmd) return Promise.reject(new Error('Codex CLI not found'));
    const args = [...cmd, 'app-server', ...CodexAdapter.DISABLED_FEATURES.flatMap(f => ['--disable', f]), '--enable', 'image_generation',   // agents need pictures
      ...this.mcpOff.flatMap(n => ['-c', `mcp_servers.${n}.enabled=false`])];
    const p = spawnAgent(args, process.cwd(), scrubbedEnv());
    this.proc = p; this.generation++;
    p.once('error', (error: NodeJS.ErrnoException) => {
      if (this.proc !== p) return;
      this.proc = undefined; this.ready = undefined; this.generation++;
      for (const pd of this.pending.values()) {
        clearTimeout(pd.timer);
        pd.reject(new Error('Codex process startup failed: '+(error.code ?? 'spawn error')));
      }
      this.pending.clear();
      for (const l of this.listeners) l({method:'__exit__',params:{}});
    });
    onLines(p.stdout!, line => { if (this.proc === p) this.onLine(line); });
    p.stderr!.on('data', d => this.log(`[codex stderr] ${String(d).slice(0, 500)}`));
    p.on('exit', (code, sig) => {
      this.log(`codex app-server exited (${code ?? sig})`);
      if (this.proc !== p) return;   // an older process we replaced on purpose
      for (const [, pd] of this.pending) { clearTimeout(pd.timer); pd.reject(new Error('codex app-server exited')); }
      this.pending.clear();
      for (const l of this.listeners) l({ method: '__exit__', params: { code, sig } });
      this.ready = undefined; this.proc = undefined; this.generation++; this.lastRateLimit = undefined;
    });
    this.ready = (async () => {
      await this.request('initialize', { clientInfo: { name: 'multi-agent-studio', title: 'Multi-Agent Development Studio', version: currentRelease.version } }, 60_000);
      this.send({ method: 'initialized' });
      await this.verifyLockdown();
    })();
    return this.ready;
  }

  private async verifyLockdown() {
    const cfg = await this.request('config/read', {}, 30_000);
    const servers = Object.entries<any>(cfg?.config?.mcp_servers ?? {});
    const stillOn = servers.filter(([, v]) => v?.enabled !== false).map(([k]) => k).filter(k => /^[A-Za-z0-9_\-]+$/.test(k));
    if (stillOn.length && stillOn.some(k => !this.mcpOff.includes(k))) {
      // Restart once with every configured MCP server disabled.
      this.mcpOff = [...new Set([...this.mcpOff, ...stillOn])];
      this.log(`codex lockdown: restarting with MCP servers disabled: ${this.mcpOff.join(', ')}`);
      const old = this.proc; this.proc = undefined; this.ready = undefined;
      if (old) await killTree(old, 2000);
      return this.ensure();
    }
    await this.checkInventory();
  }

  /** The tool inventory must be empty of plugins and MCP tools. Run at start-up and again before every turn (F03). */
  private async checkInventory() {
    // Fail closed (C-054): an inventory query that errors means "not verified", never an empty inventory.
    const inventory = async (method: string) => {
      try { return await this.request(method, {}, 30_000); }
      catch (e: any) {
        this.lockdown = { verified: false, detail: `${method} failed: ${e?.message ?? e}` };
        throw new Error(`Codex lockdown not verified (${this.lockdown.detail}); not dispatching`);
      }
    };
    const mcp = await inventory('mcpServerStatus/list');
    const plugins = await inventory('plugin/installed');
    // Unexpected shapes and unread pages also fail closed (C-055): missing fields are not "no tools".
    const shapeProblem = !Array.isArray(mcp?.data) ? 'mcpServerStatus/list has no data array'
      : mcp.nextCursor ? 'mcpServerStatus/list returned more than one page (not read)'
      : !Array.isArray(plugins?.marketplaces) ? 'plugin/installed has no marketplaces array' : '';
    if (shapeProblem) {
      this.lockdown = { verified: false, detail: shapeProblem };
      throw new Error(`Codex lockdown not verified (${shapeProblem}); not dispatching`);
    }
    const tools = (mcp?.data ?? []).filter((s: any) => Object.keys(s.tools ?? {}).length > 0).map((s: any) => s.name);
    const enabledPlugins = (plugins?.marketplaces ?? []).flatMap((m: any) => (m.plugins ?? []).filter((x: any) => x.enabled).map((x: any) => x.id));
    if (tools.length || enabledPlugins.length) {
      this.lockdown = { verified: false, detail: `unexpected tools: MCP ${tools.join(', ') || 'none'}; plugins ${enabledPlugins.join(', ') || 'none'}` };
      throw new Error(`Codex lockdown not verified (${this.lockdown.detail}); not dispatching`);
    }
    this.lockdown = { verified: true, detail: `features off: ${CodexAdapter.DISABLED_FEATURES.join(', ')}; MCP off: ${this.mcpOff.join(', ') || 'none configured'}; web search per owner config` };
  }

  private send(o: object) { this.proc?.stdin?.write(JSON.stringify(o) + '\n'); }

  private request(method: string, params: object, timeoutMs = 120_000): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`timeout: ${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ id, method, params });
    });
  }

  private onLine(line: string) {
    let m: any; try { m = JSON.parse(line); } catch { this.log('[codex] non-JSON line ignored'); return; }
    if (m.id !== undefined && (m.result !== undefined || m.error !== undefined) && this.pending.has(m.id)) {
      const p = this.pending.get(m.id)!; this.pending.delete(m.id); clearTimeout(p.timer);
      m.error ? p.reject(new CodexRpcError(m.error)) : p.resolve(m.result);
      return;
    }
    if (m.id !== undefined && typeof m.method === 'string') {
      // Server-initiated request. The Studio runs Codex with approvals 'never', so any approval or
      // input request is declined, and surfaced to the owner as an event. Never approve on the owner's behalf.
      this.send({ id: m.id, result: declineFor(m.method) });
      for (const l of this.listeners) l({ method: '__server_request__', params: { method: m.method, params: m.params } });
      return;
    }
    if (typeof m.method === 'string') {
      if (m.method === 'account/rateLimits/updated' && m.params?.rateLimits) {this.meterAt=new Date().toISOString();this.lastRateLimit = toRateLimit(m.params.rateLimits);}
      for (const l of this.listeners) l(m);
    }
    // unknown shapes are ignored (logged above only if not JSON); never executed
  }

  async *run(input: RunInput, signal: AbortSignal): AsyncIterable<AgentEvent> {
    await this.ensure();
    // The process may have been replaced since the broker's readiness check: re-check account and model on this one.
    if (this.generation !== this.probedGeneration) {
      const caps = await this.probe();
      if (!caps.available) { yield { type: 'failed', error: `not dispatched (nothing was sent to Codex): ${caps.blocker ?? 'not available'} (after an app-server restart)` }; return; }
      if (input.model && !caps.models?.includes(input.model)) { yield { type: 'failed', error: `not dispatched (nothing was sent to Codex): model ${input.model} not verified on the restarted app-server` }; return; }
    }
    try { await this.checkInventory(); }   // F03: re-verified per turn, not only when the app-server started
    catch (e: any) { yield { type: 'failed', error: `not dispatched (nothing was sent to Codex): ${e?.message ?? e}` }; return; }
    let promptText = input.prompt;
    let images = input.images;
    const purpose = input.purpose ?? 'unspecified';
    if (!input.model || !input.effort) { yield { type: 'failed', error: `no model policy for purpose ${purpose} (not running on a default)` }; return; }
    const pol = { model: input.model, effort: input.effort };

    // Thread: resume the conversation's thread if we have one, else start one. Not ephemeral, so it survives restarts.
    let threadId = input.providerSession;
    let model: string | undefined, effort: string | undefined;
    const threadParams = {
      cwd: input.agentCwd, sandbox: input.write ? 'workspace-write' : 'read-only', approvalPolicy: 'never', model: pol.model,
      config: { model_reasoning_effort: pol.effort, web_search: 'disabled',
        sandbox_workspace_write: { network_access: false, writable_roots: [] } },
      developerInstructions: input.developerInstructions,
    };
    const validate = (r:any) => {
      if (r.approvalPolicy !== 'never' || r.sandbox?.type !== (input.write ? 'workspaceWrite' : 'readOnly') ||
          r.sandbox.networkAccess !== false || r.sandbox.writableRoots?.length ||
          !r.cwd || path.relative(input.agentCwd,r.cwd) !== '')
        throw new Error('Codex sandbox did not confirm the requested workspace');
    };
    try {
      const r = threadId
        ? await this.request('thread/resume', { threadId, ...threadParams, excludeTurns: true })
        : await this.request('thread/start', threadParams);
      validate(r);
      threadId = r.thread?.id ?? threadId;
      model = r.model; effort = r.reasoningEffort ?? undefined;
    } catch (e: any) {
      if (input.providerSession) {   // resume failed: start fresh, and say so (no silent context loss)
        let r;
        try { r = await this.request('thread/start', threadParams); validate(r); }
        catch (start:any) { yield {type:'failed',error:'thread/resume and thread/start failed: '+start.message}; return; }
        threadId = r.thread?.id; model = r.model; effort = r.reasoningEffort ?? undefined;
        // F07: a new thread has none of the earlier context, so it gets the full eligible history, not just the increment.
        if (input.fullPrompt) {
          promptText = input.fullPrompt;
          images = input.fullImages ?? images;
        }
        yield { type: 'tool', name: 'session', status: `could not resume thread; started a new one${input.fullPrompt ? ' and rebuilt its context from the full history' : ' (context NOT rebuilt)'}` };
      } else { yield { type: 'failed', error: `thread/start failed: ${e.message}` }; return; }
    }
    // Fail closed (ChatGPT C-057 review, A): a thread that reports no model is not known to run the policy model.
    if (!model) { yield { type: 'failed', error: `Codex did not report the thread's model; policy requires ${pol.model}. Not proceeding.` }; return; }
    if (model !== pol.model) { yield { type: 'failed', error: `MODEL MISMATCH: policy ${pol.model}, Codex thread uses ${model}. Not proceeding (no silent downgrade).` }; return; }

    const effortNote = effort && effort !== pol.effort ? `; thread reported effort ${effort}, turn requested ${pol.effort}` : '';
    // The reported model and effort are from the thread. Codex does not report per-turn effort.
    yield { type: 'started', model, effort, effortScope: 'session', providerSession: threadId, detail: `purpose ${purpose}; requested ${pol.model} / ${pol.effort}${effortNote}` };
    let userInput: TurnInput[] = [{ type: 'text', text: promptText }];
    if(input.turnContext)userInput.push({type:'text',text:input.turnContext});
    for (const img of images ?? []) userInput.push({ type: 'localImage', path: img });

    // No wall-clock limit on a turn: Codex may wait on a long job (a cook, a build) and that is not a failure. The owner stops a turn with Stop.
    const served = new Set<string>();
    let remaining = MAX_TASK_PAGES_PER_TURN;
    const earlierText: string[] = [];
    const usage: Usage = {};
    const reroutes: Reroute[] = [];
    while (true) {
      let completed: Extract<AgentEvent, { type: 'completed' }> | undefined;
      for await (const event of this.runTurn(input, signal, threadId, model, pol, userInput)) {
        if (event.type === 'completed') {
          completed = event;
          break;
        }
        if (event.type === 'interrupted' && earlierText.length) {
          yield { ...event, partialText: [...earlierText, event.partialText].filter(Boolean).join('\n\n') };
        } else {
          yield event;
        }
      }
      if (!completed) return;
      model = completed.model ?? model;
      reroutes.push(...completed.reroutes ?? []);
      for (const key of ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens'] as const) {
        const count = completed.usage?.[key];
        if (count !== undefined) usage[key] = (usage[key] ?? 0) + count;
      }
      usage.rateLimit = completed.usage?.rateLimit;
      const pages = input.readTask && !signal.aborted && remaining > 0
        ? serveTaskPages(parseTaskPageRequests(completed.text), input.readTask, served, remaining, input.findTasks)
        : undefined;
      if (!pages?.message) {
        const prefix = earlierText.length ? earlierText.join('\n\n') + '\n\n' : '';
        yield prefix ? { ...completed, text: prefix + completed.text, answerStart: prefix.length,
          usage, reroutes: reroutes.length ? reroutes : undefined } : completed;
        return;
      }
      earlierText.push(completed.text);
      remaining -= pages.servedCount;
      userInput = [{ type: 'text', text: pages.message }];
      try { await this.checkInventory(); }
      catch (e: any) { yield { type: 'failed', error: `Codex could not continue reading task detail: ${e?.message ?? e}` }; return; }
    }
  }

  private async *runTurn(
    input: RunInput, signal: AbortSignal, threadId: string | undefined, model: string,
    pol: { model: string; effort: string }, userInput: TurnInput[],
  ): AsyncIterable<AgentEvent> {
    // Event queue bridging listener callbacks to the async iterator.
    const queue: AgentEvent[] = []; let wake: (() => void) | undefined; let done = false;
    const push = (e: AgentEvent) => { queue.push(e); wake?.(); };
    let turnId: string | undefined; let text = ''; let itemId: string | undefined;
    // A follow-up can make Codex drop the message it is writing and start over: that item never completes.
    let itemStart = 0, itemDone = true, followedUp = false; let usage: Usage = {};
    // Replay notifications that arrive before the start acknowledgement once we can match their turn ID.
    const beforeStart: Parameters<Listener>[0][] = [];
    let awaitingStart = true;
    const reroutes: Reroute[] = [];
    // Codex often answers a mid-turn message as commentary. That answer belongs in the reply, not only in its progress notes.
    let steered = false, unanswered = false; const followUpAnswers = new Set<string>();
    const answers: { phase: string | null; text: string }[] = [];   // commentary is progress, not the committed answer (C-052)
    const listener: Listener = m => {
      const p = m.params ?? {};
      if (m.method === '__exit__') { push({ type: 'failed', error: 'codex app-server exited during the turn' }); done = true; return; }
      if (m.method === '__server_request__') { push({ type: 'approval_declined', detail: `Codex asked for ${p.method}; declined (approvals disabled)` }); return; }
      if (done || (p.threadId && p.threadId !== threadId)) return;
      if (awaitingStart) { beforeStart.push(m); return; }
      const eventTurnId = m.method === 'turn/completed' ? p.turn?.id : p.turnId;
      if (turnId && eventTurnId && eventTurnId !== turnId) return;
      switch (m.method) {
        case 'item/agentMessage/delta': {
          // A new message item starts a new paragraph, as the committed reply joins them.
          if (p.itemId !== undefined && p.itemId !== itemId) {
            if (itemId !== undefined && !itemDone && followedUp && text.length > itemStart) {
              push({ type: 'discarded', length: text.length - itemStart }); text = text.slice(0, itemStart);
            }
            itemStart = text.length; itemDone = false; followedUp = false;
          }
          const gap = itemId !== undefined && p.itemId !== itemId && text && !text.endsWith('\n\n') ? '\n\n' : '';
          itemId = p.itemId ?? itemId;
          text += gap + (p.delta ?? ''); push({ type: 'delta', text: gap + (p.delta ?? '') }); break;
        }
        case 'item/started': if (p.item?.type === 'userMessage') { followedUp = true; unanswered = steered; }
          if (p.item?.type === 'agentMessage' && unanswered) { followUpAnswers.add(p.item.id); unanswered = false; }
          if (p.item?.type && p.item.type !== 'agentMessage' && p.item.type !== 'userMessage' && p.item.type !== 'reasoning') push({ type: 'tool', name: p.item.type, status: 'started' }); break;
        case 'item/completed':
          if (p.item?.id !== undefined && p.item.id === itemId) itemDone = true;
          if(p.item?.type==='fileChange' && Array.isArray(p.item.changes) && p.item.status==='completed'){
            const changedPaths=p.item.changes.flatMap((c:any)=>[c.path,c.kind?.move_path,c.kind?.movePath]).filter((v:unknown)=>typeof v==='string');
            const snippets:Record<string,string>={};for(const c of p.item.changes)addSnippet(snippets,c?.path,codexChangeSnippet(c));
            push({type:'tool',name:'fileChange',status:'completed',changedPaths,...(Object.keys(snippets).length?{snippets}:{})});
          }
          if (p.item?.type === 'imageGeneration' && typeof p.item.result === 'string' && p.item.result) push({ type: 'image', data: p.item.result });
          if (p.item?.type === 'agentMessage') {
            answers.push({ phase: p.item.phase === 'commentary' && followUpAnswers.has(p.item.id) ? 'follow_up' : p.item.phase ?? null, text: p.item.text ?? '' });
            if (p.item.phase === 'commentary') {
              push({ type: 'tool', name: 'progress', status: String(p.item.text ?? '').slice(0, 300) });
              push({ type: 'remark', text: String(p.item.text ?? '') });
            }
          }
          break;
        case 'model/rerouted':   // the turn now runs on toModel, so that is the reported model (D-019: requested vs actual)
          reroutes.push({ from: p.fromModel ?? null, to: p.toModel ?? null, reason: p.reason ?? null });
          if (typeof p.toModel === 'string') model = p.toModel;
          push({ type: 'tool', name: 'model', status: `REROUTED from ${p.fromModel} to ${p.toModel} (${p.reason}); requested ${pol.model}` }); break;
        case 'thread/tokenUsage/updated': {
          const l = p.tokenUsage?.last ?? {};
          usage = { inputTokens: l.inputTokens, cachedInputTokens: l.cachedInputTokens, outputTokens: l.outputTokens, reasoningTokens: l.reasoningOutputTokens };
          break;
        }
        case 'turn/completed': {
          const t = p.turn ?? {};
          usage.rateLimit = this.lastRateLimit;
          const isFinal = (a: { phase: string | null }) => a.phase === 'final_answer' || a.phase === 'partial_answer';
          const committed = answers.some(isFinal) ? answers.filter(a => isFinal(a) || a.phase === 'follow_up').map(a => a.text).join('\n\n')
            : answers.filter(a => a.phase !== 'commentary').map(a => a.text).join('\n\n') || text;   // phase unknown: legacy behavior
          if (t.status === 'completed') push({ type: 'completed', text: committed, usage, model, providerSession: threadId, reroutes: reroutes.length ? reroutes : undefined });
          else if (t.status === 'interrupted') push({ type: 'interrupted', partialText: text });
          else push({ type: 'failed', error: `turn ended with status ${t.status}${t.error ? ': ' + JSON.stringify(t.error).slice(0, 400) : ''}` });
          done = true; break;
        }
        case 'error': push({ type: 'tool', name: 'codex', status: `error notice: ${JSON.stringify(p).slice(0, 300)}` }); break;
      }
    };
    this.listeners.add(listener);
    const onAbort = () => { if (!done && turnId && threadId) this.request('turn/interrupt', { threadId, turnId }, 15_000).catch(() => {}); };
    signal.addEventListener('abort', onAbort);
    try {
      if (signal.aborted) { yield { type: 'interrupted' }; return; }   // cancelled during the checks: nothing is sent (C-056)
      // The process must still be the probed one right before the send (A): no await between this check and the write.
      if (this.generation !== this.probedGeneration) { yield { type: 'failed', error: 'not dispatched (nothing was sent to Codex): the app-server restarted during the checks' }; return; }
      const turnGeneration=this.generation;
      const ts = await this.request('turn/start', { threadId, input: userInput, effort: pol.effort, model: pol.model });
      turnId = ts.turn?.id;
      awaitingStart = false;
      for (const event of beforeStart) listener(event);
      beforeStart.length = 0;
      if (signal.aborted) onAbort();
      if (threadId && turnId) input.onSteer?.(async (body, _now, files) => {
        if (done || signal.aborted || this.generation !== turnGeneration) return false;
        steered = true;
        try {
          await this.request('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text: body }, ...(files ?? []).map(f => ({ type: 'localImage', path: f.path }))] }, 15_000);
          return true;
        } catch (error) {
          // A rejection is safe to queue. A lost acknowledgement is not safe to replay.
          if (steerRejected(error)) return false;
          throw new Error('Codex did not confirm delivery. Check the reply before retrying.', { cause: error });
        }
      });
      let abortedAt = 0;
      while (true) {
        while (queue.length) { const e = queue.shift()!; yield e; if (e.type === 'completed' || e.type === 'interrupted' || e.type === 'failed') return; }
        if (done) return;
        if (signal.aborted && !abortedAt) abortedAt = Date.now();
        if (abortedAt && Date.now() - abortedAt > 20_000) {
          // Native interrupt not confirmed: restart the app-server process (scoped to our child) and report uncertainty.
          if (this.proc) await killTree(this.proc);
          yield { type: 'failed', error: 'cancel requested; Codex did not confirm the interrupt within 20 s, app-server restarted (termination uncertain)' };
          return;
        }
        await new Promise<void>(r => { wake = r; setTimeout(r, 1000); });
        wake = undefined;
      }
    } finally {
      done = true;
      this.listeners.delete(listener);
      signal.removeEventListener('abort', onAbort);
    }
  }

  async shutdown() { if (this.proc) await killTree(this.proc, 2000); }
}

function declineFor(method: string): object {
  if (method.includes('requestApproval') || method === 'applyPatchApproval' || method === 'execCommandApproval') return { decision: 'decline' };
  return { decision: 'decline', cancelled: true };
}

function toRateLimit(rl: any): Usage['rateLimit'] {
  const s = rl?.secondary;
  return { usedPercent: rl?.primary?.usedPercent, windowMins: rl?.primary?.windowDurationMins, resetsAt: rl?.primary?.resetsAt, planType: rl?.planType,
    secondary: s ? { usedPercent: s.usedPercent, windowMins: s.windowDurationMins, resetsAt: s.resetsAt } : undefined };
}
