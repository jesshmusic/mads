// Any sign-in Claude Code accepts works in MADS, but one that may be billed separately never runs until the owner allows
// separate charges for the project. Nothing here contacts a real agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { claudeSignIn } from '../src/adapters/claude.ts';
import { setAccess } from '../src/privacy.ts';
import type { AgentAdapter, AgentEvent, Capabilities, RunInput } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

test('subscription, Console and unknown sign-ins are accepted; only signed out is refused', () => {
  assert.deepEqual(claudeSignIn({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' }), { account: 'claude.ai sign-in, plan max' });
  for (const authMethod of ['console', 'api_key_helper', undefined]) {
    const s = claudeSignIn({ loggedIn: true, authMethod });
    assert.equal(s.blocker, undefined);
    assert.equal(s.separateBilling, true);
    assert.match(s.account!, /may be billed separately/);
  }
  assert.match(claudeSignIn({ loggedIn: false }).blocker!, /not signed in/);
});

async function setup(status: object) {
  const root = tempDir('mas-claude-signin-');
  const store = closeLater(new Store(path.join(root, 'studio.db')));
  const sent: RunInput[] = [];
  const claude: AgentAdapter = {
    agent: 'claude', productionWorkspace: 'project',
    async probe(): Promise<Capabilities> {
      return { agent: 'claude', available: true, streaming: true, imageInput: 'unsupported', sessionResume: 'unsupported', cancel: 'native',
        automatedInvocation: true, notes: [], probedAt: new Date().toISOString(), ...claudeSignIn(status) };
    },
    async *run(i: RunInput): AsyncIterable<AgentEvent> { sent.push(i); yield { type: 'started', model: 'fixture' }; yield { type: 'completed', text: 'Done.' }; },
  } as AgentAdapter;
  const b = new Broker(store, { projects: [{ id: 'p', name: 'P', root, exchangePrefix: 'PT' }] } as any, { claude }, { handoff: path.join(root, 'handoff'), imports: path.join(root, 'imports') }, () => {}, () => {});
  await b.probeAll();
  const conv = b.createConversation('p', 'Chat');
  let k = 0;
  const say = async () => {
    b.postOwnerMessage(conv, { body: 'Hello', mode: 'direct', recipients: ['claude'], client: 'web-ui', idempotencyKey: 'k' + ++k, claude: { mode: 'auto' } } as any);
    for (let i = 0; i < 400; i++) {
      if (!store.get<{ n: number }>("SELECT COUNT(*) n FROM runs WHERE status IN ('queued','running')")!.n) break;
      await new Promise(r => setTimeout(r, 5));
    }
    return store.get<{ status: string; error: string }>('SELECT status,error FROM runs ORDER BY rowid DESC LIMIT 1')!;
  };
  return { b, sent, say, block: () => b.routing('p').candidates.find((c: any) => c.id === 'claude')!.block };
}

test('a separately billed sign-in does not run until the project allows separate charges', async () => {
  const f = await setup({ loggedIn: true, authMethod: 'console' });
  assert.equal(f.block(), 'Separate billing not allowed');
  const refused = await f.say();
  assert.equal(f.sent.length, 0);
  assert.match(refused.error, /may be billed separately/);
  setAccess(f.b, 'p', { agent: 'claude', paidOverage: true });
  assert.equal(f.block(), undefined);
  assert.equal((await f.say()).status, 'completed');
  assert.equal(f.sent.length, 1);
});

test('a subscription sign-in runs without that permission', async () => {
  const f = await setup({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' });
  assert.equal((await f.say()).status, 'completed');
  assert.equal(f.sent.length, 1);
});
