// A reply continues in a new bubble once something newer is posted below it. Mock agent only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Store, type MessageRow } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { replyText } from '../src/segments.ts';
import type { AgentAdapter, AgentEvent, Capabilities } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

/** An agent the test drives one event at a time. */
function scripted() {
  const queue: AgentEvent[] = []; let wake: (() => void) | undefined;
  const agent: AgentAdapter = {
    agent: 'claude',
    async probe(): Promise<Capabilities> {
      return { agent: 'claude', available: true, streaming: true, imageInput: 'unsupported', sessionResume: 'verified', cancel: 'native', automatedInvocation: true, notes: [], probedAt: new Date().toISOString() };
    },
    async *run() {
      for (;;) {
        while (queue.length) { const e = queue.shift()!; yield e; if (e.type === 'completed' || e.type === 'failed') return; }
        await new Promise<void>(r => { wake = r; });
      }
    },
  };
  return { agent, emit: (e: AgentEvent) => { queue.push(e); wake?.(); } };
}

const settle = () => new Promise(r => setTimeout(r, 260));   // past the 200 ms delta buffer

async function setup() {
  const root = tempDir('mas-seg-');
  const store = closeLater(new Store(path.join(root, 'studio.db')));
  const claude = scripted(), events: string[] = [];
  const broker = new Broker(store, { projects: [{ id: 'p', name: 'P', root, exchangePrefix: 'PT' }] }, { claude: claude.agent },
    { handoff: path.join(root, 'h'), imports: path.join(root, 'i') }, (_c: string, _s: number, type: string) => events.push(type), () => {});
  const conv = broker.createConversation('p', 'T');
  broker.postOwnerMessage(conv, { body: 'do a thing', recipients: ['claude'], mode: 'direct', idempotencyKey: 'k1' });
  await settle();
  const say = async (text: string) => { claude.emit({ type: 'delta', text }); await settle(); };
  const post = (body: string) => store.insertMessage({ conversationId: conv, sender: 'owner', recipients: [], status: 'completed', body });
  const finish = async (text: string) => { claude.emit({ type: 'completed', text }); await settle(); };
  const chat = () => store.all<MessageRow>('SELECT * FROM messages WHERE conversation_id=? ORDER BY seq', conv);
  const bodies = () => chat().map(m => m.body || broker.partials.get(m.id) || '');
  const discard = (length: number) => claude.emit({ type: 'discarded', length });
  return { broker, say, post, finish, chat, bodies, events, discard };
}

test('text written after a newer message appears below it, and the whole reply stays one reply', async () => {
  const t = await setup();
  await t.say('Looking at it.\n\n');
  t.post('a clarification');
  await t.say('Got it.');
  assert.deepEqual(t.bodies(), ['do a thing', 'Looking at it.', 'a clarification', 'Got it.']);
  t.post('and another');
  await t.say('\n\nDone.');
  await t.finish('Looking at it.\n\nGot it.\n\nDone.');
  assert.deepEqual(t.bodies(), ['do a thing', 'Looking at it.', 'a clarification', 'Got it.', 'and another', 'Done.']);
  const last = t.chat().at(-1)!;
  assert.equal(last.status, 'completed');
  assert.equal(replyText(last), 'Looking at it.\n\nGot it.\n\nDone.');
  assert.ok(t.events.includes('message.split'));
});

test('the paragraph being written finishes where it is', async () => {
  const t = await setup();
  await t.say('The first half');
  t.post('hello');
  await t.say(' and the second half.');
  assert.deepEqual(t.bodies(), ['do a thing', 'The first half and the second half.', 'hello']);
  await t.say('\n\nNext.');
  assert.deepEqual(t.bodies(), ['do a thing', 'The first half and the second half.', 'hello', 'Next.']);
});

test('a code block is closed above and reopened below', async () => {
  const t = await setup();
  await t.say('Code:\n\n```js\nconst a = 1;\n');
  t.post('hm');
  await t.say('const b = 2;\n');
  await t.say('const c = 3;\n```');
  assert.deepEqual(t.bodies(), ['do a thing', 'Code:\n\n```js\nconst a = 1;\n```', 'hm', '```js\nconst b = 2;\nconst c = 3;\n```']);
});

test('a question block is never cut in two', async () => {
  const t = await setup();
  await t.say('```question\n{"question":\n');
  t.post('hm');
  await t.say('"Which?"}\n```');
  assert.equal(t.bodies().length, 3);
});

test('a reply that has not written yet posts below what arrived while it was thinking', async () => {
  const t = await setup();
  t.post('one more thing');
  await t.say('On it.');
  assert.deepEqual(t.bodies(), ['do a thing', 'one more thing', 'On it.']);
});

test('a final answer that is only part of the stream keeps the commentary above (Codex)', async () => {
  const t = await setup();
  await t.say('I will look.\n\n');
  t.post('check Windows too');
  await t.say('Still looking.\n\nFixed.');
  await t.finish('Fixed.');
  assert.deepEqual(t.bodies(), ['do a thing', 'I will look.', 'check Windows too', 'Fixed.']);
});

test('an answer with notes between its parts is not repeated, and CRLF text still splits', async () => {
  const t = await setup();
  await t.say('Looking first.\r\n\r\n');
  t.post('x');
  await t.say('Answer one.\n\n');
  t.post('y');
  await t.say('Still checking.\n\nAnswer two.');
  await t.finish('Answer one.\n\nAnswer two.');
  assert.deepEqual(t.bodies(), ['do a thing', 'Looking first.', 'x', 'Answer one.', 'y', 'Answer two.']);
});

test('a draft the provider abandons is removed, including what had already split off (Codex)', async () => {
  const t = await setup();
  await t.say('Kept notes.\n\n');
  await t.say('Draft one.');
  t.post('quick question');
  await t.say('\n\nDraft two.');
  assert.equal(t.bodies().length, 4);
  t.discard('Draft one.\n\nDraft two.'.length);
  await settle();
  await t.say('Rewrite.');
  await t.finish('Rewrite.');
  assert.deepEqual(t.bodies(), ['do a thing', 'Kept notes.', 'quick question', 'Rewrite.']);
});

test('nothing new after a newer message means no new bubble', async () => {
  const t = await setup();
  await t.say('All done.');
  t.post('thanks');
  await t.finish('All done.');
  assert.deepEqual(t.bodies(), ['do a thing', 'All done.', 'thanks']);
});
