// GPT's read-only project file tools and owner-approved access outside the project. Fake OpenAI only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SignInWithChatGPT, SIWC, type Vault } from '../src/siwc.ts';
import { GptAdapter } from '../src/adapters/gpt.ts';
import { ProjectFiles, runFileTool } from '../src/projectfiles.ts';
import type { AgentEvent, RunInput } from '../src/contracts.ts';
import { tempDir } from './helpers/tmp.ts';

const enc = new TextEncoder();
const frame = (e: object) => enc.encode(`data: ${JSON.stringify(e)}\n\n`);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function project() {
  const root = tempDir('mas-files-');
  fs.mkdirSync(path.join(root, 'Docs', 'caves'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Docs', 'caves', 'HANDOFF.md'), '# Caves\nroof cover = terrain - roof\nslope 57.5 degrees\n');
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
  fs.mkdirSync(path.join(root, '.git')); fs.writeFileSync(path.join(root, '.git', 'config'), 'x');
  fs.mkdirSync(path.join(root, 'Intermediate')); fs.writeFileSync(path.join(root, 'Intermediate', 'big.txt'), 'slope 57.5');
  fs.writeFileSync(path.join(root, 'shot.png'), Buffer.from('89504e470d0a1a0a0000', 'hex'));
  const outside = tempDir('mas-downloads-');
  fs.writeFileSync(path.join(outside, 'notes.txt'), 'from downloads');
  return { root, outside };
}

test('Project files: list, find, read, search stay inside the project; secrets, .git and generated folders are refused or skipped', () => {
  const { root, outside } = project(); const f = new ProjectFiles(root);
  const ls = f.list('.', 3);
  assert.match(ls, /Docs\//); assert.match(ls, /HANDOFF\.md/); assert.doesNotMatch(ls, /\.env|\.git\//); assert.match(ls, /Intermediate\/ \(generated/);
  assert.equal(f.find('HANDOFF*'), 'Docs/caves/HANDOFF.md');
  assert.match(f.read('Docs/caves/HANDOFF.md'), /2\troof cover = terrain - roof/);
  assert.match(f.read('Docs/caves/HANDOFF.md', 3, 1), /lines 3–3 of 4/);
  const s = f.search('57\\.5');
  assert.match(s, /Docs\/caves\/HANDOFF\.md:3:/); assert.doesNotMatch(s, /Intermediate/, 'generated folders are not searched');
  assert.match(runFileTool(f, 'read_file', JSON.stringify({ path: '.env' })).text, /error: not readable.*secrets/);
  assert.match(runFileTool(f, 'read_file', JSON.stringify({ path: '.git/config' })).text, /error: not readable/);
  assert.match(runFileTool(f, 'read_file', JSON.stringify({ path: '../' + path.basename(outside) + '/notes.txt' })).text, /outside the project.*request_access/);
  assert.match(runFileTool(f, 'read_file', JSON.stringify({ path: path.join(outside, 'notes.txt') })).text, /outside the project/);
  assert.equal(runFileTool(f, 'view_image', JSON.stringify({ path: 'shot.png' })).image?.mime, 'image/png');
  // Once the owner allows it, the outside folder is readable by absolute path.
  const g = new ProjectFiles(root, [outside]);
  assert.match(g.read(path.join(outside, 'notes.txt')), /from downloads/);
});

/** A fake OpenAI that answers with a tool call first, then text. Records every request body. */
function scripted(rounds: ((body: any) => object[])[]) {
  const dir = tempDir('mas-gpt-');
  fs.writeFileSync(path.join(dir, 'registration.json'), JSON.stringify({ hostId: 'urn:uuid:00000000-0000-4000-8000-000000000000', clientId: 'oaiapp_test' }));
  const v: any = { data: JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: Date.now() + 3600_000, scope: `openid offline_access ${SIWC.planScope}`, account: {} }) };
  v.load = async () => v.data; v.save = async (t: string) => { v.data = t; }; v.clear = async () => { v.data = undefined; };
  const bodies: any[] = [];
  const fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url === `${SIWC.api}/models`) return json({ models: [{ slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra', visibility: 'list' }] });
    if (url === `${SIWC.api}/responses`) {
      const b = JSON.parse(init.body); bodies.push(b); const evs = rounds[bodies.length - 1](b);
      return new Response(new ReadableStream({ start(c) { for (const e of evs) c.enqueue(frame(e)); c.close(); } }));
    }
    return json({}, 404);
  }) as typeof globalThis.fetch;
  return { siwc: new SignInWithChatGPT(dir, { fetch, vault: v as Vault }), bodies };
}
const done = (u = 10) => ({ type: 'response.completed', response: { model: 'gpt-6.3-astra', usage: { input_tokens: u, output_tokens: 2 } } });
const call = (name: string, args: object, id = 'call_1') => ({ type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_' + id, call_id: id, name, arguments: JSON.stringify(args) } });
const reasoning = { type: 'response.output_item.done', item: { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC' } };
const say = (t: string) => ({ type: 'response.output_text.delta', delta: t });
const collect = async (it: AsyncIterable<AgentEvent>) => { const out: AgentEvent[] = []; for await (const e of it) out.push(e); return out; };
const input = (root: string, over: Partial<RunInput> = {}): RunInput => ({ runId: 'r', conversationId: 'c', projectRoot: root, agentCwd: root, prompt: 'p', fullPrompt: 'review the caves', developerInstructions: 'ROLE', fileTools: true, ...over });

test('GPT reads a project file through a tool call, with encrypted reasoning replayed (store:false)', async () => {
  const { root } = project();
  const { siwc, bodies } = scripted([() => [reasoning, call('read_file', { path: 'Docs/caves/HANDOFF.md' }), done(100)], () => [say('The roof formula is clear.'), done(200)]]);
  const ev = await collect(new GptAdapter(siwc).run(input(root), new AbortController().signal));
  const end = ev.at(-1) as any;
  assert.equal(end.type, 'completed'); assert.equal(end.text, 'The roof formula is clear.'); assert.equal(end.usage.inputTokens, 300, 'usage adds up over rounds');
  assert.ok(ev.some(e => e.type === 'tool' && e.name === 'read_file' && /HANDOFF/.test(e.status)));
  assert.equal(bodies[0].store, false); assert.deepEqual(bodies[0].include, ['reasoning.encrypted_content']);
  assert.deepEqual(bodies[0].tools.map((t: any) => t.name).sort(), ['find_files', 'list_files', 'read_file', 'search_files', 'view_image'], 'no request_access without an owner to ask');
  const second = bodies[1].input;
  assert.deepEqual(second[1], { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC' });
  assert.deepEqual(second[2], { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: JSON.stringify({ path: 'Docs/caves/HANDOFF.md' }) });
  assert.equal(second[3].type, 'function_call_output'); assert.match(second[3].output, /roof cover = terrain - roof/);
});

test('GPT asks the owner for a path outside the project; allowed means it can read it in the same reply; denied means it cannot', async () => {
  const { root, outside } = project(); const file = path.join(outside, 'notes.txt');
  const asked: string[] = [];
  for (const allow of [true, false]) {
    const { siwc, bodies } = scripted([
      () => [call('request_access', { path: file, reason: 'the owner put the render notes in Downloads' }), done()],
      () => [call('read_file', { path: file }, 'call_2'), done()],
      () => [say('ok'), done()]]);
    const ev = await collect(new GptAdapter(siwc).run(input(root, { askAccess: async (p, why) => { asked.push(`${p}|${why}`); return allow; } }), new AbortController().signal));
    assert.equal((ev.at(-1) as any).type, 'completed');
    assert.match(bodies[1].input.at(-1).output, allow ? /owner allowed/ : /did not allow/);
    assert.match(bodies[2].input.at(-1).output, allow ? /from downloads/ : /outside the project/);
  }
  assert.equal(asked.length, 2); assert.match(asked[0], /render notes in Downloads/);
});
