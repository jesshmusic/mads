// MADS-058/MADS-066: work labels (review, research, validation, implementation), handoffs and consultation returns never
// change file access. MADS-066 removed the conversation editing switch, Plan and the per-agent chat
// modes: Claude and Codex launch edit-capable on every route unless a genuine limit applies (no folder, Privacy & Data).
// Each case checks the access the adapter was actually launched with (RunInput.write). Codex's real app-server sandbox for direct and Team review is covered in gpt.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { codexPolicyFor } from '../src/config.ts';
import type { AgentAdapter, AgentEvent, AgentId, Capabilities, RunInput } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

class Fake implements AgentAdapter {
  readonly agent: AgentId; sent: RunInput[] = []; models?: string[]; stateless?: boolean;
  get productionWorkspace(): 'project' | undefined { return this.agent === 'claude' || this.agent === 'codex' ? 'project' : undefined; }
  reply: (n: number, i: RunInput) => string = n => `${this.agent} reply ${n}`;
  constructor(agent: AgentId, stateless = false) { this.agent = agent; if (stateless) this.stateless = true; }
  async probe(): Promise<Capabilities> { return { agent: this.agent, models: this.models, available: true, streaming: true, imageInput: 'unsupported', sessionResume: 'unsupported', cancel: 'native', automatedInvocation: true, notes: [], probedAt: new Date().toISOString() }; }
  async *run(i: RunInput): AsyncIterable<AgentEvent> {
    this.sent.push(i);
    const session = this.stateless ? undefined : `${this.agent}-thread`;
    yield { type: 'started', model: 'fixture-model', providerSession: session };
    yield { type: 'completed', text: this.reply(this.sent.length, i), providerSession: session };
  }
}

const REVIEW = 'Review the parser change and report your findings.';
let k = 0;

async function setup(editing: boolean) {
  const root = tempDir('mas-access-');
  const store = closeLater(new Store(path.join(root, 'studio.db')));
  const claude = new Fake('claude'), codex = new Fake('codex'), gpt = new Fake('gpt', true);
  const project = { id: 'p', name: 'P', root, exchangePrefix: 'PT' };
  codex.models = Object.values(codexPolicyFor(project as any).purposes).map((x: any) => x.model);
  const b = new Broker(store, { projects: [project] } as any, { claude, codex, gpt }, { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') }, () => {}, () => {});
  await b.probeAll();
  assert.ok(editing, 'MADS-066: there is no read-only conversation setting');
  const conv = b.createConversation('p', 'Access');
  return { b, claude, codex, gpt, conv, store };
}
async function settle(b: Broker, conv: string) {
  for (let i = 0; i < 400; i++) {
    if (!b.store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE conversation_id = ? AND status IN ('queued','running')`, conv)!.n) return;
    await new Promise(r => setTimeout(r, 5));
  }
  throw new Error('runs did not settle');
}
const direct = (agent: 'claude' | 'codex') => ({ body: REVIEW, mode: 'direct' as const, recipients: [agent] as AgentId[], idempotencyKey: 'a' + (++k),
  ...(agent === 'codex' ? { codexMode: 'edits' as const } : { claude: { mode: 'auto' as const } }) });
const errors = (b: Broker, conv: string) => b.store.all<{ agent: string; status: string; error: string | null }>(`SELECT agent, status, error FROM runs WHERE conversation_id = ?`, conv)
  .filter(r => r.status !== 'completed').map(r => `${r.agent}: ${r.status} ${r.error ?? ''}`).join('; ');

for (const editing of [true]) {
  const label = 'default access';

  for (const agent of ['claude', 'codex'] as const) test(`${label}: direct review to ${agent} launches ${editing ? 'edit-capable' : 'read-only'}`, async () => {
    const f = await setup(editing);
    f.b.postOwnerMessage(f.conv, direct(agent)); await settle(f.b, f.conv);
    assert.equal(f[agent].sent.length, 1, errors(f.b, f.conv));
    assert.equal(f[agent].sent[0].write === true, editing);
  });

  for (const [from, to] of [['claude', 'codex']] as const)
    test(`${label}: a ${from} → ${to} review handoff keeps the conversation's access`, async () => {
      const f = await setup(editing);
      f[from].reply = n => n === 1 ? `@${to === 'codex' ? 'Codex' : 'Claude'} please review the parser change and report findings.` : 'done';
      f.b.postOwnerMessage(f.conv, direct(from)); await settle(f.b, f.conv);
      assert.equal(f[to].sent.length >= 1, true, 'handoff delivered: ' + errors(f.b, f.conv));
      assert.equal(f[to].sent[0].write === true, editing, `${to} launched for the handoff`);
    });

  for (const capability of ['implementation'])
    test(`${label}: a Team ${capability} assignment to Codex launches ${editing ? 'edit-capable' : 'read-only'}`, async () => {
      const f = await setup(editing);
      f.b.setRoutingOptions({ enabled: true, driver: 'claude', preset: 'Balanced', delegate: true });
      f.claude.reply = n => n === 1 ? '```team\n' + JSON.stringify([{ id: 'x1', agent: 'codex', capability, deliverable: 'Look at the parser change.',
        scope: ['src/parser.ts'], acceptance: 'Findings reported.', effort: 1, dependencies: [] }]) + '\n```' : 'integrated';
      f.b.postOwnerMessage(f.conv, { body: REVIEW, mode: 'direct', recipients: [], team: 'auto', idempotencyKey: 't' + (++k), client: 'web-ui' });
      await settle(f.b, f.conv);
      assert.equal(f.claude.sent[0]?.write === true, editing, 'Team lead: ' + errors(f.b, f.conv));
      // With editing OFF a review, research or validation assignment still runs, read-only. An implementation assignment
      // may instead be held for an editable workspace, but never runs with write access.
      if (editing || capability !== 'implementation') assert.ok(f.codex.sent.length >= 1, 'assignment delivered: ' + errors(f.b, f.conv));
      for (const run of f.codex.sent) assert.equal(run.write === true, editing, capability + ' assignment');
    });
}


test('GPT is never launched with write access, even with editing ON', async () => {
  const f = await setup(true);
  f.b.postOwnerMessage(f.conv, { body: REVIEW, mode: 'direct', recipients: ['gpt'], idempotencyKey: 'g' + (++k) }); await settle(f.b, f.conv);
  assert.equal(f.gpt.sent.length, 1);
  assert.notEqual(f.gpt.sent[0].write, true);
});
