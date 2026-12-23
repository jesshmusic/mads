import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ClaudeAdapter } from '../src/adapters/claude.ts';
import type { AgentEvent, RunInput } from '../src/contracts.ts';

const requestPages = (...offsets: number[]) =>
  '```read-task\n' + JSON.stringify(offsets.map(offset => ({ id: 'MADS-045', offset }))) + '\n```';

function fixture(replies: (string | undefined)[], lastAnswerStart?: number) {
  const adapter = new ClaudeAdapter();
  const controller = new AbortController();
  const reads: number[] = [];
  const calls: { input: RunInput; systemFile?: string }[] = [];
  const closed: number[] = [];
  const input: RunInput = {
    runId: randomUUID(), conversationId: 'chat', projectRoot: process.cwd(), agentCwd: process.cwd(),
    prompt: 'Read the full task.', developerInstructions: 'Stay within the assigned project.', providerSession: 'previous',
    model: 'test-model', effort: 'medium', write: true, extraCommands: ['npm run build'],
    images: ['original.png'], attachments: [{ id: 'original', kind: 'image', name: 'original.png', path: 'original.png', mime: 'image/png', size: 10 }],
    readTask: (id, offset) => { assert.equal(id, 'MADS-045'); reads.push(offset); return `PAGE(${offset})`; },
  };
  const stub = adapter as unknown as {
    resolve(): string;
    runTurn(exe: string, input: RunInput, signal: AbortSignal, systemFile?: string): AsyncIterable<AgentEvent>;
  };
  stub.resolve = () => 'stub-claude';
  stub.runTurn = async function* (exe, turn, signal, systemFile) {
    assert.equal(exe, 'stub-claude');
    assert.equal(signal, controller.signal);
    const index = calls.length;
    assert.equal(closed.length, index, 'the prior child has settled before resuming');
    assert.ok(index < replies.length, 'unexpected follow-up');
    assert.ok(systemFile);
    assert.equal(readFileSync(systemFile, 'utf8'), input.developerInstructions);
    calls.push({ input: turn, systemFile });
    const providerSession = 'session';
    const model = 'test-model';
    let finished = false;
    try {
      turn.onSteer?.(async () => !finished && !signal.aborted);
      yield { type: 'started', providerSession, model };
      const reply = replies[index];
      if (reply === undefined) {
        assert.ok(signal.aborted);
        yield { type: 'interrupted', partialText: 'Reading the page.' };
        return;
      }
      yield { type: 'delta', text: reply };
      yield { type: 'completed', providerSession, model, text: reply,
        answerStart: index === replies.length - 1 ? lastAnswerStart : undefined,
        usage: { inputTokens: 3, cachedInputTokens: index ? 5 : undefined, outputTokens: 2, costUsdEstimate: 0.25, raw: { modelUsage: [model] } } };
    } finally {
      finished = true;
      closed.push(index);
    }
  };

  async function collect() {
    const events: AgentEvent[] = [];
    for await (const event of adapter.run(input, controller.signal)) events.push(event);
    if (calls.length) assert.equal(existsSync(calls[0].systemFile!), false);
    return events;
  }
  return { calls, collect, controller, input, reads };
}

test('Claude resumes the same session, reuses instructions and emits one completion with the last answer and combined usage', async () => {
  const first = 'Reading the task.\n' + requestPages(0, 8000, 0);
  const progress = 'Read two pages.\n\n';
  const answer = 'Reviewed both pages.';
  const f = fixture([first, progress + answer], progress.length);
  const events = await f.collect();
  assert.deepEqual(f.reads, [0, 8000]);
  assert.equal(f.calls.length, 2);
  const [initial, next] = f.calls;
  assert.equal(initial.input, f.input);
  assert.equal(next.systemFile, initial.systemFile);
  assert.equal(next.input.providerSession, 'session');
  assert.equal(next.input.write, f.input.write);
  assert.equal(next.input.extraCommands, f.input.extraCommands);
  assert.equal(next.input.effort, f.input.effort);
  assert.equal(next.input.attachments, undefined);
  assert.equal(next.input.images, undefined);
  assert.match(next.input.prompt, /PAGE\(0\)[\s\S]*PAGE\(8000\)/);
  const args = ClaudeAdapter.args(next.input.providerSession, next.input.developerInstructions, next.input.model,
    next.input.write, next.input.extraCommands, next.input.effort, next.input.auto, next.systemFile);
  assert.equal(args[args.indexOf('--resume') + 1], 'session');
  assert.equal(args[args.indexOf('--append-system-prompt-file') + 1], next.systemFile);
  const text = first + '\n\n' + progress + answer;
  assert.equal(events.filter(event => event.type === 'delta').map(event => event.text).join(''), text);
  assert.deepEqual(events.filter(event => event.type === 'completed'), [{
    type: 'completed', providerSession: 'session', model: 'test-model', text, answerStart: text.length - answer.length,
    usage: { inputTokens: 6, cachedInputTokens: 5, outputTokens: 4, costUsdEstimate: 0.5, raw: { modelUsage: ['test-model'] } },
  }]);
});

test('Claude registers steering for the current child and preserves partial text if the follow-up is stopped', async () => {
  const first = requestPages(0);
  const f = fixture([first, undefined]);
  const steer: Parameters<NonNullable<RunInput['onSteer']>>[0][] = [];
  let steered: Promise<boolean> | undefined;
  f.input.onSteer = send => {
    steer.push(send);
    if (steer.length === 2) {
      steered = send('One more detail.', true);
      f.controller.abort();
    }
  };
  const events = await f.collect();
  assert.equal(await steered, true);
  assert.equal(await steer[0]('Previous child.', false), false);
  assert.deepEqual(events.at(-1), { type: 'interrupted', partialText: first + '\n\nReading the page.' });
  assert.equal(events.some(event => event.type === 'completed'), false);
});

test('Claude does not launch another child if cancellation arrives while preparing a page', async () => {
  const first = requestPages(0);
  const f = fixture([first]);
  const read = f.input.readTask!;
  f.input.readTask = (id, offset) => { f.controller.abort(); return read(id, offset); };
  const events = await f.collect();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(events.at(-1), { type: 'interrupted', partialText: first });
});
