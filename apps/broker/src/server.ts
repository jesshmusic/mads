import { reconcileNoOp, acceptTeam, resumeInterrupted } from './teamResume.ts';
import { queueSummary, retryInterruptedQuestion, deliverOwner, promoteOwner, editQueued, changeQueue } from './deliveryQueue.ts';
import { buildState } from './build.ts';
import { listFacts, searchConversations, setPinned, setArchived, markSeen, moveConversation } from './conversationList.ts';
import { performanceReport } from './performance.ts';
import { searchInChat, messagesAround, messagesAfter } from './conversationSearch.ts';
import { checkpoints, addCheckpoint, removeCheckpoint, draftSummary, continueConversation, continuedFrom } from './conversationContinue.ts';
import { codexPolicyFor as projectPolicy } from './config.ts';
import {connection} from './capabilities.ts';
import { currentRelease, releaseState, markReleaseSeen } from './release.ts';
import { profileId } from './profileId.ts';
import {access, providers, setAccess, setAccessFromConnector, exportProject, removeLocal, restoreProject, type Provider} from './privacy.ts';
// HTTP API on 127.0.0.1 only. Auth (Codex C-052):
// - A one-time launch token (60 s) is given in the URL fragment, then exchanged for an in-memory bearer.
// - Every /api route except the exchange needs the bearer.
// - Exact Host; exact Origin on mutations.
// - Events stream over fetch (not EventSource) with a replay cursor.
// - Static UI is served with a restrictive CSP. There is no generic shell or arbitrary-path endpoint.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { type Broker, ATTACH_MAX, imageMime } from './core.ts';
import { resolveInProject } from './projectPaths.ts';
import { diagnose } from './diagnostics.ts';
import { BadRequest, parsePostMessage } from './contracts.ts';
import { type Connector, type ConnectorMode } from './connector.ts';
import { buildAgentCatalog } from './agentCatalog.ts';
import { guidancePreview } from './guidancePreview.ts';
import { messageOrigin } from './messageOrigin.ts';
import { historyBudget, setHistoryBudget, pin } from './conversationContext.ts';

const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MIME: Record<string, string> = { '.woff2': 'font/woff2', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

type Client = { res: http.ServerResponse; conv: string; queue: number };

export class StudioServer {
  private launchTokens = new Map<string, number>();
  private bearers = new Set<string>();
  private clients = new Set<Client>();
  /** The app host replaces this with a secret it sends over IPC, so it never touches disk, argv or the environment. */
  launchSecret = randomBytes(32).toString('hex');
  /** The owner-switched connector for local Claude Code sessions (connector.ts); set by main.ts. */
  get connector(): Connector | undefined { return this.broker().connector; }
  set connector(connector: Connector | undefined) { this.broker().connector = connector; }
  // Set by the owner-controlled launcher for this process only. Connector
  // requests cannot opt themselves in or modify project permissions.
  readonly editConversation = process.env.STUDIO_MCP_EDIT_CONVERSATION;
  port = 0;
  server: http.Server;

  private broker: () => Broker; private webDist: string; private log: (m: string) => void;
  constructor(broker: () => Broker, webDist: string, log: (m: string) => void) {
    this.broker = broker; this.webDist = webDist; this.log = log;
    this.server = http.createServer((req, res) => this.handle(req, res).catch(e => this.fail(res, e)));
    // Keep idle connections longer than the window's polling interval: with Node's 5 s default, the window could reuse a
    // connection just as the engine closed it, and the request failed ("Failed to fetch").
    this.server.keepAliveTimeout = 65_000; this.server.headersTimeout = 66_000;
  }

  /**
   * The connector API. Only for non-browser clients (a request with an Origin header is refused) that
   * hold the token from connector.json. Read: status, conversations, board. Post (if the owner allowed it): new
   * conversations and messages, labeled as sent through the connector. Never settings or permissions.
   */
  private async connectorApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    if (req.headers.origin) return this.send(res, 403, { error: 'the connector is not for browsers' });
    const mode: ConnectorMode = this.connector?.check(String(req.headers['x-mads-connector'] ?? '')) ?? 'off';
    if (mode === 'off') return this.send(res, 401, { error: 'connector off or bad token: switch it on in MADS Settings > Connector' });
    const b = this.broker(); const p = url.pathname.slice('/api/connector'.length);
    const m = (re: RegExp) => p.match(re); let x: RegExpMatchArray | null;
    const clip = (t: string, n: number) => t.length > n ? t.slice(0, n) + `… (${t.length - n} more characters)` : t;
    if (req.method === 'GET' && p === '/idle') return this.send(res, 200, b.idleState());
    if (req.method === 'GET' && p === '/performance') return this.send(res, 200, await performanceReport(b, { conversationId: url.searchParams.get('conversationId') || undefined,
      sampleMs: Number(url.searchParams.get('sampleMs')) || undefined, streams: [...this.clients].map(c => ({ conv: c.conv, queuedBytes: c.res.writableLength })) }));
    if (req.method === 'GET' && p === '/status') {
      const runs = b.store.all<any>(`SELECT r.conversation_id, c.title, r.agent, r.status, r.started_at FROM runs r JOIN conversations c ON c.id = r.conversation_id WHERE r.status IN ('queued','running')`);
      const project = url.searchParams.get('projectId') || '';
      const query = url.searchParams.get('query')?.trim() || '';
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 25);
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100)
        return this.send(res, 400, {error:'Use a nonnegative offset and a limit from 1 to 100.'});
      const rows = b.store.all<any>(`SELECT id, project_id, title, created_at FROM conversations
        WHERE (? = '' OR project_id = ?) AND instr(lower(title), lower(?)) > 0
        ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, project, project, query, limit+1, offset);
      const conversations = rows.slice(0,limit).map(c => ({ ...c, unattended: b.unattended(c.id) ? b.unattendedState(c.id) : undefined }));
      const gpt = await b.gpt?.status().catch(() => null);
      const connections = providers.map(id => {
        const {state,ready} = connection(b,id,gpt ?? undefined);
        return {id, configured: !!b.adapters[id], state: id==='gpt' && gpt===null ? 'Status unavailable' : state, ready};
      });
      const projects = b.cfg.projects.map(q => ({
        editing:connectorEditing(b.chatConstraints(q.id)), id:q.id, name:q.name, missing:!!q.missing, folderless:!!q.folderless,
        permissions: Object.fromEntries(providers.map(id => {
          const {enabled,share,files,web} = access(q,id);
          return [id,{enabled,share,files,web,
            chatEdits:b.canEdit(q.id,id)}];
        }))
      }));
      const profile = {id:profileId(path.dirname(b.dirs.handoff)), host:b.appHost?'desktop':'browser',
        setupComplete:!!b.store.getSetting('setupCompletedAt'), projectCount:projects.length,
        conversationCount:b.store.all<{n:number}>('SELECT count(*) AS n FROM conversations')[0].n};
      const recentFailures = b.store.all<any>(`SELECT c.project_id, r.conversation_id, m.seq, r.agent, r.ended_at,
        r.error, r.started_at FROM runs r JOIN conversations c ON c.id=r.conversation_id
        JOIN messages m ON m.id=r.output_message_id WHERE r.status='failed' AND (?='' OR c.project_id=?)
        ORDER BY r.ended_at DESC LIMIT 12`,project,project).map(({error,started_at,...row})=>({...row,...diagnose(error,!started_at)}));
      const recentRoutes=b.store.all(`SELECT c.project_id,m.conversation_id,m.seq,
        json_extract(m.provenance,'$.routing.driver') driver,json_extract(m.provenance,'$.routing.agent') executor,
        json_extract(m.provenance,'$.routing.status') status,json_extract(m.provenance,'$.routing.reason') reason,
        json_extract(m.provenance,'$.routing.fallback') fallback,json_array_length(m.provenance,'$.routing.calls') calls
        FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.sender='owner'
        AND json_type(m.provenance,'$.routing')='object' AND (?='' OR c.project_id=?) ORDER BY m.created_at DESC LIMIT 12`,project,project);
      return this.send(res, 200, { mode, profile, projects, connections, activeRuns:runs, conversations, recentFailures,recentRoutes,
        nextOffset: rows.length>limit ? offset+limit : null, agents:b.agentsNow() });
    }
    if (req.method === 'GET' && (x = m(/^\/conversations\/([\w]+)$/))) {
      b.conversation(x[1]);
      const after = Number(url.searchParams.get('after') ?? 0) || 0; const max = Math.max(1,Math.min(Number(url.searchParams.get('max') ?? 4000) || 4000, 1<<20));
      const msgs = b.store.all<any>('SELECT seq, sender, status, created_at, body, provenance FROM messages WHERE conversation_id = ? AND seq > ? ORDER BY seq', x[1], after).map(({ provenance, ...r }) => ({ ...r, ...messageOrigin(r.sender, provenance, id => b.store.message(id)), body: clip(r.body ?? '', max) }));
      return this.send(res, 200, { messages: msgs, queue:queueSummary(b, x[1]), unattended: b.unattendedState(x[1]) });
    }
    if (req.method === 'GET' && (x = m(/^\/conversations\/([\w]+)\/attachments(?:\/([\w]+))?$/))) {
      if (!x[2]) return this.send(res, 200, { attachments: b.listAttachments(x[1]) });
      const file = b.readSentAttachment(x[1], x[2]);
      return file ? this.send(res, 200, file) : this.send(res, 404, { error: 'No sent attachment with that ID in this conversation.' });
    }
    if (req.method === 'GET' && (x = m(/^\/conversations\/([\w]+)\/status$/))) return this.send(res, 200, { text: b.statusReport(x[1]) });
    if(req.method==='GET' && (x=m(/^\/conversations\/([\w]+)\/project-memory$/))){
      if(x[1]!==this.editConversation || mode!=='post')return this.send(res,403,{error:'Project memory requires the approved editing chat.'});
      const projectId=b.conversation(x[1]).project_id;
      if(!b.canEdit(projectId,'codex'))return this.send(res,403,{error:'Project access unavailable.'});
      const {text,revision,pending}=b.projectDocument(projectId);
      return this.send(res,200,{projectId,text,revision,pending});
    }
    const pro = () => b.route({ method: req.method!, path: p, query: url.searchParams, connector: { editConversation: this.editConversation }, body: max => readJson(req, max), send: (code, body) => { this.send(res, code, body); return true; } });
    if (req.method !== 'POST') { if (!await pro()) this.send(res, 404, { error: 'not found' }); return; }
    // Read-only even though text belongs in the request body, never the URL.
    if ((x = m(/^\/conversations\/([\w]+)\/team-preview$/))) {
      if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return this.send(res,415,{error:'JSON only'});
      const input = await readJson(req);
      return this.send(res,200,b.previewTeam(x[1],input?.body,input?.mode));
    }
    if (mode !== 'post') return this.send(res, 403, { error: 'the connector is read-only: allow posting in MADS Settings > Connector' });
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return this.send(res, 415, { error: 'JSON only' });
    if((x=m(/^\/conversations\/([\w]+)\/project-memory$/))){
      const input=await readJson(req,3<<20);
      if(x[1]!==this.editConversation)
        return this.send(res,403,{error:'Project memory requires the approved editing chat.'});
      const projectId=b.conversation(x[1]).project_id;
      if(b.maintenance() || b.unattended(x[1]) || !b.canEdit(projectId,'codex'))
        throw new BadRequest('Project editing unavailable.');
      const {revision,pending}=b.ownerDocument(projectId,input,'MADS connector');
      return this.send(res,200,{projectId,revision,pending});
    }
    if ((x=m(/^\/projects\/([\w-]+)\/agent-access$/))) return this.send(res,200,setAccessFromConnector(b,x[1],await readJson(req)));
    if ((x=m(/^\/conversations\/([\w]+)\/publish-note$/))) return this.send(res,200,b.publishNote(x[1],await readJson(req,9<<20)));
    if (await pro()) return;
    const body = await readJson(req);
    if ((x=m(/^\/conversations\/([\w]+)\/retry-question$/))) return this.send(res,200,retryInterruptedQuestion(b, x[1]));
    if ((x = m(/^\/conversations\/([\w]+)\/attachment-message$/))) {
      if (!body || Object.keys(body).some(key => !['body','filename','text','recipient','requestId'].includes(key)))
        throw new BadRequest('Provide only body, filename, text, recipient and requestId.');
      return this.send(res, 200, b.postAttachmentFixture(x[1], body));
    }
    if ((x=m(/^\/projects\/([\w-]+)\/reconcile-no-op$/)))
      return this.send(res,200,reconcileNoOp(b, x[1],String(body?.requestId??'')));
    if ((x=m(/^\/conversations\/([\w]+)\/team-turn$/))){
      const conv=x[1];
      const request=typeof body?.body==='string'?body.body.trim():'';
      const mode=body?.mode??'auto';
      if(!request || !['auto','edit'].includes(mode) ||
          typeof body?.requestId!=='string' || !/^[\w.-]{1,96}$/.test(body.requestId) ||
          Object.keys(body).some(k=>!['body','mode','requestId'].includes(k)))
        throw new BadRequest('Provide one Team request and a unique request ID.');
      const key='conn-team-'+body.requestId;
      const text='*Sent through the MADS connector.*\n\n'+request;
      const existing=b.store.get<{body:string,provenance:string}>('SELECT body,provenance FROM messages WHERE idempotency_key=?',conv+':'+key);
      const prior=existing && JSON.parse(existing.provenance);
      if(existing && (existing.body!==text || (prior.routing?.requestedMode ?? prior.teamModeRequested)!==mode))
        throw new BadRequest('Request ID already used for a different message.');
      if(!existing){
        if(b.maintenance() || b.unattended(conv) || b.workPaused())throw new BadRequest('Team requires active regular chat.');
        const preview=b.previewTeam(conv,request,mode);
        if(!preview.route)throw new BadRequest(preview.error);
        if(mode==='edit' && !preview.route?.edit)
          throw new BadRequest('Editing is unavailable in this chat.');
        if(preview.route?.edit && conv!==this.editConversation)
          return this.send(res,403,{error:'Team edits are unavailable in this conversation.'});
      }
      const r=b.postOwnerMessage(conv,{body:text,recipients:[],team:mode,mode:'direct',client:'connector',idempotencyKey:key});
      const p=JSON.parse(r.message.provenance);
      return this.send(res,200,{messageId:r.message.id,runs:r.runs,agent:p.routing?.agent??p.teamDelivery?.recipient,
        driver:p.routing?.driver??p.teamDelivery?.lead,edit:p.routing?.edit??false});
    }
    if ((x=m(/^\/conversations\/([\w]+)\/codex-turn$/))){
      const conv=x[1];
      if(conv!==this.editConversation) return this.send(res,403,{error:'Edit conversation not enabled'});
      const project=b.conversation(conv).project_id;
      if(!b.canEdit(project,'codex') || b.unattended(conv) || b.workPaused() || b.maintenance())
        throw new BadRequest('Codex chat edits are disabled, paused or unavailable in this conversation.');
      const message=typeof body?.body==='string'?body.body.trim():'';
      if(!message || typeof body?.requestId!=='string' || !/^[\w.-]{1,96}$/.test(body.requestId))
        throw new BadRequest('Provide a message and a unique request ID.');
      const text='*Sent through the MADS connector.*\n\n'+message;
      const key='conn-edit-'+body.requestId;
      const prior=b.store.get<{body:string}>('SELECT body FROM messages WHERE idempotency_key=?',conv+':'+key);
      if(prior && prior.body!==text)throw new BadRequest('Request ID already used for a different message.');
      const r=b.postOwnerMessage(conv,{body:text,recipients:['codex'],mode:'direct',idempotencyKey:key,client:'connector',codexMode:'edits'});
      return this.send(res,200,{messageId:r.message.id,runs:r.runs,notice:r.notice});
    }
    if (p === '/conversations') return this.send(res, 200, { id: b.createConversation(String(body?.projectId ?? ''), String(body?.title ?? 'From the MADS connector')) });
    if ((x = m(/^\/conversations\/([\w]+)\/messages$/))) {
      const text = String(body?.body ?? '').trim(); if (!text) return this.send(res, 400, { error: 'body is empty' });
      const startAway = body?.unattended === true ? b.awayRequest(x[1], text) : undefined;
      const recipients = (Array.isArray(body?.recipients) ? body.recipients : ['claude']).filter((a: string) => ['claude', 'codex', 'gpt'].includes(a));
      const r = b.postOwnerMessage(x[1], { body: `*Sent through the MADS connector.*\n\n${text}`, recipients, mode: 'direct', idempotencyKey: `conn-${randomBytes(8).toString('hex')}`, client: 'connector', claude: { mode: 'auto' } });
      startAway?.();
      return this.send(res, 200, { messageId: r.message.id, runs: r.runs, notice: r.notice });
    }
    if (p === '/maintenance') return this.send(res, 200, b.setMaintenance(!!body?.on));
    return this.send(res, 404, { error: 'not found' });
  }

  listen(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => { this.port = (this.server.address() as any).port; resolve(this.port); });
    });
  }

  mintLaunchToken(): string {
    const t = randomBytes(24).toString('base64url');
    this.launchTokens.set(t, Date.now() + 60_000);
    return t;
  }

  /** Push one event to every stream subscribed to that conversation; slow clients are dropped, then replay on reconnect. */
  broadcast = (conv: string, seq: number, type: string, payload: unknown) => {
    const line = JSON.stringify({ seq, type, payload }) + '\n';
    for (const c of this.clients) {
      if (c.conv !== conv && c.conv !== '*') continue;
      if (c.res.writableLength > 4 << 20) { c.res.destroy(); this.clients.delete(c); continue; }
      c.res.write(line);
    }
  };

  private origin() { return `http://127.0.0.1:${this.port}`; }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return this.send(res, 421, { error: 'unexpected Host' });
    const url = new URL(req.url ?? '/', this.origin());
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    // Sign in with ChatGPT: OpenAI redirects the owner's browser here. No bearer (a top-level navigation from OpenAI); the
    // broker accepts it only for the sign-in attempt it started (state), within 10 minutes. Tokens never reach the page.
    if (req.method === 'GET' && url.pathname === '/auth/callback') {
      const gpt = this.broker().gpt;
      const r = gpt ? await gpt.completeSignIn(url.searchParams) : { ok: false, message: 'Sign in with ChatGPT is not available.' };
      // Re-check GPT right away, so the sidebar and readiness show the new sign-in without waiting for the next probe.
      if (r.ok) { const b = this.broker(); const ad = b.adapters.gpt; if (ad) b.capabilities.gpt = await ad.probe().catch(() => b.capabilities.gpt); }
      const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[c]);
      res.writeHead(r.ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'cache-control': 'no-store' });
      return res.end(`<!doctype html><meta charset="utf-8"><title>MADS</title><body style="font:16px system-ui;max-width:560px;margin:15vh auto;text-align:center">
<h1>${r.ok ? 'Connected to ChatGPT' : 'Sign-in did not complete'}</h1><p>${esc(r.message)}</p><p>You can close this tab and return to the Studio.</p></body>`);
    }
    if (!url.pathname.startsWith('/api/')) return this.static(url.pathname, res);

    if (url.pathname.startsWith('/api/connector/')) return this.connectorApi(req, res, url);
    const mutating = req.method !== 'GET' && req.method !== 'HEAD';
    if (mutating) {
      const origin = req.headers.origin;
      const fromCli = url.pathname === '/api/launch' && !origin;   // the `npm run open` helper (not a browser)
      if (!fromCli && origin !== this.origin() && origin !== `http://localhost:${this.port}`) return this.send(res, 403, { error: 'bad Origin' });
      // JSON only, except file uploads, which must be application/octet-stream (also not a form type, so no cross-site form can send it).
      const upload = /^\/api\/(?:conversations\/\w+\/attachments|projects\/[\w-]+\/files)$/.test(url.pathname);
      if (!(upload ? /^application\/octet-stream\b/ : /^application\/json\b/).test(req.headers['content-type'] ?? '')) return this.send(res, 415, { error: upload ? 'upload as application/octet-stream' : 'JSON only' });
    }
    if (url.pathname === '/api/launch' && req.method === 'POST') {
      const s = String(req.headers['x-launch-secret'] ?? '');
      if (!safeEq(s, this.launchSecret)) return this.send(res, 403, { error: 'bad launch secret' });
      return this.send(res, 200, { url: `${this.origin()}/#t=${this.mintLaunchToken()}` });
    }
    if (url.pathname === '/api/session' && req.method === 'POST') {
      const body = await readJson(req);
      const t = String(body?.token ?? ''); const exp = this.launchTokens.get(t);
      this.launchTokens.delete(t);                                 // single use, valid or not
      if (!exp || exp < Date.now()) return this.send(res, 403, { error: 'launch link expired or already used: run `npm run open`' });
      const bearer = randomBytes(32).toString('base64url'); this.bearers.add(bearer);
      return this.send(res, 200, { bearer });
    }
    const auth = String(req.headers.authorization ?? '');
    if (!auth.startsWith('Bearer ') || !this.bearers.has(auth.slice(7))) return this.send(res, 401, { error: 'not authenticated' });

    const b = this.broker();
    const m = (re: RegExp) => url.pathname.match(re);
    let x: RegExpMatchArray | null;
    if (req.method === 'GET' && url.pathname === '/api/state') {
      // Conversation list (2026-12-17): newest activity first, with pins, archive, unread and scheduled origin from conversationList.ts.
      // Pending questions and approvals are read once, so the list and the tray agree within one response.
      const pendingQuestions = b.pendingQuestions(), pendingApprovals = b.pendingApprovals();
      const facts = listFacts(b, [...pendingQuestions, ...pendingApprovals]);
      const convs = b.store.all<any>('SELECT * FROM conversations ORDER BY created_at DESC')
        .map(c => ({ ...c, ...facts.get(c.id) }))
        .sort((x, y) => (y.lastActivity ?? '').localeCompare(x.lastActivity ?? '') || (x.id < y.id ? -1 : 1));
      const tasksByProject=new Map(b.cfg.projects.map(p=>[p.id,b.tasksByChat(p.id)]));
      const exchanges = b.store.all('SELECT id, conversation_id, status, folder, request_sha, response_sha, candidate_sha, detail, created_at, updated_at FROM exchanges ORDER BY created_at DESC');
      const codex: any = b.adapters.codex;
      const gptStatus = b.gpt ? await b.gpt.status().catch(()=>null) : null;
      const offered = b.agentIds().filter(a=>b.adapters[a]);
      const agentCatalog = buildAgentCatalog(offered, id => b.capabilities[id]?.automatedInvocation !== false);
      for (const entry of agentCatalog.agents.filter(agent=>!(providers as readonly string[]).includes(agent.id))) {
        const adapter=b.adapters[entry.id]!;
        entry.name=b.labelOf(entry.id);
        entry.aliases=[...(adapter.aliases ?? [])];
        entry.canLead=b.capabilities[entry.id]?.automatedInvocation === true;
        if (adapter.productionWorkspace==='project' && entry.canLead) entry.modes.push('auto');
      }
      const policy = b.cfg.distribution;
      const link = (v?:string) => { try { const u = new URL(v ?? ''); if (u.protocol === 'https:' && !u.username && !u.password) return u.href; } catch {} return null; };
      return this.send(res, 200, {
        release:releaseState(b.store),...buildState(b.store,b.installedBuild?.build),routingOptions:b.routingOptions(),
        appAccess:b.refreshAccess(),features:b.features,workPaused:b.workPaused(),automationPaused:b.automationPaused(),maxSessions:b.maxSessions(),
        projectSlots:Object.fromEntries(b.cfg.projects.map((p:any)=>[p.id,b.projectSlots(p.id)])),
        claudeModelDefaults:b.claudeModelPreferences(),
        codexModelDefaults:b.codexModelPreferences(),
        gptModelDefaults:b.gptModelPreferences(),
        gptConversationModels:Object.fromEntries(convs.map((c: any) => [c.id, b.gptModelPreferences(c.id)])),
        codexConversationModels:Object.fromEntries(convs.map((c: any) => [c.id, b.codexModelPreferences(c.id)])),
        claudeConversationModels:Object.fromEntries(convs.map((c: any) => [c.id, b.claudeModelPreferences(c.id)])),
        links:{support:link(policy?.supportUrl),licenses:link(policy?.licensesUrl),updates:link(policy?.updateUrl),privacy:link(policy?.privacyUrl),terms:link(policy?.termsUrl),report:link(policy?.reportUrl)},
        addableAgents:b.addableAgents(),
        providers:offered.map(id=>{
          if ((providers as readonly string[]).includes(id)) return connection(b,id as Provider,gptStatus??undefined);
          const ready=b.capabilities[id]?.available===true;
          const blocker=b.capabilities[id]?.blocker;
          return {id,name:b.labelOf(id),ready,state:ready?'Ready':blocker?String(blocker).slice(0,120):'Not connected',version:b.capabilities[id]?.version};
        }),
        projects: b.cfg.projects.map(p => ({ id: p.id, name: p.name, root: p.folderless ? '' : p.root, folderless:!!p.folderless, missing:!!p.missing,
          models: p.missing?{}:Object.fromEntries(Object.entries(projectPolicy(p).purposes).map(([k,v])=>[k,v.model])),
          ...b.projectView(p.id),routing:b.routing(p.id),teamPatch:b.teamPatch(p.id),editing:b.chatConstraints(p.id),chatModes:{codex:b.chatMode(p.id,'codex'),claude:b.chatMode(p.id,'claude'),gpt:'read-only'},codexChatWrites:b.canEdit(p.id,'codex'),privateDefaults:p.privateDefaults, access:Object.fromEntries(offered.map(a=>[a,access(p,a)])), exchangePrefix: p.exchangePrefix, claudeWrites: b.canEdit(p.id,'claude') })),
        pendingQuestions,
        meters: b.usageMeters(), owner: { ...b.ownerName(), icon: b.ownerIcon(), theme: b.ownerTheme() },
        conversations: (convs as any[]).map(c => ({ ...c,taskId:tasksByProject.get(c.project_id)?.get(c.id),...b.recentLead(c.id),driver:b.chatDriver(c.id),sessionRefreshes:b.chatSessionRefreshes(c.id),messageAuthority:b.chatMessageAuthority(c.id),teamDefault:b.store.getSetting('teamDefault:'+c.id)==='on'||b.chatTeamOn(c.id),teamOn:b.chatTeamOn(c.id),team:b.chatTeam(c.id),extraFolders:b.accessGrants(c.id).length, historyBudget: historyBudget(b, c.id), collaborationBudget:b.collaborationBudget(c.id), unattended: b.unattended(c.id) })), historyBudgets: [30_000, 60_000, 120_000], exchanges, capabilities: b.capabilities, codexLockdown: codex?.lockdown, codexRateLimit: codex?.lastRateLimit,
        agentCatalog,
        pendingApprovals, ownerTasks: b.ownerTasks(), ownerQueue: b.ownerQueue(), delivery:b.deliveryModes(),
        activeRuns: b.store.all(`SELECT id, conversation_id, agent, status FROM runs WHERE status IN ('queued','running')`),
        // First-run walkthrough: whether the owner finished it on this device, and the folders it points at.
        host: b.appHost ? 'app' : 'browser',
        setup: { completedAt: b.store.getSetting('setupCompletedAt') ?? null, dataDir: path.dirname(b.dirs.handoff),
          configPath: path.join(path.dirname(b.dirs.handoff), 'studio.config.json'),
          handoffRoots: Object.fromEntries(b.cfg.projects.map(p => [p.id, b.exchange.handoffRoot(p)])) },
        gpt: gptStatus ? { ...gptStatus, lastError:gptStatus.lastError?'The provider request failed. Check availability and model settings.':null, optedOut: !!b.store.getSetting('gptOptOut') } : null });
    }
    // The owner chose not to use the GPT reviewer (Work handoff only): no sign-in prompt at startup. Reversible in Settings.
    if (req.method === 'POST' && url.pathname === '/api/gpt/optout') {
      if ((await readJson(req))?.optOut !== false) b.store.setSetting('gptOptOut', new Date().toISOString()); else b.store.run(`DELETE FROM settings WHERE key = 'gptOptOut'`);
      return this.send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/gpt/model-preferences') {
      const input = await readJson(req);
      if (!input || typeof input !== 'object' || (input.conversation !== undefined && typeof input.conversation !== 'string'))
        throw new BadRequest('Invalid GPT model preferences.');
      return this.send(res, 200, { preferences: b.setGptModelPreferences(input) });
    }
    // GPT reviewer on the owner's ChatGPT plan (stage 1: connect, list models, one test request).
    if (url.pathname.startsWith('/api/gpt/') && req.method === 'POST') {
      const gpt = b.gpt; if (!gpt) return this.send(res, 503, { error: 'Sign in with ChatGPT is not available' });
      const body = await readJson(req).catch(() => ({}));
      try {
        if (url.pathname === '/api/gpt/signin') return this.send(res, 200, { url: gpt.beginSignIn(`${this.origin()}/auth/callback`) });
        if (url.pathname === '/api/gpt/models') return this.send(res, 200, { models: await gpt.listModels() });
        if (url.pathname === '/api/gpt/test') return this.send(res, 200, await gpt.test(String(body?.model ?? '')));
        if (url.pathname === '/api/gpt/model') return this.send(res, 200, b.setGptModel(body?.model ? String(body.model) : undefined));
        if (url.pathname === '/api/gpt/signout') { await gpt.signOut(); return this.send(res, 200, { ok: true }); }
      } catch (e: any) { gpt.lastError = 'Connection failed. Reconnect or choose another agent.'; return this.send(res, 400, { error: gpt.lastError }); }
    }
    if(req.method==='POST' && (x=m(/^\/api\/conversations\/([\w]+)\/refresh-session$/))){
      const {agent,clear}=await readJson(req) ?? {};
      return this.send(res,200,b.refreshChatSession(x[1],agent,clear));
    }
    if (req.method==='POST' && url.pathname==='/api/routing') {
      const {project,patch,reset,expected,conversation,driver,request,accept,inspected}=await readJson(req);
      return this.send(res,200,request?acceptTeam(b, request,accept,inspected):conversation?b.setChatDriver(conversation,driver,expected):b.setRoutingOptions(patch,project,reset,expected));
    }
    if (req.method==='POST' && (x = m(/^\/api\/interruptions\/(msg_[a-z0-9]+)\/resume$/))) return this.send(res,200,resumeInterrupted(b, x[1]));
    if (req.method === 'POST' && url.pathname === '/api/release/seen') {
      const {version} = await readJson(req) ?? {};
      if (version !== currentRelease.version) throw new BadRequest('This version has changed. Reload MADS.');
      markReleaseSeen(b.store);
      return this.send(res, 200, {ok:true});
    }
    if (req.method === 'POST' && url.pathname === '/api/setup/complete') {
      const done = (await readJson(req))?.done !== false;
      if (done) {
        if (!b.store.getSetting('setupCompletedAt')) markReleaseSeen(b.store);
        b.store.setSetting('setupCompletedAt', new Date().toISOString());
      } else b.store.run(`DELETE FROM settings WHERE key = 'setupCompletedAt'`);
      return this.send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/probe') {
      const v=await readJson(req).catch(()=>({}));
      await b.probeAll(v?.agent);
      return this.send(res,200,{ok:true});
    }
    if (req.method === 'POST' && url.pathname === '/api/projects/restore') return this.send(res,200,restoreProject(b,await readJson(req,64<<20)));
    if (req.method === 'POST' && url.pathname === '/api/claude/model-preferences') {
      const input = await readJson(req);
      if (!input || typeof input !== 'object' || (input.conversation !== undefined && typeof input.conversation !== 'string'))
        throw new BadRequest('Invalid Claude model preferences.');
      return this.send(res, 200, { preferences: b.setClaudeModelPreferences(input) });
    }
    if (req.method === 'POST' && url.pathname === '/api/codex/model-preferences') {
      const input = await readJson(req);
      if (!input || typeof input !== 'object' || (input.conversation !== undefined && typeof input.conversation !== 'string'))
        throw new BadRequest('Invalid Codex model preferences.');
      return this.send(res, 200, { preferences: b.setCodexModelPreferences(input) });
    }
    if (req.method === 'GET' && url.pathname === '/api/agents/now') return this.send(res, 200, { now: b.agentsNow(), sessions: b.sessionState(), capabilities: b.capabilities, at: new Date().toISOString() });
    if (req.method === 'POST' && url.pathname === '/api/settings/project-slots') { const body = await readJson(req); return this.send(res, 200, { max: b.setProjectSlots(String(body?.project ?? ''), body?.max) }); }
    if (req.method === 'POST' && url.pathname === '/api/settings/max-sessions') { return this.send(res, 200, b.setMaxSessions((await readJson(req))?.max)); }
    if (req.method === 'GET' && url.pathname === '/api/settings/connector') return this.send(res, 200, { mode: this.connector?.mode() ?? 'off', profileId:profileId(path.dirname(b.dirs.handoff)) });
    if (req.method === 'POST' && url.pathname === '/api/settings/connector') return this.send(res, 200, b.setConnectorMode((await readJson(req))?.mode));
    if (req.method === 'POST' && url.pathname === '/api/settings/owner-theme') return this.send(res, 200, b.setOwnerTheme(await readJson(req)));
    if (req.method === 'GET' && (x = m(/^\/api\/projects\/([\w-]+)\/p4\/changes$/))) return this.send(res, 200, await b.p4Changes(x[1]));
    if (req.method === 'GET' && (x = m(/^\/api\/projects\/([\w-]+)\/vcs$/))) return this.send(res, 200, b.vcsStatus(x[1]));
    if (req.method === 'POST' && (x = m(/^\/api\/projects\/([\w-]+)\/git\/upstream$/))) return this.send(res, 200, await b.gitUpstream(x[1]));
    if (req.method === 'GET' && (x = m(/^\/api\/projects\/([\w-]+)\/git\/changes$/))) return this.send(res, 200, await b.gitChanges(x[1]));
    // ?task= is one task's work items (the task panel), answered by the workState route below.
    if (req.method === 'GET' && (x = m(/^\/api\/projects\/([\w-]+)\/instructions$/))) return this.send(res,200,b.instructionSummary(x[1]));
    if (req.method === 'GET' && (x = m(/^\/api\/projects\/([\w-]+)\/guidance-preview$/))) return this.send(res,200,guidancePreview(b,x[1],url.searchParams.get('agent') ?? ''));
    if (req.method === 'GET' && (x = m(/^\/api\/projects\/([\w-]+)\/instructions\/([\w.-]+)$/))) return this.send(res,200,b.instructionFile(x[1],x[2]));
    if (req.method === 'POST' && (x = m(/^\/api\/projects\/([\w-]+)\/instructions\/([\w.-]+)$/))) return this.send(res,200,b.ownerInstructionFile(x[1],x[2],await readJson(req,3<<20)));
    if (req.method === 'GET' && (x = m(/^\/api\/projects\/([\w-]+)\/document$/))) return this.send(res,200,b.projectDocument(x[1]));
    if (req.method === 'POST' && (x = m(/^\/api\/projects\/([\w-]+)\/document$/))) return this.send(res,200,b.ownerDocument(x[1],await readJson(req,3<<20)));
    if (req.method === 'GET' && (x = m(/^\/api\/projects\/([\w-]+)\/memory$/))) return this.send(res, 200, b.memory(x[1]));
    if (req.method === 'POST' && (x = m(/^\/api\/projects\/([\w-]+)\/memory$/))) return this.send(res, 200, b.ownerMemory(x[1], await readJson(req)));
    if (req.method === 'POST' && url.pathname === '/api/settings/owner-icon') { b.setOwnerIcon((await readJson(req))?.icon ?? null); return this.send(res, 200, { ok: true }); }
    if (req.method === 'POST' && url.pathname === '/api/settings/owner-name') { b.setOwnerName(String((await readJson(req))?.name ?? '')); return this.send(res, 200, { ok: true }); }
    if (req.method === 'POST' && (x = m(/^\/api\/access-requests\/(acc_[\w]+)$/))) return this.send(res, 200, b.answerAccess(x[1], (await readJson(req))?.allow === true));
    if (req.method === 'POST' && (x = m(/^\/api\/agents\/([a-z][\w-]*)\/remove$/))) return this.send(res, 200, await b.removeAgent(x[1]));
    if (req.method === 'POST' && (x = m(/^\/api\/agents\/([a-z][\w-]*)\/add$/))) return this.send(res, 200, b.addAgent(x[1]));
    if (req.method === 'POST' && (x = m(/^\/api\/conversations\/([\w]+)\/team$/))) return this.send(res, 200, b.setChatTeam(x[1], await readJson(req)));
    if (req.method === 'GET' && url.pathname === '/api/conversations/search') {
      const pid = url.searchParams.get('all') === '1' ? null : String(url.searchParams.get('project') ?? '');
      if (pid !== null) b.project(pid);
      return this.send(res, 200, { results: searchConversations(b, String(url.searchParams.get('q') ?? ''), pid) });
    }
    if (req.method === 'POST' && (x = m(/^\/api\/conversations\/([\w]+)\/(pin|archive|seen|move)$/))) {
      const body = await readJson(req) ?? {};
      if (x[2] === 'pin') setPinned(b, x[1], body.pinned === true);
      else if (x[2] === 'archive') setArchived(b, x[1], body.archived === true);
      else if (x[2] === 'move') moveConversation(b, x[1], String(body.projectId ?? ''));
      else markSeen(b, x[1], String(body.messageId ?? ''));
      return this.send(res, 200, { ok: true });
    }
    // Long chats: an editable summary to continue in a new chat, and owner-made checkpoints. No agent runs.
    if (req.method === 'GET' && (x = m(/^\/api\/conversations\/([\w]+)\/search$/))) return this.send(res, 200, searchInChat(b, x[1], String(url.searchParams.get('q') ?? '')));
    if (req.method === 'GET' && (x = m(/^\/api\/conversations\/([\w]+)\/continue-draft$/))) return this.send(res, 200, draftSummary(b, x[1]));
    if (req.method === 'POST' && (x = m(/^\/api\/conversations\/([\w]+)\/continue$/))) return this.send(res, 200, continueConversation(b, x[1], await readJson(req) ?? {}));
    if (req.method === 'GET' && (x = m(/^\/api\/conversations\/([\w]+)\/checkpoints$/))) { b.conversation(x[1]); return this.send(res, 200, { checkpoints: checkpoints(b, x[1]), continuedFrom: continuedFrom(b, x[1]) ?? null }); }
    if (req.method === 'POST' && (x = m(/^\/api\/conversations\/([\w]+)\/checkpoints$/))) return this.send(res, 200, addCheckpoint(b, x[1], await readJson(req) ?? {}));
    if (req.method === 'POST' && (x = m(/^\/api\/conversations\/([\w]+)\/checkpoints\/(cp_\w+)\/delete$/))) { removeCheckpoint(b, x[1], x[2]); return this.send(res, 200, { ok: true }); }
    if (req.method === 'POST' && (x = m(/^\/api\/conversations\/([\w]+)\/title$/))) { b.renameConversation(x[1], String((await readJson(req))?.title ?? '')); return this.send(res, 200, { ok: true }); }
    if (req.method === 'POST' && url.pathname === '/api/conversations') {
      const body = await readJson(req);
      const team = body?.team ? b.chatTeamValue(String(body?.projectId ?? ''), body.team) : undefined;   // checked before anything is created
      const id = b.createConversation(String(body?.projectId ?? ''), String(body?.title ?? ''));
      if (team) b.setChatTeam(id, team);
      return this.send(res, 200, { id });
    }
    if (req.method === 'GET' && (x = m(/^\/api\/conversations\/([\w]+)\/messages$/))) {
      b.conversation(x[1]);
      const last = b.store.get<{ s: number | null }>('SELECT MAX(seq) AS s FROM events WHERE conversation_id = ?', x[1])?.s ?? 0;
      if (url.searchParams.has('around')) return this.send(res, 200, { ...messagesAround(b, x[1], Number(url.searchParams.get('around'))), live: b.livePartials(x[1]), lastEventSeq: last });
      if (url.searchParams.has('after')) return this.send(res, 200, messagesAfter(b, x[1], Number(url.searchParams.get('after'))));
      if (url.searchParams.has('page')) {
        const before = Number(url.searchParams.get('before') || Number.MAX_SAFE_INTEGER);
        return this.send(res,200,{...b.historyPage(x[1],before), live: b.livePartials(x[1]), lastEventSeq: last });
      }
      return this.send(res, 200, { messages: b.store.all('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq', x[1]),
        runs: b.store.all<{ model_selection: string | null }>(`SELECT r.*, json_extract(m.provenance, '$.modelSelection') AS model_selection
          FROM runs r LEFT JOIN messages m ON m.id = r.output_message_id WHERE r.conversation_id = ? ORDER BY r.created_at`, x[1])
          .map(({model_selection, ...run}) => ({...run, modelSelection:model_selection ? JSON.parse(model_selection) : undefined})),
        live: b.livePartials(x[1]), lastEventSeq: last });
    }
    if (req.method === 'POST' && (x = m(/^\/api\/conversations\/([\w]+)\/messages$/))) {
      if (url.searchParams.has('queue')) {
        const op = url.searchParams.get('queue');
        const data = await readJson(req) as any;
        if (op === 'edit') return this.send(res,200,editQueued(b, x[1],data.idempotencyKey,data.body));
        if (op === 'promote') return this.send(res,200,await promoteOwner(b, x[1],data.idempotencyKey,data.targetId));
        if (op === 'remove') return this.send(res, 200, changeQueue(b, x[1], data.idempotencyKey, op));
        return this.send(res, 200, await deliverOwner(b, x[1], { ...parsePostMessage(data,[...b.agentIds(),'chatgpt']), client: 'web-ui' }, op === 'now',false,data.targetId));
      }
      return this.send(res, 200, b.postOwnerMessage(x[1], { ...parsePostMessage(await readJson(req),[...b.agentIds(),'chatgpt']), client: req.headers['x-studio-client'] === 'web-ui' ? 'web-ui' : 'api' }));
    }
    if (req.method === 'GET' && (x = m(/^\/api\/conversations\/([\w]+)\/events$/))) {
      b.conversation(x[1]);
      const after = Math.max(0, Number(url.searchParams.get('after') ?? 0) | 0);
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
      res.flushHeaders();                                          // the client knows it is live before the first event
      const missed = b.store.eventsSince(x[1], after);
      for (const e of missed) res.write(JSON.stringify({ seq: e.seq, type: e.type, payload: JSON.parse(e.payload) }) + '\n');
      if (missed.length === 2000) res.write(JSON.stringify({ seq: after, type: 'resync', payload: { reason: 'too many missed events; reload snapshot' } }) + '\n');
      const c: Client = { res, conv: x[1], queue: 0 }; this.clients.add(c);
      const ping = setInterval(() => res.write(JSON.stringify({ type: 'ping' }) + '\n'), 15_000);
      req.on('close', () => { clearInterval(ping); this.clients.delete(c); });
      return;
    }
    if (req.method === 'POST' && (x = m(/^\/api\/runs\/([\w]+)\/cancel$/))) return this.send(res, 200, b.cancel(x[1], true));
    if (req.method === 'POST' && (x = m(/^\/api\/conversations\/([\w]+)\/handoffs$/))) {
      const body = await readJson(req);
      const questions = Array.isArray(body?.questions) ? body.questions.map((q: unknown) => String(q)).filter(Boolean) : [];
      const evidence = Array.isArray(body?.evidence) ? body.evidence.map((e: unknown) => String(e)).filter(Boolean) : [];
      return this.send(res, 200, await b.exchange.publishHandoff(x[1], { area: String(body?.area ?? 'GEN'), title: String(body?.title ?? 'Independent review'), questions, evidence,
        readingNotes: typeof body?.readingNotes === 'string' ? body.readingNotes : undefined, dryRun: body?.dryRun === true,
        previewId: typeof body?.previewId === 'string' ? body.previewId : undefined, requestSha: typeof body?.requestSha === 'string' ? body.requestSha : undefined }));
    }
    if (req.method === 'GET' && (x = m(/^\/api\/exchanges\/([A-Z0-9\-]+)\/launch-prompt$/))) return this.send(res, 200, b.exchange.launchPrompt(x[1]));
    if (req.method === 'POST' && (x = m(/^\/api\/exchanges\/([A-Z0-9\-]+)\/scan$/))) return this.send(res, 200, await b.exchange.scanExchange(x[1]));
    if (req.method === 'POST' && (x = m(/^\/api\/exchanges\/([A-Z0-9\-]+)\/accept-revision$/))) return this.send(res, 200, await b.exchange.acceptRevision(x[1], String((await readJson(req))?.responseSha ?? '')));
    if (req.method === 'POST' && (x = m(/^\/api\/exchanges\/([A-Z0-9\-]+)\/open-folder$/))) {
      const row = b.store.get<{ folder: string }>('SELECT folder FROM exchanges WHERE id = ?', x[1]);
      if (!row) throw new BadRequest('unknown exchange');
      openFolder(row.folder);
      return this.send(res, 200, { opened: row.folder });
    }
    if (req.method === 'POST' && (x=m(/^\/api\/projects\/([\w-]+)\/permissions$/))) {
      return this.send(res,200,setAccess(b,x[1],await readJson(req)));
    }
    if (req.method === 'POST' && url.pathname === '/api/privacy') {
      const v = await readJson(req);
      const id = String(v?.project ?? '');
      if(v?.op==='update')return this.send(res,200,b.updateProject(id,String(v.name??''),v.folder));
      if(v?.op==='revokeFolders'){
        for(const c of b.store.all<{id:string}>('SELECT id FROM conversations WHERE project_id=?',id)){
          b.store.run('DELETE FROM settings WHERE key=?','gptAccess:'+c.id);
          for(const r of b.store.all<{id:string}>("SELECT id FROM runs WHERE conversation_id=? AND agent='gpt' AND status IN ('queued','running')",c.id)) b.cancel(r.id);
        }
        return this.send(res,200,{ok:true});
      }
      if (v?.op === 'permission') return this.send(res,200,setAccess(b,id,v));
      if (v?.op === 'export') return this.send(res,200,exportProject(b,id));
      if (v?.op === 'remove' && v.confirm === id && id) return this.send(res,200,removeLocal(b,id,v.conversation || undefined));
      if (v?.op === 'reset' && v.confirm === 'CLEAR LOCAL DATA') {
        if (b.ownerQueue().length) throw new BadRequest('Remove queued messages first.');
        for (const p of [...b.cfg.projects]) removeLocal(b,p.id);
        if (this.connector?.mode()!=='off') this.connector?.setMode('off');
        await b.gpt?.signOut();
        b.store.run("DELETE FROM settings WHERE key NOT IN ('appPort','maintenance','profileUid')");
        return this.send(res,200,{ok:true});
      }
      throw new BadRequest('Choose a privacy action.');
    }
    if (req.method === 'POST' && url.pathname === '/api/projects') { const body = await readJson(req); return this.send(res, 200, b.addProject(String(body?.name ?? ''), String(body?.root ?? ''), body?.folderless === true, body?.guidance === 'standard' || body?.guidance === 'none' ? body.guidance : undefined)); }
    if ((x=m(/^\/api\/projects\/([\w-]+)\/files$/))) {
      if(req.method==='GET')return this.send(res,200,b.projectFiles(x[1]));
      if(req.method==='POST'){
        const name=decodeURIComponent(String(req.headers['x-file-name']??'file'));
        return this.send(res,200,b.saveProjectFile(x[1],name,await readRaw(req,ATTACH_MAX),url.searchParams.get('task')??undefined));
      }
    }
    if(req.method==='POST' && (x=m(/^\/api\/projects\/([\w-]+)\/files\/delete$/))){
      const {version,target}=await readJson(req);
      return this.send(res,200,b.deleteProjectFiles(x[1],version,target));
    }
    // Attachments: upload (raw bytes, name in x-file-name), and read back for the owner's own view.
    if (req.method === 'GET' && (x = m(/^\/api\/conversations\/([\w]+)\/attachments$/)))
      return this.send(res, 200, { attachments: b.listAttachments(x[1]) });
    if (req.method === 'POST' && (x = m(/^\/api\/conversations\/([\w]+)\/attachments$/))) {
      let name = 'file'; try { name = decodeURIComponent(String(req.headers['x-file-name'] ?? 'file')); } catch { /* keep default */ }
      return this.send(res, 200, b.saveAttachment(x[1], name, await readRaw(req, ATTACH_MAX)));
    }
    if (req.method === 'GET' && (x = m(/^\/api\/attachments\/([\w]+)$/))) {
      const a = b.checkedFile(x[1]); if (!a) return this.send(res, 404, { error: 'no such attachment' });
      return this.sendFile(res, a.path, a.kind === 'image' ? a.mime : 'application/octet-stream', a.kind === 'image' ? undefined : a.name);
    }
    // Images inside a project (for pictures an agent mentions): image types only, and only inside the project folder.
    if (req.method === 'GET' && (x = m(/^\/api\/projects\/([\w-]+)\/image$/))) {
      const p = b.project(x[1]); const rel = url.searchParams.get('path') ?? '';
      let abs: string;
      try { abs = fs.realpathSync.native(path.isAbsolute(rel) ? rel : path.join(p.root, rel)); } catch { return this.send(res, 404, { error: 'not found' }); }
      const inside = abs === p.root || abs.toLowerCase().startsWith((p.root + path.sep).toLowerCase());
      const mime = imageMime(abs);
      if (!inside || !mime) return this.send(res, 403, { error: 'only images inside the project folder' });
      if (fs.statSync(abs).size > ATTACH_MAX) return this.send(res, 413, { error: 'image too large' });
      return this.sendFile(res, abs, mime);
    }
    // A file named in a message: does it exist inside the project, and open it / show its folder. Never anything outside the project folder.
    if (req.method === 'GET' && (x = m(/^\/api\/projects\/([\w-]+)\/path-info$/))) {
      const r = resolveInProject(b.project(x[1]).root, url.searchParams.get('path') ?? '');
      return this.send(res, 200, r ? r.info : { kind: 'none' });
    }
    if (req.method === 'POST' && (x = m(/^\/api\/projects\/([\w-]+)\/open-path$/))) {
      const v = await readJson(req); const r = resolveInProject(b.project(x[1]).root, String(v?.path ?? ''));
      if (!r) return this.send(res, 404, { error: 'That file is not inside this project.' });
      const win = process.platform === 'win32';
      if (v?.mode === 'folder') { if (win) spawn('explorer.exe', [r.info.kind === 'dir' ? r.abs : '/select,' + r.abs], { detached: true, stdio: 'ignore', shell: false }).unref(); else openFolder(r.info.kind === 'dir' ? r.abs : path.dirname(r.abs)); }
      else if (r.info.kind === 'dir') openFolder(r.abs);
      else if (!r.info.openable) return this.send(res, 403, { error: 'MADS only opens documents, images and source files. Use Open containing folder for this one.' });
      else openFolder(r.abs);
      return this.send(res, 200, { opened: r.info.rel });
    }
    if (req.method === 'POST' && (x = m(/^\/api\/messages\/([\w]+)\/pin$/))) { pin(b, x[1], (await readJson(req))?.pinned !== false); return this.send(res, 200, { ok: true }); }
    if (req.method === 'POST' && (x = m(/^\/api\/conversations\/([\w]+)\/agent-handoffs$/))) {
      const body=await readJson(req);
      b.setCollaborationBudget(x[1],body?.budget?.turns,body?.budget?.tokens);
      return this.send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && (x = m(/^\/api\/conversations\/([\w]+)\/history-budget$/))) { setHistoryBudget(b, x[1], Number((await readJson(req))?.chars)); return this.send(res, 200, { ok: true }); }
    if (req.method === 'POST' && (x = m(/^\/api\/messages\/([\w]+)\/dismiss-question$/))) { b.dismissQuestion(x[1]); return this.send(res, 200, { ok: true }); }
    if (req.method === 'POST' && (x = m(/^\/api\/messages\/([\w]+)\/confirm-provenance$/))) { b.exchange.confirmProvenance(x[1]); return this.send(res, 200, { ok: true }); }
    if (req.method === 'GET' && (x = m(/^\/api\/conversations\/([\w]+)\/export$/))) {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="${x[1]}.md"` });
      return res.end(b.exportMarkdown(x[1]));
    }
    if (await b.route({ method: req.method ?? 'GET', path: url.pathname, query: url.searchParams, body: max => readJson(req, max), send: (code, body) => { this.send(res, code, body); return true; } })) return;
    return this.send(res, 404, { error: 'not found' });
  }

  private static(p: string, res: http.ServerResponse) {
    const rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
    const root = path.resolve(this.webDist);
    const abs = path.resolve(root, rel);
    // Old web bundles may still contain a build.json with private checkout and commit details.
    if (!abs.startsWith(root + path.sep) || /^build\.json[. ]*$/i.test(path.basename(abs)) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      if (!fs.existsSync(path.join(root, 'index.html'))) return this.send(res, 503, { error: 'web UI not built: run `npm run build:web`' });
      return this.send(res, 404, { error: 'not found' });
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(abs)] ?? 'application/octet-stream', 'Content-Security-Policy': CSP, 'Cache-Control': 'no-cache' });
    fs.createReadStream(abs).pipe(res);
  }

  private sendFile(res: http.ServerResponse, file: string, mime: string, downloadName?: string) {
    const h: Record<string, string> = { 'Content-Type': mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" };
    if (downloadName) h['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`;
    res.writeHead(200, h); fs.createReadStream(file).pipe(res);
  }
  private send(res: http.ServerResponse, code: number, body: unknown) {
    if (res.headersSent) { res.end(); return; }
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }
  private fail(res: http.ServerResponse, e: any) {
    if (e instanceof BadRequest) return this.send(res, 400, { error: e.message });
    this.log(`server error: ${e?.stack ?? e}`);
    this.send(res, 500, { error: 'internal error (see broker log)' });
  }
}

function safeEq(a: string, b: string) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }

function readRaw(req: http.IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > max) { reject(new BadRequest(`files are limited to ${max >> 20} MB`)); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject);
  });
}

function readJson(req: http.IncomingMessage, max = 256 << 10): Promise<any> {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > max) { reject(new BadRequest('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new BadRequest('invalid JSON')); } });
    req.on('error', reject);
  });
}

/** Reveal a broker-owned folder in the OS file manager (path comes from the database, never from the request). */
function openFolder(folder: string) {
  const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(cmd, [folder], { detached: true, stdio: 'ignore', shell: false }).unref();
}

// Preserve useful inspection counts without exporting workspace paths.
function connectorEditing(editing:ReturnType<Broker['chatConstraints']>){
  return {
    inspections:editing.inspections.map(i=>({...i,changes:i.changes.map((c:any)=>({
      kind:c.kind,inspection:c.inspection,withheld:c.withheld,limited:c.limited,
      changedFiles:c.files?.length,renames:c.renames?.length,preexisting:c.preexisting
    }))}))};
}
