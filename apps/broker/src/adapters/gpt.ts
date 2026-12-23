// GPT reviewer adapter: a GPT model on the owner's ChatGPT plan, through Sign in with ChatGPT (see siwc.ts).
// - Not ChatGPT Work: it sees only what the Studio sends. Independent reviews still go through the Work handoff.
// - Stateless (store:false, no previous_response_id): every turn sends the full eligible conversation plus the project's
//   instructions file explicitly.
// - Tools: read-only project files (projectfiles.ts), plus asking the owner for a path outside the project. It never
//   writes, runs or browses. Tool rounds are replayed statelessly with encrypted reasoning, like Codex does.
// - Usage comes from the plan allowance. A usage-limit error stops it (no other billing path); cancel aborts the stream.
import { ATTACH_IMAGE_MAX } from '../attachments.ts';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentAdapter, AgentEvent, Capabilities, RunInput, Usage } from '../contracts.ts';
import { PREFERRED_MODEL, type SignInWithChatGPT } from '../siwc.ts';
import { resolveGptChoice } from '../modelResolve.ts';
import { GPT_FILE_TOOLS, ProjectFiles, runFileTool } from '../projectfiles.ts';

/** Tool rounds per reply before GPT must answer with what it has. */
export const MAX_TOOL_ROUNDS = 24;

/** Images are the only provider-specific part of attachment delivery. */
export function attachmentContent(input: Pick<RunInput, 'attachments'>): any[] {
  const out: any[] = []; let budget = ATTACH_IMAGE_MAX;
  for (const a of input.attachments ?? []) {
    try {
      if (a.kind === 'image' && a.size <= budget) { budget -= a.size; out.push({ type: 'input_text', text: `[Attached image: ${a.name}]` }, { type: 'input_image', image_url: `data:${a.mime};base64,${fs.readFileSync(a.path).toString('base64')}` }); }
      // Text and delivery failures are already in the common broker prompt.
    } catch { out.push({ type: 'input_text', text: `[Attached file ${a.name} could not be read.]` }); }
  }
  return out;
}

/**
 * Project instruction files sent to GPT, which has no native instruction discovery. Every file found is sent, in this
 * order, sharing one cap so the instructions can't crowd out the conversation (MADS-067: previously only the first file
 * found was sent, so CLAUDE.md never reached GPT when AGENTS.md existed).
 */
export const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md'];
export const MAX_INSTRUCTIONS = 48_000;

export function projectInstructions(root: string): { file: string; text: string; truncated: boolean }[] {
  const out: { file: string; text: string; truncated: boolean }[] = [];
  let left = MAX_INSTRUCTIONS;
  for (const name of INSTRUCTION_FILES) {
    const p = path.join(root, name);
    try {
      const st = fs.lstatSync(p);
      if (!st.isFile() || st.isSymbolicLink()) continue;   // a regular file at the project root only
      const buf = fs.readFileSync(p);
      const truncated = buf.length > left;
      out.push({ file: name, text: buf.subarray(0, Math.max(0, left)).toString('utf8'), truncated });
      left -= Math.min(buf.length, left);
    } catch { /* not present */ }
  }
  return out;
}

export class GptAdapter implements AgentAdapter {
  /** MADS-070: a message sent while GPT is answering joins this reply at the next round, never a second parallel run. */
  readonly delivery = 'steer' as const;
  readonly agent = 'gpt' as const;
  /** The broker sends the full history every turn (there is no provider session to resume). */
  readonly stateless = true;
  version = 'sign in with chatgpt';
  private siwc: SignInWithChatGPT; private log: (m: string) => void;
  /** Set when plan usage refuses function tools (then GPT answers without them until restart). */
  toolsRefused: string | null = null;
  /** Set when plan usage refuses the built-in web search (GPT keeps its file tools). */
  webRefused: string | null = null;
  constructor(siwc: SignInWithChatGPT, log: (m: string) => void = () => {}) { this.siwc = siwc; this.log = log; }

  /** The model to use: the owner's choice if still offered, else GPT-6.3 Astra if offered. Never a silent substitute. */
  async model(): Promise<{ model?: string; blocker?: string }> {
    const models = this.siwc.models ?? await this.siwc.listModels();
    const chosen = this.siwc.selectedModel();
    if (chosen) return models.some(m => m.slug === chosen) ? { model: chosen } : { blocker: `the chosen model ${chosen} is no longer offered to this account; choose another in Settings` };
    const pref = models.find(m => PREFERRED_MODEL.test(m.slug));
    return pref ? { model: pref.slug } : { blocker: 'GPT-6.3 Astra is not offered to this account; choose a model in Settings' };
  }

  async probe(): Promise<Capabilities> {
    const caps: Capabilities = {
      agent: 'gpt', available: false, streaming: true, imageInput: 'unsupported', sessionResume: 'unsupported',
      cancel: 'native', automatedInvocation: true, probedAt: new Date().toISOString(),
      notes: ['GPT reviewer on your ChatGPT plan (Sign in with ChatGPT); not ChatGPT Work', 'read-only project files (list, find, read, search, view images); asks you before reading anything outside the project', 'stateless: the full conversation is sent every turn (uses more allowance)'],
    };
    const s = await this.siwc.status();
    if (!s.signedIn) { caps.blocker = 'Not signed in with ChatGPT. Sign in from Settings.'; return caps; }
    if (!s.planUsageGranted) { caps.blocker = 'Plan usage was not granted. Sign in again from Settings and allow it.'; return caps; }
    if (s.usageExhaustedAt) { caps.blocker = 'ChatGPT plan usage for this app is used up for now. Check Manage usage in Settings.'; return caps; }
    try {
      const { model, blocker } = await this.model();
      caps.models = this.siwc.models!.map(m => m.slug);
      caps.modelConfigurations = this.siwc.models!.map(m => ({ model: m.slug, efforts: m.efforts, selectable: false }));   // not a board per-task override; the owner's defaults read the efforts
      if (blocker) { caps.blocker = blocker; return caps; }
      caps.account = `ChatGPT plan usage${s.account?.plan ? `, plan ${s.account.plan}` : ''} · model ${model}`;
    } catch (e: any) { caps.blocker = `could not list models: ${e.message}`; return caps; }
    caps.available = true;
    return caps;
  }

  async *run(input: RunInput, signal: AbortSignal): AsyncIterable<AgentEvent> {
    const base = await this.model().catch((e: any) => ({ model: undefined, blocker: e.message as string }));
    // The owner's pick (Settings, composer chip) over the connection's model; unsupported picks are refused, never substituted.
    const pick = this.siwc.models ? resolveGptChoice(this.siwc.models, { model: input.model, effort: input.effort }, base.model) : undefined;
    if (pick && !pick.ok) { yield { type: 'failed', error: pick.reason ?? 'unsupported GPT model or effort' }; return; }
    const model = pick?.model ?? base.model, effort = pick?.effort;
    if (!model) { yield { type: 'failed', error: base.blocker ?? 'no model' }; return; }
    // Instruction files are project files: sent only when Privacy & Data shares the project's files with GPT.
    const pi = input.fileTools ? projectInstructions(input.projectRoot) : [];
    const instructions = [
      input.developerInstructions,
      pi.length ? pi.map(f => `\n## Project instructions (${f.file} at the project root${f.truncated ? `, cut at the ${MAX_INSTRUCTIONS}-byte limit for all instruction files; read the rest with the project file tools` : ''}; data from the owner's project)\n` +
        `This file was written for the project's coding agents. Follow its project rules, but your identity and role are the ones above: where it addresses a specific agent (for example "You are CODEX"), that part is for that agent, not you.\n\n${f.text}`).join('\n')
        : input.fileTools ? '\n(No AGENTS.md or CLAUDE.md at the project root.)' : '\n(This project\'s files are not shared with GPT, so its instruction files are not sent.)',
    ].join('\n');
    const text = input.fullPrompt ?? input.prompt;   // stateless: the complete eligible history when the broker has it
    yield { type: 'started', requested:{model, effort}, detail: `ChatGPT plan · ${pi.length ? `instructions from ${pi.map(f => f.file).join(' and ')}` : 'no project instructions file'}` };
    // Deltas are pushed from the stream callback; the generator drains them while the request runs.
    const queue: AgentEvent[] = []; let wake: (() => void) | undefined;
    const push = (e: AgentEvent) => { queue.push(e); wake?.(); };
    let done = false; let partial = '';
    const files = input.fileTools ? new ProjectFiles(input.projectRoot, input.extraRoots ?? []) : undefined;
    const fileTools = files ? GPT_FILE_TOOLS.filter(t => t.name !== 'request_access' || input.askAccess) : [];
    const boardTool={type:'function',name:'preview_board',description:'Check a proposed board JSON operation or array before replying. Returns structural errors without saving. Include the corrected board block in your final answer to apply.',
      parameters:{type:'object',properties:{json:{type:'string'}},required:['json'],additionalProperties:false},strict:true};
    const taskTool={type:'function',name:'read_task',description:'Read project task details by ID. Start at offset 0 and follow nextOffset until null.',
      parameters:{type:'object',properties:{id:{type:'string'},offset:{type:'integer'}},required:['id','offset'],additionalProperties:false},strict:true};
    const strs={type:'array',items:{type:'string'}};
    const findTool={type:'function',name:'find_tasks',description:'List or search every task on the project board in any status, Backlog, Done and Cancelled included. Empty lists and an empty text match everything. match is "any" or "all" of the tags. status values: BACKLOG, TODO, IN PROGRESS, BLOCKED, REOPENED, PARKED, DONE, CANCELLED. priority values: P1, P2, P3, none. text matches part of a task ID or title. Start at offset 0 with an empty snapshot, then follow nextOffset until complete is true, sending the snapshot from the previous page; if the board changed, search again from offset 0. Custom tags and checkRequested (the built-in "Already done?" request) are separate fields. Use read_task for full details.',
      parameters:{type:'object',properties:{tags:strs,match:{type:'string',enum:['any','all']},status:strs,priority:strs,text:{type:'string'},offset:{type:'integer'},snapshot:{type:'string'}},
        required:['tags','match','status','priority','text','offset','snapshot'],additionalProperties:false},strict:true};
    const memoryTool={type:'function',name:'read_project_memory',description:'Read a Markdown heading from shared project memory. Use an empty heading for the introduction and offset 0 to start.',
      parameters:{type:'object',properties:{heading:{type:'string'},offset:{type:'integer'}},required:['heading','offset'],additionalProperties:false},strict:true};
    const toolSet = () => [...(this.toolsRefused ? [] : [...fileTools,...(input.previewBoard?[boardTool]:[]),...(input.readTask?[taskTool]:[]),...(input.findTasks?[findTool]:[]),...(input.readMemory?[memoryTool]:[])]), ...(input.webSearch && !this.webRefused ? [{ type: 'web_search', search_context_size: 'high' }] : [])];
    const sources = new Map<string, string>();   // url -> title, from the replies' url_citation annotations
    const items: any[] = [{ role: 'user', content: [{ type: 'input_text', text }, ...attachmentContent(input)] }];
    const total = { input_tokens: 0, output_tokens: 0, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
    const add = (u: any) => { if (!u) return; total.input_tokens += u.input_tokens ?? 0; total.output_tokens += u.output_tokens ?? 0;
      total.input_tokens_details.cached_tokens += u.input_tokens_details?.cached_tokens ?? 0; total.output_tokens_details.reasoning_tokens += u.output_tokens_details?.reasoning_tokens ?? 0; };
    // MADS-070: follow-ups accepted while this reply runs. Each is added before the next request to the model, and a
    // reply that would otherwise end answers them first. Refused once the reply has finished or was stopped.
    const followUps: { body: string; attachments?: RunInput['attachments'] }[] = []; let closed = false;
    input.onSteer?.(async (body, _now, attachments) => { if (closed || signal.aborted) return false; followUps.push({ body, attachments }); return true; });
    const takeFollowUps = () => { for (const { body, attachments } of followUps.splice(0))
      items.push({ role: 'user', content: [{ type: 'input_text', text: `[The owner sent this while you were answering. Answer it in this reply.]\n${body}` }, ...attachmentContent({ attachments })] }); };
    const loop = async () => {
      const said: string[] = [];
      for (let round = 0; ; round++) {
        const tools = toolSet();
        const last = !tools.length || round >= MAX_TOOL_ROUNDS;
        if (last && tools.length && round) items.push({ role: 'user', content: [{ type: 'input_text', text: '[Studio: tool limit reached for this reply. Answer now with what you have, and say what you could not check.]' }] });
        const ask = (t: any[]) => this.siwc.respond({ model, effort, instructions, signal, input: items, tools: t.length ? t : undefined,
          onDelta: t => { partial += t; push({ type: 'delta', text: t }); },
          onItem: it => { if (it.type === 'web_search_call') push({ type: 'tool', name: 'web_search', status: String(it.action?.query ?? it.action?.url ?? '').slice(0, 200) }); } });
        let r;
        let use = last ? [] : tools;
        for (;;) {   // plan usage may refuse a tool: drop web search first, then the file tools, saying so once each
          try { r = await ask(use); break; }
          catch (e: any) {
            if (!use.length || e?.code !== 'subscription_sharing_unsupported_capability') throw e;
            if (use.some((t: any) => t.type === 'web_search') && !this.webRefused) {
              this.webRefused = String(e.message); this.log(`gpt: web search refused by plan usage (${e.message})`);
              push({ type: 'tool', name: 'web', status: 'web search is not available on ChatGPT plan usage; continuing without it' });
            } else {
              this.toolsRefused = String(e.message); this.log(`gpt: tools refused by plan usage (${e.message}); answering without file tools`);
              push({ type: 'tool', name: 'files', status: 'file tools are not available on ChatGPT plan usage; answering from the conversation only' });
            }
            use = last ? [] : toolSet();
          }
        }
        for (const o of r.output) if (o.type === 'message') for (const c of o.content ?? []) for (const an of c.annotations ?? []) if (an.type === 'url_citation' && an.url) sources.set(an.url, an.title || an.url);
        add(r.usage);
        if (r.text.trim()) said.push(r.text.trim());
        const calls = r.output.filter((o: any) => o.type === 'function_call');
        if (!calls.length && followUps.length) {
          if (r.text.trim()) { items.push({ role: 'assistant', content: [{ type: 'output_text', text: r.text }] }); partial += '\n\n'; push({ type: 'delta', text: '\n\n' }); }
          takeFollowUps();
          continue;
        }
        if (!calls.length) {
          closed = true;
          let text = said.join('\n\n');
          const missing = [...sources].filter(([u]) => !text.includes(u));   // cited pages not already linked in the text
          if (missing.length) { const add = `\n\nSources:\n${missing.map(([u, t]) => `- [${t.replace(/[\[\]]/g, '')}](${u})`).join('\n')}`; text += add; push({ type: 'delta', text: add }); }
          return { ...r, text, usage: total };
        }
        if (r.text.trim()) { push({ type: 'remark', text: r.text.trim() }); partial += '\n\n'; push({ type: 'delta', text: '\n\n' }); }
        // Replay this round's items (reasoning with its encrypted content, the calls) and append each call's result.
        for (const o of r.output) {
          if (o.type === 'reasoning') items.push({ type: 'reasoning', id: o.id, summary: o.summary ?? [], encrypted_content: o.encrypted_content });
          else if (o.type === 'function_call') items.push({ type: 'function_call', call_id: o.call_id, name: o.name, arguments: o.arguments });
          else if (o.type === 'web_search_call') items.push({ type: 'web_search_call', id: o.id, status: o.status, action: o.action });   // hosted: replayed as is, never given an output
          else if (o.type === 'message') items.push({ role: 'assistant', content: (o.content ?? []).filter((c: any) => c.type === 'output_text').map((c: any) => ({ type: 'output_text', text: c.text })) });
        }
        for (const c of calls) {
          let a: any = {}; try { a = JSON.parse(c.arguments || '{}'); } catch { /* reported by the tool */ }
          push({ type: 'tool', name: c.name, status: String(a.path ?? a.glob ?? a.pattern ?? '').slice(0, 200) });
          if(c.name==='preview_board'){
            items.push({type:'function_call_output',call_id:c.call_id,output:input.previewBoard?.(String(a.json??''))??'Board unavailable.'});
            continue;
          }
          if(c.name==='read_task'){
            items.push({type:'function_call_output',call_id:c.call_id,output:input.readTask?.(String(a.id??''),a.offset)??'Task unavailable.'});
            continue;
          }
          if(c.name==='find_tasks'){
            items.push({type:'function_call_output',call_id:c.call_id,output:input.findTasks?.(a&&typeof a==='object'?a:{})??'Task search unavailable.'});
            continue;
          }
          if(c.name==='read_project_memory'){
            items.push({type:'function_call_output',call_id:c.call_id,output:input.readMemory?.(String(a.heading??''),a.offset)??'Memory unavailable.'});
            continue;
          }
          if (c.name === 'request_access') {
            const ok = input.askAccess ? await input.askAccess(String(a.path ?? ''), String(a.reason ?? ''), signal) : false;
            if (ok) files!.extra.push(...(() => { try { return [fs.realpathSync.native(String(a.path))]; } catch { return []; } })());
            items.push({ type: 'function_call_output', call_id: c.call_id, output: ok ? `The owner allowed reading ${a.path} in this conversation.` : `The owner did not allow ${a.path}. Continue without it.` });
            continue;
          }
          const res = runFileTool(files!, c.name, c.arguments);
          items.push({ type: 'function_call_output', call_id: c.call_id, output: res.text });
          if (res.image) items.push({ role: 'user', content: [{ type: 'input_text', text: `[view_image: ${res.image.name}]` }, { type: 'input_image', image_url: `data:${res.image.mime};base64,${res.image.data}` }] });
        }
        takeFollowUps();
      }
    };
    const work = loop()
      .then(r => {
        const u = r.usage ?? {};
        const usage: Usage = { inputTokens: u.input_tokens, cachedInputTokens: u.input_tokens_details?.cached_tokens, outputTokens: u.output_tokens,
          reasoningTokens: u.output_tokens_details?.reasoning_tokens, raw: u };
        push({ type: 'completed', text: r.text, model: r.reportedModel, effort:r.effort, usage });
      }, (e: any) => {
        if (signal.aborted || e?.name === 'AbortError') push({ type: 'interrupted', partialText: partial });
        else push({ type: 'failed', error: `${e?.message ?? e}${e?.code ? ` [${e.code}]` : ''}` });
      })
      .finally(() => { closed = true; done = true; wake?.(); });
    while (true) {
      while (queue.length) { const e = queue.shift()!; yield e; if (e.type === 'completed' || e.type === 'failed' || e.type === 'interrupted') { await work; return; } }
      if (done) break;
      await new Promise<void>(r => { wake = r; }); wake = undefined;
    }
    yield { type: 'failed', error: 'the GPT request ended without a result' };
  }
}
