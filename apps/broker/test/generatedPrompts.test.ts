// Generated prompts across routes carry no professional conventions of their own: for a sole agent,
// a folderless research project and a creative project, what MADS itself writes (technical instructions and operational
// facts) contains no software-engineering, source-control, review or planning requirements. Guidance text is the
// customer's and is delivered as written. Mock adapters only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { setAccess } from '../src/privacy.ts';
import type { AgentAdapter, AgentEvent, AgentId, Capabilities, RunInput } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

class Fake implements AgentAdapter {
  readonly agent: AgentId; sent: RunInput[] = [];
  constructor(agent: AgentId) { this.agent = agent; }
  async probe(): Promise<Capabilities> {
    return { agent: this.agent, available: true, streaming: true, imageInput: 'unsupported', sessionResume: 'verified', cancel: 'native', automatedInvocation: true, notes: [], models: ['m'], generation: 1, probedAt: new Date().toISOString() };
  }
  async *run(input: RunInput): AsyncIterable<AgentEvent> {
    this.sent.push(input);
    yield { type: 'started', model: 'fixture-model', providerSession: this.agent + '-thread' };
    yield { type: 'completed', text: 'ok', providerSession: this.agent + '-thread' };
  }
}
function setup(agents: AgentId[], folderless: boolean) {
  const root = tempDir('mas-prompts-');
  const store = closeLater(new Store(path.join(root, 'studio.db')));
  const fakes = Object.fromEntries(agents.map(a => [a, new Fake(a)])) as Record<string, Fake>;
  const cfg = { projects: [{ id: 'p', name: 'P', root, exchangePrefix: 'PT', ...(folderless ? { folderless: true } : {}) }] };
  const broker = new Broker(store, cfg as any, fakes, { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') }, () => {}, () => {});
  return { broker, fakes, conv: broker.createConversation('p', 'T') };
}
const idle = async (b: Broker, conv: string) => {
  for (let i = 0; i < 300; i++) {
    if (!b.store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE conversation_id = ? AND status IN ('queued','running')`, conv)!.n) return;
    await new Promise(r => setTimeout(r, 5));
  }
  throw new Error('runs did not settle');
};
let k = 0;
const ask = async (b: Broker, conv: string, to: AgentId, body: string) => {
  b.postOwnerMessage(conv, { body, recipients: [to], mode: 'direct', idempotencyKey: `g${++k}` }); await idle(b, conv);
};
/** Everything MADS wrote for a turn besides the owner's words: instructions and per-turn context. */
const written = (i: RunInput) => [i.developerInstructions, i.turnContext].filter(Boolean).join('\n');

// What a customer who is not writing software, or not using source control, must never be told by MADS itself.
const CONVENTIONS: [string, RegExp][] = [
  ['source control', /\b(git|perforce|commits?|committing|changelists?|pull requests?|push(?:es|ing)?|submit(?:ting)?|uncommitted)\b/i],
  ['review process', /\b(code review|independent review|reviewer|review (?:request|round)|approve(?:d|s)? (?:the )?(?:change|diff))\b/i],
  ['planning and estimates', /\b(plan before|short plan|estimates?|story points?|effort points?|workload points?|acceptance criteria|definition of done)\b/i],
  ['testing', /\b(unit tests?|run (?:the )?tests|regression test|test suite)\b/i],
  ['engineering roles', /\b(implementation engineer|lead engineer|software engineer)\b/i],
];
function assertNoConventions(label: string, text: string) {
  for (const [name, re] of CONVENTIONS) {
    const hit = re.exec(text);
    assert.ok(!hit, `${label}: generated text mentions ${name}: ...${hit ? text.slice(Math.max(0, hit.index - 60), hit.index + 60) : ''}...`);
  }
}

test('sole agent in a folder project: MADS writes technical instructions only, no engineering process', async () => {
  const { broker, fakes, conv } = setup(['claude'], false);
  await ask(broker, conv, 'claude', 'Please summarize the situation.');
  const text = written(fakes.claude.sent[0]);
  assert.match(text, /You are claude in Multi-Agent Development Studio/, 'the technical identity is present');
  assertNoConventions('claude direct', text);
  assert.doesNotMatch(text, /Team guidance from MADS\.md/, 'no hidden guidance when the document has none');
});

test('folderless research project: no source control, planning or review text; the withheld folder is never named', async () => {
  const { broker, fakes, conv } = setup(['gpt'], true);
  setAccess(broker, 'p', { agent: 'gpt', share: true, files: false, web: true });
  await ask(broker, conv, 'gpt', 'What do the supplied articles say about bees?');
  const sent = fakes.gpt.sent[0];
  assertNoConventions('gpt folderless', written(sent));
  assert.doesNotMatch(written(sent), /list_files|read_file|find_files/, 'no file tools are described when none are granted');
  assert.equal(sent.fileTools, undefined);
});

test('creative project with customized guidance: the guidance is delivered as written and MADS adds no process', async () => {
  const { broker, fakes, conv } = setup(['claude', 'gpt'], true);
  broker.ownerDocument('p', { text: '# P\n\n## Team guidance\nKeep the tone warm. Offer two alternatives for each chorus.\n', expected: broker.projectDocument('p').revision });
  await ask(broker, conv, 'claude', 'Draft a verse about autumn.');
  await ask(broker, conv, 'gpt', 'Suggest a bridge.');
  for (const f of [fakes.claude, fakes.gpt]) {
    const text = written(f.sent[0]);
    assert.match(text, /Keep the tone warm/, f.agent);
    // Only the customer's own sentence may contain the word "alternatives"; MADS's text stays free of conventions.
    assertNoConventions(f.agent, text.replace(/Team guidance from MADS\.md\n[\s\S]*?Offer two alternatives for each chorus\./, ''));
  }
});

test('hand-off and Team assignment text written by MADS carries no effort, acceptance or review requirement', async () => {
  const { teamInstructions } = await import('../src/team.ts');
  assertNoConventions('team instructions', teamInstructions.replace(/Optional: dependencies[^.]*\./, ''));
  assert.doesNotMatch(teamInstructions, /acceptance|effort \(/i);
  const { MADS_BLOCK_GUIDE } = await import('../src/madsBlock.ts');
  assertNoConventions('mads block guide', MADS_BLOCK_GUIDE);
});
