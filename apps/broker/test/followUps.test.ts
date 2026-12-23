// Send now puts any owner message into the running turn: replies, quotations, files and several agents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { deliverOwner, promoteOwner, queueOwner } from '../src/deliveryQueue.ts';
import type { AgentAdapter, AgentEvent, AgentId, AttachmentRef, Capabilities, PostMessage } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** An agent that keeps answering until released, and records what enters its turn. */
function busyAgent(id: AgentId) {
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  const got: { body: string; now: boolean; images?: AttachmentRef[] }[] = [];
  const state = { accept: true, runs: 0 };
  const adapter: AgentAdapter = {
    agent: id, delivery: id === 'claude' ? 'priority' : 'steer',
    async probe(): Promise<Capabilities> {
      return { agent: id, available: true, streaming: true, imageInput: 'verified', sessionResume: 'verified', cancel: 'native', automatedInvocation: true, notes: [], models: ['gpt-6.2-astra', 'gpt-6.2-sol'], generation: 1, probedAt: new Date().toISOString() };
    },
    async *run(input): AsyncIterable<AgentEvent> {
      state.runs++;
      input.onSteer?.(async (body, now, images) => { got.push({ body, now, images }); return state.accept; });
      await gate;
      yield { type: 'completed', text: `${id} done`, providerSession: id };
    },
  };
  return { adapter, got, state, release };
}

const until = async (ok: () => boolean) => { for (let i = 0; i < 400; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 5)); } throw new Error('condition not met'); };

async function setup(...busy: AgentId[]) {
  const root = tempDir('mas-follow-');
  const store = closeLater(new Store(path.join(root, 'studio.db')));
  const claude = busyAgent('claude'), codex = busyAgent('codex');
  const b = new Broker(store, { projects: [{ id: 'p', name: 'P', root, exchangePrefix: 'PT' }] }, { claude: claude.adapter, codex: codex.adapter },
    { handoff: path.join(root, 'h'), imports: path.join(root, 'i') }, () => {}, () => {});
  const conv = b.createConversation('p', 'T');
  for (const a of busy) b.postOwnerMessage(conv, { body: 'long work for ' + a, recipients: [a], mode: 'direct', idempotencyKey: 'start-' + a });
  await until(() => busy.every(a => [...b.liveInputs.keys()].some(id => b.store.run_(id)?.agent === a)));
  const req = (o: Partial<PostMessage>): PostMessage => ({ body: 'look at this', recipients: ['claude'], mode: 'direct', idempotencyKey: 'follow-up', client: 'web-ui', ...o });
  const rows = () => store.all<any>('SELECT * FROM messages WHERE conversation_id=? ORDER BY seq', conv);
  const end = async () => { claude.release(); codex.release(); await until(() => !store.get("SELECT 1 FROM runs WHERE status IN ('queued','running')")); };
  return { b, conv, claude, codex, req, rows, end };
}

test('files enter the running turn: the image itself and the text of a text file', async () => {
  const t = await setup('claude');
  const image = t.b.saveAttachment(t.conv, 'shot.png', PNG), notes = t.b.saveAttachment(t.conv, 'notes.txt', Buffer.from('the build number is 42'));
  assert.deepEqual(await deliverOwner(t.b, t.conv, t.req({ attachments: [image.id, notes.id] }), true), { queued: false });
  assert.equal(t.claude.got.length, 1);
  assert.equal(t.claude.got[0].now, true);
  assert.match(t.claude.got[0].body, /^look at this[\s\S]*the build number is 42/);
  assert.deepEqual(t.claude.got[0].images?.map(f => f.name), ['shot.png']);
  const saved = JSON.parse(t.rows().at(-1).provenance);
  assert.ok(saved.steeredInto);
  assert.deepEqual(saved.attachments.map((a: any) => a.name), ['shot.png', 'notes.txt'], 'the chat shows the files');
  assert.equal(t.claude.state.runs, 1, 'no second turn');
  await t.end();
});

test('a reply carries the message it answers, and a quotation stays marked as no new authorization', async () => {
  const t = await setup('claude');
  const other = t.b.store.insertMessage({ conversationId: t.conv, sender: 'codex', recipients: ['owner'], status: 'completed', body: 'The parser drops tabs.' });
  await deliverOwner(t.b, t.conv, t.req({ body: 'Fix that too', replyTo: other.id }), true);
  assert.match(t.claude.got[0].body, /replying to CODEX message \d+[\s\S]*The parser drops tabs\.[\s\S]*Fix that too$/);
  assert.equal(t.rows().at(-1).reply_to, other.id);
  await deliverOwner(t.b, t.conv, t.req({ body: 'The parser drops tabs.', quoteSource: other.id, idempotencyKey: 'follow-up-2' }), true);
  assert.match(t.claude.got[1].body, /does not represent new owner authorization/);
  assert.equal(JSON.parse(t.rows().at(-1).provenance).quoteSource, other.id);
  await t.end();
});

test('Send now for two busy agents reaches both turns and shows once in the chat', async () => {
  const t = await setup('claude', 'codex');
  const before = t.rows().length;
  const req = t.req({ recipients: ['claude', 'codex'], mode: 'independent' });
  assert.equal(queueOwner(t.b, t.conv, req).queued, true, 'a normal send waits');
  assert.deepEqual(await promoteOwner(t.b, t.conv, req.idempotencyKey), { queued: false });
  assert.deepEqual([t.claude.got.length, t.codex.got.length], [1, 1]);
  const added = t.rows().slice(before);
  assert.equal(added.length, 1);
  assert.deepEqual(JSON.parse(added[0].recipients).sort(), ['claude', 'codex']);
  assert.equal(t.b.ownerQueue().length, 0);
  await deliverOwner(t.b, t.conv, req, true);
  assert.equal(t.rows().length, before + 1, 'a repeated request sends nothing');
  await t.end();
  assert.deepEqual([t.claude.state.runs, t.codex.state.runs], [1, 1], 'neither agent answers it again in a new turn');
});

test('Send now for a busy and a free agent: one joins its turn, the other starts', async () => {
  const t = await setup('claude');
  assert.deepEqual(await deliverOwner(t.b, t.conv, t.req({ recipients: ['claude', 'codex'], mode: 'independent' }), true), { queued: false });
  assert.equal(t.claude.got.length, 1);
  await until(() => t.codex.state.runs === 1);
  await t.end();
});

test('an agent that cannot take it keeps its own place in line, with the reason, and does not delay the other', async () => {
  const t = await setup('claude', 'codex');
  t.codex.state.accept = false;
  const sent = await deliverOwner(t.b, t.conv, t.req({ recipients: ['claude', 'codex'], mode: 'independent' }), true);
  assert.equal(sent.queued, true);
  assert.match(sent.why!, /^CODEX: /);
  assert.equal(t.claude.got.length, 1);
  assert.deepEqual(t.b.ownerQueue().map(q => q.req.recipients), [['codex']]);
  await deliverOwner(t.b, t.conv, t.req({ recipients: ['claude', 'codex'], mode: 'independent' }), true);
  assert.equal(t.claude.got.length, 1, 'a repeated request does not reach Claude twice');
  await t.end();
  await until(() => t.codex.state.runs === 2);
});
