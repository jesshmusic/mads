// GPT reviewer adapter and its place in the broker. Fake OpenAI and fixture adapters only; nothing here reaches OpenAI.
import { reconcileNoOp, acceptTeam, resumeInterrupted } from '../src/teamResume.ts';
import { queueOwner, changeQueue } from '../src/deliveryQueue.ts';
import { drainWaiting } from '../src/deliveryQueue.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SignInWithChatGPT, SIWC, type Vault } from '../src/siwc.ts';
import { GptAdapter, MAX_INSTRUCTIONS } from '../src/adapters/gpt.ts';
import { Store } from '../src/store.ts';
import { Broker, hasPro } from './helpers/appBroker.ts';
import { codexPolicyFor } from '../src/config.ts';
import type { AgentAdapter, AgentEvent, AgentId, Capabilities, RunInput } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

const enc = new TextEncoder();
const frame = (e: object) => enc.encode(`data: ${JSON.stringify(e)}\n\n`);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const MODELS = [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' }, { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra', visibility: 'list' }];

/** A signed-in SIWC client against a fake OpenAI. `reply` decides each /responses call. */
function signedIn(opts: { reply?: (body: any, signal?: AbortSignal) => Response; models?: object[]; scope?: string } = {}) {
  const dir = tempDir('mas-gpt-');
  fs.writeFileSync(path.join(dir, 'registration.json'), JSON.stringify({ hostId: 'urn:uuid:00000000-0000-4000-8000-000000000000', clientId: 'oaiapp_test' }));
  const v: any = { kind: 'memory', data: JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: Date.now() + 3600_000,
    scope: opts.scope ?? `openid offline_access ${SIWC.planScope}`, account: {} }) };
  v.load = async () => v.data; v.save = async (t: string) => { v.data = t; }; v.clear = async () => { v.data = undefined; };
  const bodies: any[] = [];
  const fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url === `${SIWC.api}/models`) return json({ models: opts.models ?? MODELS });
    if (url === `${SIWC.api}/responses`) { const b = JSON.parse(init.body); bodies.push(b); return opts.reply!(b, init.signal); }
    return json({}, 404);
  }) as typeof globalThis.fetch;
  const siwc = new SignInWithChatGPT(dir, { fetch, vault: v as Vault });
  return { siwc, bodies, dir };
}
const ok = (text: string) => () => new Response(new ReadableStream({ start(c) {
  for (const ch of text.match(/.{1,4}/g)!) c.enqueue(frame({ type: 'response.output_text.delta', delta: ch }));
  c.enqueue(frame({ type: 'response.completed', response: { model: 'gpt-6.3-astra', usage: { input_tokens: 120, input_tokens_details: { cached_tokens: 0 }, output_tokens: 7, output_tokens_details: { reasoning_tokens: 3 } } } }));
  c.close();
} }));
const collect = async (it: AsyncIterable<AgentEvent>) => { const out: AgentEvent[] = []; for await (const e of it) out.push(e); return out; };
const input = (root: string, over: Partial<RunInput> = {}): RunInput => ({ runId: 'run_1', conversationId: 'c', projectRoot: root, agentCwd: root,
  prompt: 'only the new message', fullPrompt: 'FULL HISTORY: owner asked; claude answered', developerInstructions: 'ROLE TEXT', fileTools: true, ...over });

test('GPT: sends the full history and the project instructions explicitly, streams, and reports usage', async () => {
  const { siwc, bodies } = signedIn({ reply: ok('Looks right to me.') });
  const root = tempDir('mas-gpt-proj-');
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Project rules\nUse American spelling.');
  const ev = await collect(new GptAdapter(siwc).run(input(root), new AbortController().signal));
  const started = ev.find(e => e.type === 'started') as any; const done = ev.at(-1) as any;
  assert.equal(started.requested.model, 'gpt-6.3-astra', 'GPT-6.3 Astra preferred when offered');
  assert.equal(started.model, undefined, 'a selected model is not a provider report');
  assert.equal(done.model, 'gpt-6.3-astra', 'the completed response reports the model');
  assert.equal(ev.filter(e => e.type === 'delta').map((e: any) => e.text).join(''), 'Looks right to me.');
  assert.equal(done.type, 'completed'); assert.equal(done.text, 'Looks right to me.');
  assert.deepEqual([done.usage.inputTokens, done.usage.outputTokens, done.usage.reasoningTokens], [120, 7, 3]);
  const b = bodies[0];
  assert.equal(b.model, 'gpt-6.3-astra'); assert.equal(b.store, false); assert.equal(b.stream, true);
  assert.match(b.instructions, /^ROLE TEXT/); assert.match(b.instructions, /AGENTS\.md at the project root/); assert.match(b.instructions, /American spelling/);
  assert.match(b.instructions, /your identity and role are the ones above/, 'another agent\'s role file does not redefine GPT');
  assert.equal(b.input[0].content[0].text, 'FULL HISTORY: owner asked; claude answered', 'stateless: the full history, not just the new message');
});

test('GPT: CLAUDE.md is used when there is no AGENTS.md; a symlink or oversize file is not sent whole', async () => {
  const { siwc, bodies } = signedIn({ reply: ok('ok') });
  const root = tempDir('mas-gpt-proj-');
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), 'x'.repeat(MAX_INSTRUCTIONS + 500));
  await collect(new GptAdapter(siwc).run(input(root), new AbortController().signal));
  assert.match(bodies[0].instructions, /CLAUDE\.md at the project root, cut at the 48000-byte limit/);
  assert.ok(bodies[0].instructions.length < MAX_INSTRUCTIONS + 2000);
  const empty = tempDir('mas-gpt-proj-');
  await collect(new GptAdapter(siwc).run(input(empty), new AbortController().signal));
  assert.match(bodies[1].instructions, /No AGENTS\.md or CLAUDE\.md/);
});

test('GPT: cancel aborts the stream and keeps the partial text', async () => {
  const { siwc } = signedIn({ reply: (_b, signal) => new Response(new ReadableStream({ start(c) {
    c.enqueue(frame({ type: 'response.output_text.delta', delta: 'Half an ans' }));
    signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
  } })) });
  const root = tempDir('mas-gpt-proj-');
  const ac = new AbortController(); const ev: AgentEvent[] = [];
  for await (const e of new GptAdapter(siwc).run(input(root), ac.signal)) { ev.push(e); if (e.type === 'delta') ac.abort(); }
  assert.deepEqual(ev.at(-1), { type: 'interrupted', partialText: 'Half an ans' });
});

// ---------- broker: GPT as a stateless participant ----------
class Fixture implements AgentAdapter {
  readonly agent: AgentId; sent: RunInput[] = []; stateless?: boolean; productionWorkspace?: 'project';
  constructor(agent: AgentId, stateless = false) { this.agent = agent; if (agent === 'claude' || agent === 'codex') this.productionWorkspace = 'project'; if (stateless) this.stateless = true; }
  models?: string[];
  reply?: (n: number) => string;
  /** A simulated failure (a usage limit, say): the run reports these tool events, then fails with this error. */
  fail?: (n: number) => { error: string; tools?: { name: string; status: string }[] } | undefined;
  gate?: Promise<void>;   // when set, the next run waits for it (an agent that is still answering)
  remarks: string[] = [];   // mid-turn messages the next run writes before it finishes
  async probe(): Promise<Capabilities> { return { agent: this.agent, models: this.models, available: true, streaming: true, imageInput: 'unsupported', sessionResume: 'unsupported', cancel: 'native', automatedInvocation: true, notes: [], probedAt: new Date().toISOString() }; }
  async *run(i: RunInput, signal?: AbortSignal): AsyncIterable<AgentEvent> {
    this.sent.push(i);
    for (const text of this.remarks.splice(0)) yield { type: 'remark', text };
    if (this.gate) { const g = this.gate; this.gate = undefined; await Promise.race([g, new Promise(r => signal?.addEventListener('abort', r))]); if (signal?.aborted) { yield { type: 'interrupted' }; return; } }
    yield { type: 'started', model: 'fixture-model', providerSession: this.stateless ? undefined : `${this.agent}-thread` };
    const f = this.fail?.(this.sent.length); if (f) { for (const x of f.tools ?? []) yield { type: 'tool', name: x.name, status: x.status }; yield { type: 'failed', error: f.error }; return; }
    yield { type: 'completed', text: this.reply ? this.reply(this.sent.length) : `${this.agent} fixture reply ${this.sent.length}`, providerSession: this.stateless ? undefined : `${this.agent}-thread` };
  }
}
function broker() {
  const root = tempDir('mas-gpt-core-');
  const store = closeLater(new Store(path.join(root, 'studio.db')));
  const claude = new Fixture('claude'), codex = new Fixture('codex'), gpt = new Fixture('gpt', true);
  const project = { id: 'p', name: 'P', root, exchangePrefix: 'PT' };
  codex.models = Object.values(codexPolicyFor(project as any).purposes).map((x: any) => x.model);   // Codex's dispatch check needs its models
  const b = new Broker(store, { projects: [project] } as any, { claude, codex, gpt }, { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') }, () => {}, () => {});
  return { b, claude, codex, gpt, conv: b.createConversation('p', 'T') };
}
const settle = async (b: Broker, conv: string) => {
  for (let i = 0; i < 200; i++) {
    if (!b.store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE conversation_id = ? AND status IN ('queued','running')`, conv)!.n) return;
    await new Promise(r => setTimeout(r, 5));
  }
  throw new Error('runs did not settle');
};
let k = 0;
const say = (b: Broker, conv: string, body: string, recipients: AgentId[], mode: 'direct' | 'independent' | 'discussion') => b.postOwnerMessage(conv, { body, recipients, mode, idempotencyKey: `g${++k}` });

// MADS-066: editing policy lives in the project instructions. MADS keeps no editing switch,
// Plan, Ask or per-project write setting; only genuine limits (no folder, Privacy & Data, app access) deny edits.
test('MADS-066: Claude and Codex edit by default on every route; GPT never edits',async()=>{
  const {b,conv,claude,codex}=broker();
  assert.deepEqual(['claude','codex','gpt'].map(id=>b.canEdit('p',id as AgentId)),[true,true,false]);
  assert.equal(b.chatMode('p','claude'),'auto');assert.equal(b.chatMode('p','codex'),'auto');
  for(const client of hasPro?['web-ui','schedule'] as const:['web-ui'] as const){
    b.postOwnerMessage(conv,{client,body:'Fix the parser',recipients:['claude'],mode:'direct',claude:{mode:'auto'},idempotencyKey:'m066-'+client});
    await settle(b,conv);assert.equal(claude.sent.at(-1)?.write,true,client);
  }
  b.postOwnerMessage(conv,{client:'web-ui',body:'Fix the parser',recipients:['codex'],mode:'direct',codexMode:'edits',idempotencyKey:'m066-codex'});
  await settle(b,conv);assert.equal(codex.sent.at(-1)?.write,true);
  for(const key of ['chatEditing:'+conv,'chatMode:p:claude','claudeWrites:p','codexChatWrites:p'])
    assert.equal(b.store.getSetting(key),undefined,'no editing switch is stored: '+key);
});
test('MADS-066: Privacy & Data file access is the genuine limit; restoring it restores editing with no extra grant',async()=>{
  const {b,conv,claude}=broker();
  const {setAccess}=await import('../src/privacy.ts');
  setAccess(b,'p',{agent:'claude',files:false});
  assert.equal(b.canEdit('p','claude'),false);assert.equal(b.chatMode('p','claude'),'read-only');
  assert.throws(()=>say(b,conv,'Fix it',['claude'],'direct'),/file access/);
  setAccess(b,'p',{agent:'claude',files:true});
  assert.equal(b.canEdit('p','claude'),true);
  say(b,conv,'Fix it',['claude'],'direct');await settle(b,conv);
  assert.equal(claude.sent.at(-1)?.write,true);
});
test('Team settings are suggestions from regular owner chat only and never write on agent output',async()=>{
  const {b,gpt,conv}=broker();
  const initial=b.routingOptions('p');
  const simulateProposal=()=> 'Try one engineer at a time.\n```team-settings\n{"parallel":1}\n```';
  const request=async(body:string,client:'web-ui'|'connector'='web-ui')=>{
    b.postOwnerMessage(conv,{body,client,recipients:['gpt'],mode:'direct',idempotencyKey:'proposal'+(++k)});
    await settle(b,conv);
    const reply=b.store.get<{provenance:string}>("SELECT provenance FROM messages WHERE conversation_id=? AND sender='gpt' ORDER BY seq DESC LIMIT 1",conv)!;
    return JSON.parse(reply.provenance).teamChange;
  };
  assert.equal(await request('Tell me about this project'),undefined);
  gpt.reply=simulateProposal;
  assert.equal(await request('Set two parallel agents','connector'),undefined);
  assert.deepEqual((await request('> Set two parallel agents')).patch,{parallel:1});
  const change=await request('Please increase parallel agents for this project');
  assert.deepEqual(change,{scope:'project',expected:{parallel:5},patch:{parallel:1}});
  assert.match(gpt.sent.at(-1)!.developerInstructions!,/owner must click Apply/);
  assert.deepEqual(b.routingOptions('p'),initial);
  assert.equal((await request('Increase parallel agents globally')).scope,'project');
  b.setRoutingOptions(change.patch,'p',false,change.expected);
  assert.equal(b.routingOptions('p').parallel,1);
  assert.equal(b.routingOptions().parallel,5);
  assert.throws(()=>b.setRoutingOptions(change.patch,'p',false,change.expected),/changed/);
});

// ---------- Claude is the sole code writer (owner decision, 2026-12-12) ----------
import { ClaudeAdapter } from '../src/adapters/claude.ts';
test('Claude writes: edit tools and a fixed command list when on; read-only when off; commit/push only when writing; never force push or blanket skipping', () => {
  const on = ClaudeAdapter.args(undefined, 'role', undefined, true), off = ClaudeAdapter.args(undefined, 'role', undefined, false);
  assert.ok(on.includes('Edit') && on.includes('Write') && on.includes('Bash(npm test:*)'));
  assert.equal(on[on.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.ok(!on.some(a => /dangerously|bypassPermissions/.test(a)));
  // Owner decisions 2026-12-16: Claude may git add/commit/push (after asking) when writing; force or deleting pushes and
  // stay denied in every mode. Submitting is allowed.
  assert.ok(on.includes('Bash(git add:*)') && on.includes('Bash(git commit:*)') && on.includes('Bash(git push:*)'), 'commit and push allowed when writing');
  assert.ok(![on, off].some(x => x.includes('Bash(*git commit*)') || x.includes('Bash(*git push*)')), 'plain commit/push no longer always denied');
  for (const x of [on, off]) for (const d of ['Bash(*git push* --force*)', 'Bash(*git push* -f*)', 'Bash(*git push* --delete*)', 'Bash(*git push* +*)', 'Edit(**/.claude/settings*.json)'])
    assert.ok(x.includes(d), `always denied: ${d}`);
  assert.ok(!off.some(a => /^Bash\(git (add|commit|push)/.test(a)), 'no commit or push on read-only turns');
  assert.equal(off[off.indexOf('--tools') + 1], 'Read,Grep,Glob,Skill'); assert.ok(!off.includes('Edit') && !off.some(x => x.startsWith('Bash') && !ClaudeAdapter.ALWAYS_DENIED.includes(x)));
  for (const x of [on, off]) {
    assert.equal(x[x.indexOf('--setting-sources') + 1], 'user,project', 'settings.local.json (the owner\'s interactive allow list) is never loaded');
    assert.ok(x.includes('Edit(**/.claude/settings*.json)'));
  }
  const extra = ClaudeAdapter.args(undefined, 'role', undefined, true, ['node tools/tasks-board/board.mjs']);
  assert.ok(extra.includes('Bash(node tools/tasks-board/board.mjs:*)'));
  assert.ok(!ClaudeAdapter.args(undefined, 'r', undefined, false, ['node x']).some(a => a.includes('node x')), 'extra commands only in write mode');
});
test('Project claudeCommands: plain prefixes only; never commit, push, deletion or shell operators', async () => {
  const { safeCommandPrefix } = await import('../src/config.ts');
  assert.ok(safeCommandPrefix('node tools/tasks-board/board.mjs'));
  for (const bad of ['git commit', 'git push origin', 'rm -rf x', 'node a.js; git push', 'node *', 'curl http', 'npm run x && y'])
    assert.equal(safeCommandPrefix(bad), false, bad);
});
async function codexWithFixtureTransport(models: string[]) {
  const {CodexAdapter}=await import('../src/adapters/codex.ts');
  const a:any=new CodexAdapter(()=>models);
  a.ensure=async()=>{};
  a.probedGeneration=a.generation;
  a.checkInventory=async()=>{};
  a.probe=()=>new Fixture('codex').probe().then(caps=>({...caps,models}));
  const requests:any[]=[];
  a.request=async(method:string,params:any)=>{
    if(method.startsWith('thread/')){
      requests.push({method,params});
      return {thread:{id:'thread'},model:params.model,cwd:params.cwd,approvalPolicy:'never',
        sandbox:{type:params.sandbox==='workspace-write'?'workspaceWrite':'readOnly',networkAccess:false}};
    }
    assert.equal(method,'turn/start');
    for(const f of a.listeners) f({method:'turn/completed',params:{threadId:'thread',turn:{id:'1',status:'completed'}}});
    return {turn:{id:'1'}};
  };
  return {adapter:a,requests};
}

test('Codex adapter applies the broker sandbox and denies escalation on start and resume', async()=>{
  const {adapter:a,requests}=await codexWithFixtureTransport(['test-model']);
  for(const write of [true,false]) for(const providerSession of [undefined,'thread']){
    const result=await collect(a.run(input('project',{write,providerSession,model:'test-model',effort:'medium'}),new AbortController().signal));
    assert.equal(result.at(-1)?.type,'completed');
    const {method,params}=requests.at(-1);
    assert.equal(method,providerSession?'thread/resume':'thread/start');
    assert.equal(params.sandbox,write?'workspace-write':'read-only');
    assert.equal(params.cwd,'project');
    assert.equal(params.approvalPolicy,'never');
    assert.equal(params.config.sandbox_workspace_write.network_access,false);
  }
});

test('A submit block in a reply is ordinary text: nothing is submitted and no card appears; only access requests wait',async()=>{
  const {b,codex,conv}=broker();
  codex.reply=n=>n===1?'```submit\n{"message":"Review my change"}\n```':'ok';
  b.postOwnerMessage(conv,{body:'Prepare my change',mode:'direct',recipients:['codex'],codexMode:'edits',idempotencyKey:'submit-card'});
  await settle(b,conv);
  assert.equal(b.store.all("SELECT id FROM messages WHERE provenance LIKE '%submitRequest%'").length,0,'MADS acts on no submit block');
  assert.equal(b.store.all("SELECT id FROM messages WHERE provenance LIKE '%mads-result%'").length,0);
  const other=b.createConversation('p','Other');
  const access=b.askAccess(other,'fixture',b.project('p').root,'Review',new AbortController().signal);
  const requests=b.pendingApprovals();
  assert.equal(requests.length,1);
  const [read]=requests;
  assert.equal(read.conversationId,other);
  b.answerAccess(read.accessId,false);
  assert.equal(await access,false);
  assert.deepEqual(b.pendingApprovals(),[]);
});

test('Ordinary edits use the project root and keep the conversation history',async()=>{
  const {b,conv,codex}=broker();
  delete b.adapters.claude;
  const project=b.project('p');
  project.codexCwd='docs';
  fs.mkdirSync(path.join(project.root,'docs'));
  fs.mkdirSync(path.join(project.root,'held'));
  fs.writeFileSync(path.join(project.root,'held','one.txt'),'before');
  const send=async(codexMode:'edits'|'plan',body:string)=>{
    const res=b.postOwnerMessage(conv,{body,recipients:['codex'],mode:'direct',codexMode,idempotencyKey:'incident'+(++k)});
    await settle(b,conv);return b.store.run_(res.runs[0])!;
  };
  await send('edits','Remember earlier context');
  assert.equal((await send('edits','Do authorized edits')).status,'completed');
  assert.equal(codex.sent[1].agentCwd,project.root);
  assert.equal(codex.sent[1].write,true);
  assert.equal(codex.sent[1].providerSession,'codex-thread');   // MADS-066: same access, so the conversation keeps its session
  await send('edits','Continue');
  assert.equal(codex.sent[2].providerSession,'codex-thread');
  assert.equal(codex.sent.length,3);
});

test('A hand-off ends with the request exactly as written, even when newer owner messages arrived while it waited (MADS-078 replay)',async()=>{
  const { b, codex, conv, gpt, claude } = broker();
  let release!:()=>void; claude.gate=new Promise<void>(r=>{release=r;});
  say(b,conv,'First, a question for Claude',['claude'],'direct');
  for(let i=0;i<100 && !claude.sent.length;i++) await new Promise(r=>setTimeout(r,5));
  const request='@Claude and @GPT, please review the implementation, especially owner authorization. No edits.';
  codex.reply=n=>n===1?request:'Done';
  say(b,conv,'Implement MADS-078',['codex'],'direct');
  for(let i=0;i<100 && !gpt.sent.length;i++) await new Promise(r=>setTimeout(r,5));
  // The owner writes something newer while Claude's hand-off waits.
  say(b,conv,'Update CLAUDE.md and AGENTS.md with those changes',['gpt'],'direct');
  release(); await settle(b,conv);
  const seq=b.store.all<any>("SELECT seq,body FROM messages WHERE conversation_id=? AND sender='codex'",conv).find(m=>m.body===request).seq;
  const ending=new RegExp('\\n\\n## Your request: CODEX, message '+seq+'\\n\\n'+request.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$');
  const claudeTurn=claude.sent[1].prompt, gptTurn=gpt.sent.find(i=>i.prompt.includes('## Your request'))!.prompt;
  assert.match(claudeTurn,ending,'Claude (session) ends with the request verbatim');
  assert.match(gptTurn,ending,'GPT (stateless) ends with the request verbatim');
  for(const p of [claudeTurn,gptTurn,...gpt.sent.map(i=>i.prompt)]) assert.doesNotMatch(p,/asked for your view/);
  assert.ok(!gpt.sent[gpt.sent.length-1].prompt.includes('## Your request'),'an owner message is not wrapped');
});

// ---------- Agent hand-offs (owner decision, 2026-12-12) ----------
import { handoffTargets } from '../src/mentions.ts';
test('handoffTargets: any explicit @mention outside quotes and code, never self; plain names are references', () => {
  assert.deepEqual(handoffTargets('Plan below.\n@Claude: fix add()\n@codex please verify', 'gpt'), ['claude','codex']);
  assert.deepEqual(handoffTargets('@Claude @Codex please verify','gpt'),['claude','codex']);
  assert.deepEqual(handoffTargets('I agree with @Claude here.', 'gpt'), ['claude']);
  assert.deepEqual(handoffTargets('I agree with Claude here.', 'gpt'), []);
  assert.deepEqual(handoffTargets('Done. Over to you, @Codex', 'gpt'), ['codex']);
  assert.deepEqual(handoffTargets('```\n@Claude in code\n```', 'gpt'), []);
  assert.deepEqual(handoffTargets('Run `@claude help` first', 'gpt'), []);
  assert.deepEqual(handoffTargets('> @Codex wrote this earlier', 'gpt'), []);
  assert.deepEqual(handoffTargets('mail dev@claude.ai or see @codex.com', 'gpt'), []);
  assert.deepEqual(handoffTargets('@GPT note to self', 'gpt'), []);
  assert.deepEqual(handoffTargets('- @Claude do it, then @Claude check', 'codex'), ['claude']);
});
test('Hand-off: identical replies keep flowing until the owner\'s budget stops them; a mention is always delivered, even with a stale legacy off value; independent rounds never hand off', async () => {
  const { b, claude, codex, gpt, conv } = broker();
  b.setCollaborationBudget(conv, 8, 0);
  claude.reply = () => '@Codex check it'; codex.reply = () => '@Claude fix it';
  say(b, conv, 'go', ['claude'], 'direct'); await settle(b, conv);
  const turns = claude.sent.length + codex.sent.length;
  assert.ok(turns > 4 && turns <= 9, `repeated text is not a stop; the owner's 8 hand-offs are (got ${turns})`);
  const c2 = b.createConversation('p', 'legacy'); b.store.setSetting('agentHandoffs:' + c2, 'off'); let asked = false; gpt.reply = () => asked ? 'Thanks.' : (asked = true, '@Claude do it'); claude.reply = () => 'Done.';
  const before = claude.sent.length;
  say(b, c2, 'x', ['gpt'], 'direct'); await settle(b, c2);
  assert.ok(claude.sent.length > before, 'a stored legacy off value is ignored: the mention is delivered');
  assert.ok(!b.store.all<any>(`SELECT body FROM messages WHERE conversation_id = ? AND sender = 'system'`, c2).some(m => /hand-offs are off|Not sent/.test(m.body)));
  claude.reply = () => '@Codex check it'; const c3 = b.createConversation('p', 'ind'); const n = claude.sent.length + codex.sent.length;
  say(b, c3, 'y', ['claude', 'codex'], 'independent'); await settle(b, c3);
  assert.equal(claude.sent.length + codex.sent.length, n + 2, 'independent replies are never handed off');
});

// ---------- Claude mode, model and effort per message ----------
import { parsePostMessage } from '../src/contracts.ts';
test('Claude Auto mode: the default; uses Claude Code auto permission mode only when writing; Accept edits keeps dontAsk', async () => {
  const au = ClaudeAdapter.args(undefined, 'r', undefined, true, [], undefined, true);
  assert.equal(au[au.indexOf('--permission-mode') + 1], 'auto'); assert.ok(au.includes('Bash(*git push* --force*)') && !au.includes('Bash(*git push*)') && !au.includes('Bash(*git commit*)'));
  const ro = ClaudeAdapter.args(undefined, 'r', undefined, false, [], undefined, true);
  assert.equal(ro[ro.indexOf('--permission-mode') + 1], 'dontAsk', 'read-only never runs in auto');
  const { b, claude, conv } = broker();
  say(b, conv, 'default', ['claude'], 'direct'); await settle(b, conv);
  assert.equal(claude.sent[0].auto, true); assert.match(claude.sent[0].developerInstructions, /auto mode/);
  b.postOwnerMessage(conv, { body: 'edits', recipients: ['claude'], mode: 'direct', idempotencyKey: 'ed-1', claude: { mode: 'edits' } }); await settle(b, conv);
  assert.equal(claude.sent[1].auto, false); assert.equal(claude.sent[1].write, true);
  assert.equal(parsePostMessage({ body: 'x', recipients: ['claude'], mode: 'direct', idempotencyKey: 'abcdefgh', claude: { mode: 'write' } }).claude?.mode, 'edits', 'old value still accepted');
  b.postOwnerMessage(conv, { body: 'ro', recipients: ['claude'], mode: 'direct', idempotencyKey: 'ro-1', claude: { mode: 'plan' } }); await settle(b, conv);
  assert.equal(claude.sent[2].auto, true); assert.equal(claude.sent[2].write, true, 'MADS-066: a legacy Plan is ignored');
});

// ---------- Attachments (owner request, 2026-12-12) ----------
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRxoAAAAASUVORK5CYII=', 'base64');
test('Attachments: stored in the data folder; images checked by their bytes; names cleaned; size limit', () => {
  const { b, conv } = broker();
  const img = b.saveAttachment(conv, 'shot.png', PNG);
  assert.equal(img.kind, 'image'); assert.equal(img.mime, 'image/png');
  assert.equal(b.saveAttachment(conv, 'fake.png', Buffer.from('not an image')).kind, 'file', 'a .png that is not a PNG is just a file');
  assert.equal(b.saveAttachment(conv, 'notes.md', Buffer.from('# hi')).kind, 'text');
  const odd = b.saveAttachment(conv, '../../evil/..\\name?.txt', Buffer.from('x'));
  assert.ok(!/[\\/]/.test(odd.name)); assert.ok(b.attachment(odd.id)!.path.startsWith(b.attachmentsDir(conv)));
  assert.throws(() => b.saveAttachment(conv, 'e.txt', Buffer.alloc(0)), /empty/);
});
test('Access requests: GPT asks, the owner sees an Allow/Deny card, and an allowed path is remembered for the conversation', async () => {
  const { b, gpt, conv } = broker();
  const outside = tempDir('mas-dl-');
  const results: boolean[] = [];
  (gpt as any).run = async function* (i: RunInput, signal: AbortSignal) {
    yield { type: 'started', model: 'm' };
    assert.equal(i.fileTools, true);
    results.push(await i.askAccess!(outside, 'renders are in Downloads', signal));
    yield { type: 'completed', text: `extra: ${(i.extraRoots ?? []).length}` };
  };
  say(b, conv, 'GPT, look', ['gpt'], 'direct');
  await new Promise(r => setTimeout(r, 30));
  const card = () => b.store.all<any>(`SELECT provenance FROM messages WHERE conversation_id = ? AND sender = 'system'`, conv).map(m => JSON.parse(m.provenance).accessRequest).filter(Boolean).at(-1);
  assert.equal(card().status, 'pending'); assert.equal(card().path, outside);
  b.answerAccess(card().id, true); await settle(b, conv);
  assert.deepEqual(results, [true]); assert.equal(card().status, 'allowed');
  assert.deepEqual(b.accessGrants(conv), [outside]);
  say(b, conv, 'again', ['gpt'], 'direct'); await settle(b, conv);
  assert.deepEqual(results, [true, true], 'already allowed: no second card');
  assert.throws(() => b.answerAccess(card().id, false), /no longer waiting/);
});


// ---------- project memory ----------
import { parseMemory, addItem, applyAgentOps, renderMemory, parseMemoryBlocks, NOTES_BUDGET } from '../src/memory.ts';
test('Memory: owner rules always sent; agents add notes only; on-topic notes picked within budget', () => {
  const m = parseMemory(null);
  addItem(m, 'rule', 'owner', { text: 'Always @mention the agent you are answering.' });
  for (let i = 0; i < 300; i++) addItem(m, 'note', 'owner', { title: `note ${i}`, text: i === 137 ? 'Dripstone sweep uses single endcaps for manifold tips.' : `Unrelated fact number ${i} about boats and buoyancy tuning values.`, file: `.claude/memory/n${i}.md` });
  const ops = parseMemoryBlocks('ok\n```memory\n[{"op":"add","title":"Voxel","text":"Columns need 4+ voxels at the neck."},{"op":"remove","id":"R-1"},{"op":"add","text":"' + 'x'.repeat(9000) + '"}]\n```\n');
  const r = applyAgentOps(m, 'codex', ops);
  assert.equal(r.done.length, 1); assert.equal(r.refused.length, 2);
  assert.throws(() => addItem(m, 'rule', 'gpt', { text: 'sneaky' }));
  const out = renderMemory(m, 'Please review the dripstone sweep endcaps', true);
  assert.match(out, /R-1 Always @mention/);
  assert.match(out, /Dripstone sweep uses single endcaps/, 'the on-topic note is picked');
  assert.match(out, /Columns need 4\+ voxels/, 'recent agent notes are always shown');
  assert.match(out, /more notes are not shown/);
  assert.ok(out.length < NOTES_BUDGET + 3000);
});


test('Legacy submit records stay readable and are settled, never run: waiting ones are cancelled, running ones unknown', async () => {
  const { b, conv } = broker();
  const add = (status: string) => b.store.insertMessage({ conversationId: conv, sender: 'system', recipients: ['owner'], status: 'completed', body: 'Claude asks to submit',
    provenance: { submitRequest: { id: 'sub_' + status, message: 'L-1: thing', status, startedAt: new Date().toISOString() } } });
  const [running, pending, done] = [add('running'), add('pending'), add('submitted')];
  const { settleLegacySubmits } = await import('../src/approvals.ts');
  settleLegacySubmits(b.store);
  const read = (id: string) => JSON.parse(b.store.message(id)!.provenance!).submitRequest;
  assert.equal(read(running.id).status, 'unknown'); assert.equal(read(running.id).message, 'L-1: thing');
  assert.equal(read(pending.id).status, 'cancelled');
  assert.equal(read(done.id).status, 'submitted', 'finished records are untouched');
  assert.deepEqual(b.pendingApprovals(), [], 'nothing waits for the owner');
});

test('Maintenance: hand-offs wait (saved in the database) and go out after a restart; idle counts runs', async () => {
  const { b, claude, codex, conv } = broker();
  claude.reply = n => n === 1 ? '@Codex check it' : 'ok'; codex.reply = () => 'looks fine';
  say(b, conv, 'go', ['claude'], 'direct');
  b.setMaintenance(true); await settle(b, conv);
  assert.equal(codex.sent.length, 0, 'nothing new starts in maintenance');
  assert.match(b.store.getSetting('handoffWaiting')!, /"target":"codex"/);
  assert.deepEqual(b.idleState(), { maintenance: true, runs: 0 });
  // A new broker on the same database (the update installed): maintenance ends, the hand-off goes out.
  const b2 = new Broker(b.store, (b as any).cfg, { claude, codex, gpt: (b as any).adapters.gpt }, (b as any).dirs ?? { handoff: path.join(os.tmpdir(), 'h'), imports: path.join(os.tmpdir(), 'i') }, () => {}, () => {});
  assert.equal(b2.maintenance(), false);
  drainWaiting(b2 as any); await settle(b2, conv);
  assert.equal(codex.sent.length, 1);
  assert.match(codex.sent[0].prompt, /check it/);
});



test('Pools: hand-offs to an agent whose plan is out wait and go out after the reset; explicit requests explain the block without substitution', async () => {
  const { b, claude, codex, conv } = broker();
  b.store.setSetting('pool:chatgpt', JSON.stringify({ status: 'exhausted', until: Date.now() + 3600_000, known: true, at: new Date().toISOString() }));
  claude.reply = n => n === 1 ? '@Codex check it' : 'ok';
  say(b, conv, 'go', ['claude'], 'direct'); await settle(b, conv);
  assert.equal(codex.sent.length, 0);
  assert.ok(b.store.all<any>(`SELECT body FROM messages WHERE conversation_id = ? AND sender = 'system'`, conv).some(m => /hand-off to CODEX is waiting: the ChatGPT plan/.test(m.body)));
  say(b, conv, 'Codex, are you there?', ['codex'], 'direct'); await settle(b, conv);
  assert.equal(codex.sent.length,0);
  assert.equal(claude.sent.length,1);
  assert.match(b.store.get<any>("SELECT error FROM runs WHERE agent='codex' ORDER BY created_at DESC LIMIT 1").error,/plan.*used up/);
  b.store.setSetting('pool:chatgpt',JSON.stringify({status:'exhausted',until:Date.now()-1}));
  say(b,conv,'Try again',['codex'],'direct');await settle(b,conv);
  assert.equal(codex.sent.length,2);
  assert.equal(b.pools().chatgpt.status, 'available');
});

test('Team failure after possible edits checkpoints and holds. No retry or catch-up credit',async()=>{
 const {b,conv,codex,claude}=broker();await b.probeAll();
 b.setRoutingOptions({enabled:true});
 codex.fail=()=>({error:'usage limit reached',tools:[{name:'fileChange',status:'started'}]});
 const req={mode:'direct' as const,recipients:[],team:'edit' as const,idempotencyKey:'partial-test',body:'Fix parser'};
 const result=b.postOwnerMessage(conv,req);await settle(b,conv);
 const r=JSON.parse(b.store.message(result.message.id)!.provenance).routing;
 assert.equal(r.status,'reconcile');assert.equal(r.checkpoint.goal,result.message.id);
 assert.equal(claude.sent.length,0);assert.equal(b.routing('p').candidates.find(x=>x.id==='codex')?.points,0);
 assert.equal(b.chatConstraints('p').inspections[0].id,result.message.id);
 acceptTeam(b, result.message.id,false);
});
const interrupt=async(env:ReturnType<typeof broker>,key:string,body='Fix parser')=>{
 const {b,conv,codex}=env;
 codex.fail=()=>({error:'stream disconnected',tools:[{name:'fileChange',status:'started'}]});
 const res=b.postOwnerMessage(conv,{mode:'direct',recipients:[],team:'edit',idempotencyKey:key,body});
 await settle(b,conv);codex.fail=undefined as any;
 assert.equal(JSON.parse(b.store.message(res.message.id)!.provenance).routing.status,'reconcile');
 return res.message.id;
};
const hold=(b:Broker,id:string)=>JSON.parse(b.store.message(id)!.provenance).routing;
test('MADS-055: a used-up allowance blocks the attempt before dispatch and the notice stays',async()=>{
 const env=broker();const {b,conv,codex}=env;await b.probeAll();b.setRoutingOptions({enabled:true});
 const id=await interrupt(env,'resume-limit');
 codex.fail=()=>({error:'usage limit reached'});
 resumeInterrupted(b, id);await settle(b,conv);codex.fail=undefined as any;
 assert.equal(hold(b,id).status,'reconcile');
 const sent=codex.sent.length;
 resumeInterrupted(b, id);await settle(b,conv);   // the pool is suspended: nothing reaches Codex, the notice stays
 assert.equal(codex.sent.length,sent);assert.equal(hold(b,id).status,'reconcile');
 assert.equal(b.chatConstraints('p').inspections[0].resuming,false);
});
test('MADS-055: a resume cut off by a restart is never replayed while its provider state is uncertain',async()=>{
 const env=broker();const {b,conv,codex}=env;await b.probeAll();b.setRoutingOptions({enabled:true});
 const id=await interrupt(env,'resume-restart');
 codex.gate=new Promise(()=>{});
 const first=resumeInterrupted(b, id).resumed;
 await new Promise(r=>setTimeout(r,20));
 const sent=codex.sent.length;
 const recovered=new Broker(b.store,b.cfg,b.adapters,b.dirs,()=>{},()=>{});
 assert.equal(hold(recovered,id).status,'reconcile');
 assert.equal(recovered.chatConstraints('p').inspections[0].resuming,true);
 assert.equal(resumeInterrupted(recovered, id).resumed,first);   // same attempt; nothing new starts
 assert.equal(codex.sent.length,sent);
});
test('Team revocation followed by regrant never restores queued authority',async()=>{
 const {b,conv,codex}=broker();await b.probeAll();b.setRoutingOptions({enabled:true});
 const {setAccess}=await import('../src/privacy.ts');
 b.setMaintenance(true);
 queueOwner(b, conv,{body:'Fix parser',team:'edit',mode:'direct',recipients:[],idempotencyKey:'waiting-team'});
 setAccess(b,'p',{agent:'codex',files:false});setAccess(b,'p',{agent:'codex',files:true});b.setMaintenance(false);
 changeQueue(b, conv,'waiting-team','promote');await settle(b,conv);
 assert.equal(codex.sent.length,0);assert.match(b.ownerQueue()[0].reason!,/permissions changed/);
});
test('Team no delegation after owner stop. Restart retains a checkpoint and never replays a writer',async()=>{
 const {b,conv,codex,gpt}=broker();await b.probeAll();
 b.setRoutingOptions({enabled:true,delegate:true});
 codex.gate=new Promise(()=>{});codex.reply=()=>'@GPT help';
 const result=b.postOwnerMessage(conv,{body:'Fix parser',team:'edit',mode:'direct',recipients:[],idempotencyKey:'restart-team'});
 await new Promise(r=>setTimeout(r,20));assert.equal(codex.sent.length,1);
 const recovered=new Broker(b.store,b.cfg,b.adapters,b.dirs,()=>{},()=>{});
 assert.equal(JSON.parse(recovered.store.message(result.message.id)!.provenance).routing.status,'reconcile');
 assert.equal(codex.sent.length,1);assert.equal(gpt.sent.length,0);
});

test('Legacy submit left running by an older version: a restart settles it as unknown and never runs it again',async()=>{
 const {b,conv}=broker();await b.probeAll();
 const root=b.project('p').root;
 fs.writeFileSync(path.join(root,'fake.cjs'),"require('node:fs').appendFileSync('executed.txt','x');process.exit(0)");
 b.store.setSetting('submitCommand:p',JSON.stringify([process.execPath,'fake.cjs','{message}']));   // an older version's setting
 const request=b.store.insertMessage({conversationId:conv,sender:'system',recipients:['owner'],status:'completed',body:'Codex submits: **local fixture**',
   provenance:{submitRequest:{id:'sub_old',requestedBy:'codex',message:'local fixture',status:'running',startedAt:new Date().toISOString()}}});
 const next=new Broker(b.store,b.cfg,b.adapters,b.dirs,()=>{},()=>{});await next.probeAll();
 await new Promise(r=>setTimeout(r,50));
 assert.equal(JSON.parse(next.store.message(request.id)!.provenance).submitRequest.status,'unknown');
 assert.equal(fs.existsSync(path.join(root,'executed.txt')),false,'the saved command was not run');
 assert.equal(next.pendingApprovals().length,0);
});

test('Connector can retire only proven clean Git interruptions without claiming owner review',async()=>{
  const {b,conv,codex}=broker();await b.probeAll();
  b.setRoutingOptions({enabled:true,driver:'codex'});
  codex.run=async function*(){yield {type:'interrupted'} as AgentEvent};
  const req=b.postOwnerMessage(conv,{body:'Fix parser',team:'edit',recipients:[],mode:'direct',idempotencyKey:'recovery'});
  await settle(b,conv);
  const id=req.message.id;
  const p=JSON.parse(b.store.message(id)!.provenance),r=p.routing;
  assert.equal(r.status,'reconcile');
  assert.throws(()=>reconcileNoOp(b, 'p',id),/clean interruption/);
  const change={kind:'git',limited:false,withheld:0,files:[],renames:[],inspection:false};
  const update=(patch:any)=>{r.changes=[{...change,...patch}];b.store.run('UPDATE messages SET provenance=? WHERE id=?',JSON.stringify(p),id)};
  for(const patch of [{limited:true},{withheld:1},{files:[{file:'edit'}]},{inspection:true}]){
    update(patch);assert.throws(()=>reconcileNoOp(b, 'p',id),/clean interruption/);
  }
  update({});
  assert.throws(()=>reconcileNoOp(b, 'other',id),/Unknown/);
  const record=(name:string)=>b.store.run("INSERT INTO events(conversation_id,run_id,type,payload,created_at) VALUES(?,?,'tool.status',?,?)",conv,r.calls[0].id,JSON.stringify({name,status:'fixture'}),new Date().toISOString());
  record('commandExecution');
  assert.throws(()=>reconcileNoOp(b, 'p',id),/Execution activity/);
  assert.equal(b.chatConstraints('p').inspections[0].activity.commands,1);
  b.store.run("DELETE FROM events WHERE run_id=? AND type='tool.status'",r.calls[0].id);
  record('progress');record('session');
  assert.equal(b.chatConstraints('p').inspections[0].activity.notices,2);
  assert.equal(reconcileNoOp(b, 'p',id).cleared,true);
  assert.equal(reconcileNoOp(b, 'p',id).cleared,true);
  const after=JSON.parse(b.store.message(id)!.provenance).routing;
  assert.equal(after.status,'cancelled');assert.equal(after.reviewer,undefined);
});

test('GPT can deliver a project file without source writes, and linked paths cannot be read or deleted',async()=>{
  const {b,conv,gpt}=broker();
  gpt.reply=()=>'```shared-file\n{"name":"findings.md","text":"Report"}\n```';
  b.postOwnerMessage(conv,{body:'Could I get a copy of your findings in project files?',recipients:['gpt'],mode:'direct',idempotencyKey:'report'});
  await settle(b,conv);
  const f=b.projectFiles('p').files[0];
  assert.equal(f.creator,'gpt');assert.equal(f.origin,'T');
  const original=b.store.get<{id:string}>("SELECT id FROM messages WHERE conversation_id=? AND sender='gpt' ORDER BY seq DESC LIMIT 1",conv)!;
  b.postOwnerMessage(conv,{body:'Here is the previous reply',quoteSource:original.id,recipients:['gpt'],mode:'direct',idempotencyKey:'echo-report'});
  await settle(b,conv);
  assert.equal(b.projectFiles('p').files.length,1);
  gpt.reply=()=>'I kept the findings in chat.';
  b.postOwnerMessage(conv,{body:'Do not save this',recipients:['gpt'],mode:'direct',idempotencyKey:'negated'});
  await settle(b,conv);
  assert.equal(b.projectFiles('p').files.length,1);
  const file=b.attachment(f.id)!;
  const other=path.join(b.project('p').root,'other.md');
  fs.linkSync(file.path,other);
  assert.throws(()=>b.readSentAttachment(conv,f.id),/missing or changed/);
  assert.deepEqual(b.deleteProjectFiles('p',b.projectFiles('p').version,'all').failed,[f.name]);
  assert.ok(fs.existsSync(other));assert.ok(fs.existsSync(file.path));
});

test('An accepted chat request can be retried with the same key after its response is lost',async()=>{
  const {b,conv,codex}=broker();
  const attachment=b.saveAttachment(conv,'NewPlan.md',Buffer.from('one dispatch'));
  const request={body:'Read the plan',recipients:['codex'] as AgentId[],mode:'direct' as const,codexMode:'plan' as const,
    idempotencyKey:'lost-response',attachments:[attachment.id]};
  queueOwner(b, conv,request);
  await settle(b,conv);
  const recorded=b.store.get<{id:string}>("SELECT id FROM messages WHERE conversation_id=? AND sender='owner'",conv);
  assert.deepEqual(queueOwner(b, conv,request),{queued:false});
  assert.equal(b.store.all("SELECT id FROM messages WHERE conversation_id=? AND sender='owner'",conv).length,1);
  assert.equal(codex.sent.length,1);
  queueOwner(b, conv,{...request,idempotencyKey:'intentional-resend'});
  await settle(b,conv);
  assert.equal(codex.sent.length,2);
  assert.notEqual(b.store.get<{id:string}>("SELECT id FROM messages WHERE conversation_id=? AND sender='owner' ORDER BY seq DESC",conv)?.id,recorded?.id);
  const before=b.chatMessageAuthority(conv);
  b.invalidateTeam('p','codex');
  const after=b.chatMessageAuthority(conv);
  assert.notEqual(before.codex,after.codex);
  assert.equal(before.gpt,after.gpt);
});

test('MADS-066: a connector request adds no editors through hand-offs and Codex edits there only through the approved route',async()=>{
  const {b,conv,claude,codex}=broker();await b.probeAll();
  claude.reply=n=>n===1?'@Codex please fix the parser':'ok';
  b.postOwnerMessage(conv,{body:'Look at the parser',recipients:['claude'],mode:'direct',client:'connector',claude:{mode:'auto'},idempotencyKey:'conn-ho'});
  await settle(b,conv);
  assert.equal(claude.sent[0].write,true);assert.equal(codex.sent[0]?.write,false,'hand-off target stays without edits');
  b.postOwnerMessage(conv,{body:'Fix it',recipients:['codex'],mode:'direct',client:'connector',idempotencyKey:'conn-direct'});
  await settle(b,conv);assert.equal(codex.sent.at(-1)?.write,false,'no codexMode edits from the approved route');
});
test('MADS-066: work queued before the upgrade keeps its authority; a later Privacy change still invalidates it',async()=>{
  const {b,conv,codex}=broker();await b.probeAll();
  b.store.setSetting('codexChatWrites:p','off');   // the pre-upgrade switch, left in the database
  const legacy=(b as any).legacyAuthority(conv,'codex');
  assert.notEqual(legacy,(b as any).authority(conv,'codex'),'the fingerprint changed with the upgrade');
  b.postOwnerMessage(conv,{body:'Queued before the upgrade',recipients:['codex'],mode:'direct',queuedScope:{codex:legacy},idempotencyKey:'legacy-q'});
  await settle(b,conv);assert.equal(codex.sent.at(-1)?.write,true);
  const {setAccess}=await import('../src/privacy.ts');
  const stale=(b as any).legacyAuthority(conv,'codex');
  setAccess(b,'p',{agent:'codex',role:'Reviewer'});setAccess(b,'p',{agent:'codex',files:false});setAccess(b,'p',{agent:'codex',files:true});
  assert.throws(()=>b.postOwnerMessage(conv,{body:'Stale',recipients:['codex'],mode:'direct',queuedScope:{codex:stale},idempotencyKey:'legacy-stale'}),/Permissions changed/);
});

// ---------- MADS-067: Agent Instructions & Memory ----------
test('MADS-067: AGENTS.md and CLAUDE.md are edited in place, outside edits are never overwritten, and history keeps both',async()=>{
  const {b}=broker();
  const root=b.project('p').root;
  const first=b.instructionFile('p','AGENTS.md');
  assert.equal(first.exists,false);
  const saved=b.ownerInstructionFile('p','agents.md',{text:'# Rules\nEdit only when asked.',expected:first.revision});
  assert.equal(fs.readFileSync(path.join(root,'AGENTS.md'),'utf8'),'# Rules\nEdit only when asked.\n');
  fs.writeFileSync(path.join(root,'AGENTS.md'),'# Rules\nChanged by an agent.\n');   // an edit made outside MADS
  assert.throws(()=>b.ownerInstructionFile('p','AGENTS.md',{text:'mine',expected:saved.revision}),/changed since you opened it/);
  assert.equal(fs.readFileSync(path.join(root,'AGENTS.md'),'utf8'),'# Rules\nChanged by an agent.\n','the outside edit is kept');
  const latest=b.instructionFile('p','AGENTS.md');
  const next=b.ownerInstructionFile('p','AGENTS.md',{text:'# Rules\nMerged.\n',expected:latest.revision});
  assert.deepEqual(next.history.map(h=>h.by),['owner','Changed outside MADS','owner']);
  assert.throws(()=>b.instructionFile('p','../secret.md'),/AGENTS\.md or CLAUDE\.md/);
  assert.throws(()=>b.instructionFile('p','MADS.md'),/AGENTS\.md or CLAUDE\.md/);
});
test('MADS-067: GPT gets no instruction files when Privacy & Data withholds the project files',async()=>{
  const { siwc, bodies } = signedIn({ reply: ok('ok') });
  const root = tempDir('mas-gpt-proj-');
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'agents-secret');fs.writeFileSync(path.join(root, 'CLAUDE.md'), 'claude-secret');
  await collect(new GptAdapter(siwc).run(input(root,{fileTools:false}), new AbortController().signal));
  assert.doesNotMatch(bodies[0].instructions,/agents-secret|claude-secret/);
  assert.match(bodies[0].instructions,/not shared with GPT/);
});
test('MADS-067: an editor writing to the open file while MADS publishes keeps its edit; the save fails instead',async()=>{
  const {b}=broker();const root=b.project('p').root;const file=path.join(root,'AGENTS.md');
  fs.writeFileSync(file,'original\n');
  const opened=b.instructionFile('p','AGENTS.md');
  const fd=fs.openSync(file,'r+');   // an editor holding the file open
  const link=fs.linkSync;
  (fs as any).linkSync=(from:string,to:string)=>{
    link(from,to);
    if(to===file && from.endsWith('.tmp')){fs.writeSync(fd,'outside edit\n',0);(fs as any).linkSync=link;}
  };
  try{assert.throws(()=>b.ownerInstructionFile('p','AGENTS.md',{text:'mine\n',expected:opened.revision}),/changed during save/)}
  finally{(fs as any).linkSync=link;fs.closeSync(fd)}
  assert.equal(fs.readFileSync(file,'utf8'),'mine\n');
  assert.ok(b.instructionFile('p','AGENTS.md').history.some(h=>h.text==='outside edit\n'));
});
test('MADS-077: removing an agent is refused while it works, keeps its history, and it can be added back', async () => {
  const env = broker(); const { b, conv, gpt } = env; await b.probeAll();
  say(b, conv, 'hi', ['gpt'], 'direct'); await settle(b, conv);
  let finish!: () => void; gpt.gate = new Promise<void>(r => finish = r);
  say(b, conv, 'again', ['gpt'], 'direct');
  for (let i = 0; i < 80 && gpt.sent.length < 2; i++) await new Promise(r => setTimeout(r, 5));
  await assert.rejects(b.removeAgent('gpt'), /Stop this agent/);
  finish(); await settle(b, conv);
  const label = b.labelOf('gpt');
  assert.deepEqual(await b.removeAgent('gpt'), { removed: 'gpt' });
  assert.equal(b.adapters.gpt, undefined);
  assert.deepEqual((b.cfg as any).distribution.providers, ['claude', 'codex', 'copilot']);
  assert.equal(b.labelOf('gpt'), label, 'its history keeps its name');
  assert.ok(b.store.all("SELECT id FROM messages WHERE sender='gpt'").length >= 2, 'messages stay');
  assert.deepEqual(b.addableAgents(), ['gpt']);
  await assert.rejects(b.removeAgent('gpt'), /not in MADS/);
  assert.deepEqual(b.addAgent('gpt'), { added: 'gpt', restart: true });
  assert.deepEqual(b.addableAgents(), []);
  assert.throws(() => b.addAgent('claude'), /already in MADS/);
});

test('GPT: a message with an image sent mid-reply is answered in the same reply, with the image', async () => {
  const image = path.join(tempDir('mas-gpt-img-'), 'shot.png'); fs.writeFileSync(image, Buffer.from('abc'));
  let send!: Parameters<NonNullable<RunInput['onSteer']>>[0], sent: Promise<boolean> | undefined;
  const { siwc, bodies } = signedIn({ reply: () => { sent ??= send('What does it say?', true, [{ id: 'att_1', name: 'shot.png', kind: 'image', mime: 'image/png', size: 3, path: image }]); return ok(bodies.length === 1 ? 'First part.' : 'It says zebra.')(); } });
  const ev = await collect(new GptAdapter(siwc).run(input(tempDir('mas-gpt-proj-'), { onSteer: s => { send = s; } }), new AbortController().signal));
  assert.equal(await sent, true);
  assert.equal((ev.at(-1) as any).text, 'First part.\n\nIt says zebra.');
  const content = bodies[1].input.at(-1).content;
  assert.match(content[0].text, /What does it say\?/);
  assert.equal(content.at(-1).image_url, 'data:image/png;base64,' + Buffer.from('abc').toString('base64'));
});
