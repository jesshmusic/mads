// Sign in with ChatGPT against a fake OpenAI (fixtures only; nothing here reaches OpenAI).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { SignInWithChatGPT, SIWC, type Vault } from '../src/siwc.ts';
import { tempDir } from './helpers/tmp.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const ISS = 'https://auth.openai.com';
const jwt = (claims: object, key = privateKey) => {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${h}.${p}.${sign('sha256', Buffer.from(`${h}.${p}`), key).toString('base64url')}`;
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sse = (events: object[]) => new Response(new ReadableStream({ start(c) { for (const e of events) c.enqueue(new TextEncoder().encode(`event: x\ndata: ${JSON.stringify(e)}\n\n`)); c.close(); } }), { status: 200 });

function fake() {
  const calls: { url: string; body?: string }[] = [];
  const f = {
    nonce: '', scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct', idKey: privateKey,
    refreshes: 0, responses: [] as (Response | (() => Response))[], tokens: { access: 'at-1', refresh: 'rt-1' },
    calls,
    fetch: (async (input: any, init?: any) => {
      const url = String(input); calls.push({ url, body: init?.body });
      if (url === SIWC.discovery) return json({ issuer: ISS, jwks_uri: 'https://auth.openai.com/jwks', revocation_endpoint: 'https://auth.openai.com/revoke' });
      if (url.endsWith('/jwks')) return json({ keys: [jwk] });
      if (url.endsWith('/revoke')) return new Response('', { status: 200 });
      if (url === SIWC.token) {
        const q = new URLSearchParams(init.body);
        if (q.get('grant_type') === 'refresh_token') {
          f.refreshes++; await new Promise(r => setTimeout(r, 20));
          if (q.get('refresh_token') !== f.tokens.refresh) return json({ error: 'refresh_token_reused' }, 400);
          f.tokens = { access: `at-${f.refreshes + 1}`, refresh: `rt-${f.refreshes + 1}` };
          return json({ access_token: f.tokens.access, refresh_token: f.tokens.refresh, expires_in: 3600, scope: f.scope });
        }
        return json({ access_token: f.tokens.access, refresh_token: f.tokens.refresh, expires_in: 3600, scope: f.scope,
          id_token: jwt({ iss: ISS, aud: q.get('client_id'), sub: 'user-1', email: 'owner@example.test', nonce: f.nonce, exp: Math.floor(Date.now() / 1000) + 3600,
            'https://api.openai.com/auth': { chatgpt_plan_type: 'pro' } }, f.idKey) });
      }
      if (url === `${SIWC.api}/models`) return json({ models: [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' },
        { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra', visibility: 'list' }, { slug: 'internal-x', visibility: 'hide' }] });
      if (url === `${SIWC.api}/responses`) {
        const response = f.responses.shift();
        return typeof response === 'function' ? response() : response ?? json({ error: { code: 'unexpected' } }, 500);
      }
      return json({}, 404);
    }) as typeof fetch,
  };
  return f;
}
function memVault(): Vault & { data?: string } {
  const v: any = { kind: 'memory', data: undefined, async load() { return v.data; }, async save(t: string) { v.data = t; }, async clear() { v.data = undefined; } };
  return v;
}
const tmp = () => tempDir('mas-siwc-');
const REDIRECT = 'http://127.0.0.1:47821/auth/callback';

async function signedIn() {
  const f = fake(); const vault = memVault(); const dir = tmp();
  const s = new SignInWithChatGPT(dir, { fetch: f.fetch, vault });
  const u = new URL(s.beginSignIn(REDIRECT)); f.nonce = u.searchParams.get('nonce')!;
  const r = await s.completeSignIn(new URLSearchParams({ code: 'c1', state: u.searchParams.get('state')!, client_id: 'oaiapp_123', scope: f.scope }));
  assert.ok(r.ok, r.message);
  return { s, f, vault, dir };
}

test('SIWC: sign-in completes only for the attempt the broker started; the PKCE verifier matches; tokens stay in the vault', async () => {
  const f = fake(); const vault = memVault(); const dir = tmp();
  const s = new SignInWithChatGPT(dir, { fetch: f.fetch, vault });
  const u = new URL(s.beginSignIn(REDIRECT)); f.nonce = u.searchParams.get('nonce')!;
  assert.equal((await s.completeSignIn(new URLSearchParams({ code: 'c', state: 'forged' }))).ok, false);
  const u2 = new URL(s.beginSignIn(REDIRECT)); f.nonce = u2.searchParams.get('nonce')!;
  const r = await s.completeSignIn(new URLSearchParams({ code: 'c1', state: u2.searchParams.get('state')!, client_id: 'oaiapp_123' }));
  assert.ok(r.ok, r.message);
  const ex = new URLSearchParams(f.calls.find(c => c.url === SIWC.token)!.body);
  assert.equal(createHash('sha256').update(ex.get('code_verifier')!).digest('base64url'), u2.searchParams.get('code_challenge'));
  assert.equal(ex.get('client_id'), 'oaiapp_123'); assert.equal(ex.get('redirect_uri'), REDIRECT);
  const st = await s.status();
  assert.equal(st.signedIn, true); assert.equal(st.planUsageGranted, true); assert.equal(st.account?.plan, 'pro');
  assert.ok(!JSON.stringify(st).includes('at-1') && !JSON.stringify(st).includes('rt-1'), 'status never exposes tokens');
  assert.match(vault.data!, /rt-1/);
  // The same state can't be used twice; the next sign-in reuses the issued client ID and sends no name hint.
  assert.equal((await s.completeSignIn(new URLSearchParams({ code: 'c1', state: u2.searchParams.get('state')! }))).ok, false);
  const q3 = new URL(s.beginSignIn(REDIRECT)).searchParams;
  assert.equal(q3.get('client_id'), 'oaiapp_123'); assert.equal(q3.get('agent_name_hint'), null);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'registration.json'), 'utf8'))).sort(), ['clientId', 'hostId']);
});

test('SIWC: an ID token with a wrong nonce or signature is refused, and nothing is stored', async () => {
  for (const mode of ['nonce', 'signature'] as const) {
    const f = fake(); const vault = memVault();
    const s = new SignInWithChatGPT(tmp(), { fetch: f.fetch, vault });
    const u = new URL(s.beginSignIn(REDIRECT));
    f.nonce = mode === 'nonce' ? 'other' : u.searchParams.get('nonce')!;
    if (mode === 'signature') f.idKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const r = await s.completeSignIn(new URLSearchParams({ code: 'c', state: u.searchParams.get('state')!, client_id: 'oaiapp_1' }));
    assert.equal(r.ok, false); assert.match(r.message, mode === 'nonce' ? /nonce/ : /signature/); assert.equal(vault.data, undefined);
  }
});

test('SIWC: an expiring token is refreshed once for concurrent callers, and the rotated refresh token is stored', async () => {
  const { s, f, vault } = await signedIn();
  const c = JSON.parse(vault.data!); c.expiresAt = Date.now() + 1000; vault.data = JSON.stringify(c);
  (s as any).loaded = false;
  const [a, b] = await Promise.all([s.accessToken(), s.accessToken()]);
  assert.equal(a, 'at-2'); assert.equal(b, 'at-2'); assert.equal(f.refreshes, 1);
  assert.equal(JSON.parse(vault.data!).refreshToken, 'rt-2');
});

test('SIWC: a response counts only when completed; usage-limit errors stop further requests (no other billing path)', async () => {
  const { s, f } = await signedIn();
  f.responses.push(sse([{ type: 'response.output_text.delta', delta: 'conn' }, { type: 'response.output_text.delta', delta: 'ected' },
    { type: 'response.completed', response: { model: 'gpt-6.3-astra', usage: { input_tokens: 10, output_tokens: 1 } } }]));
  const t = await s.test('gpt-6.3-astra');
  assert.ok(t.ok); assert.equal(t.text, 'connected');
  const body = JSON.parse(f.calls.filter(c => c.url.endsWith('/responses')).at(-1)!.body!);
  assert.equal(body.store, false); assert.equal(body.stream, true); assert.ok(Array.isArray(body.input)); assert.ok(body.instructions);
  for (const k of ['temperature', 'max_output_tokens', 'previous_response_id', 'metadata']) assert.ok(!(k in body), k);
  // A stream that ends without response.completed is a failure.
  f.responses.push(sse([{ type: 'response.output_text.delta', delta: 'partial' }]));
  assert.equal((await s.test('gpt-6.3-astra')).code, 'stream_incomplete');
  // Usage exhausted: reported, then no further plan-funded requests.
  f.responses.push(json({ error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } }, 429));
  const u = await s.test('gpt-6.3-astra');
  assert.equal(u.code, 'subscription_sharing_usage_limit_exceeded'); assert.match(u.detail!, /used up/);
  const before = f.calls.length;
  assert.equal((await s.test('gpt-6.3-astra')).code, 'subscription_sharing_usage_limit_exceeded');
  assert.equal(f.calls.filter(c => c.url.endsWith('/responses')).length, f.calls.slice(0, before).filter(c => c.url.endsWith('/responses')).length, 'no request was sent');
  // Not eligible is reported plainly.
  const g = await signedIn();
  g.f.responses.push(json({ error: { code: 'subscription_sharing_user_not_eligible', message: 'no' } }, 403));
  assert.match((await g.s.test('gpt-6.3-astra')).detail!, /not eligible/);
});

const request = { model: 'gpt-6.3-astra', instructions: 'Test', input: [] };
const responseCalls = (f: ReturnType<typeof fake>) => f.calls.filter(c => c.url.endsWith('/responses'));
const droppedConnection = (code: string) => new TypeError('fetch failed', { cause: Object.assign(new Error('private transport detail'), { code }) });

test('SIWC: an HTTP failure or a stream that drops after a delta is never replayed', async () => {
  const { s, f } = await signedIn();
  f.responses.push(json({ error: { code: 'upstream_error', message: 'Upstream failed' } }, 503));
  await assert.rejects(s.respond(request), { code: 'upstream_error' });
  assert.equal(responseCalls(f).length, 1);

  const deltas: string[] = [];
  let emitted = false;
  f.responses.push(new Response(new ReadableStream({
    pull(controller) {
      if (emitted) { controller.error(droppedConnection('ECONNRESET')); return; }
      emitted = true;
      controller.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"Partial"}\n\n'));
    },
  })));
  await assert.rejects(s.respond({ ...request, onDelta: text => deltas.push(text) }), { code: 'ECONNRESET' });
  assert.deepEqual(deltas, ['Partial']);
  assert.equal(responseCalls(f).length, 2);
});

test('SIWC: sign-out revokes the refresh token at OpenAI and forgets it locally', async () => {
  const { s, f, vault } = await signedIn();
  await s.signOut();
  const rv = f.calls.find(c => c.url.endsWith('/revoke'))!;
  assert.equal(new URLSearchParams(rv.body).get('token'), 'rt-1'); assert.equal(new URLSearchParams(rv.body).get('token_type_hint'), 'refresh_token');
  assert.equal(vault.data, undefined); assert.equal((await s.status()).signedIn, false);
});
