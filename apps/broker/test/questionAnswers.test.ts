// The owner's answer to an agent's question continues the Team that the question held (owner report, 2026-12-22).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { codexPolicyFor } from '../src/config.ts';
import { deliverOwner } from '../src/deliveryQueue.ts';
import type { AgentAdapter, AgentEvent, AgentId, Capabilities, RunInput } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

class Fake implements AgentAdapter {
  agent: AgentId; sent: RunInput[] = []; models: string[] = []; stateless?: true; gate?: Promise<void>;
  reply: (n: number) => string = n => `${this.agent} reply ${n}`;
  get productionWorkspace(): 'project' | undefined { return this.stateless ? undefined : 'project'; }
  constructor(agent: AgentId, stateless = false) { this.agent = agent; if (stateless) this.stateless = true; }
  async probe(): Promise<Capabilities> {
    return { agent: this.agent, models: this.models, available: true, streaming: true, imageInput: 'unsupported', sessionResume: 'unsupported',
      cancel: 'native', automatedInvocation: true, notes: [], probedAt: new Date().toISOString() };
  }
  async *run(i: RunInput): AsyncIterable<AgentEvent> {
    this.sent.push(i); const n = this.sent.length, session = this.stateless ? undefined : `${this.agent}-thread`;
    if (this.gate) await this.gate;
    yield { type: 'started', model: 'fixture-model', providerSession: session };
    yield { type: 'completed', text: this.reply(n), providerSession: session };
  }
}
let k = 0;
async function setup(parallel = 1) {
  const root = tempDir('mas-answers-');
  const store = closeLater(new Store(path.join(root, 'studio.db')));
  const agents = { claude: new Fake('claude'), codex: new Fake('codex'), gpt: new Fake('gpt', true) };
  const project = { id: 'p', name: 'P', root, exchangePrefix: 'PT' };
  agents.codex.models = Object.values(codexPolicyFor(project as any).purposes).map((x: any) => x.model);
  const b = new Broker(store, { projects: [project] } as any, agents, { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') }, () => {}, () => {});
  await b.probeAll();
  b.setRoutingOptions({ enabled: true, driver: 'claude', preset: 'Balanced', delegate: true, parallel });
  return { b, store, ...agents, conv: b.createConversation('p', 'Chat') };
}
type F = Awaited<ReturnType<typeof setup>>;
async function until(ok: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 5)); }
  throw new Error('timed out: ' + what);
}
const settle = (f: F) => until(() => !f.store.get("SELECT 1 FROM runs WHERE conversation_id=? AND status IN ('queued','running')", f.conv), 'turns to finish');
const QUESTION = '```question\n' + JSON.stringify({ question: 'Which format?', options: ['JSON', 'TOML'] }) + '\n```';
const task = (id: string, agent: string, extra: object = {}) => ({ id, agent, capability: 'implementation', deliverable: `Do ${id}.`, scope: [`src/${id}.ts`], acceptance: 'Done.', effort: 1, dependencies: [], ...extra });
const team = (...tasks: object[]) => '```team\n' + JSON.stringify(tasks) + '\n```';
const start = (f: F, body = 'Update the parser') => f.b.postOwnerMessage(f.conv, { body, mode: 'direct', recipients: [], team: 'auto', idempotencyKey: 'k' + (++k), client: 'web-ui' });
/** Exactly what the question card sends. */
function answer(f: F, agent: AgentId) {
  const asked = f.store.get<{ id: string }>("SELECT id FROM messages WHERE conversation_id=? AND sender=? AND instr(body,'```question')>0 ORDER BY seq DESC LIMIT 1", f.conv, agent)!;
  return deliverOwner(f.b, f.conv, { body: 'Answer to your question:\n\n**Which format?**\n→ JSON', recipients: [agent], mode: 'direct', replyTo: asked.id, client: 'web-ui',
    idempotencyKey: 'k' + (++k), ...(agent === 'codex' ? { codexMode: 'edits' } : agent === 'claude' ? { claude: { mode: 'auto' } } : {}) } as any);
}
const counts = (f: F) => [f.claude.sent.length, f.codex.sent.length, f.gpt.sent.length];
const failures = (f: F) => f.store.all("SELECT agent,error FROM runs WHERE conversation_id=? AND status<>'completed'", f.conv);
const active = (f: F) => f.store.all("SELECT id FROM messages WHERE json_extract(provenance,'$.routing.status') IN ('active','held')");

test('the lead asks, and what it assigns after the answer is delivered and comes back', async () => {
  const f = await setup();
  f.claude.reply = n => n === 1 ? QUESTION : n === 2 ? team(task('x1', 'codex')) : 'Integrated.';
  start(f); await settle(f); assert.deepEqual(counts(f), [1, 0, 0]);
  await answer(f, 'claude'); await settle(f);
  assert.deepEqual(counts(f), [3, 1, 0], JSON.stringify(failures(f)));
  assert.equal(f.codex.sent[0].write, true);
  assert.match(f.codex.sent[0].prompt, /Update the parser[\s\S]*JSON/, 'the assignment carries the request and the answer');
  assert.deepEqual(active(f), []);
});

test('a teammate asks, finishes after the answer, and its result reaches the lead', async () => {
  const f = await setup();
  f.claude.reply = n => n === 1 ? team(task('x1', 'codex'), task('x2', 'codex', { dependencies: ['x1'] })) : 'Integrated.';
  f.codex.reply = n => n === 1 ? QUESTION : n === 2 ? 'x1 uses JSON.' : 'x2 is done.';
  start(f); await settle(f); assert.deepEqual(counts(f), [1, 1, 0]);
  await answer(f, 'codex'); await settle(f);
  assert.deepEqual(counts(f), [2, 3, 0], 'the assignment that was waiting followed: ' + JSON.stringify(failures(f)));
  assert.match(f.codex.sent[1].prompt, /Update the parser[\s\S]*Which format[\s\S]*JSON[\s\S]*Do x1/);
  assert.equal(f.codex.sent[1].write, true);
  assert.match(f.claude.sent[1].prompt, /x1 uses JSON[\s\S]*x2 is done/);
  assert.deepEqual(active(f), []);
});

test('assignments written together with a question are not sent, and the lead is told so', async () => {
  const f = await setup();
  f.claude.reply = n => n === 1 ? team(task('x1', 'codex')) + '\n\n' + QUESTION : 'Not needed any more.';
  start(f); await settle(f); await answer(f, 'claude'); await settle(f);
  assert.deepEqual(counts(f), [2, 0, 0], 'an answer that changes the plan never starts the old plan');
  assert.match(f.claude.sent[1].developerInstructions ?? '', /Nothing you assigned or handed off/);
});

test('a consulted teammate asks: after the answer the lead gets its reply and continues its own work', async () => {
  const f = await setup();
  f.claude.reply = n => n === 1 ? '@Codex which parser is faster?' : 'Thanks.';
  f.codex.reply = n => n === 1 ? QUESTION : 'The JSON one.';
  start(f); await settle(f); await answer(f, 'codex'); await settle(f);
  assert.deepEqual(counts(f), [2, 2, 0], JSON.stringify(failures(f)));
  assert.match(f.claude.sent[1].prompt, /The JSON one/);
});

for (const early of [true, false])
  test('a member still working when another asks is not lost, finishing ' + (early ? 'before' : 'after') + ' the answer', async () => {
    const f = await setup(2);
    let release!: () => void; f.gpt.gate = new Promise(r => { release = r; });
    f.claude.reply = n => n === 1 ? team(task('x1', 'codex'), task('r1', 'gpt', { capability: 'research', scope: [] })) : 'Integrated.';
    f.codex.reply = n => n === 1 ? QUESTION : 'x1 uses JSON.'; f.gpt.reply = () => 'Research result.';
    start(f); await until(() => f.gpt.sent.length === 1 && f.codex.sent.length === 1 && active(f).length === 1 &&
      !f.store.get("SELECT 1 FROM runs WHERE agent='codex' AND status<>'completed'"), 'the question');
    if (early) { release(); await settle(f); assert.equal(f.claude.sent.length, 1); }
    await answer(f, 'codex');
    if (!early) { await until(() => f.codex.sent.length === 2, 'the answer'); release(); }
    await settle(f);
    assert.deepEqual(counts(f), [2, 2, 1], JSON.stringify(failures(f)));
    assert.match(f.claude.sent[1].prompt, /Research result/); assert.match(f.claude.sent[1].prompt, /x1 uses JSON/);
    assert.deepEqual(active(f), []);
  });

test('two members ask: each answer continues its own work and both results reach the lead', async () => {
  const f = await setup(2);
  f.claude.reply = n => n === 1 ? team(task('x1', 'codex'), task('r1', 'gpt', { capability: 'research', scope: [] })) : 'Noted.';
  f.codex.reply = n => n === 1 ? QUESTION : 'x1 uses JSON.'; f.gpt.reply = n => n === 1 ? QUESTION : 'Research uses JSON.';
  start(f); await settle(f); assert.deepEqual(counts(f), [1, 1, 1]);
  await answer(f, 'codex'); await settle(f); await answer(f, 'gpt'); await settle(f);
  assert.deepEqual([f.codex.sent.length, f.gpt.sent.length], [2, 2], JSON.stringify(failures(f)));
  assert.match(f.claude.sent.at(-1)!.prompt, /Research uses JSON/);
  assert.deepEqual(active(f), []);
});

test('outside a Team, a teammate that asked the owner still answers the agent that asked it', async () => {
  const f = await setup(); f.b.setRoutingOptions({ enabled: false });
  f.claude.reply = n => n === 1 ? '@Codex which format does the parser use?' : 'Ok.';
  f.codex.reply = n => n === 1 ? QUESTION : 'It uses JSON.';
  f.b.postOwnerMessage(f.conv, { body: 'Check it', mode: 'direct', recipients: ['claude'], idempotencyKey: 'k' + (++k), client: 'web-ui' }); await settle(f);
  await answer(f, 'codex'); await settle(f);
  assert.match(f.claude.sent.at(-1)!.prompt, /It uses JSON/);
});

test('withdrawing a question, or writing one MADS cannot show, does not hold the Team', async () => {
  for (const block of ['```question-withdrawn\nno longer needed\n```', '```question\n{"question":"Only one choice?","options":["Yes"]}\n```']) {
    const f = await setup(); f.claude.reply = n => n === 1 ? block + '\n\n' + team(task('x1', 'codex')) : 'Integrated.';
    start(f); await settle(f);
    assert.deepEqual(counts(f), [2, 1, 0], block);
  }
});

test('an answer respects changed access and a stopped Team: it is an ordinary message then', async () => {
  const f = await setup();
  f.claude.reply = n => n === 1 ? team(task('x1', 'codex')) : 'Integrated.'; f.codex.reply = n => n === 1 ? QUESTION : 'Ok.';
  start(f); await settle(f); f.b.setRoutingOptions({ enabled: false });
  await answer(f, 'codex'); await settle(f);
  assert.deepEqual(counts(f), [1, 2, 0]);
});
