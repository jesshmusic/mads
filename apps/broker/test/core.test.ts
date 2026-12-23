// Broker dispatch tests (MAS-ARCH-R001 F01, F02, F03, F07) with scripted stand-in adapters. Nothing here contacts a real
// agent; the "agents" are test doubles that record what they were sent and answer with fixture text.
import { deliverOwner, queueOwner } from '../src/deliveryQueue.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { createHash } from 'node:crypto';
import type { AgentAdapter, AgentEvent, AgentId, Capabilities, RunInput } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

class Fake implements AgentAdapter {
  readonly agent: AgentId; sent: RunInput[] = []; available = true; probes = 0; threads = 0; failResume = false;
  get productionWorkspace(): 'project' | undefined { return this.agent === 'claude' || this.agent === 'codex' ? 'project' : undefined; }
  models: string[] | undefined = ['gpt-6.2-astra', 'gpt-6.2-sol'];
  reroutes: any[] | undefined;
  generation = 1;
  gate?: Promise<void>; fail = false;
  remarks: string[] = [];   // mid-turn messages the next run writes before it finishes
  // Follow-up ("steer") support: when set, run() registers onSteer and records what it was offered.
  delivery: 'parallel' | 'steer' | 'priority' | undefined;
  steers: { body: string; now: boolean }[] = [];
  acceptSteer = true;
  steerAck?: (body: string) => Promise<boolean>;   // custom acknowledgement (delayed, lost)
  registerGate?: Promise<void>;                     // delays onSteer registration (adapter becomes ready later)
  reply?: (input: RunInput) => string;
  constructor(agent: AgentId) { this.agent = agent; }
  async probe(): Promise<Capabilities> {
    this.probes++;
    return { agent: this.agent, available: this.available, blocker: this.available ? undefined : 'fixture: signed out', streaming: true, imageInput: 'unsupported',
      sessionResume: 'verified', cancel: 'native', automatedInvocation: true, notes: [], models: this.models, generation: this.generation, probedAt: new Date().toISOString() };
  }
  async *run(input: RunInput): AsyncIterable<AgentEvent> {
    this.sent.push(input);
    if (this.registerGate) await this.registerGate;
    if (this.delivery && input.onSteer) input.onSteer(async (body, now) => { this.steers.push({ body, now }); return this.steerAck ? this.steerAck(body) : this.acceptSteer; });
    for (const text of this.remarks.splice(0)) yield { type: 'remark', text };
    if (this.gate) await this.gate;
    if (this.fail) { yield { type: 'failed', error: 'fixture failure' }; return; }
    let session = input.providerSession;
    if (!session || this.failResume) {
      session = `${this.agent}-thread-${++this.threads}`;
      if (input.providerSession && this.failResume) yield { type: 'tool', name: 'session', status: 'could not resume; started a new one and rebuilt its context from the full history' };
    }
    yield { type: 'started', model: 'fixture-model', providerSession: session };
    yield { type: 'completed', text: this.reply ? this.reply(input) : `${this.agent} fixture reply ${this.sent.length}`, providerSession: session, reroutes: this.reroutes };
  }
}

function setup() {
  const root = tempDir('mas-core-');
  const store = closeLater(new Store(path.join(root, 'studio.db')));
  const claude = new Fake('claude'), codex = new Fake('codex');
  const cfg = { projects: [{ id: 'p', name: 'P', root, exchangePrefix: 'PT' }] };
  const broker = new Broker(store, cfg, { claude, codex }, { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') }, () => {}, () => {});
  const conv = broker.createConversation('p', 'T');
  return { broker, store, claude, codex, conv };
}
const settle = async (b: Broker, conv: string) => {
  for (let i = 0; i < 200; i++) {
    if (!b.store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE conversation_id = ? AND status IN ('queued','running')`, conv)!.n) return;
    await new Promise(r => setTimeout(r, 5));
  }
  throw new Error('runs did not settle');
};
let k = 0;
const post = (b: Broker, conv: string, body: string, recipients: AgentId[], mode: 'direct' | 'independent' | 'discussion') =>
  b.postOwnerMessage(conv, { body, recipients, mode, idempotencyKey: `k${++k}` });

test('F01: an independent round uses fresh sessions and sends both agents the identical owner-only input', async () => {
  const { broker, claude, codex, conv } = setup();
  post(broker, conv, 'warm-up for claude', ['claude'], 'direct'); await settle(broker, conv);
  post(broker, conv, 'warm-up for codex', ['codex'], 'direct'); await settle(broker, conv);
  post(broker, conv, 'Independent question', ['claude', 'codex'], 'independent'); await settle(broker, conv);
  const a = claude.sent.at(-1)!, b = codex.sent.at(-1)!;
  assert.equal(a.providerSession, undefined, 'no resume'); assert.equal(b.providerSession, undefined, 'no resume');
  assert.equal(a.prompt, b.prompt, 'identical input');
  assert.match(a.prompt, /Independent question/); assert.doesNotMatch(a.prompt, /warm-up|fixture reply/);
  const runs = broker.store.all<{ input_sha: string; round_id: string }>(`SELECT input_sha, round_id FROM runs WHERE mode = 'independent'`);
  assert.equal(runs.length, 2); assert.equal(runs[0].input_sha, runs[1].input_sha); assert.equal(runs[0].round_id, runs[1].round_id);
  // The fresh threads did not replace the conversation's ongoing sessions.
  const s = broker.store.all<{ agent: string; provider_session: string }>('SELECT agent, provider_session FROM agent_sessions ORDER BY agent');
  assert.deepEqual(s.map(x => x.provider_session), ['claude-thread-1', 'codex-thread-1']);
});

test('F01: answers of a round still running are held back from a parallel direct turn', async () => {
  const { broker, claude, codex, conv } = setup();
  let release!: () => void; codex.gate = new Promise(r => { release = r; });
  post(broker, conv, 'Independent question', ['claude', 'codex'], 'independent');
  for (let i = 0; i < 100 && broker.store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE agent = 'claude' AND status = 'completed'`)!.n === 0; i++) await new Promise(r => setTimeout(r, 5));
  // Claude finished, Codex has not: a new direct turn to Claude is allowed, and Codex's unfinished round is not in it.
  post(broker, conv, 'Follow-up to claude', ['claude'], 'direct');
  for (let i = 0; i < 100 && claude.sent.length < 2; i++) await new Promise(r => setTimeout(r, 5));
  assert.doesNotMatch(claude.sent[1].prompt, /### CODEX/);
  release(); codex.gate = undefined; await settle(broker, conv);
  // Codex's answer was not lost: it is forwarded on Claude's next turn.
  post(broker, conv, 'And now?', ['claude'], 'direct'); await settle(broker, conv);
  assert.match(claude.sent[2].prompt, /### CODEX \(message \d+/);
});

test('F02/F07: imported ChatGPT text reaches agents only when complete and owner-confirmed; a late-eligible message is not skipped', async () => {
  const { broker, claude, conv } = setup();
  post(broker, conv, 'first', ['claude'], 'direct'); await settle(broker, conv);
  const mk = (status: string) => broker.store.insertMessage({ conversationId: conv, sender: 'chatgpt', recipients: ['owner', 'claude', 'codex'], status: 'imported',
    body: `fixture ${status} import (labeled test data, not a ChatGPT reply)`, provenance: { exchangeId: 'PT-X-R001', status, ownerConfirmed: false } });
  const partial = mk('partial'); const complete = mk('complete');
  post(broker, conv, 'second', ['claude'], 'direct'); await settle(broker, conv);
  assert.doesNotMatch(claude.sent[1].prompt, /fixture .* import/, 'unconfirmed imports are held');
  broker.exchange.confirmProvenance(complete.id); broker.exchange.confirmProvenance(partial.id);
  post(broker, conv, 'third', ['claude'], 'direct'); await settle(broker, conv);
  assert.match(claude.sent[2].prompt, /fixture complete import/, 'confirmed complete import forwarded although older than the last turn');
  assert.doesNotMatch(claude.sent[2].prompt, /fixture partial import/, 'partial is never forwarded');
  post(broker, conv, 'fourth', ['claude'], 'direct'); await settle(broker, conv);
  assert.doesNotMatch(claude.sent[3].prompt, /fixture complete import/, 'forwarded once');
});

test('F03: an agent that is not ready gets nothing; the run fails before dispatch and says so', async () => {
  const { broker, codex, conv } = setup();
  codex.available = false;
  const { runs } = post(broker, conv, 'hello', ['codex'], 'direct'); await settle(broker, conv);
  assert.equal(codex.sent.length, 0);
  const r = broker.store.run_(runs[0])!;
  assert.equal(r.status, 'failed'); assert.match(r.error!, /not dispatched .*fixture: signed out/);
  codex.available = true;
  post(broker, conv, 'again', ['codex'], 'direct'); await settle(broker, conv);
  assert.equal(codex.sent.length, 1, 're-probed and dispatched once ready');
});

test('F07: when the session cannot be resumed, the adapter is given the full eligible history', async () => {
  const { broker, codex, conv } = setup();
  post(broker, conv, 'one', ['codex'], 'direct'); await settle(broker, conv);
  post(broker, conv, 'two', ['codex'], 'direct'); await settle(broker, conv);
  const second = codex.sent[1];
  assert.equal(second.providerSession, 'codex-thread-1');
  assert.doesNotMatch(second.prompt, /\bone\b/, 'increment only');
  assert.match(second.fullPrompt!, /\bone\b[\s\S]*\btwo\b/, 'full history available for a rebuild');
});

// ---- C-056 (Codex review of the first fix set) ----
const mkImport = (b: Broker, conv: string, status: string, tag: string) => b.store.insertMessage({ conversationId: conv, sender: 'chatgpt', recipients: ['owner', 'claude', 'codex'],
  status: 'imported', body: `fixture ${tag} import (labeled test data, not a ChatGPT reply)`, provenance: { exchangeId: 'PT-X-R001', status, ownerConfirmed: false } });

test('C-056: the Work transcript follows the same eligibility policy', async () => {
  const { broker, codex, conv } = setup();
  let release!: () => void; codex.gate = new Promise(r => { release = r; });
  post(broker, conv, 'Independent question', ['claude', 'codex'], 'independent');
  for (let i = 0; i < 100 && broker.store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE agent = 'claude' AND status = 'completed'`)!.n === 0; i++) await new Promise(r => setTimeout(r, 5));
  mkImport(broker, conv, 'partial', 'partial');
  const unconfirmed = mkImport(broker, conv, 'complete', 'unconfirmed');
  const pv = await broker.exchange.previewHandoff(conv, { area: 'TEST', title: 'T', questions: ['q'], evidence: [] });
  assert.doesNotMatch(pv.conversation, /claude fixture reply/, 'open round withheld');
  assert.doesNotMatch(pv.conversation, /fixture (partial|unconfirmed) import/);
  assert.match(pv.conversation, /Independent question/); assert.match(pv.conversation, /Withheld: \d+ other entries/);
  release(); codex.gate = undefined; await settle(broker, conv);
  broker.exchange.confirmProvenance(unconfirmed.id);
  const pv2 = await broker.exchange.previewHandoff(conv, { area: 'TEST', title: 'T', questions: ['q'], evidence: [] });
  // Codex had written nothing when the import arrived, so its reply posts below it.
  assert.match(pv2.conversation, /claude fixture reply[\s\S]*fixture unconfirmed import[\s\S]*codex fixture reply/);
  assert.doesNotMatch(pv2.conversation, /fixture partial import/);
  // Publishing that preview writes exactly the previewed bytes.
  const pub = await broker.exchange.publishHandoff(conv, { previewId: pv2.previewId, requestSha: pv2.requestSha }) as any;
  assert.equal(pub.requestSha, pv2.requestSha);
  await assert.rejects(broker.exchange.publishHandoff(conv, { previewId: pv2.previewId, requestSha: pv2.requestSha }), /unknown or expired preview/);
});

test('C-056 / D-019: Codex is not dispatched if the requested model is not in the account\'s list, or the list is unknown', async () => {
  const { broker, codex, conv } = setup();
  codex.models = ['gpt-6.1-terra'];
  const a = post(broker, conv, 'hi', ['codex'], 'direct'); await settle(broker, conv);
  assert.match(broker.store.run_(a.runs[0])!.error!, /model gpt-6\.2-\w+ is not available to this account \(no silent fallback\)/);
  codex.models = undefined;
  const b = post(broker, conv, 'hi again', ['codex'], 'direct'); await settle(broker, conv);
  assert.match(broker.store.run_(b.runs[0])!.error!, /could not verify that model/);
  assert.equal(codex.sent.length, 0);
});

// ---- C-057 ----
test('C-057: two live previews never get the same exchange ID; an expired preview cannot be published', async () => {
  const { broker, conv } = setup();
  post(broker, conv, 'hello', ['claude'], 'direct'); await settle(broker, conv);
  const a = await broker.exchange.previewHandoff(conv, { area: 'TEST', title: 'T', questions: ['q'], evidence: [] });
  const b = await broker.exchange.previewHandoff(conv, { area: 'TEST', title: 'T', questions: ['q'], evidence: [] });
  assert.notEqual(a.exchangeId, b.exchangeId);
  (broker.exchange as any).previews.get(a.previewId).createdAt = Date.now() - 2 * 3_600_000;
  await assert.rejects(broker.exchange.publishHandoff(conv, { previewId: a.previewId, requestSha: a.requestSha }), /unknown or expired preview/);
  const pub = await broker.exchange.publishHandoff(conv, { previewId: b.previewId, requestSha: b.requestSha }) as any;
  assert.equal(pub.exchangeId, b.exchangeId);
  assert.equal(broker.store.get<any>('SELECT status FROM exchanges WHERE id = ?', b.exchangeId).status, 'awaiting_work');
});

test('D: an existing folder is refused and left untouched; the preview stays usable for a retry', async () => {
  const { broker, conv } = setup();
  const pv = await broker.exchange.previewHandoff(conv, { area: 'TEST', title: 'T', questions: ['q'], evidence: [] });
  const folder = path.join(pv.handoffRoot, pv.exchangeId);
  fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'keep.txt'), 'someone else');
  await assert.rejects(broker.exchange.publishHandoff(conv, { previewId: pv.previewId, requestSha: pv.requestSha }), /taken since the preview|already exists/);
  assert.equal(fs.readFileSync(path.join(folder, 'keep.txt'), 'utf8'), 'someone else');
  assert.equal(broker.store.get('SELECT id FROM exchanges WHERE id = ?', pv.exchangeId), undefined, 'the claim was released');
  assert.deepEqual(fs.readdirSync(pv.handoffRoot).filter(d => d.startsWith('.staging-')), [], 'no staging left behind');
  fs.rmSync(folder, { recursive: true });
  const pub = await broker.exchange.publishHandoff(conv, { previewId: pv.previewId, requestSha: pv.requestSha }) as { folder: string };
  for (const f of ['READY.json', 'AGENTS.md', 'request/REQUEST_MANIFEST.json']) assert.ok(fs.existsSync(path.join(pub.folder, f)), f);
  assert.ok(fs.statSync(path.join(pub.folder, 'response')).isDirectory());
});

test('D: after a restart mid-publish, a matching folder completes, a mismatched one is kept and marked, staging is cleaned', async () => {
  const { broker, store, conv } = setup();
  const a = await broker.exchange.publishHandoff(conv, { area: 'TEST', title: 'A', questions: ['q'], evidence: [] }) as { exchangeId: string; folder: string };
  const b = await broker.exchange.publishHandoff(conv, { area: 'TEST', title: 'B', questions: ['q'], evidence: [] }) as { exchangeId: string; folder: string };
  store.run(`UPDATE exchanges SET status = 'publishing' WHERE id IN (?, ?)`, a.exchangeId, b.exchangeId);
  fs.writeFileSync(path.join(b.folder, 'request', 'CONVERSATION.md'), 'tampered');
  const root = path.dirname(a.folder); fs.mkdirSync(path.join(root, '.staging-PT-TEST-R099-abc'));
  const again = new Broker(store, (broker as any).cfg, {}, (broker as any).dirs, () => {}, () => {});
  await again.recovering;
  const st = (id: string) => store.get<{ status: string }>('SELECT status FROM exchanges WHERE id = ?', id)!.status;
  assert.equal(st(a.exchangeId), 'awaiting_work');
  assert.equal(st(b.exchangeId), 'failed');
  assert.equal(fs.readFileSync(path.join(b.folder, 'request', 'CONVERSATION.md'), 'utf8'), 'tampered', 'never erased');
  assert.ok(!fs.existsSync(path.join(root, '.staging-PT-TEST-R099-abc')));
});

test('MADS-024: private memory stays out of external handoffs unless explicitly selected as evidence',async()=>{
  const {broker,conv,claude,codex}=setup();
  const prior=broker.projectDocument('p');
  const body='# Project memory\n\n## Team guidance\nUse local fixtures.\n\n## Unrelated\nPrivate history for this test only.\n';
  broker.ownerDocument('p',{text:body,expected:prior.revision});
  post(broker,conv,'Check the draft',['claude'],'direct');await settle(broker,conv);
  const other=broker.createConversation('p','Second');
  post(broker,other,'Check the same draft',['codex'],'direct');await settle(broker,other);
  for(const agent of [claude,codex]){
    assert.match(agent.sent[0].developerInstructions,/Use local fixtures/);
    assert.doesNotMatch(agent.sent[0].developerInstructions,/Private history for this test only/);
    assert.doesNotMatch(agent.sent[0].prompt,/Use local fixtures/);
  }
  const opts={area:'TEST',title:'Draft verification',questions:['Is the draft complete?']};
  const omitted=await broker.exchange.previewHandoff(conv,{...opts,evidence:[]});
  assert.doesNotMatch(JSON.stringify(omitted),/Use local fixtures|Private history for this test only/);
  assert.ok(!omitted.files.some(f=>f.path.endsWith('MADS.md')));
  const chosen=await broker.exchange.previewHandoff(conv,{...opts,evidence:['MADS.md']});
  const expected=createHash('sha256').update(fs.readFileSync(path.join(broker.project('p').root,'MADS.md'))).digest('hex');
  assert.equal(chosen.files.find(f=>f.path.endsWith('MADS.md'))?.sha256,expected);
  assert.equal(broker.store.get<{n:number}>('SELECT COUNT(*) AS n FROM exchanges')?.n,0);
});

// ---------- MADS-057: deliver queued owner messages at the next checkpoint, before Team handoffs ----------
const until = async (cond: () => boolean) => { for (let i = 0; i < 400; i++) { if (cond()) return; await new Promise(r => setTimeout(r, 5)); } throw new Error('condition not met'); };
const running = (b: Broker, conv: string, agent: AgentId) => b.store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE conversation_id=? AND agent=? AND status='running'`, conv, agent)!.n;
const runCount = (b: Broker, conv: string, agent: AgentId) => b.store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE conversation_id=? AND agent=?`, conv, agent)!.n;

test('MADS-057: a normal owner message reaches a running Claude turn at its next checkpoint without Send now', async () => {
  const { broker, claude, conv } = setup();
  claude.delivery = 'priority';
  let release!: () => void; claude.gate = new Promise(r => { release = r; });
  post(broker, conv, 'a long sequence of tool calls', ['claude'], 'direct');
  await until(() => running(broker, conv, 'claude') === 1);
  // Normal Send (now=false) while Claude is mid-turn.
  await deliverOwner(broker, conv, { body: 'extra instruction', recipients: ['claude'], mode: 'direct', idempotencyKey: 'fu1', client: 'web-ui' }, false, false);
  await until(() => claude.steers.length === 1);
  assert.deepEqual(claude.steers, [{ body: 'extra instruction', now: false }], 'delivered at the next safe checkpoint, not interrupting (now=false)');
  assert.equal(runCount(broker, conv, 'claude'), 1, 'no second Claude run was started');
  release(); claude.gate = undefined; await settle(broker, conv);
  const m = broker.store.get<{ provenance: string }>(`SELECT provenance FROM messages WHERE idempotency_key=?`, conv + ':fu1');
  assert.ok(m && JSON.parse(m.provenance).steeredInto, 'recorded as steered into the live run');
  assert.ok(!broker.ownerQueue().some(q => q.req.idempotencyKey === 'fu1'), 'removed from the queue only after acceptance');
});

test('MADS-057: a turn that declines a follow-up is not re-offered; the message falls back to its next turn, delivered once', async () => {
  const { broker, codex, conv } = setup();
  codex.delivery = 'steer'; codex.acceptSteer = false;
  let release!: () => void; codex.gate = new Promise(r => { release = r; });
  post(broker, conv, 'codex is busy', ['codex'], 'direct');
  await until(() => running(broker, conv, 'codex') === 1);
  queueOwner(broker, conv, { body: 'please also do this', recipients: ['codex'], mode: 'direct', idempotencyKey: 'c1', client: 'web-ui' });
  await until(() => codex.steers.length === 1);
  const offered = codex.steers.length;
  await new Promise(r => setTimeout(r, 60));
  assert.equal(codex.steers.length, offered, 'no re-offer spin to the same declining turn');
  assert.ok(broker.ownerQueue().some(q => q.req.idempotencyKey === 'c1'), 'kept queued until accepted');
  codex.acceptSteer = true; release(); codex.gate = undefined; await settle(broker, conv);
  assert.equal(broker.store.all(`SELECT id FROM messages WHERE idempotency_key=?`, conv + ':c1').length, 1, 'delivered exactly once');
  assert.ok(!broker.ownerQueue().some(q => q.req.idempotencyKey === 'c1'));
  assert.equal(runCount(broker, conv, 'codex'), 2, 'delivered as the next turn after the busy one ended');
});

test('MADS-057: two owner messages for one agent are delivered in FIFO order, each exactly once', async () => {
  const { broker, claude, conv } = setup();
  claude.delivery = 'priority';
  let release!: () => void; claude.gate = new Promise(r => { release = r; });
  post(broker, conv, 'busy', ['claude'], 'direct');
  await until(() => running(broker, conv, 'claude') === 1);
  queueOwner(broker, conv, { body: 'first', recipients: ['claude'], mode: 'direct', idempotencyKey: 'm1', client: 'web-ui' });
  queueOwner(broker, conv, { body: 'second', recipients: ['claude'], mode: 'direct', idempotencyKey: 'm2', client: 'web-ui' });
  await until(() => claude.steers.length === 2);
  assert.deepEqual(claude.steers.map(s => s.body), ['first', 'second'], 'delivered in the order they were queued');
  release(); claude.gate = undefined; await settle(broker, conv);
  for (const k of ['m1', 'm2']) assert.equal(broker.store.all(`SELECT id FROM messages WHERE idempotency_key=?`, conv + ':' + k).length, 1, k + ' delivered exactly once');
  const seqs = broker.store.all<{ idempotency_key: string; seq: number }>(`SELECT idempotency_key, seq FROM messages WHERE idempotency_key IN (?,?)`, conv + ':m1', conv + ':m2').sort((a, b) => a.seq - b.seq);
  assert.deepEqual(seqs.map(s => s.idempotency_key), [conv + ':m1', conv + ':m2'], 'committed first before second');
});

// MADS-066: there is no per-message Plan. A connector message outside the approved edit route is still read-only, so the
// access-matching checks below use it.
const busyCodexReadOnly = async (broker: Broker, claude: Fake, codex: Fake, conv: string) => {
  codex.delivery = 'priority';
  let release!: () => void; codex.gate = new Promise(r => { release = r; });
  broker.postOwnerMessage(conv, { body: 'look', recipients: ['codex'], mode: 'direct', idempotencyKey: 'ro' + (++k), client: 'connector' });
  await until(() => running(broker, conv, 'codex') === 1);
  assert.equal(codex.sent[0].write, false, 'Codex answers without edits');
  return () => { codex.gate = undefined; release(); };
};

// ---------- MADS-057: every queued message, not only the owner's: agent hand-offs reach a busy agent at its next checkpoint ----------
async function busyClaudeHandoff(opts: { accept?: boolean } = {}) {
  const { broker, claude, codex, conv } = setup();
  claude.delivery = 'priority'; claude.acceptSteer = opts.accept ?? true;
  let release!: () => void; claude.gate = new Promise(r => { release = r; });
  broker.postOwnerMessage(conv, { body: 'long task', recipients: ['claude'], mode: 'direct', idempotencyKey: 'h' + (++k) });
  await until(() => running(broker, conv, 'claude') === 1);
  codex.reply = () => codex.sent.length === 1 ? '@Claude please check the parser change.' : 'Thanks, noted.';
  claude.reply = () => 'The parser change is fine.';
  broker.postOwnerMessage(conv, { body: 'review the parser', recipients: ['codex'], mode: 'direct', idempotencyKey: 'h' + (++k) });
  return { broker, claude, codex, conv, release: () => { claude.gate = undefined; release(); } };
}

test('MADS-057: an agent hand-off reaches a busy agent in its current turn and the answer returns to the sender', async () => {
  const { broker, claude, codex, conv, release } = await busyClaudeHandoff();
  await until(() => claude.steers.length === 1);
  assert.match(claude.steers[0].body, /^CODEX \(hand-off.*\n@Claude please check the parser change\./s);
  assert.equal(claude.steers[0].now, false, 'next safe checkpoint, not an interruption');
  assert.equal(runCount(broker, conv, 'claude'), 1, 'no second Claude turn');
  release(); await settle(broker, conv);
  assert.equal(runCount(broker, conv, 'claude'), 1, 'delivered exactly once: not also sent as a new turn');
  assert.equal(codex.sent.length, 2, 'the answer returned to Codex');
  assert.match(codex.sent[1].prompt, /The parser change is fine\./);
  const notes = broker.store.all<{ body: string }>(`SELECT body FROM messages WHERE conversation_id=? AND sender='system'`, conv).map(m => m.body);
  assert.equal(notes.filter(n => /hand-off reached Claude in its current turn/i.test(n)).length, 1);
  assert.equal(notes.filter(n => /hand-off to Claude is waiting/i.test(n)).length, 0, 'a hand-off delivered mid-turn is not also announced as waiting');
});

// MADS-057 review findings (Codex msg 202, GPT msg 197 B–E): serialized offers, unconfirmed and late acknowledgements, readiness.
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
// MADS-066: hand-offs are edit-capable, so a busy turn that receives hand-offs edits too.
const busyClaude = async (broker: Broker, claude: Fake, conv: string) => {
  claude.delivery = 'priority';
  let release!: () => void; claude.gate = new Promise(r => { release = r; });
  broker.postOwnerMessage(conv, { body: 'long task', recipients: ['claude'], mode: 'direct', idempotencyKey: 'b' + (++k) });
  return () => { claude.gate = undefined; release(); };
};
const notices = (b: Broker, conv: string) => b.store.all<{ body: string }>(`SELECT body FROM messages WHERE conversation_id=? AND sender='system'`, conv).map(m => m.body);

test('MADS-057: a lost acknowledgement holds the hand-off visibly and never replays it', async () => {
  const { broker, claude, codex, conv } = setup();
  claude.steerAck = () => Promise.reject(new Error('acknowledgement lost'));
  const release = await busyClaude(broker, claude, conv);
  await until(() => running(broker, conv, 'claude') === 1);
  codex.reply = () => '@Claude please check the parser change.';
  broker.postOwnerMessage(conv, { body: 'review', recipients: ['codex'], mode: 'direct', idempotencyKey: 'l' + (++k) });
  await until(() => notices(broker, conv).some(b => /may not have arrived/.test(b)));
  release(); await settle(broker, conv); await sleep(40);
  assert.equal(claude.steers.length, 1, 'offered once');
  assert.equal(runCount(broker, conv, 'claude'), 1, 'not replayed as a new turn');
  assert.ok((broker as any).waiting.some((w: any) => w.held && w.target === 'claude'), 'kept as a held entry for recovery');
});

test('MADS-057/058: an edit-enabled owner follow-up is never absorbed into a read-only turn', async () => {
  const { broker, claude, codex, conv } = setup();
  const release = await busyCodexReadOnly(broker, claude, codex, conv);
  queueOwner(broker, conv, { body: 'now fix it', recipients: ['codex'], mode: 'direct', idempotencyKey: 'x' + (++k), client: 'web-ui' });
  await sleep(60);
  assert.equal(codex.steers.length, 0, 'not steered into the read-only turn');
  release(); await settle(broker, conv);
  assert.equal(codex.sent.length, 2, 'delivered as its own turn');
  assert.equal(codex.sent[1].write, true, 'with edit access');
});

// Codex msg 205: in-flight offers survive a restart as held, never replayed.
test('MADS-057: a restart while an offer awaits acknowledgement holds it instead of replaying (hand-off and owner message)', async () => {
  const { broker, claude, codex, conv, store } = setup();
  claude.steerAck = () => new Promise(() => {});   // never acknowledged before the restart
  await busyClaude(broker, claude, conv);
  await until(() => running(broker, conv, 'claude') === 1);
  codex.reply = () => '@Claude please check the parser change.';
  broker.postOwnerMessage(conv, { body: 'review', recipients: ['codex'], mode: 'direct', idempotencyKey: 's' + (++k) });
  await until(() => claude.steers.length === 1);
  assert.ok(JSON.parse(store.getSetting('handoffWaiting')!).some((w: any) => w.offered), 'the offer is recorded before sending');
  const next = new Broker(store, (broker as any).cfg, { claude, codex }, (broker as any).dirs, () => {}, () => {});
  const waiting = (next as any).waiting as any[];
  assert.equal(waiting.length, 1);
  assert.match(waiting[0].held ?? '', /MADS stopped while it was being offered/);
  assert.equal(waiting[0].offered, undefined);
  // Owner message offered then restarted.
  store.setSetting('ownerQueue', JSON.stringify([{ conv, req: { body: 'note', recipients: ['claude'], mode: 'direct', idempotencyKey: 'own1' }, offering: 'run-x' }]));
  const again = new Broker(store, (broker as any).cfg, { claude, codex }, (broker as any).dirs, () => {}, () => {});
  const q = again.ownerQueue()[0];
  assert.equal(q.held, true); assert.equal(q.offering, undefined);
  assert.match(q.reason ?? '', /MADS stopped while it was being offered/);
});

// ---------- Mid-turn delivery: a message written before the final answer is delivered at once ----------
const bodies = (b: Broker, conv: string) => b.store.all<{ sender: string; body: string }>('SELECT sender,body FROM messages WHERE conversation_id=? ORDER BY seq', conv);

test('Mid-turn: an @mention written before the final answer starts that agent while the writer is still working', async () => {
  const { broker, claude, codex, conv } = setup();
  let release!: () => void; codex.gate = new Promise(r => { release = r; });
  codex.remarks = ['@Claude does the parser keep comments?'];
  codex.reply = () => 'Done.';
  claude.reply = () => 'Yes, it keeps them.';
  broker.postOwnerMessage(conv, { body: 'check the parser', recipients: ['codex'], mode: 'direct', idempotencyKey: 'm' + (++k) });
  await until(() => claude.sent.length === 1 && running(broker, conv, 'claude') === 0);
  assert.equal(running(broker, conv, 'codex'), 1, 'Codex is still working');
  assert.match(claude.sent[0].prompt, /does the parser keep comments/);
  assert.equal(codex.sent[0].write, true);
  assert.equal(claude.sent[0].write, true, 'with edit access: who edits which files is project policy');
  codex.gate = undefined; release(); await settle(broker, conv);
  assert.equal(claude.sent.length, 1, 'delivered once');
  assert.ok(bodies(broker, conv).some(m => m.sender === 'codex' && m.body === '@Claude does the parser keep comments?'), 'posted as its own message');
});

test('Mid-turn: a final reply that includes the earlier message does not send it twice', async () => {
  const { broker, claude, codex, conv } = setup();
  codex.remarks = ['@Claude please look at the parser.'];
  codex.reply = () => codex.sent.length === 1 ? '@Claude please look at the parser.\n\nDone.' : 'Thanks.';
  claude.reply = () => 'Looks fine.';
  broker.postOwnerMessage(conv, { body: 'check the parser', recipients: ['codex'], mode: 'direct', idempotencyKey: 'm' + (++k) });
  await until(() => claude.sent.length === 1);
  await settle(broker, conv);
  assert.equal(claude.sent.length, 1);
});

test('Mid-turn: a mention always reaches its target; a stored legacy off value is ignored', async () => {
  const { broker, claude, codex, conv } = setup();
  broker.store.setSetting('agentHandoffs:' + conv, 'off');
  codex.remarks = ['@Claude please look.']; codex.reply = () => 'Done.';
  broker.postOwnerMessage(conv, { body: 'check', recipients: ['codex'], mode: 'direct', idempotencyKey: 'm' + (++k) });
  await settle(broker, conv);
  assert.equal(claude.sent.length, 1);
  assert.ok(!bodies(broker, conv).some(m => m.sender === 'system' && /Not sent/.test(m.body)));
});

test('Mid-turn: mid-turn exchanges count against the owner\'s hand-off budget', async () => {
  const { broker, claude, codex, conv } = setup();
  broker.setCollaborationBudget(conv, 5, 0);
  codex.remarks = Array.from({ length: 12 }, (_, i) => `@Claude question ${i}`); codex.reply = () => 'Done.';
  claude.reply = () => `answer ${claude.sent.length}`;
  broker.postOwnerMessage(conv, { body: 'check', recipients: ['codex'], mode: 'direct', idempotencyKey: 'm' + (++k) });
  await settle(broker, conv); await new Promise(r => setTimeout(r, 200)); await settle(broker, conv);
  assert.ok(claude.sent.length > 0 && claude.sent.length <= 5, `bounded by the owner's budget, got ${claude.sent.length}`);
});

test('Hand-offs: with no owner budget, many mentions are all delivered (no fixed ceiling)', async () => {
  const { broker, claude, codex, conv } = setup();
  codex.remarks = Array.from({ length: 45 }, (_, i) => `@Claude question ${i}`); codex.reply = () => 'Done.';
  claude.reply = () => `answer ${claude.sent.length}`;
  broker.postOwnerMessage(conv, { body: 'check', recipients: ['codex'], mode: 'direct', idempotencyKey: 'm' + (++k) });
  for (let i = 0; i < 20 && claude.sent.length < 45; i++) { await settle(broker, conv); await new Promise(r => setTimeout(r, 50)); }
  assert.ok(claude.sent.length >= 45, `every question reached Claude, got ${claude.sent.length}`);
});

// Dispatcher phase 4 (design §6.5, §15.1): rolling Team slots and concurrent reviews.
const timed = (f: Fake, turns: Record<number, number>, log: Record<string, [number, number]>) => {
  const run0 = f.run.bind(f);
  f.run = async function* (i: RunInput) {
    const n = f.sent.length + 1, start = Date.now();
    if (turns[n]) await sleep(turns[n]);
    try { yield* run0(i); } finally { log[f.agent + n] = [start, Date.now()]; }
  };
};
test('phase 4: reviews run concurrently, each by an agent that did not author the work it reviews', async () => {
  const { broker, claude, codex, conv } = setup();
  await broker.probeAll();
  broker.setRoutingOptions({ enabled: true, driver: 'claude', preset: 'Balanced', delegate: true, parallel: 2 });
  const items = [{ id: 'X', agent: 'codex', capability: 'validation', deliverable: 'Check X.', dependencies: [] as string[] },
    { id: 'Y', agent: 'claude', capability: 'validation', deliverable: 'Check Y.', dependencies: [] as string[] },
    { id: 'RY', agent: 'codex', capability: 'review', deliverable: 'Review Y.', dependencies: ['Y'] },
    { id: 'RX', agent: 'claude', capability: 'review', deliverable: 'Review X.', dependencies: ['X'] }];
  claude.reply = () => claude.sent.length === 1 ? '```team\n' + JSON.stringify(items.map(x => ({ ...x, scope: ['src/parser.ts'], acceptance: 'Findings reported.', effort: 1 }))) + '\n```' : 'ok';
  const log: Record<string, [number, number]> = {};
  timed(claude, { 2: 40, 3: 60 }, log); timed(codex, { 2: 60 }, log);
  broker.postOwnerMessage(conv, { body: 'validate the parser', mode: 'direct', recipients: [], team: 'auto', idempotencyKey: 'tm' + (++k), client: 'web-ui' });
  await settle(broker, conv); await sleep(20); await settle(broker, conv);
  const review = (f: Fake, n: number) => JSON.parse(f.sent[n - 1].prompt.split('\nAssignment\n')[1]?.split('\n')[0] ?? '{}');
  assert.equal(review(codex, 2).id, 'RY'); assert.equal(review(claude, 3).id, 'RX');
  const [a, b] = [log.codex2, log.claude3];
  assert.ok(a && b && a[0] < b[1] && b[0] < a[1], 'the two reviews overlapped: ' + JSON.stringify(log));
});

// ---------- Project guidance reaches every route (gatekeeping audit) ----------
// Workflow policy lives in the project's written instructions, so every turn MADS starts must carry MADS.md's Team guidance:
// a direct chat, a hand-off, a Team assignment and Team follow-ups. (Production and scheduled turns: dispatcher.test.ts.)
test('MADS.md Team guidance reaches direct, hand-off and Team turns alike', async () => {
  const { broker, conv, claude, codex } = setup();
  const prior = broker.projectDocument('p');
  broker.ownerDocument('p', { text: '# P\n\n## Team guidance\nSENTINEL-GUIDANCE: work the way this project says.\n', expected: prior.revision });
  claude.reply = i => /hand me off/.test(i.prompt) ? '@Codex please take this.' : 'ok';
  post(broker, conv, 'hand me off', ['claude'], 'direct');
  await until(() => codex.sent.length >= 1); await settle(broker, conv);
  assert.match(claude.sent[0].developerInstructions, /SENTINEL-GUIDANCE/, 'direct chat');
  assert.match(codex.sent[0].developerInstructions, /SENTINEL-GUIDANCE/, 'hand-off');
  const before = claude.sent.length + codex.sent.length;
  await broker.probeAll(); broker.setRoutingOptions({ enabled: true });
  broker.postOwnerMessage(conv, { body: 'Fix the parser', recipients: [], team: 'edit', mode: 'direct', idempotencyKey: 'team-guidance', client: 'web-ui' });
  await until(() => claude.sent.length + codex.sent.length > before); await settle(broker, conv);
  const team = [...claude.sent, ...codex.sent].slice(0); assert.ok(team.length > before);
  for (const t of team) assert.match(t.developerInstructions, /SENTINEL-GUIDANCE/, 'every turn, Team included');
});

test('Without a Team guidance section no workflow wording is sent: MADS adds no hidden default method', async () => {
  const { broker, conv, claude } = setup();
  post(broker, conv, 'hello', ['claude'], 'direct'); await settle(broker, conv);
  const sent = claude.sent[0].developerInstructions;
  for (const method of [/independent review/i, /DONE is engineering completion/, /work on each board task in its own conversation/i, /least expensive capable model/i, /1, 2, 3, 5 or 8/])
    assert.doesNotMatch(sent, method);
});
