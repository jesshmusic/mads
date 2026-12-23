// Claude adapter: `claude -p --output-format stream-json` (Claude Code CLI, using its own sign-in). Verified on 2.1.186
// (docs/gate-a/probes). Read-only chat participant: tools Read/Grep/Glob only, permission mode dontAsk (anything else
// is denied and reported), no MCP servers, hooks disabled, no API-key env. Production edits stay in the owner's own
// Claude Code session. Session continuation with --resume <session_id>. Cancel = scoped process-tree termination.
import type { AttachmentRef, AgentAdapter, AgentEvent, Capabilities, RunInput, Usage } from '../contracts.ts';
import { CLAUDE_MODELS } from '../contracts.ts';
import type { ClaudeAllowanceSnapshot, ClaudeAllowanceWindow } from '../allowance.ts';
import { parseReset } from '../pools.ts';
import { findExecutable, scrubbedEnv, spawnAgent, killTree, onLines, capture } from '../proc.ts';
import { MAX_TASK_PAGES_PER_TURN, parseTaskPageRequests, serveTaskPages } from '../taskPaging.ts';
import { claudeEditSnippet } from '../changeSnippets.ts';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DESTRUCTIVE_PUSH_DENY } from '../destructivePush.ts';

/** Image files as Claude message content, each named. One that can't be read says so. */
function claudeImages(files: AttachmentRef[]): { type: string; text?: string; source?: object }[] {
  return files.filter(f => f.kind === 'image').flatMap(f => {
    try {
      const data = fs.readFileSync(f.path);
      if (data.length !== f.size) throw new Error('Image size changed');
      return [{ type: 'text', text: `[Attached image: ${f.name}]` },
        { type: 'image', source: { type: 'base64', media_type: f.mime, data: data.toString('base64') } }];
    } catch { return [{ type: 'text', text: `[Image unavailable: ${f.name}. Ask the owner to attach it again.]` }]; }
  });
}

/**
 * Every sign-in Claude Code itself accepts is accepted here: Anthropic's terms do not let an app restrict them. Anything
 * other than a Claude subscription may be billed separately, so it also needs the project's extra-usage permission.
 */
export function claudeSignIn(status: { loggedIn?: boolean; authMethod?: string; subscriptionType?: string }): Pick<Capabilities, 'account' | 'blocker' | 'separateBilling'> {
  if (!status.loggedIn) return { blocker: 'Claude CLI is not signed in: run `claude auth login`.' };
  if (status.authMethod === 'claude.ai') return { account: `claude.ai sign-in, plan ${status.subscriptionType ?? 'unknown'}` };
  return { account: `Claude Code sign-in (${status.authMethod ?? 'unknown method'}), may be billed separately`, separateBilling: true };
}

export class ClaudeAdapter implements AgentAdapter {
  readonly delivery = 'priority' as const;
  readonly taskPaging = true;
  readonly agent = 'claude' as const;
  readonly productionWorkspace = 'project' as const;
  private exe?: string;
  version = 'unknown';
  /**
   * Plan limits as Claude Code reports them (rate_limit_event): per window, its status (allowed / allowed_warning / rejected),
   * reset time, and utilization only when Claude Code includes it. Also whether extra (separately billed) usage is allowed.
   */
  rateLimits: Record<string, { status: string; resetsAt?: number; utilization?: number; at: string }> = {};
  overage?: { status?: string; inUse?: boolean; resetsAt?: number; at: string };
  /** Plan usage from Claude Code's own /usage command (no model call, no cost): the 5-hour session and the week. */
  planUsage?: { session?: { pct: number; resets?: string }; week?: { pct: number; resets?: string }; at: string };
  private usageRead?: Promise<ClaudeAdapter['planUsage']>;

  static parseUsage(text: string): ClaudeAdapter['planUsage'] {
    const line = (re: RegExp) => { const m = text.match(re); return m ? { pct: Number(m[1]), resets: m[2]?.trim() } : undefined; };
    const session = line(/Current session:\s*(\d+(?:\.\d+)?)% used(?:\s*·\s*resets\s*([^\n]+))?/i);
    const week = line(/Current week \(all models\):\s*(\d+(?:\.\d+)?)% used(?:\s*·\s*resets\s*([^\n]+))?/i);
    return session || week ? { session, week, at: new Date().toISOString() } : undefined;
  }

  /** Runs `claude -p /usage` (Claude Code's own command; the Studio never touches the sign-in). One read at a time. */
  private readPlanUsage(): Promise<ClaudeAdapter['planUsage']> {
    if (this.usageRead) return this.usageRead;
    const exe = this.resolve(); if (!exe) return Promise.resolve(undefined);
    this.usageRead = (async () => {
      try {
        const child = spawnAgent([exe, '-p', '--output-format', 'json', '--tools', '', '--permission-mode', 'dontAsk', '--strict-mcp-config',
          '--settings', JSON.stringify({ disableAllHooks: true })], os.tmpdir(), scrubbedEnv());
        let out = ''; child.stdout!.on('data', d => { out += d; });
        child.stderr!.resume();
        const ok = await new Promise<boolean>(resolve => {
          const finish = (ok: boolean) => { clearTimeout(timeout); resolve(ok); };
          const timeout = setTimeout(() => { void killTree(child, 1000); finish(false); }, 60_000);
          child.once('close', code => finish(code === 0));
          child.once('error', () => finish(false));
          child.stdin!.on('error', () => finish(false));
          child.stdin!.end('/usage');
        });
        if (!ok) return undefined;
        const j = JSON.parse(out);
        if (j.num_turns === 0 && typeof j.result === 'string') {
          const usage = ClaudeAdapter.parseUsage(j.result);
          if (usage) this.planUsage = usage;
          return usage;
        }
      } catch (e: any) { this.log(`claude usage read failed: ${e?.message ?? e}`); }
    })().finally(() => { this.usageRead = undefined; });
    return this.usageRead;
  }
  async readUsage(): Promise<void> { await this.readPlanUsage(); }

  /** Normalize a single /usage result so its percentages and resets come from the same observation. */
  static allowanceSnapshot(usage: ClaudeAdapter['planUsage']): ClaudeAllowanceSnapshot | undefined {
    if (!usage) return undefined;
    const at = Date.parse(usage.at);
    if (!Number.isFinite(at)) return undefined;
    const normalize = (window: typeof usage.session): ClaudeAllowanceWindow | undefined => {
      if (!window || !Number.isFinite(window.pct) || window.pct < 0 || window.pct > 100) return undefined;
      return { usedPercent: window.pct, resetsAt: window.resets ? parseReset(`resets ${window.resets}`, at) : undefined };
    };
    const fiveHour = normalize(usage.session);
    const weekly = normalize(usage.week);
    return fiveHour || weekly ? { at, windows: { fiveHour, weekly } } : undefined;
  }

  /** The cached /usage reading, with resets parsed against the time it was observed (never against "now"). */
  planSnapshot(): ClaudeAllowanceSnapshot | undefined { return ClaudeAdapter.allowanceSnapshot(this.planUsage); }
  /** A failed refresh returns undefined, even when the diagnostics still have a cached reading. */
  async captureAllowance(): Promise<ClaudeAllowanceSnapshot | undefined> {
    // A diagnostics read that began before this boundary cannot measure it.
    while (this.usageRead) await this.usageRead;
    return ClaudeAdapter.allowanceSnapshot(await this.readPlanUsage());
  }
  private log: (m: string) => void;
  constructor(log: (m: string) => void = () => {}) { this.log = log; }

  private resolve(): string | undefined {
    if (process.env.STUDIO_SKIP_CLAUDE === '1') return undefined;
    this.exe ??= process.env.STUDIO_CLAUDE_PATH || findExecutable('claude', [path.join(os.homedir(), '.local', 'bin')]);
    return this.exe;
  }

  /**
   * Claude is an engineering provider. With write on: file edits inside the project
   * (Claude Code limits writes to its working folder) and a fixed list of build, test and read-only git commands.
   * git add, commit and push are allowed (owner decisions, 2026-12-16: Claude commits and pushes after the owner says
   * yes each time). Anything else is denied (dontAsk) and reported in the chat. Never blanket skipping.
   */
  static readonly WRITE_TOOLS = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'NotebookEdit', 'Bash'];
  static readonly WRITE_ALLOWED = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'NotebookEdit',
    'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(git add:*)', 'Bash(git commit:*)',
    'Bash(git push:*)',
    'Bash(npm test:*)', 'Bash(npm run:*)', 'Bash(npx tsc:*)', 'Bash(node --test:*)'];
  /**
   * Settings: user and project only. The project's settings.local.json is skipped on purpose: it holds the owner's
   * interactive allow list (for Example Game that includes git add and git commit), which must not widen the Studio's list.
   * Project skills still load (Skill tool), and Claude may not edit the settings files that would widen its own permissions.
   * extraCommands: the project's own extra commands from studio.config.json (claudeCommands), validated in config.ts.
   */
  /** Always blocked, in every mode (deny rules beat allow rules and auto mode): history-rewriting or deleting pushes.
   *  Plain commit and push are allowed since 2026-12-16 (owner). */
  static readonly ALWAYS_DENIED = ['Edit(**/.claude/settings*.json)', 'Write(**/.claude/settings*.json)',
    ...DESTRUCTIVE_PUSH_DENY];
  static args(sessionId?: string, appendSystem?: string, model?: string, write = false, extraCommands: string[] = [], effort?: string, auto = false, systemFile?: string, images = false): string[] {
    const a = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      ...(write ? ['--tools', [...ClaudeAdapter.WRITE_TOOLS, 'Skill'].join(','), '--allowedTools', ...ClaudeAdapter.WRITE_ALLOWED, 'Skill', ...extraCommands.map(c => `Bash(${c}:*)`)]
        : ['--tools', 'Read,Grep,Glob,Skill', '--allowedTools', 'Read', 'Grep', 'Glob', 'Skill']),
      '--disallowedTools', ...ClaudeAdapter.ALWAYS_DENIED,
      '--setting-sources', 'user,project',
      '--permission-mode', write && auto ? 'auto' : 'dontAsk', '--strict-mcp-config',
      '--settings', JSON.stringify({ disableAllHooks: true })];
    if (sessionId) a.push('--resume', sessionId);
    // A file, not an argument: Windows caps a command line at 32,767 characters, and the instructions (board records,
    // memory, guides) can exceed it (spawn ENAMETOOLONG, 2026-12-13).
    if (systemFile) a.push('--append-system-prompt-file', systemFile);
    else if (appendSystem) a.push('--append-system-prompt', appendSystem);
    if (model) a.push('--model', model);
    if (effort) a.push('--effort', effort);
    if (images) a.push('--input-format', 'stream-json');
    return a;
  }

  async probe(): Promise<Capabilities> {
    const caps: Capabilities = {
      agent: 'claude', available: false, streaming: true, imageInput: 'documented', sessionResume: 'documented',
      cancel: 'process-kill', automatedInvocation: true, notes: [], probedAt: new Date().toISOString(),
    };
    const exe = this.resolve();
    if (process.env.STUDIO_SKIP_CLAUDE === '1') return {...caps,blocker:'Temporarily unavailable. Paused for this launch.'};
    if (!exe) { caps.blocker = 'Claude Code CLI not found (set STUDIO_CLAUDE_PATH).'; return caps; }
    const v = await capture([exe, '--version']);
    this.version = caps.version = v.out.trim() || 'unknown';
    const st = await capture([exe, 'auth', 'status']);
    try {
      Object.assign(caps, claudeSignIn(JSON.parse(st.out)));
      if (caps.blocker) return caps;
    } catch { caps.blocker = 'could not read `claude auth status`'; return caps; }
    // The CLI documents the accepted effort flags. Its model flag accepts the same aliases
    // as the composer and does not expose an account-scoped catalog.
    const help = await capture([exe, '--help']).catch(() => undefined);
    const levels = help?.out.match(/--effort[^\r\n]*(?:\r?\n[ \t]+)?\(([a-z]+(?:,\s*[a-z]+)*)\)/i)?.[1];
    caps.modelConfigurations = CLAUDE_MODELS.map(model => ({
      model, efforts: levels?.split(/,\s*/) ?? [], selectable: true,
    }));
    caps.available = true;
    caps.notes.push('engineering provider: edits inside the project, plus build, test and read-only git commands, git add, commit and push after the owner says yes (per project; read-only where turned off); no force or deleting push; permission mode dontAsk, no MCP, hooks disabled');
    caps.notes.push('a stored sign-in can still be expired: the first real turn is the proof (401 = run `claude auth login`)');
    return caps;
  }

  static stdin(input: RunInput, stream = false) {
    const text = [{ type: 'text', text: input.prompt }];
    if(input.turnContext)text.push({type:'text',text:input.turnContext});
    const content: object[] = [...text];
    let hasImages = false;
    for (const part of claudeImages(input.attachments ?? [])) {
      content.push(part);
      if (part.type === 'image') hasImages = true;
      else if (part.text!.startsWith('[Image unavailable')) text.push({ type: 'text', text: part.text! });
    }
    const prompt = hasImages || stream
      ? JSON.stringify({ type: 'user', session_id: input.providerSession ?? '', parent_tool_use_id: null, message: { role: 'user', content } }) + '\n'
      : text.map(part => part.text).join('\n');
    return { prompt, hasImages };
  }

  async *run(input: RunInput, signal: AbortSignal): AsyncIterable<AgentEvent> {
    if (signal.aborted) { yield { type: 'interrupted' }; return; }
    const exe = this.resolve();
    if (!exe) { yield { type: 'failed', error: 'Claude Code CLI not found' }; return; }
    let systemFile: string | undefined;
    try {
      if (input.developerInstructions) {
        const dir = path.join(os.tmpdir(), 'mads-claude'); fs.mkdirSync(dir, { recursive: true });
        systemFile = path.join(dir, `${input.runId}.md`); fs.writeFileSync(systemFile, input.developerInstructions, { mode: 0o600 });
      }
      let turn = input;
      let remaining = MAX_TASK_PAGES_PER_TURN;
      let prefix = '';
      const served = new Set<string>();
      const usage: Usage = {};
      while (!signal.aborted) {
        let completed: Extract<AgentEvent, { type: 'completed' }> | undefined;
        let needsSeparator = !!prefix;
        for await (const event of this.runTurn(exe, turn, signal, systemFile)) {
          if (event.type === 'completed') { completed = event; break; }
          if (event.type === 'interrupted' && prefix) {
            yield { ...event, partialText: event.partialText ? prefix + event.partialText : prefix.trimEnd() };
          } else {
            if (event.type === 'delta' && needsSeparator) {
              needsSeparator = false;
              yield { type: 'delta', text: '\n\n' + event.text };
            } else {
              yield event;
            }
          }
        }
        if (!completed) return;
        if (signal.aborted) { yield { type: 'interrupted', partialText: prefix + completed.text }; return; }

        const session = completed.providerSession ?? turn.providerSession;
        const pages = input.readTask && session && remaining > 0
          ? serveTaskPages(parseTaskPageRequests(completed.text.slice(completed.answerStart ?? 0)), input.readTask, served, remaining, input.findTasks)
          : undefined;
        if (completed.usage) {
          for (const key of ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'costUsdEstimate'] as const) {
            const value = completed.usage[key];
            if (value !== undefined) usage[key] = (usage[key] ?? 0) + value;
          }
          usage.raw = completed.usage.raw;
        }
        if (!pages?.message) {
          yield prefix ? { ...completed, text: prefix + completed.text,
            answerStart: prefix.length + (completed.answerStart ?? 0), usage } : completed;
          return;
        }
        prefix += completed.text + '\n\n';
        remaining -= pages.servedCount;
        // The resumed session already holds the original prompt and attachments.
        turn = { ...input, turnContext:undefined, prompt: pages.message, providerSession: session, attachments: undefined, images: undefined };
      }
      yield { type: 'interrupted', partialText: prefix.trimEnd() };
    } finally {
      if (systemFile) await fs.promises.rm(systemFile, { force: true }).catch(() => {});
    }
  }

  private async *runTurn(exe: string, input: RunInput, signal: AbortSignal, systemFile?: string): AsyncIterable<AgentEvent> {
    const { prompt, hasImages } = ClaudeAdapter.stdin(input,!!input.onSteer);
    const child = spawnAgent([exe, ...ClaudeAdapter.args(input.providerSession, input.developerInstructions, input.model, !!input.write, input.extraCommands, input.effort, !!input.auto, systemFile, hasImages || !!input.onSteer), ...(input.onSteer?['--replay-user-messages']:[])], input.agentCwd, scrubbedEnv());
    const queue: AgentEvent[] = []; let wake: (() => void) | undefined; let ended = false; let stderr = '';
    const push = (e: AgentEvent) => { queue.push(e); wake?.(); };
    let text = ''; let sessionId = input.providerSession; let model: string | undefined; let gotResult = false;
    const said: string[] = [];   // text blocks not yet known to be mid-turn; a later tool call makes them remarks
    const pending=new Map<string,(ok:boolean)=>void>();
    const edits=new Map<string,{file:string;snippet?:string}>();   // UC07: file-editing tool calls by id; the file counts as edited only when its call succeeds
    let awaitingResponse=false;
    // Delivered (Claude Code acknowledged it as queued) but not yet read by the model: it replays and starts the message
    // at its next tool boundary, or as its own turn after this one, so the turn must stay open until then.
    const unstarted=new Set<string>();
    const rejectPending=()=>{for(const finish of pending.values())finish(false);pending.clear()};
    let finished=false;
    let cancelled = false;
    let completed = false;
    let cancellation: Promise<boolean> | undefined;
    child.on('error', error => { if (!cancelled) push({ type: 'failed', error: error.message }); });
    child.stdin!.on('error', () => { if (!finished && !cancelled) push({ type: 'failed', error: 'Claude stopped accepting input.' }); });
    if(input.onSteer){
      input.onSteer(async(body,now,files)=>{
        if(finished || ended || signal.aborted || !child.stdin?.writable)return false;
        const uuid=randomUUID();
        const data={type:'user',uuid,session_id:sessionId??'',parent_tool_use_id:null,
          message:{role:'user',content:files?.length?[{type:'text',text:body},...claudeImages(files)]:body},origin:{kind:'human'},priority:now?'now':'next'};
        return new Promise<boolean>((resolve,reject)=>{
          const timer=setTimeout(()=>{pending.get(uuid)?.(false);pending.delete(uuid);},30000);
          pending.set(uuid,ok=>{
            clearTimeout(timer);
            if(ok){unstarted.add(uuid);resolve(true);}else reject(Error('Claude did not confirm delivery. Check the reply before retrying.'));
          });
          awaitingResponse=true;
          child.stdin!.write(JSON.stringify(data)+'\n');
        });
      });
    }
    onLines(child.stdout!, line => {
      if (cancelled) return;
      let m: any; try { m = JSON.parse(line); } catch { return; }
      // Claude Code acknowledges a stdin message at once with command_lifecycle 'queued' (command_uuid = our uuid), then
      // replays it ('user', isReplay) and marks it 'started' only when the model reads it: after the current tool call, or
      // after the whole reply. Waiting for the replay timed out on any step over 30 s, though the message was delivered.
      if(m.type==='command_lifecycle' && typeof m.command_uuid==='string'){
        if(m.state==='queued' && pending.has(m.command_uuid)){pending.get(m.command_uuid)!(true);pending.delete(m.command_uuid);}
        else if(m.state==='started' || m.state==='completed')unstarted.delete(m.command_uuid);
        return;
      }
      if(m.type==='user' && m.isReplay && typeof m.uuid==='string' && (pending.has(m.uuid) || unstarted.has(m.uuid))){
        if(pending.has(m.uuid)){pending.get(m.uuid)!(true);pending.delete(m.uuid);}
        unstarted.delete(m.uuid);
        return;
      }
      if(m.type==='stream_event' && m.event?.type==='message_start' && !pending.size)awaitingResponse=false;
      if (m.type === 'system' && m.subtype === 'init') { sessionId = m.session_id ?? sessionId; model = m.model; push({ type: 'started', model, providerSession: sessionId, detail: `permission mode ${m.permissionMode}; tools ${(m.tools ?? []).join(', ')}` }); }
      else if (m.type === 'rate_limit_event' && m.rate_limit_info) {
        const r = m.rate_limit_info; const at = new Date().toISOString();
        if (r.rateLimitType) this.rateLimits[r.rateLimitType] = { status: String(r.status ?? 'unknown'), resetsAt: r.resetsAt, utilization: typeof r.utilization === 'number' ? r.utilization : undefined, at };
        if (r.overageStatus !== undefined) this.overage = { status: r.overageStatus, inUse: !!r.isUsingOverage, resetsAt: r.overageResetsAt, at };
      }
      // Claude Code compacted the resumed session: older turns are now a summary it wrote. Shown on the reply.
      else if (m.type === 'system' && m.subtype === 'compact_boundary') push({ type: 'tool', name: 'context', status: `compacted by Claude Code (${m.compact_metadata?.trigger ?? 'auto'}); older messages are now a summary` });
      else if (m.type === 'system' && m.subtype === 'api_retry') push({ type: 'tool', name: 'api', status: `retry ${m.attempt} (${m.error_status} ${m.error})` });
      // A new text block after tool calls: a paragraph break, so the reply doesn't run its parts together.
      else if (m.type === 'stream_event' && m.event?.type === 'content_block_start' && m.event.content_block?.type === 'text' && text.trim() && !text.endsWith('\n\n')) { const sep = text.endsWith('\n') ? '\n' : '\n\n'; text += sep; push({ type: 'delta', text: sep }); }
      else if (m.type === 'stream_event' && m.event?.type === 'content_block_delta' && m.event.delta?.type === 'text_delta') { text += m.event.delta.text; push({ type: 'delta', text: m.event.delta.text }); }
      // Each tool call, once its input is complete: what it touches, for the agents panel and the reply's details.
      else if (m.type === 'assistant' && Array.isArray(m.message?.content)) { for (const c of m.message.content) if (c.type === 'text') { if (!m.parent_tool_use_id && String(c.text ?? '').trim()) said.push(String(c.text).trim()); } else if (c.type === 'tool_use') {
        for (const remark of said.splice(0)) push({ type: 'remark', text: remark });
        const i = c.input ?? {}; const rel = (p: string) => { const r = path.relative(input.projectRoot, String(p)); return r && !r.startsWith('..') && !path.isAbsolute(r) ? r.split(path.sep).join('/') : String(p); };
        const what = i.file_path ? rel(i.file_path) : i.path && i.pattern ? `${i.pattern} in ${rel(i.path)}` : i.pattern ?? i.description ?? i.command ?? i.skill ?? i.url ?? i.query ?? '';
        if (/^(?:Write|Edit|MultiEdit|NotebookEdit)$/.test(c.name) && typeof (i.file_path ?? i.notebook_path) === 'string' && c.id) edits.set(c.id, { file: i.file_path ?? i.notebook_path, snippet: claudeEditSnippet(c.name, i) });
        push({ type: 'tool', name: c.name, status: String(what).replace(/\s+/g, ' ').slice(0, 160) || 'started' });
      } }
      else if (m.type === 'user' && Array.isArray(m.message?.content)) {
        for (const c of m.message.content) if (c?.type === 'tool_result' && edits.has(c.tool_use_id)) {
          const { file, snippet } = edits.get(c.tool_use_id)!; edits.delete(c.tool_use_id);
          if (!c.is_error) push({ type: 'edited', paths: [file], ...(snippet ? { snippets: { [file]: snippet } } : {}) });
        }
      }
      // A command the last reply left running is reported first when its session resumes, with a result of its own (often
      // empty). It answers no message; taking it for the reply closed Claude before it read the real one.
      else if (m.type === 'result' && m.origin?.kind === 'task-notification' && !m.user_message_uuid) return;
      else if (m.type === 'result') {
        gotResult = true;
        const u = m.usage ?? {};
        const usage: Usage = { inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), cachedInputTokens: u.cache_read_input_tokens,
          outputTokens: u.output_tokens, costUsdEstimate: m.total_cost_usd, raw: { modelUsage: Object.keys(m.modelUsage ?? {}) } };
        for (const d of m.permission_denials ?? []) push({ type: 'approval_declined', detail: `Claude tool ${d.tool_name ?? 'unknown'} denied (${input.write ? 'not on the allowed list; commits and pushes are yours' : 'read-only for this project'})` });
        // A native interruption can end the previous response before Claude acknowledges
        // the next user message. Keep the same process and session until that reply arrives.
        if(pending.size || unstarted.size || (awaitingResponse && !m.stop_reason && !m.api_error_status)){
          push({type:'usage',usage});
          gotResult=false;   // what already streamed stays part of the reply
          return;
        }
        finished=true;
        if(input.onSteer)child.stdin?.end();
        if (m.is_error) push({ type: 'failed', error: `${m.api_error_status ?? ''} ${m.result ?? m.subtype}`.trim() });
        // The whole reply as the owner watched it stream (every text block, images included), not only the last block
        // (the CLI's result); the result when nothing streamed.
        else {
          const last = typeof m.result === 'string' ? m.result.trim() : '';
          const body = text.trim() || last;
          // Only the provider's final answer can address a teammate. Keep streamed progress visible.
          const answerStart = last && body.endsWith('\n\n' + last) ? body.length - last.length : undefined;
          push({ type: 'completed', text: body, answerStart, usage, model, providerSession: m.session_id ?? sessionId });
        }
      }
    });
    child.stderr!.on('data', d => { stderr = (stderr + String(d)).slice(-2000); });
    // 'close', not 'exit': exit can fire before stdout is drained, and the result line (it holds the whole reply) comes last.
    const closed = new Promise<void>(resolve => child.once('close', () => { rejectPending(); ended = true; wake?.(); resolve(); }));
    const onAbort = () => {
      cancelled = true;
      queue.length = 0;
      cancellation = killTree(child).then(ok => {
        if (!ok) this.log(`claude pid ${child.pid}: termination not confirmed`);
        push(ok ? { type: 'interrupted', partialText: text } : { type: 'failed', error: 'cancel requested; process termination not confirmed' });
        return ok;
      });
    };
    signal.addEventListener('abort', onAbort);
    if (signal.aborted) onAbort();
    else if(input.onSteer)child.stdin!.write(prompt);else child.stdin!.end(prompt);
    try {
      while (true) {
        while (queue.length) {
          const e = queue.shift()!;
          completed = e.type === 'completed';
          yield e;
          if (e.type === 'completed' || e.type === 'failed' || e.type === 'interrupted') return;
        }
        if (ended && !queue.length && !cancelled) {
          // A clean exit with a finished reply but no result line: keep the reply rather than lose it (no usage figures).
          if (!gotResult && child.exitCode === 0 && text.trim()) { this.log(`claude pid ${child.pid}: exited 0 without a result line; kept the streamed reply`); yield { type: 'completed', text, model, providerSession: sessionId }; }
          else if (!gotResult) yield { type: 'failed', error: `claude exited (${child.exitCode}) without a result. ${stderr.slice(-400)}` };
          return;
        }
        await new Promise<void>(r => { wake = r; setTimeout(r, 1000); });
        wake = undefined;
      }
    } finally {
      finished=true;rejectPending();
      if (completed && !ended && !cancelled) {
        // Let Claude finish saving its session before another process resumes it.
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([closed, new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); })]);
        clearTimeout(timer);
      }
      signal.removeEventListener('abort', onAbort);
      if (completed && cancellation && !await cancellation) throw new Error('cancel requested; process termination not confirmed');
      if (child.exitCode === null && !cancelled && !await killTree(child, 1000)) {
        throw new Error('Claude process termination not confirmed');
      }
    }
  }
}
