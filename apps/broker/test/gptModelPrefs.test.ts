// Owner-selected GPT model and effort (Settings defaults, per-session composer choice). Fake OpenAI and mock adapters only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SignInWithChatGPT, SIWC, reportedEfforts, type Vault } from '../src/siwc.ts';
import { GptAdapter } from '../src/adapters/gpt.ts';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { queueOwner } from '../src/deliveryQueue.ts';
import { resolveGptChoice } from '../src/modelResolve.ts';
import { parseGptModelPreferences, type AgentAdapter, type AgentEvent, type Capabilities, type RunInput } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

const enc = new TextEncoder();
const frame = (e: object) => enc.encode(`data: ${JSON.stringify(e)}\n\n`);
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const MODELS = [
  { slug: 'gpt-6.3-astra', display_name: 'Astra', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }] },
  { slug: 'gpt-6.2-sol', display_name: 'Sol', visibility: 'list', supported_reasoning_levels: ['low'] },
  { slug: 'gpt-6.1-plain', display_name: 'Plain', visibility: 'list' },
];
const models = MODELS.map(m => ({ slug: m.slug, efforts: reportedEfforts(m) }));

test('reported efforts are read defensively; a model that reports none has none', () => {
  assert.deepEqual(models.map(m => m.efforts), [['low', 'medium', 'high'], ['low'], []]);
  assert.deepEqual(reportedEfforts({ supported_reasoning_levels: [{ effort: 'low' }, 'low', 5, { effort: 'BAD VALUE' }] }), ['low']);
});

test('resolveGptChoice: default changes nothing; unsupported models and efforts are refused, never substituted', () => {
  const base = 'gpt-6.3-astra';
  assert.deepEqual(resolveGptChoice(models, undefined, base), { model: undefined, ok: true });
  assert.deepEqual(resolveGptChoice(models, { model: 'default', effort: 'default' }, base), { model: undefined, ok: true });
  assert.deepEqual(resolveGptChoice(models, { effort: 'high' }, base), { model: undefined, effort: 'high', ok: true });
  assert.deepEqual(resolveGptChoice(models, { model: 'gpt-6.2-sol', effort: 'low' }, base), { model: 'gpt-6.2-sol', effort: 'low', ok: true });
  assert.equal(resolveGptChoice(models, { model: 'gpt-6.2-sol', effort: 'high' }, base).ok, false);
  assert.equal(resolveGptChoice(models, { model: 'gpt-9' }, base).ok, false);
  assert.match(resolveGptChoice(models, { model: 'gpt-6.1-plain', effort: 'low' }, base).reason!, /doesn't report reasoning effort levels/);
  assert.equal(resolveGptChoice(models, { effort: 'xhigh' }, base).ok, false);
});

test('GPT preferences parse and reject malformed values', () => {
  assert.deepEqual(parseGptModelPreferences({ model: 'gpt-6.3-astra', effort: 'low' }), { model: 'gpt-6.3-astra', effort: 'low' });
  assert.throws(() => parseGptModelPreferences({ model: '--bad' }), /GPT/);
  assert.throws(() => parseGptModelPreferences({ mode: 'auto' }));
});

function signedIn() {
  const dir = tempDir('mads-gptpref-');
  fs.writeFileSync(path.join(dir, 'registration.json'), JSON.stringify({ hostId: 'urn:uuid:00000000-0000-4000-8000-000000000000', clientId: 'oaiapp_test' }));
  const v: any = { kind: 'memory', data: JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: Date.now() + 3600_000, scope: `openid offline_access ${SIWC.planScope}`, account: {} }) };
  v.load = async () => v.data; v.save = async (t: string) => { v.data = t; }; v.clear = async () => { v.data = undefined; };
  const bodies: any[] = [];
  const fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url === `${SIWC.api}/models`) return json({ models: MODELS });
    if (url === `${SIWC.api}/responses`) { bodies.push(JSON.parse(init.body));
      return new Response(new ReadableStream({ start(c) { c.enqueue(frame({ type: 'response.output_text.delta', delta: 'ok' }));
        c.enqueue(frame({ type: 'response.completed', response: { model: 'gpt-6.3-astra', usage: {} } })); c.close(); } })); }
    return json({});
  }) as typeof globalThis.fetch;
  return { siwc: new SignInWithChatGPT(dir, { fetch, vault: v as Vault }), bodies };
}
const run = async (adapter: GptAdapter, over: Partial<RunInput>) => {
  const out: AgentEvent[] = [];
  const root = tempDir('mads-gptpref-proj-');
  for await (const e of adapter.run({ runId: 'r', conversationId: 'c', projectRoot: root, agentCwd: root, prompt: 'hi', developerInstructions: 'ROLE', ...over }, new AbortController().signal)) out.push(e);
  return out;
};

test('the GPT request carries the chosen model and reasoning effort; Default sends neither', async () => {
  const { siwc, bodies } = signedIn();
  const a = new GptAdapter(siwc);
  await run(a, {});
  assert.equal(bodies[0].model, 'gpt-6.3-astra'); assert.equal(bodies[0].reasoning, undefined);
  const ev = await run(a, { model: 'gpt-6.2-sol', effort: 'low' });
  assert.deepEqual([bodies[1].model, bodies[1].reasoning], ['gpt-6.2-sol', { effort: 'low' }]);
  assert.deepEqual((ev.find(e => e.type === 'started') as any).requested, { model: 'gpt-6.2-sol', effort: 'low' });
  await run(a, { effort: 'high' });
  assert.deepEqual([bodies[2].model, bodies[2].reasoning], ['gpt-6.3-astra', { effort: 'high' }]);
});

test('an unsupported GPT pick sends nothing to OpenAI and says why', async () => {
  const { siwc, bodies } = signedIn();
  const a = new GptAdapter(siwc);
  for (const over of [{ model: 'gpt-9' }, { model: 'gpt-6.2-sol', effort: 'high' }, { effort: 'xhigh' }, { model: 'gpt-6.1-plain', effort: 'low' }]) {
    const ev = await run(a, over);
    assert.equal(ev.at(-1)!.type, 'failed', JSON.stringify(over));
  }
  assert.equal(bodies.length, 0);
});

class GptFixture implements AgentAdapter {
  readonly agent = 'gpt' as const; readonly stateless = true; sent: RunInput[] = [];
  async probe(): Promise<Capabilities> {
    return { agent: 'gpt', available: true, models: models.map(m => m.slug), modelConfigurations: models.map(m => ({ model: m.slug, efforts: m.efforts, selectable: false })),
      streaming: true, imageInput: 'unsupported', sessionResume: 'unsupported', cancel: 'native', automatedInvocation: true, notes: [], probedAt: new Date().toISOString() };
  }
  async *run(i: RunInput): AsyncIterable<AgentEvent> { this.sent.push(i); yield { type: 'started', model: i.model, effort: i.effort }; yield { type: 'completed', text: 'ok' }; }
}

test('owner defaults and the session choice reach the adapter input; reset returns to Default', async () => {
  const root = tempDir('mads-gptpref-b-');
  const proj = path.join(root, 'proj'); fs.mkdirSync(proj, { recursive: true });
  const project = { id: 'p', name: 'P', root: proj, exchangePrefix: 'PT' };
  const store = closeLater(new Store(path.join(root, 'db')));
  const gpt = new GptFixture();
  const b = new Broker(store, { projects: [project] } as any, { gpt }, { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') }, () => {}, () => {});
  await b.probeAll();
  const conv = b.createConversation('p', 'Chat');
  const ask = async (n: number) => {
    queueOwner(b, conv, { body: 'hello ' + n, recipients: ['gpt'], mode: 'direct', idempotencyKey: 'k' + n });
    for (let i = 0; i < 200 && (gpt.sent.length < n || b.store.all("SELECT 1 FROM runs WHERE status IN ('queued','running')").length); i++) await new Promise(r => setTimeout(r, 10));
  };
  await ask(1);
  assert.deepEqual([gpt.sent[0].model, gpt.sent[0].effort], [undefined, undefined], 'default keeps current behavior');
  b.setGptModelPreferences({ preferences: { model: 'gpt-6.2-sol', effort: 'low' } });
  await ask(2);
  assert.deepEqual([gpt.sent[1].model, gpt.sent[1].effort], ['gpt-6.2-sol', 'low']);
  b.setGptModelPreferences({ conversation: conv, preferences: { model: 'gpt-6.3-astra' } });
  await ask(3);
  assert.deepEqual([gpt.sent[2].model, gpt.sent[2].effort], ['gpt-6.3-astra', 'low'], 'the session choice wins field by field');
  b.setGptModelPreferences({ conversation: conv, preferences: { model: null } });
  assert.deepEqual(b.gptModelPreferences(conv), {});
  b.setGptModelPreferences({ preferences: { model: 'default', effort: 'default' } });
  await ask(4);
  assert.deepEqual([gpt.sent[3].model, gpt.sent[3].effort], [undefined, undefined]);
  assert.deepEqual(b.codexModelPreferences(), null, 'Codex preferences are separate');
});
