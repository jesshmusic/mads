import assert from 'node:assert/strict';
import test from 'node:test';
import { CodexAdapter } from '../src/adapters/codex.ts';
import type { AgentEvent, RunInput } from '../src/contracts.ts';

type RpcRequest = { id: number; method: string; params: Record<string, unknown> };

async function liveTurn(respondToSteer: (request: RpcRequest) => object | undefined) {
  // Keep the real request/response handling. Replace only app-server startup and its stdio peer.
  const adapter = new CodexAdapter(() => ['test-model']);
  const cwd = process.cwd();
  const requests: RpcRequest[] = [];
  const receive = (message: object) => adapter['onLine'](JSON.stringify(message));
  adapter['ensure'] = async () => {};
  adapter['probedGeneration'] = adapter.generation;
  const request = adapter['request'].bind(adapter);
  adapter['request'] = (method, params, timeout) => request(method, params, method === 'turn/steer' ? 5 : timeout);
  adapter['send'] = (message: object) => {
    const rpc = message as RpcRequest;
    requests.push(rpc);
    const result = {
      'mcpServerStatus/list': { data: [] },
      'plugin/installed': { marketplaces: [] },
      'thread/start': { thread: { id: 'thread' }, model: 'test-model', cwd, approvalPolicy: 'never',
        sandbox: { type: 'readOnly', networkAccess: false } },
      'turn/start': { turn: { id: 'active-turn' } },
    }[rpc.method];
    if (rpc.method !== 'turn/steer') {
      assert.ok(result, rpc.method);
      receive({ id: rpc.id, result });
      return;
    }
    const response = respondToSteer(rpc);
    if (response) receive({ id: rpc.id, ...response });
  };

  let onSteer!: NonNullable<RunInput['onSteer']>;
  const registered = new Promise<Parameters<typeof onSteer>[0]>(resolve => { onSteer = resolve; });
  const events = (async () => {
    const collected: AgentEvent[] = [];
    for await (const event of adapter.run({ runId: 'run', conversationId: 'conversation', projectRoot: cwd, agentCwd: cwd,
      prompt: 'Consult a teammate before answering.', developerInstructions: '', model: 'test-model', effort: 'medium',
      onSteer }, new AbortController().signal)) collected.push(event);
    return collected;
  })();
  const steer = await Promise.race([registered, events.then(() => { throw new Error('Turn ended before steering was registered'); })]);
  const finish = (answer = '') => {
    receive({ method: 'item/completed', params: { threadId: 'thread', turnId: 'active-turn',
      item: { type: 'agentMessage', phase: 'final_answer', text: answer } } });
    receive({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'active-turn', status: 'completed' } } });
    return events;
  };
  return { steer, finish, requests, item: (method: string, item: object) => receive({ method, params: { threadId: 'thread', turnId: 'active-turn', item } }) };
}

test('consultation marker arrives on the original turn and is surfaced in its fixture response', async () => {
  const marker = 'consult-evidence-7309';
  let answer = '';
  const turn = await liveTurn(request => {
    assert.equal(request.params.threadId, 'thread');
    assert.equal(request.params.expectedTurnId, 'active-turn');
    assert.deepEqual(request.params.input, [{ type: 'text', text: marker }]);
    answer = (request.params.input as { text: string }[])[0].text;
    return { result: { turnId: 'active-turn' } };
  });
  assert.equal(await turn.steer(marker, true), true);
  const final = (await turn.finish(answer)).at(-1);
  assert.equal(final?.type, 'completed');
  assert.equal(final.text, marker);
  assert.equal(await turn.steer(marker, true), false);
  assert.deepEqual(turn.requests.filter(request => request.method.startsWith('turn/')).map(request => request.method),
    ['turn/start', 'turn/steer']);
});

test('Codex answering a mid-turn message as commentary keeps that answer in the reply; other commentary stays progress', async () => {
  const turn = await liveTurn(() => ({ result: { turnId: 'active-turn' } }));
  const say = (id: string, phase: string, text: string) => { turn.item('item/started', { id, type: 'agentMessage', phase }); turn.item('item/completed', { id, type: 'agentMessage', phase, text }); };
  turn.item('item/started', { id: 'u1', type: 'userMessage' });
  say('a1', 'commentary', 'Looking around.');
  await turn.steer('What does it say?', true);
  turn.item('item/started', { id: 'u2', type: 'userMessage' });
  say('a2', 'commentary', 'It says zebra.');
  say('a3', 'commentary', 'Back to work.');
  assert.equal(((await turn.finish('All done.')).at(-1) as { text?: string }).text, 'It says zebra.\n\nAll done.');
});

test('an image sent mid-turn goes to Codex as a local image', async () => {
  const turn = await liveTurn(request => {
    assert.deepEqual(request.params.input, [{ type: 'text', text: 'See this' }, { type: 'localImage', path: 'C:/shot.png' }]);
    return { result: { turnId: 'active-turn' } };
  });
  assert.equal(await turn.steer('See this', true, [{ id: 'att_1', name: 'shot.png', kind: 'image', mime: 'image/png', size: 3, path: 'C:/shot.png' }]), true);
  await turn.finish();
});

test('a lost acknowledgement or an ambiguous RPC error is surfaced without replay', async () => {
  for (const response of [undefined, { error: { code: -32600, message: 'Unrecognized invalid request' } }]) {
    const turn = await liveTurn(() => response);
    await assert.rejects(turn.steer('advice', true), /Codex did not confirm delivery/);
    await turn.finish();
    assert.equal(turn.requests.filter(request => request.method === 'turn/steer').length, 1);
  }
});
