// Owner-selected Codex model and effort (Settings defaults, per-session composer choice). Mock adapters only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { queueOwner } from '../src/deliveryQueue.ts';
import { resolveCodexChoice } from '../src/modelResolve.ts';
import { parseCodexModelPreferences, type AgentAdapter, type AgentEvent, type Capabilities, type ModelConfiguration, type RunInput } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

const policy = { model: 'big', effort: 'medium' };
const configs: ModelConfiguration[] = [
  { model: 'big', efforts: ['low', 'medium', 'high'], selectable: true },
  { model: 'small', efforts: ['low', 'medium'], selectable: true },
  { model: 'tiny', efforts: ['low'], selectable: true },
];

test('resolveCodexChoice: default keeps the policy, owner fields override, unsupported pairs are reported', () => {
  assert.deepEqual(resolveCodexChoice(configs, undefined, policy), { model: 'big', effort: 'medium', ok: true });
  assert.deepEqual(resolveCodexChoice(configs, { model: 'default', effort: 'default' }, policy), { model: 'big', effort: 'medium', ok: true });
  assert.deepEqual(resolveCodexChoice(configs, { model: 'small' }, policy), { model: 'small', effort: 'medium', ok: true });
  assert.deepEqual(resolveCodexChoice(configs, { effort: 'low' }, policy), { model: 'big', effort: 'low', ok: true });
  assert.deepEqual(resolveCodexChoice(configs, { model: 'tiny', effort: 'low' }, policy), { model: 'tiny', effort: 'low', ok: true });
  // tiny cannot run the policy's medium effort, and high is not offered by small: reported, never silently changed.
  assert.equal(resolveCodexChoice(configs, { model: 'tiny' }, policy).ok, true);
  assert.equal(resolveCodexChoice(configs, { model: 'tiny' }, policy).effort, 'low');
  assert.equal(resolveCodexChoice(configs, { model: 'small', effort: 'high' }, policy).ok, false);
  assert.equal(resolveCodexChoice(configs, { model: 'nope' }, policy).ok, false);
  // An effort the policy model cannot run needs a model pick too.
  const narrow = [{ model: 'big', efforts: ['medium'], selectable: true }, { model: 'small', efforts: ['low'], selectable: true }];
  assert.equal(resolveCodexChoice(narrow, { effort: 'low' }, policy).ok, false);
  // No discovery: the choice is passed through for the adapter to verify.
  assert.deepEqual(resolveCodexChoice(undefined, { model: 'small' }, policy), { model: 'small', effort: 'medium', ok: true });
});

test('Codex preferences parse and reject malformed values', () => {
  assert.deepEqual(parseCodexModelPreferences({ model: 'gpt-5.1-codex', effort: 'low' }), { model: 'gpt-5.1-codex', effort: 'low' });
  assert.deepEqual(parseCodexModelPreferences({ model: 'default' }), { model: 'default' });
  assert.throws(() => parseCodexModelPreferences({ model: '--bad' }));
  assert.throws(() => parseCodexModelPreferences({ mode: 'auto' }));
  assert.throws(() => parseCodexModelPreferences([]));
});

class CodexFixture implements AgentAdapter {
  readonly agent = 'codex' as const; sent: RunInput[] = [];
  async probe(): Promise<Capabilities> {
    return { agent: 'codex', available: true, models: configs.map(c => c.model), modelConfigurations: configs, streaming: true, imageInput: 'unsupported',
      sessionResume: 'unsupported', cancel: 'native', automatedInvocation: true, notes: [], probedAt: new Date().toISOString() };
  }
  async *run(i: RunInput): AsyncIterable<AgentEvent> {
    this.sent.push(i);
    yield { type: 'started', model: i.model, effort: i.effort };
    yield { type: 'completed', text: 'ok' };
  }
}

async function setup() {
  const root = tempDir('mads-codexpref-');
  const proj = path.join(root, 'proj'); fs.mkdirSync(proj, { recursive: true });
  const project = { id: 'p', name: 'P', root: proj, exchangePrefix: 'PT', collabConfig: 'policy.json' };
  fs.writeFileSync(path.join(proj, project.collabConfig), JSON.stringify({ codex_model_policy: { purposes: { routine: policy } } }));
  const store = closeLater(new Store(path.join(root, 'db')));
  const codex = new CodexFixture();
  const b = new Broker(store, { projects: [project] } as any, { codex }, { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') }, () => {}, () => {});
  await b.probeAll();
  const conv = b.createConversation('p', 'Chat');
  const ask = async (n: string) => {
    queueOwner(b, conv, { body: 'hello ' + n, recipients: ['codex'], mode: 'direct', idempotencyKey: n });
    for (let i = 0; i < 200 && (codex.sent.length < Number(n) || b.store.all("SELECT 1 FROM runs WHERE status IN ('queued','running')").length); i++) await new Promise(r => setTimeout(r, 10));
  };
  return { b, codex, conv, ask };
}

test('the adapter payload carries the owner\'s Codex model and effort; reset returns to the project policy', async () => {
  const { b, codex, conv, ask } = await setup();
  await ask('1');
  assert.deepEqual([codex.sent[0].model, codex.sent[0].effort], ['big', 'medium'], 'default = project policy');
  b.setCodexModelPreferences({ preferences: { model: 'small', effort: 'low' } });
  await ask('2');
  assert.deepEqual([codex.sent[1].model, codex.sent[1].effort], ['small', 'low'], 'global default');
  b.setCodexModelPreferences({ conversation: conv, preferences: { model: 'tiny' } });
  await ask('3');
  assert.deepEqual([codex.sent[2].model, codex.sent[2].effort], ['tiny', 'low'], 'the session choice wins field by field');
  b.setCodexModelPreferences({ conversation: conv, preferences: { model: null } });
  assert.deepEqual(b.codexModelPreferences(conv), {});
  b.setCodexModelPreferences({ preferences: { model: 'default', effort: 'default' } });
  await ask('4');
  assert.deepEqual([codex.sent[3].model, codex.sent[3].effort], ['big', 'medium']);
});

test('an unsupported owner pair starts nothing and says why', async () => {
  const { b, codex, conv } = await setup();
  b.setCodexModelPreferences({ preferences: { model: 'small', effort: 'high' } });
  queueOwner(b, conv, { body: 'hi', recipients: ['codex'], mode: 'direct', idempotencyKey: 'x' });
  for (let i = 0; i < 100 && !b.store.get("SELECT 1 FROM runs WHERE status = 'failed'"); i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(codex.sent.length, 0);
  const failed = b.store.get<any>("SELECT * FROM runs WHERE status = 'failed'");
  assert.match(JSON.stringify(failed), /Unsupported model or reasoning effort/);
});

test('per-task "Inherit" resolves the owner\'s Settings default over the project policy', async () => {
  const { b } = await setup();
  assert.deepEqual(b.modelLaunchDefaults('p', 'codex')[0], { model: 'big', effort: 'medium' });
  b.setCodexModelPreferences({ preferences: { model: 'small', effort: 'low' } });
  assert.deepEqual(b.modelLaunchDefaults('p', 'codex')[0], { model: 'small', effort: 'low' });
  b.setCodexModelPreferences({ preferences: { model: 'small', effort: 'high' } });   // unsupported pair: falls back to the policy
  assert.deepEqual(b.modelLaunchDefaults('p', 'codex')[0], { model: 'big', effort: 'medium' });
});
