import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { ClaudeAdapter } from '../src/adapters/claude.ts';
import { tempDir } from './helpers/tmp.ts';
import { spawnOverride } from '../src/proc.ts';
import type { AgentEvent, RunInput } from '../src/contracts.ts';

// A fake Claude Code child that speaks the stream-json protocol as probed against Claude Code 2.1.350: a stdin message
// gets command_lifecycle 'queued' at once; its isReplay echo and 'started' come only when the model reads it.
function fakeChild() {
  const child: any = new EventEmitter();
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
  child.stdin = stdin; child.stdout = stdout; child.stderr = stderr; child.pid = undefined; child.exitCode = null; child.signalCode = null;
  const out = (m: object) => stdout.write(JSON.stringify(m) + '\n');
  const received: any[] = [];
  let buf = '';
  stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) { const m = JSON.parse(l); received.push(m); child.onMessage?.(m); } } });
  const exit = () => { child.exitCode = 0; stdout.end(); child.emit('close', 0); };
  return { child, out, received, exit };
}
const result = (text: string) => ({ type: 'result', subtype: 'success', is_error: false, result: text, stop_reason: 'end_turn', session_id: 's', usage: {} });

async function run(script: (fake: ReturnType<typeof fakeChild>, send: Parameters<NonNullable<RunInput['onSteer']>>[0]) => Promise<void>) {
  const fake = fakeChild();
  spawnOverride.fn = () => fake.child;
  const adapter = new ClaudeAdapter();
  (adapter as any).resolve = () => 'stub-claude';
  let send!: Parameters<NonNullable<RunInput['onSteer']>>[0];
  const input: RunInput = { runId: 'r', conversationId: 'c', projectRoot: process.cwd(), agentCwd: process.cwd(), prompt: 'go', developerInstructions: 'x',
    onSteer: s => { send = s; } };
  const events: AgentEvent[] = [];
  const done = (async () => { for await (const e of adapter.run(input, new AbortController().signal)) events.push(e); })();
  try { await script(fake, (b, n, f) => send(b, n, f)); } finally { spawnOverride.fn = undefined; }
  await done;
  return events;
}
const tick = () => new Promise(r => setTimeout(r, 20));

test('a mid-reply send is delivered as soon as Claude Code queues it, however long the current step runs', async () => {
  let delivered: boolean | undefined;
  const events = await run(async (f, send) => {
    f.child.onMessage = (m: any) => { if (m.uuid) f.out({ type: 'command_lifecycle', command_uuid: m.uuid, state: 'queued' }); };
    f.out({ type: 'system', subtype: 'init', session_id: 's', model: 'm' });
    await tick();
    const sent = send('Also say banana.', false).then(v => { delivered = v; });
    await sent;                                    // resolves on 'queued', with no replay echo yet
    assert.equal(delivered, true);
    const uuid = f.received.at(-1).uuid;
    // The turn's first result arrives before the message is read: the process stays open for it.
    f.out(result('first'));
    await tick();
    f.out({ type: 'user', isReplay: true, uuid, message: { role: 'user', content: 'Also say banana.' } });
    f.out({ type: 'command_lifecycle', command_uuid: uuid, state: 'started' });
    f.out(result('Banana.'));
    await tick(); f.exit();
  });
  const done = events.filter(e => e.type === 'completed') as any[];
  assert.equal(done.length, 1);
  assert.equal(done[0].text, 'Banana.');
  assert.equal(events.some(e => e.type === 'failed'), false);
});

test('the reply written before a mid-turn message is kept when the answer to it arrives', async () => {
  const delta = (text: string) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
  const events = await run(async (f, send) => {
    f.child.onMessage = (m: any) => { if (m.uuid) f.out({ type: 'command_lifecycle', command_uuid: m.uuid, state: 'queued' }); };
    f.out({ type: 'system', subtype: 'init', session_id: 's', model: 'm' });
    f.out(delta('The long essay.'));
    await tick();
    await send('A quick question?', false);
    const uuid = f.received.at(-1).uuid;
    f.out(result('The long essay.'));
    await tick();
    f.out({ type: 'command_lifecycle', command_uuid: uuid, state: 'started' });
    f.out({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } });
    f.out(delta('Red.'));
    f.out(result('Red.'));
    await tick(); f.exit();
  });
  const done = events.filter(e => e.type === 'completed') as any[];
  assert.equal(done[0].text, 'The long essay.\n\nRed.');
  assert.equal(done[0].text.slice(done[0].answerStart), 'Red.');
});

test('a send is rejected (not reported delivered) when Claude Code exits before acknowledging it', async () => {
  let error: unknown;
  await run(async (f, send) => {
    f.out({ type: 'system', subtype: 'init', session_id: 's', model: 'm' });
    await tick();
    const sent = send('hello', false).catch(e => { error = e; });
    await tick(); f.exit(); await sent;
  });
  assert.match(String((error as Error)?.message), /did not confirm delivery/);
});

test('an image sent mid-reply goes to Claude as an image; one that cannot be read says so', async () => {
  let content: any;
  const file = { id: 'att_1', name: 'shot.png', kind: 'image' as const, mime: 'image/png', size: 3, path: 'Z:/missing/shot.png' };
  await run(async (f, send) => {
    f.child.onMessage = (m: any) => { if (m.uuid) { content = m.message.content; f.out({ type: 'command_lifecycle', command_uuid: m.uuid, state: 'queued' }); f.out({ type: 'command_lifecycle', command_uuid: m.uuid, state: 'started' }); } };
    f.out({ type: 'system', subtype: 'init', session_id: 's', model: 'm' });
    await tick();
    const dir = tempDir('mas-image-'), real = path.join(dir, 'real.png');
    fs.writeFileSync(real, Buffer.from('abc'));
    await send('See this', true, [{ ...file, path: real }, file]);
    f.out(result('Seen.')); await tick(); f.exit();
  });
  assert.deepEqual(content.map((p: any) => p.type), ['text', 'text', 'image', 'text']);
  assert.equal(content[2].source.data, Buffer.from('abc').toString('base64'));
  assert.match(content[3].text, /Image unavailable: shot\.png/);
});

test('an older Claude Code that only replays still confirms the send', async () => {
  let ok: boolean | undefined;
  await run(async (f, send) => {
    f.child.onMessage = (m: any) => { if (m.uuid) f.out({ type: 'user', isReplay: true, uuid: m.uuid, message: { role: 'user', content: 'x' } }); };
    f.out({ type: 'system', subtype: 'init', session_id: 's', model: 'm' });
    await tick();
    ok = await send('hi', true);
    f.out(result('done')); await tick(); f.exit();
  });
  assert.equal(ok, true);
});

test('the result for a background command cut off by the last reply is not taken for this one', async () => {
  const events = await run(async f => {
    f.out({ type: 'system', subtype: 'task_notification', status: 'stopped', reason: 'unfinished_at_resume', session_id: 's' });
    f.out({ type: 'system', subtype: 'init', session_id: 's', model: 'm' });
    f.out({ ...result(''), stop_reason: null, num_turns: 0, origin: { kind: 'task-notification' } });
    await tick();
    f.out(result('Yes, it cooked.')); await tick(); f.exit();
  });
  assert.deepEqual(events.filter(e => e.type === 'completed').map((e: any) => e.text), ['Yes, it cooked.']);
});
