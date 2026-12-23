// Free/Pro split, step 1 (docs/distribution/FREE_PRO_SPLIT.md): group chat must work the same with the Task Board off.
// Each chat behavior runs with the board on and off, in a Free app, and after a Pro subscription ends, against scripted
// agents, so separating board and automation code can't quietly change delivery, file access, attachments or memory.
// Nothing here contacts a real agent. Without the Pro folder only the Free app is tested.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker as Free } from '../src/core.ts';
import { ProBroker, type Broker } from './helpers/appBroker.ts';
import { codexPolicyFor } from '../src/config.ts';
import { setAccess } from '../src/privacy.ts';
import { mockAccess } from '../src/entitlement.ts';
import type { AgentAdapter, AgentEvent, AgentId, Capabilities, RunInput } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

class Fake implements AgentAdapter {
  readonly agent: AgentId; sent: RunInput[] = []; models?: string[]; stateless?: boolean;
  remarks: string[] = []; gate?: Promise<void>;
  during?: (i: RunInput) => void;   // called while the turn is running
  reply: (n: number) => string = n => `${this.agent} reply ${n}`;
  get productionWorkspace(): 'project' | undefined { return this.stateless ? undefined : 'project'; }
  constructor(agent: AgentId, stateless = false) { this.agent = agent; if (stateless) this.stateless = true; }
  async probe(): Promise<Capabilities> {
    return { agent: this.agent, models: this.models, available: true, streaming: true, imageInput: 'unsupported', sessionResume: 'unsupported',
      cancel: 'native', automatedInvocation: true, notes: [], probedAt: new Date().toISOString() };
  }
  async *run(i: RunInput): AsyncIterable<AgentEvent> {
    this.sent.push(i);
    const n = this.sent.length, session = this.stateless ? undefined : `${this.agent}-thread`;
    for (const text of this.remarks.splice(0)) yield { type: 'remark', text };
    this.during?.(i);
    if (this.gate) await this.gate;
    yield { type: 'started', model: 'fixture-model', providerSession: session };
    yield { type: 'completed', text: this.reply(n), providerSession: session };
  }
}

type Board = 'on' | 'off' | 'free' | 'ended';
let k = 0;

async function setup(board: Board) {
  const root = tempDir('mas-chat-only-');
  const store = closeLater(new Store(path.join(root, 'studio.db')));
  const agents = { claude: new Fake('claude'), codex: new Fake('codex'), gpt: new Fake('gpt', true) };
  const project = { id: 'p', name: 'P', root, exchangePrefix: 'PT' };
  agents.codex.models = Object.values(codexPolicyFor(project as any).purposes).map((x: any) => x.model);
  const open = (): Broker & Record<string, any> => new (board === 'free' ? Free : ProBroker)(store, { projects: [project] } as any, agents, { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') }, () => {}, () => {},
    board === 'ended' ? access : undefined);
  const access = mockAccess({ status: 'active' });
  // The project always has a task: a Free app may open data that an earlier Pro app saved.
  const b = open();
  store.run(`INSERT INTO tasks (project_id, id, title, status, priority, created_at, changed_at) VALUES ('p', 'T-1', 'Hidden cave task', 'QUEUED', 'P2', ?, ?)`, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
  await b.probeAll();
  if (board === 'off') b.setBoardEnabled('p', false);
  if (board === 'ended') { access.set({ status: 'expired' }); b.refreshAccess(); }
  assert.equal(!!b.board?.enabled('p'), board === 'on' || board === 'ended');
  return { b, open, store, ...agents, conv: b.createConversation('p', 'Chat') };
}
const active = (b: Broker, conv: string) =>
  b.store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE conversation_id = ? AND status IN ('queued','running')`, conv)!.n;
async function until(ok: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 5)); }
  throw new Error('timed out: ' + what);
}
const settle = (b: Broker, conv: string) => until(() => !active(b, conv), 'turns to finish');
const say = (b: Broker, conv: string, body: string, to: AgentId, extra: object = {}) => b.postOwnerMessage(conv, {
  body, mode: 'direct', recipients: [to], client: 'web-ui', idempotencyKey: 'c' + (++k),
  ...(to === 'codex' ? { codexMode: 'edits' } : to === 'claude' ? { claude: { mode: 'auto' } } : {}), ...extra } as any);
const messages = (b: Broker, conv: string) => b.store.all<{ sender: string; status: string; body: string }>('SELECT sender,status,body FROM messages WHERE conversation_id=? ORDER BY seq', conv);
const failed = (b: Broker, conv: string) => b.store.all<{ agent: string; error: string }>(`SELECT agent,error FROM runs WHERE conversation_id=? AND status<>'completed'`, conv);

for (const board of ProBroker ? ['on', 'off', 'free', 'ended'] as const : ['free'] as const) {
  const name = board === 'free' ? 'Free: ' : board === 'ended' ? 'subscription ended: ' : `board ${board}: `;

  test(name + 'a mention in a reply hands off once and the answer returns to the writer', async () => {
    const f = await setup(board);
    f.claude.reply = n => n === 1 ? 'Parser updated. @Codex does the test cover comments?' : 'Finished.';
    f.codex.reply = () => 'Yes, comments are covered.';
    say(f.b, f.conv, 'Fix the parser', 'claude'); await settle(f.b, f.conv);
    assert.deepEqual([f.claude.sent.length, f.codex.sent.length], [2, 1]);
    assert.match(f.codex.sent[0].prompt, /does the test cover comments/);
    assert.match(f.claude.sent[1].prompt, /comments are covered/);
    assert.deepEqual(failed(f.b, f.conv), []);
  });

  test(name + 'a mention sent mid-turn starts the teammate while the writer keeps working', async () => {
    const f = await setup(board);
    let release!: () => void; f.codex.gate = new Promise(r => { release = r; });
    f.codex.remarks = ['@Claude does the parser keep comments?']; f.codex.reply = () => 'Done.';
    say(f.b, f.conv, 'Check the parser', 'codex');
    await until(() => f.claude.sent.length === 1, 'the mid-turn mention');
    assert.equal(active(f.b, f.conv) >= 1, true, 'Codex is still working');
    f.codex.gate = undefined; release(); await settle(f.b, f.conv);
    assert.equal(f.claude.sent.length, 1, 'delivered once');
  });

  test(name + 'a Team lead hands work to a teammate and gets the result back', async () => {
    const f = await setup(board);
    f.b.setRoutingOptions({ enabled: true, driver: 'claude', preset: 'Balanced', delegate: true });
    f.claude.reply = n => n === 1 ? '```team\n' + JSON.stringify([{ id: 'x1', agent: 'codex', capability: 'implementation', deliverable: 'Update the parser.',
      scope: ['src/parser.ts'], acceptance: 'Parser updated.', effort: 1, dependencies: [] }]) + '\n```' : 'Integrated.';
    f.codex.reply = () => 'Parser is updated.';
    f.b.postOwnerMessage(f.conv, { body: 'Update the parser', mode: 'direct', recipients: [], team: 'auto', idempotencyKey: 'c' + (++k), client: 'web-ui' });
    await settle(f.b, f.conv);
    assert.ok(f.codex.sent.length >= 1, 'assignment delivered: ' + JSON.stringify(failed(f.b, f.conv)));
    assert.equal(f.codex.sent[0].write, true);
    assert.match(f.claude.sent.at(-1)!.prompt, /Parser is updated/);
  });

  test(name + 'answering a teammate\'s question continues the Team', async () => {
    const f = await setup(board);
    f.b.setRoutingOptions({ enabled: true, driver: 'claude', preset: 'Balanced', delegate: true });
    f.claude.reply = n => n === 1 ? '@Codex update the parser' : 'Integrated.';
    f.codex.reply = n => n === 1 ? '```question\n{"question":"Which format?","options":["JSON","TOML"]}\n```' : 'Parser uses JSON.';
    f.b.postOwnerMessage(f.conv, { body: 'Update the parser', mode: 'direct', recipients: [], team: 'auto', idempotencyKey: 'c' + (++k), client: 'web-ui' });
    await settle(f.b, f.conv);
    const asked = f.store.get<{ id: string }>("SELECT id FROM messages WHERE sender='codex' ORDER BY seq DESC LIMIT 1")!.id;
    say(f.b, f.conv, 'Answer to your question:\n\n**Which format?**\n→ JSON', 'codex', { replyTo: asked }); await settle(f.b, f.conv);
    assert.deepEqual([f.claude.sent.length, f.codex.sent.length], [2, 2], JSON.stringify(failed(f.b, f.conv)));
    assert.match(f.claude.sent[1].prompt, /Parser uses JSON/);
  });

  test(name + 'an independent round reaches both agents and delivers no mentions', async () => {
    const f = await setup(board);
    f.claude.reply = () => '@Codex what do you think?';
    f.b.postOwnerMessage(f.conv, { body: 'Which format is best?', mode: 'independent', recipients: ['claude', 'codex'], idempotencyKey: 'c' + (++k) });
    await settle(f.b, f.conv);
    assert.deepEqual([f.claude.sent.length, f.codex.sent.length], [1, 1]);
  });

  test(name + 'Claude and Codex can edit, GPT cannot, and Privacy & Data still takes file access away', async () => {
    const f = await setup(board);
    for (const agent of ['claude', 'codex', 'gpt'] as const) { say(f.b, f.conv, 'Look at the parser', agent); await settle(f.b, f.conv); }
    assert.deepEqual([f.claude, f.codex, f.gpt].map(a => a.sent[0]?.write === true), [true, true, false]);
    setAccess(f.b, 'p', { agent: 'claude', files: false });
    assert.equal(f.b.canEdit('p', 'claude'), false);
    f.claude.reply = () => 'Should not run.';
    assert.throws(() => say(f.b, f.conv, 'Fix it', 'claude'), /file access/);
    assert.equal(f.claude.sent.length, 1);
  });

  test(name + 'an attached file reaches the agent and stays available to a teammate', async () => {
    const f = await setup(board);
    const file = f.b.saveAttachment(f.conv, 'notes.md', Buffer.from('# Parser notes\nKeep comments.'));
    f.claude.reply = n => n === 1 ? '@Codex please check the attached notes.' : 'Done.';
    say(f.b, f.conv, 'Read the notes', 'claude', { attachments: [file.id] }); await settle(f.b, f.conv);
    for (const agent of [f.claude, f.codex])
      assert.ok(agent.sent[0]?.attachments?.some(a => a.id === file.id), agent.agent + ' received the file');
    const other = f.b.createConversation('p', 'Second chat');
    say(f.b, other, 'Use the notes again', 'codex', { attachments: [file.id] }); await settle(f.b, other);
    assert.ok(f.codex.sent.at(-1)!.attachments?.some(a => a.id === file.id), 'shared across the project');
  });

  test(name + 'Team guidance is sent, an agent can add to project memory, and GPT can read the addition', async () => {
    const f = await setup(board);
    f.b.ownerDocument('p', { expected: f.b.projectDocument('p').revision, text: '# Memory\n\n## Team guidance\nUse American spelling.\n\n## Notes\nOwner note.\n' });
    f.claude.reply = n => n === 1 ? 'Saved.\n```memory\n{"op":"add","text":"The parser keeps comments."}\n```' : 'ok';
    say(f.b, f.conv, 'Remember that the parser keeps comments', 'claude'); await settle(f.b, f.conv);
    assert.match(f.b.projectDocument('p').text, /Owner note\.[\s\S]*The parser keeps comments\./, 'added after the existing text');
    let read = '';
    f.gpt.during = i => { read = i.readMemory!('Notes', 0); };
    say(f.b, f.conv, 'What do you know about the parser?', 'gpt'); await settle(f.b, f.conv);
    for (const agent of [f.claude, f.gpt]) assert.match(agent.sent[0].developerInstructions!, /Use American spelling/, agent.agent + ' gets the guidance');
    assert.match(read, /The parser keeps comments/);
  });

  test(name + 'a hand-off held for an update is delivered after a restart', async () => {
    const f = await setup(board);
    f.claude.reply = n => n === 1 ? '@Codex check it' : 'ok';
    say(f.b, f.conv, 'Go', 'claude');
    f.b.setMaintenance(true); await settle(f.b, f.conv);
    assert.equal(f.codex.sent.length, 0, 'nothing new starts during an update');
    const next = f.open(); f.b.waiting = [];   // the old broker is gone after a real restart: it must not deliver too
    await next.probeAll();
    await until(() => f.codex.sent.length === 1, 'the held hand-off'); await settle(next, f.conv);
    assert.match(f.codex.sent[0].prompt, /check it/);
    assert.equal(!!next.board?.enabled('p'), board === 'on' || board === 'ended', 'the board setting survives the restart');
  });
}

for (const board of ProBroker ? ['on', 'free'] as const : ['free'] as const)
test((board === 'free' ? 'Free' : 'Pro') + ': without a project folder the team still leads, hands off and answers, and nobody can edit', async () => {
  const f = await setup(board);
  const pid = f.b.addProject('My chats', '', true).id;
  for (const agent of ['claude', 'codex']) setAccess(f.b, pid, { agent, enabled: true, share: true });
  f.b.setRoutingOptions({ enabled: true, driver: 'claude', delegate: true }, pid);
  const conv = f.b.createConversation(pid, 'Trip');
  assert.equal(f.b.routing(pid).candidates.find(c => c.id === 'claude')?.block, undefined);
  f.claude.reply = n => n === 1 ? 'I suggest Lisbon. @Codex do you agree?' : 'We agree on Lisbon.';
  f.codex.reply = () => 'Lisbon works.';
  f.b.postOwnerMessage(conv, { body: 'Where should I travel?', mode: 'direct', recipients: [], team: 'auto', idempotencyKey: 'c' + (++k), client: 'web-ui' });
  await settle(f.b, conv);
  assert.deepEqual([f.claude.sent.length, f.codex.sent.length], [2, 1], JSON.stringify(failed(f.b, conv)));
  assert.match(f.claude.sent[1].prompt, /Lisbon works/);
  for (const turn of [...f.claude.sent, ...f.codex.sent]) assert.ok(!turn.write, 'no editing without a folder');
  assert.match(messages(f.b, conv).at(-1)!.body, /We agree on Lisbon/);
});

if (ProBroker) test('board off: agents get no task data or task tools, and a board block changes nothing while the chat continues', async () => {
  const f = await setup('off');
  f.claude.reply = n => n === 1 ? 'Here is the answer.\n```board\n{"op":"create","title":"Sneaky task"}\n```' : 'Still here.';
  say(f.b, f.conv, 'Explain the parser', 'claude'); await settle(f.b, f.conv);
  const turn = f.claude.sent[0];
  assert.deepEqual([turn.previewBoard, turn.readTask, turn.findTasks], [undefined, undefined, undefined]);
  assert.doesNotMatch(turn.developerInstructions! + turn.prompt, /Hidden cave task|board JSON block/);
  assert.ok(messages(f.b, f.conv).some(m => m.sender === 'claude' && m.status === 'completed' && /Here is the answer/.test(m.body)));
  say(f.b, f.conv, 'Go on', 'claude'); await settle(f.b, f.conv);
  assert.equal(f.claude.sent.length, 2);
  f.b.setBoardEnabled('p', true);
  assert.deepEqual(f.b.board.list('p').map((t: any) => t.title), ['Hidden cave task'], 'existing tasks are kept and nothing was added');
});
