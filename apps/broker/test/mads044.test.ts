// MADS-044: verify workspace access and provider confirmation with scripted adapters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { codexPolicyFor } from '../src/config.ts';
import { parsePostMessage } from '../src/contracts.ts';
import type { AgentAdapter, AgentEvent, AgentId, Capabilities, RunInput } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

class Fixture implements AgentAdapter {
  readonly agent: AgentId; sent: RunInput[] = []; stateless?: boolean;
  get productionWorkspace(): 'project' | undefined { return this.agent === 'claude' || this.agent === 'codex' ? 'project' : undefined; }
  models?: string[];
  reply?: (n: number, input: RunInput) => string;
  constructor(agent: AgentId, stateless = false) { this.agent = agent; if (stateless) this.stateless = true; }
  async probe(): Promise<Capabilities> { return { agent: this.agent, models: this.models, available: true, streaming: true, imageInput: 'unsupported', sessionResume: 'unsupported', cancel: 'native', automatedInvocation: true, notes: [], probedAt: new Date().toISOString() }; }
  async *run(i: RunInput): AsyncIterable<AgentEvent> {
    this.sent.push(i);
    yield { type: 'started', model: 'fixture-model' };
    yield { type: 'completed', text: this.reply ? this.reply(this.sent.length, i) : `${this.agent} reply ${this.sent.length}` };
  }
}

test('MADS-044: an upgrade retires local registrations and preserves authorship and pending drafts', t => {
  const root = tempDir('mads-044-upgrade-');
  const file = path.join(root, 'studio.db');
  const old = closeLater(new Store(file));
  old.ensureProject('p', 'Project');
  old.run("INSERT INTO conversations (id,project_id,title,created_at) VALUES ('c','p','Conversation','2026-12-16')");
  const author = 'agent_local';
  const input = old.insertMessage({ conversationId: 'c', sender: 'owner', recipients: [author], body: 'Review this', status: 'completed' });
  const completed = old.insertMessage({ conversationId: 'c', sender: author, recipients: ['owner'], body: 'Past reply', status: 'completed' });
  const earlier = old.insertMessage({ conversationId: 'c', sender: 'agent_previously_removed', recipients: ['owner'], body: 'Earlier reply',
    status: 'completed', provenance: { agentName: 'Earlier Reviewer' } });
  const reply = old.insertMessage({ conversationId: 'c', sender: author, recipients: ['owner'], body: 'Partial reply', runId: 'r', status: 'streaming' });
  old.run(`INSERT INTO runs (id,conversation_id,agent,status,input_message_id,output_message_id,mode,created_at)
    VALUES ('r','c',?,'running',?,?,'direct','2026-12-16')`, author, input.id, reply.id);
  old.run(`INSERT INTO work_items (id,project_id,task_id,title,agent,paths,brief,after,status,created_by,created_at,updated_at,kind,review_of)
    VALUES ('w','p','T','Work','codex','[]','','[]','review','owner','2026-12-16','2026-12-16','implementation',NULL),
           ('rw','p','T','Review',?,'[]','','[]','running','owner','2026-12-16','2026-12-16','review','w')`, author);
  old.setSetting('registeredAgents', JSON.stringify([{ id: author, name: 'Ollama', connection: { endpoint: 'legacy' } }]));
  old.setSetting('registeredReviewer:p', author);
  old.setSetting('registeredTeamLead:p', author);
  const req = { body: 'Keep my draft', recipients: ['codex'], mode: 'direct', idempotencyKey: 'draft-key', local: { agent: author, role: 'review' } };
  const ordinary = { conv: 'c', req: { ...req, local: undefined, idempotencyKey: 'ordinary' } };
  old.setSetting('ownerQueue', JSON.stringify([{ conv: 'c', req }, ordinary]));
  old.run('UPDATE schema_version SET v = v - 4');   // re-run the registry retirement, the (idempotent) dispatcher and start tables and the job Git columns
  old.run('ALTER TABLE job_runs DROP COLUMN git_head'); old.run('ALTER TABLE job_runs DROP COLUMN git_dirty');   // as before that migration
  old.db.close();

  const store = closeLater(new Store(file));
  try {
    assert.equal(store.getSetting('registeredAgents'), undefined);
    assert.equal(store.getSetting('registeredReviewer:p'), undefined);
    assert.equal(store.getSetting('registeredTeamLead:p'), undefined);
    assert.equal(store.historicalAgentName(author), 'Ollama');
    assert.equal(store.historicalAgentName(earlier.sender), 'Earlier Reviewer');
    assert.equal(store.message(completed.id)?.body, completed.body);
    assert.equal(JSON.parse(store.message(completed.id)!.provenance).agentName, 'Ollama');
    assert.equal(JSON.parse(store.message(earlier.id)!.provenance).agentName, 'Earlier Reviewer');
    assert.equal(store.message(reply.id)?.body, 'Partial reply');
    assert.equal(store.message(reply.id)?.status, 'interrupted');
    assert.equal(store.run_('r')?.status, 'interrupted');
    const pendingReview = store.get<{agent:string; status:string}>("SELECT agent,status FROM work_items WHERE id='rw'");
    assert.deepEqual([pendingReview?.agent, pendingReview?.status], ['claude', 'ready']);
    const [held, unaffected] = JSON.parse(store.getSetting('ownerQueue')!);
    assert.equal(held.held, true);
    assert.equal(held.req.body, req.body);
    assert.deepEqual(unaffected, JSON.parse(JSON.stringify(ordinary)));
    assert.throws(() => parsePostMessage(req), /local agent was removed/);
    const broker = new Broker(store, { projects: [{ id: 'p', name: 'Project', root }] } as any,
      {}, { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') }, () => {}, () => {});
    assert.match(broker.exportMarkdown('c'), /## \d+\. Earlier Reviewer/);
    assert.match(broker.exportMarkdown('c'), /## \d+\. Ollama/);
  } finally {
    store.db.close();
  }
});


async function setup(t: { after: (fn: () => void) => void }) {
  const root = tempDir('mads-044-');
  fs.writeFileSync(path.join(root, 'parser.ts'), 'export const parse = (s: string) => s;\n');
  const store = closeLater(new Store(path.join(tempDir('mads-044-db-'), 'studio.db')));
  const claude = new Fixture('claude'), codex = new Fixture('codex'), gpt = new Fixture('gpt', true);
  const project = { id: 'p', name: 'P', root, exchangePrefix: 'PT' };
  codex.models = Object.values(codexPolicyFor(project as any).purposes).map((x: any) => x.model);
  const b = new Broker(store, { projects: [project] } as any, { claude, codex, gpt }, { handoff: path.join(root, '.h'), imports: path.join(root, '.i') }, () => {}, () => {});
  await b.probeAll();
  t.after(() => store.db.close());
  const conv = b.createConversation('p', 'T');
  const settle = async () => {
    for (let i = 0; i < 600; i++) {
      if (!b.store.get<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE conversation_id = ? AND status IN ('queued','running')`, conv)!.n) return;
      await new Promise(r => setTimeout(r, 5));
    }
    throw new Error('runs did not settle');
  };
  const replies = (agent: string) => b.store.all<any>(`SELECT * FROM messages WHERE conversation_id=? AND sender=? ORDER BY seq`, conv, agent);
  return { b, claude, codex, conv, settle, replies };
}

test('MADS-044: owner → Claude → Codex delegation launches Codex writable and records why a turn is read-only', async t => {
  const f = await setup(t);
  f.claude.reply = n => n === 1 ? '@Codex please implement the parser fix.' : 'Reviewed.';
  f.codex.reply = () => 'Implemented.';
  f.b.postOwnerMessage(f.conv, { body: 'Fix the parser', recipients: ['claude'], mode: 'direct', idempotencyKey: 'delegate-1' });
  await f.settle();
  assert.equal(f.codex.sent[0].write, true, 'the delegated implementer can edit');
  assert.match(f.codex.sent[0].developerInstructions, /Sandbox: workspace-write in .*You can edit the project files.*\.git/s);
  const codexReply = JSON.parse(f.replies('codex')[0].provenance);
  assert.deepEqual([codexReply.editAccess.edit, codexReply.editAccess.sandbox], [true, 'workspace-write']);
  // A connector message outside the edit route: Codex answers read-only and is told why.
  f.b.postOwnerMessage(f.conv, { body: 'Look at this', recipients: ['codex'], mode: 'direct', client: 'connector', idempotencyKey: 'ro-1' });
  await f.settle();
  const last = JSON.parse(f.replies('codex').at(-1)!.provenance).editAccess;
  assert.equal(last.edit, false);
  assert.match(last.reason, /connector edit route/);
  assert.match(f.codex.sent.at(-1)!.developerInstructions, /This turn is read-only: Connector requests/);
});
