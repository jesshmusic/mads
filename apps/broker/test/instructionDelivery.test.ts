// Instruction delivery: the shared guidance reaches every agent through every route, in the payload
// each provider actually receives. Adapter tests assert the outgoing request; broker tests assert what each route builds.
// Mock transports only: nothing here reaches a provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { ClaudeAdapter } from '../src/adapters/claude.ts';
import { CodexAdapter } from '../src/adapters/codex.ts';
import { GptAdapter } from '../src/adapters/gpt.ts';
import { SignInWithChatGPT, SIWC, type Vault } from '../src/siwc.ts';
import { GUIDANCE_LIMIT, memorySection } from '../src/projectMemory.ts';
import { guidanceDelivery, memoryReader, sharedMemoryInstructions } from '../src/instructionDelivery.ts';
import { FACTORY_MADS_MD } from '../src/defaultGuidance.ts';
import type { AgentAdapter, AgentEvent, AgentId, Capabilities, RunInput } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

const collect = async (it: AsyncIterable<AgentEvent>) => { const out: AgentEvent[] = []; for await (const e of it) out.push(e); return out; };
const base = (over: Partial<RunInput> = {}): RunInput => ({ runId: 'run-1', conversationId: 'c', projectRoot: process.cwd(), agentCwd: process.cwd(),
  prompt: 'the request', developerInstructions: 'Team guidance from MADS.md\nSENTINEL-GUIDANCE', model: 'test-model', effort: 'medium', ...over });

// ---------- Provider payloads ----------

test('Claude: the instructions reach the CLI as the system-prompt file on a new and on a resumed session', async () => {
  for (const providerSession of [undefined, 'earlier-session']) {
    const adapter = new ClaudeAdapter() as any;
    const seen: { file: string; text: string; session?: string }[] = [];
    adapter.resolve = () => 'stub-claude';
    adapter.runTurn = async function* (_exe: string, turn: RunInput, _s: AbortSignal, systemFile?: string) {
      seen.push({ file: systemFile!, text: fs.readFileSync(systemFile!, 'utf8'), session: turn.providerSession });
      yield { type: 'completed', text: 'ok', providerSession: 'session' };
    };
    await collect(adapter.run(base({ providerSession }), new AbortController().signal));
    assert.equal(seen.length, 1);
    assert.match(seen[0].text, /SENTINEL-GUIDANCE/);
    assert.equal(seen[0].session, providerSession);
    assert.ok(!fs.existsSync(seen[0].file), 'the temporary file is removed');
  }
  const args = ClaudeAdapter.args('earlier-session', 'x', 'm', false, [], 'low', false, 'guidance.md');
  assert.deepEqual(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2), ['--resume', 'earlier-session']);
  assert.deepEqual(args.slice(args.indexOf('--append-system-prompt-file'), args.indexOf('--append-system-prompt-file') + 2), ['--append-system-prompt-file', 'guidance.md']);
  assert.ok(!ClaudeAdapter.args(undefined, undefined, 'm').includes('--append-system-prompt'), 'no instructions, no flag');
});

function codex(input: RunInput, resumeFails = false) {
  const a = new CodexAdapter(() => ['test-model']) as any;
  const calls: { method: string; params: any }[] = [];
  const notify = (method: string, params: object) => a.onLine(JSON.stringify({ method, params: { threadId: 'thread', ...params } }));
  a.ensure = async () => {}; a.probedGeneration = a.generation;
  a.request = async (method: string, params: any) => {
    calls.push({ method, params });
    switch (method) {
      case 'mcpServerStatus/list': return { data: [] };
      case 'plugin/installed': return { marketplaces: [] };
      case 'thread/resume': if (resumeFails) throw new Error('gone');   // falls through
      case 'thread/start':
        return { thread: { id: 'thread' }, model: input.model, cwd: params.cwd, approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false } };
      case 'turn/start':
        notify('item/completed', { turnId: '1', item: { type: 'agentMessage', phase: 'final_answer', text: 'ok' } });
        notify('turn/completed', { turn: { id: '1', status: 'completed' } });
        return { turn: { id: '1' } };
      default: return {};
    }
  };
  return { a, calls };
}

test('Codex: thread/start, thread/resume and the new thread after a failed resume all carry the instructions', async () => {
  const fresh = codex(base());
  await collect(fresh.a.run(base(), new AbortController().signal));
  assert.match(fresh.calls.find(c => c.method === 'thread/start')!.params.developerInstructions, /SENTINEL-GUIDANCE/);

  const edited = base({ providerSession: 'thread', developerInstructions: 'EDITED-GUIDANCE' });
  const resumed = codex(edited);
  await collect(resumed.a.run(edited, new AbortController().signal));
  const resume = resumed.calls.find(c => c.method === 'thread/resume')!;
  assert.equal(resume.params.developerInstructions, 'EDITED-GUIDANCE', 'an edit applies to a reused thread');

  const recovered = codex(edited, true);
  const events = await collect(recovered.a.run(edited, new AbortController().signal));
  assert.ok(events.some(e => e.type === 'completed'));
  assert.equal(recovered.calls.find(c => c.method === 'thread/start')!.params.developerInstructions, 'EDITED-GUIDANCE', 'session recovery keeps them');

  const cleared = base({ providerSession: 'thread', developerInstructions: '' });
  const c = codex(cleared);
  await collect(c.a.run(cleared, new AbortController().signal));
  assert.equal(c.calls.find(x => x.method === 'thread/resume')!.params.developerInstructions, '', 'cleared guidance leaves nothing behind');
});

test('GPT: the request body\'s instructions carry the guidance, and the stateless call carries no stale copy', async () => {
  const dir = tempDir('mas-deliver-gpt-');
  fs.writeFileSync(path.join(dir, 'registration.json'), JSON.stringify({ hostId: 'urn:uuid:00000000-0000-4000-8000-000000000000', clientId: 'oaiapp_test' }));
  const vault: any = { data: JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: Date.now() + 3600_000, scope: `openid offline_access ${SIWC.planScope}`, account: {} }) };
  vault.load = async () => vault.data; vault.save = async (t: string) => { vault.data = t; }; vault.clear = async () => {};
  const bodies: any[] = [];
  const fetch = (async (url: any, init?: any) => {
    if (String(url) === `${SIWC.api}/models`) return new Response(JSON.stringify({ models: [{ slug: 'gpt-6.3-astra', display_name: 'A', visibility: 'list' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    bodies.push(JSON.parse(init.body));
    const enc = new TextEncoder();
    return new Response(new ReadableStream({ start(c) {
      c.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'ok' })}\n\n`));
      c.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'response.completed', response: { model: 'gpt-6.3-astra', usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`));
      c.close();
    } }));
  }) as typeof globalThis.fetch;
  const adapter = new GptAdapter(new SignInWithChatGPT(dir, { fetch, vault: vault as Vault }));
  const root = tempDir('mas-deliver-gpt-proj-');
  await collect(adapter.run(base({ projectRoot: root, agentCwd: root, fileTools: true, model: undefined, effort: undefined }), new AbortController().signal));
  await collect(adapter.run(base({ projectRoot: root, agentCwd: root, fileTools: true, model: undefined, effort: undefined, developerInstructions: 'EDITED-GUIDANCE' }), new AbortController().signal));
  assert.match(bodies[0].instructions, /SENTINEL-GUIDANCE/);
  assert.match(bodies[1].instructions, /EDITED-GUIDANCE/);
  assert.doesNotMatch(bodies[1].instructions, /SENTINEL-GUIDANCE/);
});

// ---------- What a turn carries ----------

test('delivery: the guidance is sent as written, its subsections included, and its headings are not listed again', () => {
  const text = FACTORY_MADS_MD.replace('## Notes\n', '## Notes\n\n### Decisions\nPrivate notes body.\n\n## Reference\nMore.\n');
  const out = sharedMemoryInstructions({ text, revision: '1:abc', agent: 'claude', folderless: false, folder: 'C:\\proj', canWrite: false });
  assert.match(out, /Team guidance from MADS\.md\nYou are collaborating/);
  assert.match(out, /### Communication/);
  assert.match(out, /Headings: \["MADS","Notes","Decisions","Reference"\]/);
  assert.doesNotMatch(out, /Private notes body/, 'Notes are not sent automatically');
  assert.doesNotMatch(out, /Headings:.*Collaboration/);
});

test('delivery: an empty or guidance-less document sends no guidance and no default', () => {
  const facts = { revision: '1:x', agent: 'claude', folderless: true, folder: '', canWrite: false };
  assert.equal(sharedMemoryInstructions({ ...facts, text: '' }), '');
  const notesOnly = sharedMemoryInstructions({ ...facts, text: '## Notes\nreference\n' });
  assert.doesNotMatch(notesOnly, /Team guidance from MADS/);
  assert.doesNotMatch(notesOnly, /collaborating/);
  assert.match(sharedMemoryInstructions({ ...facts, text: '', canWrite: true }), /memory block/, 'only the technical interface remains');
});

test('delivery: omitted guidance is reported by character count and can be retrieved by the receiving provider', () => {
  const long = '## Team guidance\n' + 'Line of guidance.\n'.repeat(700) + '\n## Notes\nN\n';
  const section = guidanceDelivery(long).section;
  assert.ok(section.length > GUIDANCE_LIMIT);
  const gpt = guidanceDelivery(long, memoryReader('gpt', false));
  assert.equal(gpt.sent.length, GUIDANCE_LIMIT);
  const left = section.length - GUIDANCE_LIMIT;
  assert.match(gpt.note, new RegExp(`last ${left} characters.*read_project_memory.*"Team guidance", offset \\d+`));
  // The offset the note gives is exactly where GPT's read tool resumes.
  const offset = Number(/offset (\d+)/.exec(gpt.note)![1]);
  assert.equal(memorySection(long, 'Team guidance', offset).trimEnd(), section.slice(GUIDANCE_LIMIT).trimEnd());
  assert.match(guidanceDelivery(long, memoryReader('claude', false)).note, /Read them in MADS\.md under "## Team guidance"/);
  const folderless = guidanceDelivery(long, memoryReader('codex', true)).note;
  assert.match(folderless, /no folder to read them from/);
  assert.doesNotMatch(folderless, /Read them in MADS\.md/, 'never points at a file that does not exist');
  assert.equal(guidanceDelivery(long).chars, section.length);
});

test('memory tool: a section includes its subsections, fences do not end it', () => {
  const text = '# T\n\n## Team guidance\nintro\n### Sub\nbody\n```\n## fake\n```\n## Notes\nN\n';
  assert.equal(memorySection(text, 'Team guidance'), '## Team guidance\nintro\n### Sub\nbody\n```\n## fake\n```');
  assert.equal(memorySection(text, 'Sub'), '### Sub\nbody\n```\n## fake\n```');
  assert.equal(memorySection(text, 'fake'), 'Heading not found.');
});

// ---------- Routes through the broker ----------

class Fake implements AgentAdapter {
  readonly agent: AgentId; sent: RunInput[] = []; reply?: (i: RunInput) => string;
  constructor(agent: AgentId) { this.agent = agent; }
  async probe(): Promise<Capabilities> {
    return { agent: this.agent, available: true, streaming: true, imageInput: 'unsupported', sessionResume: 'verified', cancel: 'native', automatedInvocation: true, notes: [], models: ['gpt-6.2-astra', 'gpt-6.2-sol'], generation: 1, probedAt: new Date().toISOString() };
  }
  async *run(input: RunInput): AsyncIterable<AgentEvent> {
    this.sent.push(input);
    yield { type: 'started', model: 'fixture-model', providerSession: this.agent + '-thread' };
    yield { type: 'completed', text: this.reply ? this.reply(input) : 'ok', providerSession: this.agent + '-thread' };
  }
}
function setup(folderless = false) {
  const root = tempDir('mas-deliver-');
  const store = closeLater(new Store(path.join(root, 'studio.db')));
  const claude = new Fake('claude'), codex = new Fake('codex'), gpt = new Fake('gpt');
  const cfg = { projects: [{ id: 'p', name: 'P', root, exchangePrefix: 'PT', ...(folderless ? { folderless: true } : {}) }] };
  const broker = new Broker(store, cfg as any, { claude, codex, gpt }, { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') }, () => {}, () => {});
  return { broker, claude, codex, gpt, root, conv: broker.createConversation('p', 'T') };
}
const idle = async (b: Broker, conv: string) => {
  for (let i = 0; i < 300; i++) {
    if (!b.store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE conversation_id = ? AND status IN ('queued','running')`, conv)!.n) return;
    await new Promise(r => setTimeout(r, 5));
  }
  throw new Error('runs did not settle');
};
let k = 0;
const ask = async (b: Broker, conv: string, to: AgentId, body = 'hello') => {
  b.postOwnerMessage(conv, { body, recipients: [to], mode: 'direct', idempotencyKey: `k${++k}` }); await idle(b, conv);
};
const save = (b: Broker, text: string) => b.ownerDocument('p', { text, expected: b.projectDocument('p').revision });

test('routes: an edit or a clear applies to the next turn of the same conversation, and nothing is regenerated', async () => {
  const { broker, claude, conv } = setup();
  save(broker, '# P\n\n## Team guidance\nFIRST-VERSION\n');
  await ask(broker, conv, 'claude');
  save(broker, '# P\n\n## Team guidance\nSECOND-VERSION\n');
  await ask(broker, conv, 'claude');
  save(broker, '');
  await ask(broker, conv, 'claude');
  const [one, two, three] = claude.sent.map(i => i.developerInstructions);
  assert.match(one, /FIRST-VERSION/);
  assert.match(two, /SECOND-VERSION/); assert.doesNotMatch(two, /FIRST-VERSION/);
  for (const stale of [/FIRST-VERSION/, /SECOND-VERSION/, /Team guidance from MADS/, /collaborating with the user/]) assert.doesNotMatch(three, stale);
  assert.equal(claude.sent[2].providerSession, 'claude-thread', 'the session was reused; the instructions are sent afresh');
});

test('routes: each provider gets the factory guidance, with its subsections', async () => {
  const { broker, claude, codex, gpt, conv } = setup();
  save(broker, FACTORY_MADS_MD);
  (await import('../src/privacy.ts')).setAccess(broker, 'p', { agent: 'gpt', share: true, files: true });
  for (const agent of ['claude', 'codex', 'gpt'] as const) await ask(broker, conv, agent);
  for (const f of [claude, codex, gpt]) {
    const sent = f.sent[0].developerInstructions;
    assert.match(sent, /### Collaboration/, f.agent); assert.match(sent, /circular delegation/, f.agent);
  }
  assert.match(gpt.sent[0].developerInstructions, /read_project_memory/);
  assert.doesNotMatch(claude.sent[0].developerInstructions, /read_project_memory/);
});

test('routes: withheld file access sends no guidance and no project content', async () => {
  const { broker, gpt, conv } = setup();
  save(broker, '# P\n\n## Team guidance\nSENTINEL-GUIDANCE\n\n## Notes\nPRIVATE-NOTE\n');
  const { setAccess } = await import('../src/privacy.ts');
  setAccess(broker, 'p', { agent: 'gpt', share: true, files: false });
  await ask(broker, conv, 'gpt');
  const sent = gpt.sent.at(-1)!.developerInstructions;
  assert.doesNotMatch(sent, /SENTINEL-GUIDANCE|PRIVATE-NOTE|MADS\.md/);
});

test('routes: a folderless project delivers its stored guidance and tells a non-GPT agent the truth about the rest', async () => {
  const { broker, claude, gpt, conv } = setup(true);
  save(broker, '# P\n\n## Team guidance\n' + 'Folderless guidance line.\n'.repeat(400) + '\n## Notes\nN\n');
  await ask(broker, conv, 'claude'); await ask(broker, conv, 'gpt');
  const c = claude.sent[0].developerInstructions, g = gpt.sent[0].developerInstructions;
  assert.match(c, /Folderless guidance line/);
  assert.match(c, /no folder to read them from/);
  assert.doesNotMatch(c, /Read relevant sections as needed|Headings:/, 'no file to read');
  assert.match(g, /read_project_memory, heading "Team guidance", offset \d+/);
  assert.ok(typeof gpt.sent[0].readMemory === 'function', 'GPT can fetch the rest');
});

test('routes: direct and hand-off turns', async () => {
  const { broker, claude, codex, conv } = setup();
  save(broker, '# P\n\n## Team guidance\nSENTINEL-GUIDANCE\n');
  claude.reply = i => /pass it on/.test(i.prompt) ? '@Codex please take this.' : 'ok';
  await ask(broker, conv, 'claude', 'pass it on');
  for (let i = 0; i < 100 && !codex.sent.length; i++) await new Promise(r => setTimeout(r, 10));
  await idle(broker, conv);
  assert.match(claude.sent[0].developerInstructions, /SENTINEL-GUIDANCE/, 'direct');
  assert.match(codex.sent[0].developerInstructions, /SENTINEL-GUIDANCE/, 'hand-off');
});

test('routes: an existing file with Team guidance still applies while legacy Rules and Notes await migration', async () => {
  const { broker, claude, root, conv } = setup();
  fs.writeFileSync(path.join(root, 'MADS.md'), '# P\n\n## Team guidance\nFILE-GUIDANCE\n');
  const { saveMemory, memory } = await import('../src/memoryOps.ts');
  const { addItem } = await import('../src/memory.ts');
  const m = memory(broker, 'p'); addItem(m, 'rule', 'owner', { text: 'LEGACY-RULE' }); saveMemory(broker, 'p', m);
  assert.equal(broker.projectDocument('p').pending, true);
  await ask(broker, conv, 'claude');
  const sent = claude.sent[0].developerInstructions;
  assert.match(sent, /LEGACY-RULE/); assert.match(sent, /FILE-GUIDANCE/);
});
