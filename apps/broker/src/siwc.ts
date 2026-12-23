// Sign in with ChatGPT (OpenAI's documented flow for personal projects that run locally); see docs/research/SIWC_FEASIBILITY.md.
// - OAuth 2.0 authorization code + PKCE (S256), dynamic client registration, loopback redirect to this broker.
// - Usage comes from the user's own ChatGPT plan allowance. There is no API key, no paid fallback, and the Studio never
//   reads or reuses ChatGPT or Codex credentials: this is a separate authorization the user grants in their browser.
// - Tokens stay in the broker (encrypted at rest), never in the browser, logs, URLs or agent processes.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createPublicKey, randomBytes, randomUUID, verify as cryptoVerify } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

export const SIWC = {
  authorize: 'https://auth.openai.com/api/accounts/authorize',
  token: 'https://auth.openai.com/api/accounts/oauth/token',
  discovery: 'https://auth.openai.com/.well-known/openid-configuration',
  api: 'https://api.openai.com/v1',
  resource: 'https://api.openai.com/v1',
  scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
  planScope: 'chatgpt.tokens.use.direct',
  appName: 'Multi-Agent Development Studio',
  manageUsage: 'https://chatgpt.com/settings/usage',
} as const;
export const PREFERRED_MODEL = /^gpt-6\.3-astra\b/i;

export type Fetch = typeof fetch;
export interface Vault { load(): Promise<string | undefined>; save(text: string): Promise<void>; clear(): Promise<void>; kind: string }
type Creds = { accessToken: string; refreshToken: string; idToken?: string; expiresAt: number; scope: string;
  account: { sub?: string; email?: string; plan?: string } };
type Pending = { state: string; nonce: string; verifier: string; redirectUri: string; clientId: string; expires: number };
/** efforts: the reasoning levels the account's model list reports for this model; empty when it reports none. */
export type ModelInfo = { slug: string; name: string; efforts: string[] };
/** Reasoning levels a /models entry reports (strings or { effort } objects, under any of the names OpenAI's model lists use). */
export function reportedEfforts(m: any): string[] {
  const list = m?.supported_reasoning_levels ?? m?.supported_reasoning_efforts ?? m?.reasoning_levels;
  return Array.isArray(list) ? [...new Set(list.map((e: any) => typeof e === 'string' ? e : e?.effort ?? e?.reasoning_effort).filter((e: unknown): e is string => typeof e === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(e)))] : [];
}
export type TestResult = { ok: boolean; model: string; text?: string; code?: string; detail?: string; ms: number };

export class SiwcError extends Error { code: string; constructor(code: string, message: string) { super(message); this.code = code; } }

const transientConnectionCodes = new Set([
  'EAI_AGAIN', 'ENOTFOUND', 'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EHOSTUNREACH',
  'ENETUNREACH', 'EPIPE', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET',
]);

function connectionCode(error: any): string | undefined {
  // Node groups IPv4/IPv6 attempts in an AggregateError whose own code can be missing (2026-12-16: GPT runs failed with a
  // bare "fetch failed").
  const code = error?.cause?.code ?? error?.code ?? error?.cause?.errors?.find?.((e: any) => e?.code)?.code;
  return typeof code === 'string' && /^(?:E[A-Z0-9_]+|UND_ERR_[A-Z0-9_]+)$/.test(code) ? code : undefined;
}

/** Codes and error type names only: transport messages can carry private detail. */
function connectionFailure(error: any, code: string | undefined): unknown {
  if (code) return new SiwcError(code, `Network connection failed (${code}).`);
  if (error instanceof TypeError && error.message === 'fetch failed') {
    const name = (error.cause as any)?.name;
    const kind = typeof name === 'string' && /^[A-Za-z]+$/.test(name) ? name : 'no error code';
    return new SiwcError('network', `Network connection failed (${kind}).`);
  }
  return error;
}

const b64url = (b: Buffer) => b.toString('base64url');

/** Windows: DPAPI (current user) through PowerShell, data on stdin. Elsewhere: an owner-only file (macOS Keychain: Gate E). */
export function fileVault(file: string): Vault {
  const win = process.platform === 'win32';
  const ps = (script: string, input: string) => new Promise<string>((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(out.trim()) : reject(new Error(`protected storage failed (${code}): ${err.trim().slice(0, 200)}`)));
    p.stdin.end(input);
  });
  const prot = (fn: 'Protect' | 'Unprotect') => `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${fn}($b,$null,'CurrentUser')))`;
  return {
    kind: win ? 'Windows DPAPI (current user)' : 'owner-only file',
    async load() {
      if (!fs.existsSync(file)) return undefined;
      const raw = fs.readFileSync(file, 'utf8');
      return win ? Buffer.from(await ps(prot('Unprotect'), raw), 'base64').toString('utf8') : raw;
    },
    async save(text) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const data = win ? await ps(prot('Protect'), Buffer.from(text, 'utf8').toString('base64')) : text;
      fs.writeFileSync(file + '.tmp', data, { mode: 0o600 }); fs.renameSync(file + '.tmp', file);
    },
    async clear() { fs.rmSync(file, { force: true }); },
  };
}

export class SignInWithChatGPT {
  private dir: string; private vault: Vault; private fetch: Fetch; private log: (m: string) => void;
  private pending?: Pending;
  private creds?: Creds; private loaded = false;
  private refreshing?: Promise<Creds>;
  lastError: string | null = null;
  models: ModelInfo[] | null = null;
  lastTest: TestResult | null = null;
  usageExhaustedAt: string | null = null;

  constructor(dir: string, opts: { vault?: Vault; fetch?: Fetch; log?: (m: string) => void } = {}) {
    this.dir = dir; this.vault = opts.vault ?? fileVault(path.join(dir, 'credentials.bin'));
    this.fetch = opts.fetch ?? fetch; this.log = opts.log ?? (() => {});
  }

  // --- the owner's model choice (per device; not secret) ---
  private prefsFile() { return path.join(this.dir, 'prefs.json'); }
  selectedModel(): string | undefined { try { return JSON.parse(fs.readFileSync(this.prefsFile(), 'utf8')).model || undefined; } catch { return undefined; } }
  setModel(model: string | undefined) {
    if (model !== undefined && !/^[A-Za-z0-9._:-]{1,80}$/.test(model)) throw new SiwcError('bad_model', 'not a model name');
    fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(this.prefsFile(), JSON.stringify({ model: model ?? null }));
  }

  // --- per-device registration state (not secret: an opaque host ID and the client ID OpenAI issued) ---
  private regFile() { return path.join(this.dir, 'registration.json'); }
  private reg(): { hostId: string; clientId?: string } {
    try { return JSON.parse(fs.readFileSync(this.regFile(), 'utf8')); } catch { /* first use */ }
    const r = { hostId: `urn:uuid:${randomUUID()}` };   // opaque, never user-identifying (docs)
    this.writeReg(r); return r;
  }
  private writeReg(r: { hostId: string; clientId?: string }) {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.regFile() + '.tmp', JSON.stringify(r, null, 2)); fs.renameSync(this.regFile() + '.tmp', this.regFile());
  }

  private loading?: Promise<void>;
  /** Read the vault once; concurrent callers wait for the same read (never a half-loaded state). */
  private async load(): Promise<Creds | undefined> {
    if (!this.loaded) {
      this.loaded = true;
      this.loading = (async () => {
        try { const t = await this.vault.load(); this.creds = t ? JSON.parse(t) : undefined; }
        catch (e: any) { this.lastError = `stored sign-in could not be read: ${e.message}`; this.creds = undefined; }
      })();
    }
    await this.loading;
    return this.creds;
  }
  private async store(c: Creds) { await this.vault.save(JSON.stringify(c)); this.creds = c; }

  /** The signed-in person's first name, from the ID token verified at sign-in (no network call). */
  firstName(): string | null {
    const t = this.creds?.idToken; if (!t) return null;
    try {
      const c = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString('utf8'));
      const n = String(c.given_name ?? c.name ?? '').trim().split(/\s+/)[0];
      return n ? n.slice(0, 40) : null;
    } catch { return null; }
  }

  async status() {
    const c = await this.load(); const r = this.reg();
    return {
      signedIn: !!c, account: c?.account ?? null, planUsageGranted: !!c && c.scope.split(/\s+/).includes(SIWC.planScope),
      registered: !!r.clientId, storage: this.vault.kind, signInPending: !!this.pending && this.pending.expires > Date.now(),
      models: this.models, selectedModel: this.selectedModel() ?? null, preferredModel: this.models?.find(m => PREFERRED_MODEL.test(m.slug))?.slug ?? null,
      lastTest: this.lastTest, lastError: this.lastError, usageExhaustedAt: this.usageExhaustedAt, manageUsageUrl: SIWC.manageUsage,
    };
  }

  /** Step 1: the URL the owner opens. A fresh verifier, state and nonce every attempt; valid for 10 minutes. */
  beginSignIn(redirectUri: string): string {
    const r = this.reg();
    const verifier = b64url(randomBytes(32));
    const p: Pending = { state: b64url(randomBytes(24)), nonce: b64url(randomBytes(24)), verifier, redirectUri,
      clientId: r.clientId ?? 'dynamic_agent_client', expires: Date.now() + 10 * 60_000 };
    this.pending = p;
    const q = new URLSearchParams({ client_id: p.clientId, ext_agent_host_id: r.hostId, response_type: 'code', redirect_uri: redirectUri,
      scope: SIWC.scope, resource: SIWC.resource, state: p.state, nonce: p.nonce,
      code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' });
    if (!r.clientId) q.set('agent_name_hint', SIWC.appName);   // first registration only
    return `${SIWC.authorize}?${q}`;
  }

  /** Step 2: the browser comes back to the broker. Only the pending attempt's state is accepted. */
  async completeSignIn(query: URLSearchParams): Promise<{ ok: boolean; message: string }> {
    const p = this.pending;
    if (!p || p.expires < Date.now() || query.get('state') !== p.state) return { ok: false, message: 'This sign-in link is not the one the Studio started, or it expired. Start again from Settings.' };
    this.pending = undefined;
    if (query.get('error')) { this.lastError = `sign-in declined: ${query.get('error')}${query.get('error_description') ? ` (${query.get('error_description')})` : ''}`; return { ok: false, message: this.lastError }; }
    const code = query.get('code'); if (!code) return { ok: false, message: 'No authorization code was returned.' };
    // Save the issued client ID before the exchange, so a failed exchange never registers a second app (docs).
    const issued = query.get('client_id');
    const r = this.reg(); const clientId = issued ?? (p.clientId !== 'dynamic_agent_client' ? p.clientId : undefined);
    if (!clientId) return { ok: false, message: 'OpenAI did not return a client ID for this app.' };
    if (r.clientId !== clientId) this.writeReg({ ...r, clientId });
    try {
      const t = await this.tokenRequest({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: p.verifier, redirect_uri: p.redirectUri, resource: SIWC.resource });
      const claims = t.id_token ? await this.verifyIdToken(t.id_token, clientId, p.nonce) : undefined;
      if (!claims) throw new SiwcError('no_id_token', 'no ID token was returned');
      const auth = claims['https://api.openai.com/auth'] ?? {};
      await this.store({ accessToken: t.access_token, refreshToken: t.refresh_token, idToken: t.id_token, expiresAt: Date.now() + (Number(t.expires_in) || 3600) * 1000,
        scope: String(t.scope ?? ''), account: { sub: claims.sub, email: claims.email, plan: auth.chatgpt_plan_type } });
      this.lastError = null; this.usageExhaustedAt = null; this.models = null; this.lastTest = null;
      const granted = String(t.scope ?? '').split(/\s+/).includes(SIWC.planScope);
      this.log(`siwc: signed in${granted ? '' : ' (plan usage NOT granted)'}`);
      return { ok: true, message: granted ? 'Signed in. Plan usage was granted.' : 'Signed in, but plan usage was not granted, so the GPT reviewer can\'t run. Sign in again and allow it.' };
    } catch (e: any) {
      this.lastError = `sign-in failed: ${e.message}`; this.log(`siwc: ${this.lastError}`);
      return { ok: false, message: this.lastError };
    }
  }

  private async tokenRequest(form: Record<string, string>): Promise<any> {
    const r = await this.fetch(SIWC.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(form).toString() });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new SiwcError(String(j.error ?? `http_${r.status}`), String(j.error_description ?? j.error ?? `token endpoint returned ${r.status}`));
    return j;
  }

  /** ID token: signature against OpenAI's published keys, issuer, audience, nonce and expiry. */
  private async verifyIdToken(jwt: string, clientId: string, nonce: string): Promise<any> {
    const [h, p, s] = jwt.split('.'); if (!h || !p || !s) throw new SiwcError('bad_id_token', 'malformed ID token');
    const header = JSON.parse(Buffer.from(h, 'base64url').toString()); const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    const disc: any = await (await this.fetch(SIWC.discovery)).json();
    const jwks: any = await (await this.fetch(disc.jwks_uri)).json();
    const jwk = (jwks.keys ?? []).find((k: any) => k.kid === header.kid) ?? (jwks.keys?.length === 1 ? jwks.keys[0] : undefined);
    if (!jwk) throw new SiwcError('bad_id_token', 'ID token signing key not found');
    const algs: Record<string, [string, any]> = { RS256: ['sha256', {}], ES256: ['sha256', { dsaEncoding: 'ieee-p1363' }] };
    const alg = algs[header.alg]; if (!alg) throw new SiwcError('bad_id_token', `unsupported ID token algorithm ${header.alg}`);
    const ok = cryptoVerify(alg[0], Buffer.from(`${h}.${p}`), { key: createPublicKey({ key: jwk, format: 'jwk' }), ...alg[1] }, Buffer.from(s, 'base64url'));
    if (!ok) throw new SiwcError('bad_id_token', 'ID token signature does not verify');
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== disc.issuer) throw new SiwcError('bad_id_token', 'ID token issuer mismatch');
    if (!aud.includes(clientId)) throw new SiwcError('bad_id_token', 'ID token audience mismatch');
    if (claims.nonce !== nonce) throw new SiwcError('bad_id_token', 'ID token nonce mismatch');
    if (typeof claims.exp === 'number' && claims.exp * 1000 < Date.now() - 60_000) throw new SiwcError('bad_id_token', 'ID token expired');
    return claims;
  }

  /** A valid access token, refreshed when it is within a minute of expiry. Refreshes are serialized (rotating tokens). */
  async accessToken(): Promise<string> {
    const c = await this.load();
    if (!c) throw new SiwcError('signed_out', 'Not signed in with ChatGPT.');
    if (c.expiresAt - Date.now() > 60_000) return c.accessToken;
    this.refreshing ??= (async () => {
      const clientId = this.reg().clientId; if (!clientId) throw new SiwcError('signed_out', 'No registered client; sign in again.');
      try {
        const t = await this.tokenRequest({ grant_type: 'refresh_token', client_id: clientId, refresh_token: c.refreshToken, resource: SIWC.resource });
        const next: Creds = { ...c, accessToken: t.access_token, refreshToken: t.refresh_token ?? c.refreshToken, idToken: t.id_token ?? c.idToken,
          expiresAt: Date.now() + (Number(t.expires_in) || 3600) * 1000, scope: String(t.scope ?? c.scope) };
        await this.store(next);   // the rotated refresh token is saved before it is used
        return next;
      } catch (e: any) {
        if (e instanceof SiwcError && /invalid_grant|invalid_refresh_token|token_expired|refresh_token_(expired|invalidated|reused)|invalid_client/.test(e.code)) {
          await this.vault.clear(); this.creds = undefined;
          this.lastError = 'Your ChatGPT sign-in expired or was disconnected. Sign in again.';
        }
        throw e;   // a network failure keeps the stored credentials (docs)
      } finally { this.refreshing = undefined; }
    })();
    return (await this.refreshing).accessToken;
  }

  /** Models this account may use, from the live endpoint (not a cached catalog). */
  async listModels(): Promise<ModelInfo[]> {
    const r = await this.fetch(`${SIWC.api}/models`, { headers: { authorization: `Bearer ${await this.accessToken()}` } });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw this.apiError(r.status, j);
    const raw: any[] = j.models ?? j.data ?? [];
    this.models = raw.filter(m => m.visibility === undefined || m.visibility === 'list')
      .map(m => ({ slug: String(m.slug ?? m.id), name: String(m.display_name ?? m.slug ?? m.id), efforts: reportedEfforts(m) }));
    return this.models;
  }

  /**
   * One streamed Responses call on the plan allowance. Success only on response.completed. Usage-limit errors stop
   * plan-funded requests: there is no retry into another billing path.
   */
  async respond(opts: { model: string; effort?: string; instructions: string; input: any[]; tools?: any[]; signal?: AbortSignal; onDelta?: (t: string) => void; onItem?: (item: any) => void }): Promise<{ text: string; usage?: any; model: string; reportedModel?: string; effort?: string; output: any[] }> {
    if (this.usageExhaustedAt) throw new SiwcError('subscription_sharing_usage_limit_exceeded', 'ChatGPT plan usage for this app is exhausted. Check Manage usage, then try again.');
    const { signal } = opts;
    const body = JSON.stringify({ model: opts.model, instructions: opts.instructions, input: opts.input, store: false, stream: true, ...(opts.effort ? { reasoning: { effort: opts.effort } } : {}),
      // store:false keeps nothing at OpenAI, so tool rounds carry the encrypted reasoning forward themselves (as Codex does)
      ...(opts.tools?.length ? { tools: opts.tools, tool_choice: 'auto', parallel_tool_calls: true, include: ['reasoning.encrypted_content', ...(opts.tools.some((t: any) => t.type === 'web_search') ? ['web_search_call.action.sources'] : [])] } : {}) });
    let r: Response;
    let connectionRetries = 0, usageRetries = 0;
    for (;;) {
      signal?.throwIfAborted();
      try {
        // Inside the retry: a token refresh that can't connect is retried like the request itself.
        const authorization = `Bearer ${await this.accessToken()}`;
        signal?.throwIfAborted();
        r = await this.fetch(`${SIWC.api}/responses`, { method: 'POST', signal, body,
          headers: { authorization, 'content-type': 'application/json', accept: 'text/event-stream' } });
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof Error && error.name === 'AbortError') throw error;
        const code = connectionCode(error);
        const transient = code ? transientConnectionCodes.has(code) : error instanceof TypeError && error.message === 'fetch failed';
        // Four retries over about 7.5 seconds ride out a brief network drop (two 200 ms retries did not, 2026-12-16).
        if (!transient || connectionRetries === 4) throw connectionFailure(error, code);
        await delay(500 * 2 ** connectionRetries++, undefined, { signal });
        continue;
      }
      if (r.ok) break;
      const j: any = await r.json().catch(() => ({}));
      const err = this.apiError(r.status, j);
      if (err.code === 'subscription_sharing_usage_unavailable' && usageRetries < 2) {
        await delay(2000 * ++usageRetries, undefined, { signal });
        continue;
      }
      throw err;
    }
    let text = '', usage: any, reportedModel: string | undefined, effort: string | undefined, done = false, failure: SiwcError | undefined; const output: any[] = [];
    const reader = r.body!.getReader(); const dec = new TextDecoder(); let buf = '';
    const handle = (data: string) => {
      let e: any; try { e = JSON.parse(data); } catch { return; }
      if (e.type === 'response.output_text.delta' && typeof e.delta === 'string') { text += e.delta; opts.onDelta?.(e.delta); }
      else if (e.type === 'response.output_item.done' && e.item) { output.push(e.item); opts.onItem?.(e.item); }
      else if (e.type === 'response.completed') {
        done = true; usage = e.response?.usage;
        if (typeof e.response?.model === 'string') reportedModel = e.response.model;
        if (typeof e.response?.reasoning?.effort === 'string') effort = e.response.reasoning.effort;
      }
      else if (e.type === 'response.failed' || e.type === 'error' || e.type === 'response.incomplete') {
        const er = e.response?.error ?? e.error ?? e; const code = String(er.code ?? e.type);
        failure = new SiwcError(code, String(er.message ?? (e.type === 'response.incomplete' ? `incomplete: ${e.response?.incomplete_details?.reason ?? 'unknown'}` : 'the response failed')));
        if (code === 'subscription_sharing_usage_limit_exceeded') this.usageExhaustedAt = new Date().toISOString();
      }
    };
    while (true) {
      const { value, done: end } = await reader.read().catch((error: unknown) => {
        signal?.throwIfAborted();
        throw connectionFailure(error, connectionCode(error));
      });
      if (value) buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const data = block.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
        if (data && data !== '[DONE]') handle(data);
      }
      if (end) break;
    }
    if (failure) throw failure;
    if (!done) throw new SiwcError('stream_incomplete', 'The response stream ended before it completed; nothing was accepted.');
    return { text, usage, model:reportedModel ?? opts.model, reportedModel, effort, output };
  }

  /** The Settings test: one short request, proving the account may use plan allowance with this model. */
  async test(model: string): Promise<TestResult> {
    const t0 = Date.now();
    try {
      const r = await this.respond({ model, instructions: 'You are the GPT reviewer in the Multi-Agent Development Studio. This is a connection test.',
        input: [{ role: 'user', content: [{ type: 'input_text', text: 'Reply with exactly one word: connected' }] }] });
      this.lastTest = { ok: true, model: r.model, text: r.text.trim().slice(0, 200), ms: Date.now() - t0 };
    } catch (e: any) {
      this.lastTest = { ok: false, model, code: e.code ?? 'error', detail: String(e.message).slice(0, 300), ms: Date.now() - t0 };
    }
    return this.lastTest;
  }

  /** Sign out: revoke the refresh token at OpenAI, then forget the tokens (the registration is kept for next time). */
  async signOut(): Promise<void> {
    const c = await this.load(); const clientId = this.reg().clientId;
    if (c && clientId) {
      try {
        const disc: any = await (await this.fetch(SIWC.discovery)).json();
        if (disc.revocation_endpoint) await this.fetch(disc.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: c.refreshToken, token_type_hint: 'refresh_token', client_id: clientId }).toString() });
      } catch (e: any) { this.log(`siwc: revocation failed (${e.message}); local sign-in removed anyway`); }
    }
    await this.vault.clear(); this.creds = undefined; this.models = null; this.lastTest = null; this.usageExhaustedAt = null; this.lastError = null;
  }

  private apiError(status: number, j: any): SiwcError {
    const code = String(j?.error?.code ?? j?.code ?? `http_${status}`);
    const msg = String(j?.error?.message ?? j?.detail ?? j?.message ?? `HTTP ${status}`);
    if (code === 'subscription_sharing_usage_limit_exceeded') this.usageExhaustedAt = new Date().toISOString();
    const friendly: Record<string, string> = {
      subscription_sharing_user_not_eligible: 'This ChatGPT plan is not eligible to share its usage with other apps.',
      subscription_sharing_usage_limit_exceeded: 'ChatGPT plan usage for this app is used up for now. Check Manage usage.',
      subscription_sharing_usage_unavailable: 'ChatGPT plan usage is temporarily unavailable. Try again later.',
      subscription_sharing_unsupported_capability: `This request uses something plan usage doesn't support (${j?.error?.param ?? 'unknown'}).`,
      subscription_sharing_invalid_user: 'The ChatGPT sign-in is no longer valid. Sign in again.',
    };
    return new SiwcError(code, friendly[code] ? `${friendly[code]} (${msg})` : msg);
  }
}
