// GitHub Copilot ACP pilot adapter — focused, isolated tests (MADS-026). No real CLI, no network, no sign-in: a fake ACP
// server drives JSON-RPC in-process. Provider-specific metadata is simulated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import type { AgentAdapter, AgentEvent, RunInput } from '../src/contracts.ts';
import { CopilotAdapter, type AcpTransport, type CopilotOptions } from '../src/adapters/copilot.ts';
import { CopilotAgent } from '../src/adapters/copilotAgent.ts';
import { npmBinToNode } from '../src/proc.ts';
import fs from 'node:fs';
import { tempDir } from './helpers/tmp.ts';

// Compile-time check: the pilot matches the adapter's run/probe shape (agent id widening aside).
const _shape: Pick<AgentAdapter, 'run'> = null as unknown as CopilotAdapter;
void _shape;

interface FakeCfg {
  init?: any;                 // initialize result
  sessionId?: string | null;  // null => omit sessionId (error path)
  deltas?: string[];          // agent_message_chunk texts
  stopReason?: string;
  emitPermission?: boolean;   // server->client session/request_permission during the prompt
  emitWrite?: boolean;        // server->client fs/write_text_file during the prompt
  neverAnswerPrompt?: boolean;// leave session/prompt pending (for cancel tests)
  ignoreCancel?: boolean;     // do not answer session/cancel (cancel-uncertain path)
  exitDuringPrompt?: boolean; // process exits instead of answering
  readRequest?: string;       // server->client fs/read_text_file for this path during the prompt
  promptDeltas?: string[][];  // per session/prompt call, in order (overrides deltas)
  newError?: string;          // session/new fails with this message
}

class FakeAcp implements AcpTransport {
  sent: any[] = [];
  closed = false;
  private msgCbs: ((m: any) => void)[] = [];
  private exitCbs: ((i: { code: number | null }) => void)[] = [];
  private promptId?: number;
  prompts = 0;
  private sessionId = 'sess-1';
  private cfg: FakeCfg;
  constructor(cfg: FakeCfg) { this.cfg = cfg; }
  onMessage(cb: (m: any) => void) { this.msgCbs.push(cb); }
  onExit(cb: (i: { code: number | null }) => void) { this.exitCbs.push(cb); }
  close() { if (!this.closed) { this.closed = true; for (const cb of this.exitCbs) cb({ code: 0 }); } return Promise.resolve(); }
  private deliver(m: any) { queueMicrotask(() => { if (!this.closed) for (const cb of this.msgCbs) cb(m); }); }
  private reply(id: number, result: any) { this.deliver({ jsonrpc: '2.0', id, result }); }

  send(msg: any) {
    this.sent.push(msg);
    if(msg.id===9003 && this.promptId!==undefined){
      this.reply(this.promptId,{stopReason:'end_turn'});
      return;
    }
    if (typeof msg.method === 'string' && msg.id !== undefined) this.handleRequest(msg);
    else if (msg.method === 'session/cancel') this.handleCancel();
  }

  private handleRequest(msg: any) {
    switch (msg.method) {
      case 'initialize':
        this.reply(msg.id, this.cfg.init ?? { protocolVersion: 1, authenticated: true, agentCapabilities: {} });
        break;
      case 'session/new':
        if (this.cfg.newError) { this.deliver({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: this.cfg.newError } }); break; }
        this.sessionId = this.cfg.sessionId === undefined ? 'sess-1' : (this.cfg.sessionId as any);
        this.reply(msg.id, this.cfg.sessionId === null ? {} : { sessionId: this.sessionId });
        break;
      case 'session/prompt':
        this.promptId = msg.id;
        this.runPrompt(msg);
        break;
      default:
        this.deliver({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unknown ${msg.method}` } });
    }
  }

  private runPrompt(msg: any) {
    const deltas = this.cfg.promptDeltas?.[this.prompts++] ?? this.cfg.deltas ?? [];
    for (const d of deltas) this.deliver({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: this.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: d } } } });
    if (this.cfg.emitPermission) this.deliver({ jsonrpc: '2.0', id: 9001, method: 'session/request_permission', params: { sessionId: this.sessionId, toolCall: { title: 'edit file' }, options: [{ optionId: 'allow' }, { optionId: 'reject' }] } });
    if (this.cfg.emitWrite) this.deliver({ jsonrpc: '2.0', id: 9002, method: 'fs/write_text_file', params: { sessionId: this.sessionId, path: 'x.txt', content: 'hacked' } });
    if (this.cfg.readRequest) return this.deliver({ jsonrpc: '2.0', id: 9003, method: 'fs/read_text_file', params: { sessionId: this.sessionId, path: this.cfg.readRequest } });
    if (this.cfg.exitDuringPrompt) { queueMicrotask(() => { this.closed = true; for (const cb of this.exitCbs) cb({ code: 1 }); }); return; }
    if (this.cfg.neverAnswerPrompt) return;
    this.reply(msg.id, { stopReason: this.cfg.stopReason ?? 'end_turn' });
  }

  private handleCancel() {
    if (this.cfg.ignoreCancel) return;
    if (this.promptId !== undefined) this.reply(this.promptId, { stopReason: 'cancelled' });
  }
}

function make(cfg: FakeCfg, extra: Partial<CopilotOptions> = {}) {
  const fake = new FakeAcp(cfg);
  const root = path.join(os.tmpdir(), 'mads-copilot-proj');
  const adapter = new CopilotAdapter({ projectRoot: root, connect: () => fake, cancelGraceMs: 50, ...extra });
  (adapter as any).resolveCmd = () => ['copilot'];   // injected transport is used; no real CLI needed
  return { adapter, fake, root };
}

function input(root: string, over: Partial<RunInput> = {}): RunInput {
  return { runId: 'r1', conversationId: 'c1', projectRoot: root, agentCwd: root, prompt: 'hi', developerInstructions: '', ...over };
}

async function collect(it: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = []; for await (const e of it) out.push(e); return out;
}

const RO_TOOLS = [{name:'view'}];

test('probe: missing CLI fails closed with a plain blocker and no install', async () => {
  const prev = process.env.STUDIO_COPILOT_PATH; delete process.env.STUDIO_COPILOT_PATH;
  // connect that must never be called because the CLI is absent
  const adapter = new CopilotAdapter({ projectRoot: os.tmpdir(), connect: () => { throw new Error('should not connect'); } });
  (adapter as any).resolveCmd = () => undefined;
  const caps = await adapter.probe();
  assert.equal(caps.available, false);
  assert.match(caps.blocker!, /not found/i);
  if (prev) process.env.STUDIO_COPILOT_PATH = prev;
});

test('probe: a mutating tool fails read-only verification -> unavailable', async () => {
  const { adapter } = make({ init: { protocolVersion: 1, authenticated: true, agentCapabilities: { tools: [...RO_TOOLS, { name: 'write_file' }] } } });
  const caps = await adapter.probe();
  assert.equal(caps.available, false);
  assert.equal(caps.readOnlyVerified, false);
  assert.match(caps.blocker!, /mutating tools present/i);
});

test('run: streams deltas and completes; declines permission and refuses writes', async () => {
  const { adapter, fake, root } = make({ init: { protocolVersion: 1, authenticated: true, agentCapabilities: { tools: RO_TOOLS } }, deltas: ['Hello ', 'world'], emitPermission: true, emitWrite: true, stopReason: 'end_turn' });
  const events = await collect(adapter.run(input(root), new AbortController().signal));
  const completed = events.find(e => e.type === 'completed') as any;
  assert.ok(completed, 'completes');
  assert.equal(completed.text, 'Hello world');
  assert.ok(events.some(e => e.type === 'approval_declined'), 'permission declined');
  assert.ok(events.some(e => e.type === 'tool' && /refused/.test((e as any).status)), 'write refused');
  // The permission reply is cancelled (never granted); the write reply is a JSON-RPC error.
  const permReply = fake.sent.find(m => m.id === 9001);
  assert.deepEqual(permReply.result, { outcome: { outcome: 'cancelled' } });
  const writeReply = fake.sent.find(m => m.id === 9002);
  assert.ok(writeReply.error, 'write request answered with an error');
});

test('run: fs/read inside the project root is served; outside the root is refused', async () => {
  const thisFile=fileURLToPath(import.meta.url);
  const root=path.dirname(thisFile);
  const fake = new FakeAcp({ init: { protocolVersion: 1, authenticated: true, agentCapabilities: { tools: RO_TOOLS } }, deltas: ['ok'], readRequest: thisFile, stopReason: 'end_turn' });
  const adapter = new CopilotAdapter({ projectRoot: root, connect: () => fake, cancelGraceMs: 50 });
  (adapter as any).resolveCmd = () => ['copilot'];
  await collect(adapter.run(input(root), new AbortController().signal));
  const readReply = fake.sent.find(m => m.id === 9003);
  assert.ok(readReply.result && typeof readReply.result.content === 'string', 'read inside root served');

  const fake2 = new FakeAcp({ init: { protocolVersion: 1, authenticated: true, agentCapabilities: { tools: RO_TOOLS } }, deltas: ['ok'], readRequest: path.resolve(os.tmpdir(), 'outside.txt'), stopReason: 'end_turn' });
  const adapter2 = new CopilotAdapter({ projectRoot: root, connect: () => fake2, cancelGraceMs: 50 });
  (adapter2 as any).resolveCmd = () => ['copilot'];
  await collect(adapter2.run(input(root), new AbortController().signal));
  const readReply2 = fake2.sent.find(m => m.id === 9003);
  assert.ok(readReply2.error, 'read outside granted roots refused');
});

test('run: refuses a write-mode turn without sending anything', async () => {
  const { adapter, fake, root } = make({ init: { protocolVersion: 1, authenticated: true, agentCapabilities: { tools: RO_TOOLS } } });
  const events = await collect(adapter.run(input(root, { write: true }), new AbortController().signal));
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'failed');
  assert.match((events[0] as any).error, /read-only/i);
  assert.ok(!fake.sent.some(m => m.method === 'session/prompt'), 'nothing was sent');
});

test('run: wrong project root is refused (isolation) and nothing is sent', async () => {
  const { adapter, fake, root } = make({ init: { protocolVersion: 1, authenticated: true, agentCapabilities: { tools: RO_TOOLS } } });
  const events = await collect(adapter.run(input(path.join(root, 'elsewhere')), new AbortController().signal));
  assert.equal(events[0].type, 'failed');
  assert.match((events[0] as any).error, /project root/i);
  assert.equal(fake.sent.length, 0);
});

test('run: unconfirmed cancel closes the process and reports uncertainty', async () => {
  const { adapter, fake, root } = make({ init: { protocolVersion: 1, authenticated: true, agentCapabilities: { tools: RO_TOOLS } }, neverAnswerPrompt: true, ignoreCancel: true });
  const ac = new AbortController();
  const p = collect(adapter.run(input(root), ac.signal));
  setTimeout(() => ac.abort(), 20);
  const events = await p;
  assert.ok(events.some(e => e.type === 'failed' && /termination uncertain/.test((e as any).error)), 'uncertainty reported');
  assert.equal(fake.closed, true, 'process closed');
});

test('env: GitHub/host tokens are stripped from the child environment', async () => {
  const prevGh = process.env.GITHUB_TOKEN; process.env.GITHUB_TOKEN = 'ghp_secret';
  let seenEnv: NodeJS.ProcessEnv | undefined;
  const adapter = new CopilotAdapter({ projectRoot: os.tmpdir(), connect: (_c, _cwd, env) => { seenEnv = env; return new FakeAcp({ init: { protocolVersion: 1, authenticated: true, agentCapabilities: { tools: RO_TOOLS } } }); } });
  (adapter as any).resolveCmd = () => ['copilot'];
  await adapter.probe();
  assert.ok(seenEnv, 'connect received env');
  assert.equal(seenEnv!.GITHUB_TOKEN, undefined, 'GITHUB_TOKEN stripped');
  if (prevGh) process.env.GITHUB_TOKEN = prevGh; else delete process.env.GITHUB_TOKEN;
});

test('launch args carry the read-only tool filter and ACP subcommand', async () => {
  let seenCmd: string[] | undefined;
  const adapter = new CopilotAdapter({ projectRoot: os.tmpdir(), connect: cmd => { seenCmd = cmd; return new FakeAcp({ init: { protocolVersion: 1, authenticated: true, agentCapabilities: { tools: RO_TOOLS } } }); } });
  (adapter as any).resolveCmd = () => ['copilot'];
  await adapter.probe();
  assert.ok(seenCmd!.includes('--acp'), 'ACP subcommand present');
  const at = seenCmd!.indexOf('--available-tools');
  assert.deepEqual(seenCmd!.slice(at + 1, at + 4), ['view', 'grep', 'glob'], 'only read tools are visible');
  for (const flag of ['--deny-tool=shell', '--deny-tool=write', '--disable-builtin-mcps']) assert.ok(seenCmd!.includes(flag), flag);
});

test('dispatch rechecks authentication, protocol, tool inventory and file access independently of a prior probe',async()=>{
  for(const init of [
    {protocolVersion:1,authenticated:false,tools:RO_TOOLS},
    {protocolVersion:7,authenticated:true,tools:RO_TOOLS},
    {protocolVersion:1,authenticated:true,tools:['unrecognized']},
  ]){
    const {adapter,root,fake}=make({init});
    const events=await collect(adapter.run(input(root),new AbortController().signal));
    assert.equal(events[0].type,'failed');
    assert.ok(!fake.sent.some(m=>m.method==='session/prompt'));
  }
  const {adapter,root,fake}=make({init:{protocolVersion:1,authenticated:true,tools:RO_TOOLS}});
  assert.equal((await collect(adapter.run(input(root,{fileTools:false}),new AbortController().signal)))[0].type,'failed');
  assert.equal(fake.sent.length,0);
});

test('CopilotAgent: one isolated session per project and grant set; turns route to their own project', async () => {
  const a = path.join(os.tmpdir(), 'mads-cp-a'), b = path.join(os.tmpdir(), 'mads-cp-b');
  const fakes: FakeAcp[] = [];
  const agent = new CopilotAgent(() => [a, b], { connect: () => { const f = new FakeAcp({ init: { protocolVersion: 1, authenticated: true, agentCapabilities: { tools: RO_TOOLS } }, deltas: ['ok'], stopReason: 'end_turn' }); fakes.push(f); return f; }, cancelGraceMs: 50 });
  for (const root of [a, b]) (agent.session(root) as any).resolveCmd = () => ['copilot'];
  assert.equal(agent.session(a), agent.session(a));
  assert.notEqual(agent.session(a), agent.session(b));
  assert.notEqual(agent.session(a), agent.session(a, [os.tmpdir()]));
  const ev = await collect(agent.run(input(b), new AbortController().signal));
  assert.equal(ev.at(-1)!.type, 'completed');
  assert.equal((agent.session(b) as any).projectRoot, path.resolve(b));
  const caps = await agent.probe();
  assert.equal(caps.agent, 'copilot');
  assert.equal('readOnlyVerified' in caps, false);
});

test('npm shims run the package bin entry with node (Copilot 1.0.x ships npm-loader.js, not index.js)', () => {
  const dir = tempDir('mads-shim-');
  const pkg = path.join(dir, 'node_modules', '@github', 'copilot');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ bin: { copilot: 'npm-loader.js' } }));
  fs.writeFileSync(path.join(pkg, 'npm-loader.js'), '');
  const shim = path.join(dir, 'copilot.cmd');
  assert.deepEqual(npmBinToNode(shim, '@github/copilot', 'copilot'), [process.execPath, path.join(pkg, 'npm-loader.js')]);
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ bin: { copilot: '../../../outside.js' } }));
  assert.equal(npmBinToNode(shim, '@github/copilot', 'copilot'), undefined, 'never outside the package');
});

// ---------- Instruction delivery: the ACP prompt actually sent carries the turn's instructions ----------
const ACP_OK = { protocolVersion: 1, authenticated: true, agentCapabilities: { tools: RO_TOOLS } };
const promptsOf = (fake: FakeAcp) => fake.sent.filter(m => m.method === 'session/prompt');

test('instructions: session/prompt carries the guidance as its own block ahead of the request', async () => {
  const { adapter, fake, root } = make({ init: ACP_OK, deltas: ['ok'] });
  await collect(adapter.run(input(root, { prompt: 'Review the plan', developerInstructions: 'Team guidance from MADS.md\nSENTINEL-GUIDANCE' }), new AbortController().signal));
  const [prompt] = promptsOf(fake);
  assert.equal(prompt.params.prompt.length, 2);
  assert.match(prompt.params.prompt[0].text, /^Current MADS instructions\./);
  assert.match(prompt.params.prompt[0].text, /SENTINEL-GUIDANCE/);
  assert.deepEqual(prompt.params.prompt[1], { type: 'text', text: 'Review the plan' }, 'the request is untouched');
});

test('instructions: a resumed session gets the current instructions each turn, and cleared guidance sends none', async () => {
  const { adapter, fake, root } = make({ init: ACP_OK, deltas: ['ok'] });
  const first = await collect(adapter.run(input(root, { developerInstructions: 'GUIDANCE-ONE' }), new AbortController().signal));
  const session = (first.find(e => e.type === 'completed') as any).providerSession;
  await collect(adapter.run(input(root, { providerSession: session, developerInstructions: 'GUIDANCE-TWO' }), new AbortController().signal));
  await collect(adapter.run(input(root, { providerSession: session, developerInstructions: '' }), new AbortController().signal));
  const [one, two, three] = promptsOf(fake).map(p => p.params.prompt);
  assert.match(one[0].text, /GUIDANCE-ONE/);
  assert.match(two[0].text, /GUIDANCE-TWO/); assert.doesNotMatch(two[0].text, /GUIDANCE-ONE/);
  assert.deepEqual(three, [{ type: 'text', text: 'hi' }], 'nothing is invented when there are no instructions');
});

test('instructions: a task-page follow-up on the same turn does not repeat them', async () => {
  const { adapter, fake, root } = make({ init: ACP_OK, promptDeltas: [['```read-task\n{"id":"MADS-1","offset":0}\n```'], ['done']] });
  await collect(adapter.run(input(root, { developerInstructions: 'GUIDANCE-ONE', readTask: () => 'PAGE' }), new AbortController().signal));
  const prompts = promptsOf(fake);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0].params.prompt[0].text, /GUIDANCE-ONE/);
  assert.equal(prompts[1].params.prompt.length, 1);
  assert.doesNotMatch(prompts[1].params.prompt[0].text, /GUIDANCE-ONE/);
});
