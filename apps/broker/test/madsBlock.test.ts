// `mads` blocks: agents change and control MADS with structured operations; MADS never matches the
// owner's wording. These replace the MADS-078 sentence matcher tests, with the same settings coverage.
import { deliverOwner } from '../src/deliveryQueue.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Broker, hasPro } from './helpers/appBroker.ts';
import { loadConfig, codexPolicyFor, type StudioConfig } from '../src/config.ts';
import { Store, type MessageRow } from '../src/store.ts';
import { ANSWER_PREFIX, answerText, parseQuestions } from '../src/questions.ts';
import { parseMadsBlocks } from '../src/madsBlock.ts';
import type { AgentAdapter, PostMessage } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

const replies: Record<string, string> = {};
function adapter(agent: string): AgentAdapter {
  return {
    agent,
    async probe() { return { agent, ...(agent === 'codex' ? { models: Object.values(codexPolicyFor({ id: 'one' } as any).purposes).map((x: any) => x.model) } : {}), available: true, streaming: false, imageInput: 'unsupported', sessionResume: 'unsupported', cancel: 'native', automatedInvocation: true, notes: [], probedAt: 'fixture' }; },
    async *run() { yield { type: 'completed', text: replies[agent] ?? 'ok' }; },
  };
}
const block = (ops: object | object[]) => 'Done.\n\n```mads\n' + JSON.stringify(ops) + '\n```';

function fixture(t: TestContext) {
  const root = tempDir('mads-block-');
  const dirs = { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') };
  const db = path.join(root, 'profile.db');
  const store = closeLater(new Store(db));
  const makeBroker = (db: Store, cfg: StudioConfig, withCopilot: boolean) => {
    const broker = new Broker(db, cfg, { claude: adapter('claude'), codex: adapter('codex'), ...(withCopilot ? { copilot: adapter('copilot') } : {}) }, dirs, () => {}, () => {});
    broker.configDir = root;
    return broker;
  };
  const cfg: StudioConfig = { distribution: { providers: ['claude', 'codex'] }, projects: [
    { id: 'one', name: 'One', root, exchangePrefix: 'ONE' },
    { id: 'two', name: 'Two', root, exchangePrefix: 'TWO' },
  ] };
  const broker = makeBroker(store, cfg, false);
  const conv = broker.createConversation('one', 'Chat');
  const other = broker.createConversation('two', 'Other chat');
  let seq = 0;
  const req = (body: string, options: Partial<PostMessage> = {}): PostMessage => ({ body, mode: 'direct', recipients: ['claude'], client: 'web-ui', idempotencyKey: `block-key-${++seq}`, ...options });
  const settle = async (runs: string[]) => { for (let i = 0; i < 200 && runs.some(r => ['queued', 'running'].includes(f.store.run_(r)?.status ?? '')); i++) await new Promise(r => setTimeout(r, 5)); };
  /** The owner asks; the agent answers with these operations. */
  const act = async (ops: object | object[], options: Partial<PostMessage> = {}, by = 'claude') => {
    replies[by] = block(ops);
    const { runs } = broker.postOwnerMessage(conv, req('Please do it', { recipients: [by as any], ...options }));
    await settle(runs);
    replies[by] = 'ok';
  };
  const send = (body: string, options?: Partial<PostMessage>) => deliverOwner(broker, conv, req(body, { recipients: [], team: 'auto', ...options }));
  const latest = () => store.get<MessageRow>('SELECT * FROM messages WHERE conversation_id=? ORDER BY seq DESC LIMIT 1', conv)!;
  const card = () => store.get<MessageRow>("SELECT * FROM messages WHERE conversation_id=? AND json_type(provenance,'$.agentRemoval')='object' ORDER BY seq DESC LIMIT 1", conv)!;
  const answer = (message: MessageRow, label: string) => ANSWER_PREFIX + '\n\n' + answerText(parseQuestions(message.body).questions, [[label]], []);
  const f = { root, store, db, cfg, broker, conv, other, req, act, send, settle, card, latest, answer, makeBroker };
  t.after(() => store.db.close());
  return f;
}

test('mads blocks are validated: unknown operations, fields and values are refused, never guessed', () => {
  const r = parseMadsBlocks('```mads\n[{"op":"lead","scope":"chat","agent":"codex"},{"op":"lead","scope":"team","agent":"codex"},{"op":"fly"},{"op":"stop","agent":"codex","now":true}]\n```\n```mads\nnot json\n```');
  assert.deepEqual(r.ops, [{ op: 'lead', scope: 'chat', agent: 'codex' }]);
  assert.deepEqual(r.invalid, ['lead: invalid scope', 'unknown operation "fly"', 'stop: unknown field now', 'a mads block is not valid JSON']);
  assert.deepEqual(parseMadsBlocks('```mads\n{"op":"workload","preset":"Prefer Codex","codexShare":60}\n```').invalid, ['workload: give preset or codexShare']);
});

test('removing an agent asks the owner on a current card in the same chat and preserves history', async t => {
  const f = fixture(t);
  await f.act({ op: 'remove', agent: 'claude' }, {}, 'codex');
  const cancelled = f.card();
  assert.equal(cancelled.sender, 'system');
  assert.ok(f.broker.pendingQuestions().some(q => q.messageId === cancelled.id));
  assert.ok(f.broker.adapters.claude);
  const confirm = (card: MessageRow) => f.answer(card, 'Remove agent');
  await assert.rejects(f.send(confirm(cancelled), { replyTo: cancelled.id, client: 'connector' }), /Answer.*in MADS chat/);
  await assert.rejects(f.send(f.answer(cancelled, 'yes'), { replyTo: cancelled.id }), /Choose Remove agent or Cancel/);
  await f.send(f.answer(cancelled, 'Cancel'), { replyTo: cancelled.id });
  await f.send(confirm(cancelled), { replyTo: cancelled.id });
  assert.match(f.latest().body, /already answered/);
  assert.ok(f.broker.adapters.claude);

  await f.act({ op: 'remove', agent: 'claude' }, {}, 'codex');
  const stale = f.card();
  await f.act({ op: 'remove', agent: 'claude' }, {}, 'codex');
  const approved = f.card();
  await f.send(confirm(approved), { replyTo: approved.id });
  assert.match(f.latest().body, /removed from MADS/);
  assert.equal(f.broker.adapters.claude, undefined);
  assert.equal(f.store.message(approved.id)?.body, approved.body);
  assert.equal(loadConfig(f.root).distribution?.providers?.includes('claude'), false);
  f.broker.addAgent('claude');
  f.broker.adapters.claude = adapter('claude');
  await f.send(confirm(stale), { replyTo: stale.id });
  assert.match(f.latest().body, /registration changed/);
  assert.ok(f.broker.adapters.claude);
});

test('the owner\'s wording is never matched, and changes need a turn the owner started in MADS', async t => {
  const f = fixture(t);
  // The owner's words go to the agent as written; MADS changes nothing by itself.
  const { runs } = f.broker.postOwnerMessage(f.conv, f.req('Set Claude model to opus'));
  await f.settle(runs);
  assert.equal(f.store.run_(runs[0])?.status, 'completed');
  assert.equal(f.broker.claudeModelPreferences(), null);
  // A connector or scheduled turn can report but not change.
  for (const client of hasPro ? ['connector', 'schedule'] as const : ['connector'] as const) {
    await f.act([{ op: 'model', scope: 'global', agent: 'claude', value: 'opus' }, { op: 'inspect', view: 'team' }], { client });
    assert.equal(f.broker.claudeModelPreferences(), null);
    assert.match(f.latest().body, /Conversation team[\s\S]*Not done \(CLAUDE.*\):\n- model: changes need a request from the owner/);
  }
  await f.act({ op: 'model', scope: 'global', agent: 'claude', value: 'opus' });
  assert.deepEqual(f.broker.claudeModelPreferences(), { model: 'opus' });
});
