import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CodexAdapter } from '../src/adapters/codex.ts';
import type { AgentEvent, RunInput } from '../src/contracts.ts';

const requestPages = (...offsets: number[]) =>
  '```read-task\n' + JSON.stringify(offsets.map(offset => ({ id: 'MADS-045', offset }))) + '\n```';

function fixture(replies: (string | undefined)[], blockFollowUp = false) {
  const a = new CodexAdapter(() => ['test-model']);
  const stub = a as any;
  const controller = new AbortController();
  const calls: { method: string; params: any }[] = [];
  const reads: [string, number][] = [];
  const steer: Parameters<NonNullable<RunInput['onSteer']>>[0][] = [];
  const input: RunInput = {
    runId: 'run', conversationId: 'chat', projectRoot: process.cwd(), agentCwd: process.cwd(),
    prompt: 'Read the full task.', developerInstructions: 'Stay within the assigned project.',
    model: 'test-model', effort: 'medium', images: ['example.png'],
    readTask: (id, offset) => { reads.push([id, offset]); return `PAGE(${id}@${offset})`; },
    onSteer: send => steer.push(send),
  };
  const notify = (method: string, params: object) =>
    stub.onLine(JSON.stringify({ method, params: { threadId: 'thread', ...params } }));
  const turns = () => calls.filter(call => call.method === 'turn/start').map(call => call.params);
  stub.ensure = async () => {};
  stub.probedGeneration = a.generation;
  stub.request = async (method: string, params: any) => {
    calls.push({ method, params });
    switch (method) {
      case 'mcpServerStatus/list':
        return { data: blockFollowUp && turns().length ? [{ name: 'unexpected', tools: { tool: {} } }] : [] };
      case 'plugin/installed': return { marketplaces: [] };
      case 'thread/start':
        return { thread: { id: 'thread' }, model: input.model, cwd: params.cwd,
          approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false } };
      case 'turn/start': {
        const index = turns().length - 1;
        assert.ok(index < replies.length, 'unexpected follow-up');
        const turnId = String(index + 1);
        const text = replies[index];
        // Notifications can precede the start acknowledgement, including late events from the previous turn.
        if (index) notify('item/completed', { turnId: String(index), item: { type: 'agentMessage', text: 'late prior answer' } });
        if (text !== undefined) {
          notify('item/agentMessage/delta', { turnId, delta: text });
          notify('item/completed', { turnId, item: { type: 'agentMessage', phase: 'final_answer', text } });
          notify('thread/tokenUsage/updated', { turnId, tokenUsage: { last: { inputTokens: 3, outputTokens: 2 } } });
          notify('turn/completed', { turn: { id: turnId, status: 'completed' } });
        }
        return { turn: { id: turnId } };
      }
      case 'turn/steer': return {};
      case 'turn/interrupt':
        notify('turn/completed', { turn: { id: params.turnId, status: 'interrupted' } });
        return {};
      default: throw new Error(`unexpected call: ${method}`);
    }
  };
  async function collect(onEvent?: (event: AgentEvent) => Promise<void>) {
    const events: AgentEvent[] = [];
    for await (const event of a.run(input, controller.signal)) {
      events.push(event);
      await onEvent?.(event);
    }
    return events;
  }
  return { calls, collect, controller, input, reads, steer, turns };
}

test('Codex pages on its existing thread and publishes one completion with text and usage from both turns', async () => {
  const first = 'Reading the task.\n' + requestPages(0, 8000, 0);
  const final = 'Reviewed both pages.';
  const f = fixture([first, final]);
  const events = await f.collect();
  assert.equal(events.filter(event => event.type === 'started').length, 1);
  assert.deepEqual(events.filter(event => event.type === 'completed'), [{
    type: 'completed', text: first + '\n\n' + final, answerStart: first.length + 2,
    usage: { inputTokens: 6, outputTokens: 4, rateLimit: undefined },
    model: 'test-model', providerSession: 'thread', reroutes: undefined,
  }]);
  assert.deepEqual(f.reads, [['MADS-045', 0], ['MADS-045', 8000]]);
  assert.equal(f.calls.filter(call => call.method === 'thread/start').length, 1);
  assert.equal(f.calls.filter(call => call.method === 'mcpServerStatus/list').length, 2);
  const [initial, next] = f.turns();
  assert.deepEqual(initial.input, [{ type: 'text', text: f.input.prompt }, { type: 'localImage', path: 'example.png' }]);
  assert.equal(next.threadId, initial.threadId);
  assert.equal(next.model, initial.model);
  assert.equal(next.effort, initial.effort);
  assert.equal(next.input.length, 1);
  assert.match(next.input[0].text, /PAGE\(MADS-045@0\)[\s\S]*PAGE\(MADS-045@8000\)/);
});

test('Codex does not send task pages when the follow-up inventory check fails', async () => {
  const f = fixture([requestPages(0)], true);
  const events = await f.collect();
  assert.equal(f.turns().length, 1);
  assert.equal(events.some(event => event.type === 'completed'), false);
  const final = events.at(-1);
  assert.equal(final?.type, 'failed');
  assert.match(final.error, /unexpected tools: MCP unexpected/);
});

test('Codex steers and interrupts the active follow-up using its own turn ID', async () => {
  const first = requestPages(0);
  const f = fixture([first, undefined]);
  // Abort from the second steering registration while turn 2 is active.
  const register = f.input.onSteer!;
  let steered: Promise<boolean> | undefined;
  f.input.onSteer = send => {
    register(send);
    if (f.steer.length === 2) {
      steered = send('One more detail.', false);
      f.controller.abort();
    }
  };
  const events = await f.collect();
  assert.equal(await steered, true);
  assert.equal(await f.steer[0]('Stale callback.', false), false);
  assert.deepEqual(f.calls.filter(call => /turn\/(steer|interrupt)/.test(call.method)).map(call =>
    [call.method, call.params.expectedTurnId ?? call.params.turnId]), [['turn/steer', '2'], ['turn/interrupt', '2']]);
  assert.deepEqual(events.at(-1), { type: 'interrupted', partialText: first });
  assert.equal(events.some(event => event.type === 'completed'), false);
});
