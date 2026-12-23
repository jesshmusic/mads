import * as tr from './teamResume.ts';
import * as oq from './deliveryQueue.ts';
import { rejectRetiredRecipient } from './deliveryQueue.ts';
import { WorkExchange } from './workExchange.ts';
import * as runLaunch from './runLaunch.ts';
import { imageMagicOk } from './evidenceOps.ts';
import * as memoryOps from './memoryOps.ts';
import * as madsOps from './madsOps.ts';
import type { MadsOp } from './madsBlock.ts';
import * as approvals from './approvals.ts';
import { settleLegacySubmits } from './approvals.ts';
import * as teamChat from './teamChat.ts';
import * as handoffs from './handoffs.ts';
import * as evidenceOps from './evidenceOps.ts';
import * as projectsOps from './projectsOps.ts';
import { type InstalledBuild } from './build.ts';
import { baselineSeen } from './conversationList.ts';
import {SessionGate} from './sessions.ts';
import {teamCheckout,teamCheckouts} from './teamCheckout.ts';
import { reviewBlockSpec } from './reviewPolicy.ts';
import { privateBuild, evaluateAccess, type AccessSource } from './entitlement.ts';
import { addressedAgents, mentionedHandles, parseAddressList } from './mentions.ts';
import { AGENT_HANDLE, createAgentAliases, reservedAgentHandle } from './agentAliases.ts';
import { teamTotals, savedOptions, previewRoute, windowInfo, defaults, legacyQuoteSequence, type Role, type Options, type Routing, type Live } from './routing.ts';
import { NO_FEATURES, requireFeature, startedBy, type Feature, type Features } from './features.ts';
import { buildEngineers } from './engineers.ts';
import { statusReport } from './status.ts';
import { Turn, type TurnFacts } from './turn.ts';
import { access, refusal, type Provider } from './privacy.ts';
import type { Connector } from './connector.ts';
// Broker core: publishes owner messages, dispatches runs to adapters, forwards only COMMITTED messages between agents,
// persists every event with a durable sequence, supports cancel and crash recovery. No model-to-model recursion:
// agents never trigger runs; only an owner message (or its bounded discussion plan) does.
import path from 'node:path';
import fs from 'node:fs';
import { Store, newId, nowIso, type MessageRow, type RunRow } from './store.ts';
import { attachmentMetadata } from './attachments.ts';
import type { AgentAdapter, AgentId, AssignmentModelSelection, AttachmentRef, Capabilities, ModelSettings, PostMessage, RunActivity, RunInput } from './contracts.ts';
import { BadRequest, TERMINAL_RUN } from './contracts.ts';
import { anchorRoot, type RootAnchor } from './handoff.ts';
import { codexPolicyFor, saveConfig, type ProjectConfig, type StudioConfig } from './config.ts';
import { snapshot as teamSnapshot, ownerFiles, difference, type Assignment } from './team.ts';
import { continueBelow, type Segment } from './segments.ts';
import { VcsCache, type VcsStatus, gitUpstream, p4Check, vcsKind } from './vcs.ts';
import { changes as gitChanges, rememberBefore, unattributed, workingTree } from './gitChanges.ts';
import { POOL_OF, POOL_LABEL, POOL_AGENTS, classifyFailure, clock, RESET_GRACE_MS, type PoolId, type PoolState } from './pools.ts';
import { sha } from './pathUtil.ts';
import { ANSWER_PREFIX, answerText, isAnswer, openQuestions, parseQuestions, QUESTION_TTL_MS, type Question } from './questions.ts';
import { Starts } from './starts.ts';

/** Arguments of a moved function after its leading broker parameter (for one-line delegates). */
export type Rest<F> = F extends (b: any, ...a: infer A) => any ? A : never;
export type { Ctx, History } from './conversationContext.ts';

export type Broadcast = (conversationId: string, seq: number, type: string, payload: unknown) => void;
type SessionRefresh = { agent: string; id: string; status: 'pending'|'applying'|'effective'|'failed'; previousEpoch?: string; detail?: string; previousFailure?: {id:string; detail?:string} };

const LABEL: Record<string, string> = { owner: 'PROJECT_OWNER', claude: 'CLAUDE', codex: 'CODEX', gpt: 'GPT (reviewer, ChatGPT plan)', chatgpt: 'CHATGPT (Work, imported)', system: 'MADS' };

export { ATTACH_MAX, imageMagicOk, imageMime } from './evidenceOps.ts';

/** UC07: a queued message for an editing agent waits here while the working tree has edits the owner has not answered for. */
const TREE_UNREADABLE = 'Could not read the Git working tree.';

/** What main.ts gives Pro when the app is ready. */
export type StartOptions = { appHost: boolean; setup: { team?: string; morning?: string; wake?: string }; ready: () => boolean };
export type AwayState = { on: boolean; id?: string; status?: string; tasks: string[]; open: string[]; blocked: string[]; nudges: number; endsAt?: string };
/** One HTTP request offered to Pro (server.ts). `connector` is set for the connector API; its paths start after /api/connector. */
export type RouteCall = { method: string; path: string; query: URLSearchParams; connector?: { editConversation?: string };
  body: (max?: number) => Promise<any>; send: (code: number, body: unknown) => true };

export class Broker {
  active = new Map<string, AbortController>();
  /** The ChatGPT Work exchange route (workExchange.ts). */
  readonly exchange = new WorkExchange(this);
  anchors = new Map<string, RootAnchor>();
  /** Sign in with ChatGPT (GPT reviewer on the owner's plan); set by main.ts. Not ChatGPT Work. */
  gpt?: import('./siwc.ts').SignInWithChatGPT;
  /** Startup reconciliation of interrupted publishes (D); tests and the scanner can await it. */
  recovering: Promise<void> = Promise.resolve();
  private deltaBuf = new Map<string, { conv: string; text: string; timer?: NodeJS.Timeout }>();
  capabilities: Partial<Record<AgentId, Capabilities>> = {};
  connector?: Connector;

  /** MADS-069: the installed MADS build, told to agents working in the MADS repo itself. */
  installedBuild?: { root: string; build?: InstalledBuild };
  readonly store: Store; readonly cfg: StudioConfig; readonly adapters: Partial<Record<AgentId, AgentAdapter>>;
  readonly dirs: { handoff: string; imports: string }; protected broadcast: Broadcast; log: (m: string) => void;
  private readonly accessSource:AccessSource;
  constructor(store: Store, cfg: StudioConfig, adapters: Partial<Record<AgentId, AgentAdapter>>,
              dirs: { handoff: string; imports: string }, broadcast: Broadcast, log: (m: string) => void, accessSource:AccessSource=privateBuild) {
    this.accessSource=accessSource;
    for (const [id,adapter] of Object.entries(adapters)) {
      if (adapter && (!AGENT_HANDLE.test(id) || reservedAgentHandle(id) || Object.hasOwn(Object.prototype,id) || adapter.agent!==id))
        throw new Error('Invalid registered agent identity: ' + id);
    }
    this.store = store; this.cfg = cfg; this.adapters = Object.assign(Object.create(null),adapters); this.dirs = dirs; this.broadcast = broadcast; this.log = log;
    this.starts = new Starts(store);
    this.setup();
    for (const p of cfg.projects) store.ensureProject(p.id, p.name);
    // B: each project root is anchored when the project is loaded; evidence capture re-checks this anchor every time.
    for (const p of cfg.projects) { try { this.anchors.set(p.id, anchorRoot(p.root)); } catch (e: any) { this.log(`project ${p.id}: root not anchored (${e.message}); evidence is disabled`); } }
    // Previews live in memory; any staged on disk by an earlier broker process are abandoned (C-057).
    this.exchange.clearStagedPreviews();
    try { this.waiting = JSON.parse(store.getSetting('handoffWaiting') ?? '[]'); } catch {}   // hand-offs waiting when MADS stopped
    this.recoverOffers();
    this.raiseOldBudgets();
    store.run(`DELETE FROM settings WHERE key = 'maintenance'`);   // a restart ends maintenance (the update is in)
    this.startup();
    this.refreshAccess();
    this.recover();
    baselineSeen(store);   // unread starts at the upgrade (conversation list, 2026-12-17)
    setTimeout(() => { try { this.recoverDeliveries(); oq.drainWaiting(this); } catch {} }, 3000).unref?.();
  }

  /** MADS-077: the built-in agents MADS can add back after the owner removed them (added at the next start). */
  static readonly BUILT_IN = ['claude','codex','gpt','copilot'] as const;
  addableAgents(): string[] {
    const listed = new Set<string>(this.cfg.distribution?.providers ?? Broker.BUILT_IN);
    return Broker.BUILT_IN.filter(id => !this.adapters[id] && !listed.has(id));
  }
  /**
   * MADS-077: remove an agent after the owner confirms. Its registration leaves the config and it
   * stops being offered at once; its conversations and history stay, under its saved name.
   */
  async removeAgent(id: string) {
    const shutdown = this.detachAgent(id);
    await shutdown;
    return { removed: id };
  }

  private detachAgent(id: string) {
    const adapter = this.adapters[id as AgentId];
    if (!adapter) throw new BadRequest('That agent is not in MADS.');
    if (this.store.get("SELECT id FROM runs WHERE agent = ? AND status IN ('queued','running','cancel_uncertain')", id))
      throw new BadRequest('Stop this agent’s replies first.');
    const others = (this.cfg.agents ?? []).filter(a => a.kind === id && a.id !== id);
    if (others.length) throw new BadRequest('Remove ' + others.map(a => a.name ?? a.id).join(', ') + ' first. They use this agent’s connection.');
    const name = this.labelOf(id);
    const cfg = { ...this.cfg };
    if (cfg.agents?.some(a => a.id === id)) cfg.agents = cfg.agents.filter(a => a.id !== id);
    if ((Broker.BUILT_IN as readonly string[]).includes(id))
      cfg.distribution = { ...cfg.distribution, providers: (cfg.distribution?.providers ?? [...Broker.BUILT_IN]).filter(p => p !== id) };
    if (this.configDir) saveConfig(this.configDir, cfg);
    Object.assign(this.cfg, cfg);
    delete this.adapters[id]; delete this.capabilities[id];
    this.store.tx(() => {
      this.store.setSetting('historicalAgentName:' + id, name);
      this.store.setSetting('agentRegistration:' + id, newId('registration'));
      this.store.setSetting('ownerQueue', JSON.stringify(this.ownerQueue().map(x => x.req.recipients.includes(id) ? { ...x, held: true, reason: 'Not sent: this agent was removed from MADS. Remove this message or send it to another agent.' } : x)));
    });
    return this.stopRemovedAdapter(adapter);
  }

  private async stopRemovedAdapter(adapter: AgentAdapter) {
    try { await (adapter as AgentAdapter & { shutdown?: () => Promise<void> }).shutdown?.(); }
    catch { this.log('Could not shut down removed adapter: ' + adapter.agent); }
  }
  /** MADS-077: add a removed built-in agent back. MADS starts it the next time it opens. */
  addAgent(id: string) {
    const provider = Broker.BUILT_IN.find(agent => agent === id && this.addableAgents().includes(agent));
    if (!provider) throw new BadRequest('That agent is already in MADS or not available in this version.');
    const cfg = { ...this.cfg };
    cfg.distribution = { ...cfg.distribution, providers: [...new Set([...(cfg.distribution?.providers ?? []), provider])] };
    if (this.configDir) saveConfig(this.configDir, cfg);
    Object.assign(this.cfg, cfg);
    this.store.setSetting('agentRegistration:' + id, newId('registration'));
    return { added: id, restart: true };
  }

  setGptModel(...a: Rest<typeof projectsOps.setGptModel>) { return projectsOps.setGptModel(this, ...a); }

  setConnectorMode(...a: Rest<typeof projectsOps.setConnectorMode>) { return projectsOps.setConnectorMode(this, ...a); }

  /** Includes saved built-in IDs for compatibility and any live adapters registered by the application host. */
  agentIds(): AgentId[] {
    return [...new Set(['claude','codex','gpt',...Object.keys(this.adapters).filter(id=>this.adapters[id])])];
  }

  aliases() {
    return createAgentAliases(this.agentIds().map(id=>({id,name:this.labelOf(id),aliases:this.adapters[id]?.aliases ?? []})));
  }

  private addressed(body:string) {
    const aliases=this.aliases();
    return [...new Set([...addressedAgents(body),...parseAddressList(body).map(handle=>aliases.resolve(handle)).filter((id):id is string=>!!id)])];
  }

  handoffTargets(text:string,from:AgentId):AgentId[] {
    const aliases=this.aliases();
    return [...new Set(mentionedHandles(text).map(handle=>aliases.resolve(handle)).filter((id):id is string=>!!id && id!==from))];
  }

  /**
   * Usage meters for the inspector. Plan figures come only from what the providers report: Claude Code's rate-limit events,
   * and Codex's rate limits for the ChatGPT plan (the pool GPT and Work also draw on). OpenAI gives apps no usage figure,
   * so GPT also gets the Studio's own count of what it used in the last 7 days.
   */
  usageMeters() {
    const since = new Date(Date.now() - 7 * 86400_000).toISOString();
    const week = (agent: string) => {
      const rows = this.store.all<{ usage: string | null }>(`SELECT usage FROM runs WHERE agent = ? AND status = 'completed' AND ended_at >= ?`, agent, since);
      let input = 0, output = 0;
      for (const r of rows) { try { const u = JSON.parse(r.usage || '{}'); input += Number(u.inputTokens) || 0; output += Number(u.outputTokens) || 0; } catch { /* skip */ } }
      return { replies: rows.length, inputTokens: input, outputTokens: output };
    };
    const claude: any = this.adapters.claude, codex: any = this.adapters.codex;
    return {
      claude: { plan: claude?.planUsage ?? null, planWindows: claude?.planSnapshot?.()?.windows ?? null, windows: claude?.rateLimits ?? {}, overage: claude?.overage ?? null, week: week('claude') },
      chatgptPlan: codex?.lastRateLimit ?? null,
      gpt: { week: week('gpt'), exhaustedAt: this.gpt?.usageExhaustedAt ?? null },
      codex: { week: week('codex') },
    };
  }

  attachmentsDir(conversationId?: string) { const d = path.join(path.dirname(this.dirs.imports), 'attachments'); return conversationId ? path.join(d, conversationId) : d; }

  saveAttachment(...a: Rest<typeof evidenceOps.saveAttachment>) { return evidenceOps.saveAttachment(this, ...a); }
  storeFile(...a: Rest<typeof evidenceOps.storeFile>) { return evidenceOps.storeFile(this, ...a); }
  attachment(id: string): AttachmentRef & { conversation_id: string } | undefined { return this.store.get('SELECT * FROM attachments WHERE id = ?', id); }

  // Legacy files retain their original storage directory. Project uploads
  // have no parent conversation. Neither location confers visibility on a draft.
  projectBucket(pid:string) { return 'shared_'+sha(pid); }
  library(...a: Rest<typeof evidenceOps.library>) { return evidenceOps.library(this, ...a); }
  projectFiles(...a: Rest<typeof evidenceOps.projectFiles>) { return evidenceOps.projectFiles(this, ...a); }
  saveProjectFile(...a: Rest<typeof evidenceOps.saveProjectFile>) { return evidenceOps.saveProjectFile(this, ...a); }
  availableFile(...a: Rest<typeof evidenceOps.availableFile>) { return evidenceOps.availableFile(this, ...a); }
  checkedFile(...a: Rest<typeof evidenceOps.checkedFile>) { return evidenceOps.checkedFile(this, ...a); }
  deleteProjectFiles(...a: Rest<typeof evidenceOps.deleteProjectFiles>) { return evidenceOps.deleteProjectFiles(this, ...a); }

  sentAttachments(...a: Rest<typeof evidenceOps.sentAttachments>) { return evidenceOps.sentAttachments(this, ...a); }

  listAttachments(...a: Rest<typeof evidenceOps.listAttachments>) { return evidenceOps.listAttachments(this, ...a); }

  readSentAttachment(...a: Rest<typeof evidenceOps.readSentAttachment>) { return evidenceOps.readSentAttachment(this, ...a); }

  // A connector note is a human-facing artifact, never an agent turn. It is accepted at any time, including during Away;
  // agents read it as information from the connector (ownerDuringRun, render), never as an owner instruction.
  publishNote(conversationId:string,input:any){
    this.conversation(conversationId);
    const {body,requestId,images=[]}=input??{};
    if(typeof body!=='string'||!body.trim()||body.length>30000||typeof requestId!=='string'||!/^[-\w.]{1,96}$/.test(requestId)||
       !Array.isArray(images)||images.length>6)throw new BadRequest('Supply text, a retry key and at most six PNGs.');
    const files=images.map((f:any)=>{
      if(typeof f?.name!=='string'||!/^\w[\w. ()-]{0,100}\.png$/i.test(f.name)||typeof f.data!=='string'||f.data.length>1400000)
        throw new BadRequest('Expected a named inline PNG.');
      const bytes=Buffer.from(f.data,'base64');
      if(!imageMagicOk('.png',bytes)||bytes.toString('base64')!==f.data)throw new BadRequest('Invalid PNG.');
      return {name:f.name,bytes};
    });
    const key='conn-note-'+requestId;
    const prior=this.store.get<MessageRow>('SELECT * FROM messages WHERE idempotency_key=?',conversationId+':'+key);
    const message='*Review note via MADS connector*\n\n'+body.trim();
    if(prior){
      const saved=this.attachmentsOf(prior);
      if(prior.body!==message||files.length!==saved.length||saved.some((f,i)=>{
        const read=this.readSentAttachment(conversationId,f.id);
        return f.name!==files[i].name||!read||!('data' in read)||read.data!==images[i].data;
      }))throw new BadRequest('Note request ID already used with different content.');
      return {messageId:prior.id,seq:prior.seq,attachments:saved.map(attachmentMetadata)};
    }
    const saved:ReturnType<Broker['saveAttachment']>[]=[];
    try {
      for(const file of files)saved.push(this.saveAttachment(conversationId,file.name,file.bytes));
      const res=this.postOwnerMessage(conversationId,{body:message,recipients:[],mode:'direct',client:'connector',codexMode:'plan',
        idempotencyKey:key,attachments:saved.map(a=>a.id)});
      return {messageId:res.message.id,seq:res.message.seq,attachments:saved.map(attachmentMetadata)};
    }catch(error){
      for(const f of saved)if(!this.sentAttachments(conversationId,undefined,f.id).length){
        try{fs.unlinkSync(this.attachment(f.id)!.path);this.store.run('DELETE FROM attachments WHERE id=?',f.id);}
        catch{this.log('Failed to clean an unsent note attachment.');}
      }
      throw error;
    }
  }

  postAttachmentFixture(...a: Rest<typeof evidenceOps.postAttachmentFixture>) { return evidenceOps.postAttachmentFixture(this, ...a); }
  // ---------- GPT access to paths outside the project (asked per path; allowed per conversation) ----------
  accessWaits = new Map<string, (ok: boolean) => void>();
  accessGrants(conversationId: string): string[] { try { return JSON.parse(this.store.getSetting(`gptAccess:${conversationId}`) ?? '[]'); } catch { return []; } }
  askAccess(...a: Rest<typeof projectsOps.askAccess>) { return projectsOps.askAccess(this, ...a); }
  answerAccess(...a: Rest<typeof projectsOps.answerAccess>) { return projectsOps.answerAccess(this, ...a); }

  ownerName(...a: Rest<typeof projectsOps.ownerName>) { return projectsOps.ownerName(this, ...a); }
  /** The owner's colors (Settings > You): name, icon, and the tint of their messages; each a #rrggbb or empty for the default. */
  ownerTheme(): { name: string; icon: string; tint: string } { try { return { name: '', icon: '', tint: '', ...JSON.parse(this.store.getSetting('ownerTheme') ?? '{}') }; } catch { return { name: '', icon: '', tint: '' }; } }
  setOwnerTheme(...a: Rest<typeof projectsOps.setOwnerTheme>) { return projectsOps.setOwnerTheme(this, ...a); }
  /** Branch (git) or stream/workspace (Perforce) and changed-file count for the project header; cached, refreshed in the background. */
  vcs = new VcsCache();
  private p4ChangesRuns = new Map<string, ReturnType<typeof p4Check>>();
  /** UC07 (owner decision 2026-12-17): chat is never held for uncommitted changes. Every editing turn of Claude or Codex
   *  in a Git project carries this standing rule (so it also covers implementation asked for in a live follow-up), plus
   *  the changed files in the checkout it edits that no agent reported editing. An agent that cannot account for them
   *  handles them as the project's written guidance says (the default guidance has it ask the owner before it implements). */
  async uncommittedInstructions(projectId: string, primary: string, root: string): Promise<string> {
    if (!root || this.vcsKindOf(root) !== 'git') return '';
    const rule = '\nUNCOMMITTED CHANGES (Git): what to do with them is the project\'s written guidance.';
    let tree: Awaited<ReturnType<typeof workingTree>> = null;
    const readAt = Date.now();   // before Git starts reading
    try { tree = await workingTree(root, undefined, false); } catch (e: any) { this.log(`uncommitted list: ${e.message}`); }
    if (!tree) return rule + ' MADS could not read the working tree for this turn; check git status yourself.';
    const open = unattributed(this.store, projectId, primary, root, tree, readAt);
    rememberBefore(this.store, projectId, primary, root, tree, open);
    if (!open.length) return '';
    return rule + ` As this turn starts, these files have uncommitted changes that no agent reported editing: ${open.slice(0, 30).map(f => f.path).join(', ')}${open.length > 30 ? ` and ${open.length - 30} more` : ''}.`;
  }
  /** UC07: the Changes list under the Git line. */
  async gitChanges(projectId: string) {
    const p = this.project(projectId);
    if (p.folderless || this.vcsKindOf(p.root) !== 'git') throw new BadRequest('This project is not a Git repository.');
    const files = await gitChanges(this.store, p.id, p.root, Object.fromEntries(this.agentIds().map(a => [a, this.labelOf(a)])));
    if (!files) throw new BadRequest(TREE_UNREADABLE);   // never "Clean tree" after a Git error or timeout
    return { files };
  }
  /** UC26: the branch against its refreshed upstream (Git projects only). */
  async gitUpstream(projectId: string) { const p = this.project(projectId); if (this.vcsKindOf(p.root) !== 'git') throw new BadRequest('This project is not a Git repository.'); return gitUpstream(p.root); }
  vcsStatus(projectId: string): VcsStatus { const p = this.project(projectId); return this.vcs.get(p.id, p.root, 20_000, 5 * 60_000); }
  /** The Changes list under the Perforce line: a full read-only check (opened, unopened edits, reconcile preview), so the list matches the count. */
  async p4Changes(projectId: string) {
    const p = this.project(projectId);
    if (p.folderless || vcsKind(p.root) !== 'perforce') throw new BadRequest('This project is not a Perforce workspace.');
    // One slow reconcile preview per project at a time: a second request waits for the first.
    let run = this.p4ChangesRuns.get(p.id);
    if (!run) {
      run = p4Check(p.root, 'full').finally(() => this.p4ChangesRuns.delete(p.id)); this.p4ChangesRuns.set(p.id, run);
    }
    const c = await run;
    if (!c.files) throw new BadRequest(c.error || 'Perforce could not be read.');
    this.vcs.record(p.id, c.files, c.branch);
    return { files: c.files };
  }
  /** After a turn or submit: re-read the count now. */
  vcsRefresh(projectId: string, forceFull = false) { try { const p = this.project(projectId); this.vcs.invalidate(p.id, p.root, forceFull); } catch { /* project gone */ } }
  vcsKindOf(root: string) { return fs.existsSync(path.join(root, '.git')) ? 'git' : 'perforce'; }
  /** The owner's chosen icon: a Font Awesome Free icon's name and SVG path (picked in Settings > You); null means the default. */
  ownerIcon(): { name: string; w: number; h: number; d: string } | null { const r = this.store.getSetting('ownerIcon'); try { return r ? JSON.parse(r) : null; } catch { return null; } }
  setOwnerIcon(...a: Rest<typeof projectsOps.setOwnerIcon>) { return projectsOps.setOwnerIcon(this, ...a); }
  setOwnerName(name: string) { const t = name.replace(/\s+/g, ' ').trim().slice(0, 40); this.store.setSetting('ownerName', t); }

  modelDefaults(...a: Rest<typeof projectsOps.modelDefaults>) { return projectsOps.modelDefaults(this, ...a); }
  modelLaunchDefaults(...a: Rest<typeof projectsOps.modelLaunchDefaults>) { return projectsOps.modelLaunchDefaults(this, ...a); }

  /** What each agent is doing right now, across conversations (left panel). */
  nowDoing = new Map<string, { what: string; since: string }>();
  agentsNow(): RunActivity[] {
    const runs = this.store.all<RunRow & { project_id: string; title: string; provenance: string }>(`
      SELECT r.*, c.project_id, c.title, m.provenance FROM runs r
      JOIN conversations c ON c.id=r.conversation_id JOIN messages m ON m.id=r.output_message_id
      WHERE r.status IN ('queued','running') ORDER BY r.created_at,r.id`);
    const tasksOf = this.tasksNow();
    return runs.filter(run => !this.active.get(run.id)?.signal.aborted).map(run => {
      const p = JSON.parse(run.provenance);
      const tasks = tasksOf(run, run.project_id, p);
      const doing = this.nowDoing.get(run.id);
      const waiting = this.waiting.filter(w => w.conv === run.conversation_id && w.target === run.agent).length;
      return { agent: run.agent, conversationId: run.conversation_id, projectId: run.project_id, title: run.title,
        runId: run.id, what: doing?.what ?? (run.status === 'queued' ? 'Queued' : 'Working'), since: doing?.since ?? run.created_at,
        tasks, configuration: p.configuration, waiting: waiting || undefined };
    });
  }

  // ---------- Live reply text, so a reopened view shows what an agent has written so far ----------
  partials = new Map<string, string>();   // output message id -> text streamed so far (its last bubble)
  segments = new Map<string, Segment>();  // output message id -> the bubbles already left behind it
  livePartials(conversationId: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [id, t] of this.partials) { const m = this.store.message(id); if (m?.conversation_id === conversationId && (m.status === 'streaming' || m.status === 'queued')) out[id] = t; }
    return out;
  }

  attachmentsOf(...a: Rest<typeof evidenceOps.attachmentsOf>) { return evidenceOps.attachmentsOf(this, ...a); }

  /** The owner's hand-off budget for one request in this conversation: no turn or token ceiling unless the owner set one. */
  collaborationBudget(id:string) {
    const values = JSON.parse(this.store.getSetting('collaborationBudget:'+id) ?? '{}');
    return {turns:(values.turns ?? Infinity) as number, tokens:values.tokens ?? 0};
  }
  setCollaborationBudget(id:string, turns:number, tokens:number) {
    this.conversation(id);
    if (!Number.isInteger(turns) || turns < 1 || !Number.isSafeInteger(tokens) || tokens < 0)
      throw new BadRequest('Choose at least one handoff and a nonnegative token budget.');
    this.store.setSetting('collaborationBudget:'+id,JSON.stringify({turns,tokens}));
  }

  notice(conversationId: string, body: string, reportId?: string) {
    const n = this.store.insertMessage({ conversationId, sender: 'system', recipients: ['owner'], status: 'completed', body, provenance: { kind: 'studio-notice', reportId } });
    this.emit(conversationId, null, 'message.committed', { message: n });
  }

  settingsRequest(conv: string, req: PostMessage) {
    const directOwner = req.client === 'web-ui' && !req.todo && !req.quoteSource && !req.attachments?.length && legacyQuoteSequence(req.body) === undefined;
    // Only the answer to an agent-removal card is handled here. Every other owner message goes to the agents, who act
    // with `mads` blocks: MADS does not match the owner's wording.
    if (!req.replyTo) return;
    const target = this.store.message(req.replyTo);
    if (target?.conversation_id !== conv || target.sender !== 'system' || !isAnswer(req.body)) return;
    const prov = JSON.parse(target.provenance);
    const confirmation = prov.agentRemoval as { agent: string; revision: string | null; question: Question } | undefined;
    if (confirmation) {
      if (!directOwner) throw new BadRequest('Answer the agent removal question in MADS chat.');
      return { target, confirmation, card: undefined };
    }
    const card = this.cardRequest(prov, target.id);
    if (card) {
      if (!directOwner) throw new BadRequest(card.ownerOnly);
      return { target, confirmation: undefined, card };
    }
  }
  /** A MADS question card for the owner (system message with question blocks). Returns its message id. */
  askOwner(conv: string, body: string, provenance: Record<string, unknown>): string {
    const message = this.store.insertMessage({ conversationId: conv, sender: 'system', recipients: ['owner'], status: 'completed', body, provenance: { kind: 'studio-notice', ...provenance } });
    this.emit(conv, null, 'message.committed', { message });
    return message.id;
  }

  applyMadsOp(...a: Rest<typeof madsOps.applyMadsOp>) { return madsOps.applyMadsOp(this, ...a); }

  /**
   * May `agent` edit in a direct (non-Team) chain started by `initiating`? One rule for dispatch and live delivery.
   * MADS-066: any engineer that canEdit may edit. MADS has no one-editor rule in code: who edits which
   * files, and when, is project policy (AGENTS.md, CLAUDE.md, MADS.md).
   */
  chainEdit(convId: string, initiating: MessageRow | undefined, agent: AgentId): boolean {
    return !this.chainReadOnly(convId, initiating, agent);
  }
  /** Why `agent` runs without edits in a direct chain, or undefined when it may edit. The one source for chainEdit and diagnostics. */
  private chainReadOnly(convId: string, initiating: MessageRow | undefined, agent: AgentId): string | undefined {
    const pid = this.conversation(convId).project_id;
    const blocked = this.editBlock(pid, agent);
    if (blocked) return blocked;
    const origin = JSON.parse(initiating?.provenance || '{}');
    const addressed: string[] = initiating ? JSON.parse(initiating.recipients) : [];
    if (addressed.includes(agent)) return this.ownerEdits(pid, { ...origin, recipients: addressed }, agent) ? undefined
      : 'Connector requests let Codex edit only through the connector edit route.';
    // A hand-off or consultation target. A connector message gains editors only through its launcher-approved edit route.
    return origin.client === 'connector' ? 'Hand-offs from a connector request add no editors.' : undefined;
  }
  /**
   * MADS-044: the edit access a run launches with, the sandbox the adapter is asked for (each adapter fails closed if
   * its provider does not confirm it), and why there is no edit access. Explains decisions made elsewhere; decides nothing.
   */
  runEditAccess(x:{agent:AgentId;pid:string;conv:string;initiating?:MessageRow;team:boolean;teamEditor:boolean;
      resultOnly:boolean;planOnly:boolean;edit:boolean;root:string;kind?:string;claudeMode?:string}) {
    const sandbox = x.agent === 'codex' ? (x.edit ? 'workspace-write' : 'read-only')
      : x.agent === 'claude' ? (x.edit ? (x.claudeMode === 'auto' ? 'auto' : 'accept-edits') : 'read-only') : x.edit ? 'project workspace' : 'read-only tools';
    const reason = x.edit ? undefined
      : this.editBlock(x.pid, x.agent)
      ?? (x.resultOnly ? 'This turn only delivers a result.'
      : x.team ? (x.teamEditor ? undefined : 'Team gave this assignment no editor access.')
      : x.kind ? 'This production turn is a plan, a review or research.'
      : this.chainReadOnly(x.conv, x.initiating, x.agent)
      ?? (x.planOnly ? 'This request starts no editor.' : undefined))
      ?? 'This route does not start an editor.';
    const instruction = x.agent === 'codex' && x.edit
      ? `Sandbox: workspace-write in ${x.root}. You can edit the project files. The Codex sandbox blocks writes to .git and outside this folder (including the system temp folder) and has no network: a command that fails for those reasons hit a sandbox limit, not read-only access. Report the exact error; if a check needs a temp folder, point TEMP/TMP/TMPDIR at a folder inside the workspace.`
      : (x.agent === 'codex' || x.agent === 'claude') && !x.edit ? `This turn is read-only: ${reason}` : '';
    // `confirmed` is set only when the provider reports the turn started with that access (Codex validates its sandbox first).
    return { record: { edit: x.edit, sandbox, reason, root: x.edit ? x.root : undefined } as { edit: boolean; sandbox: string; reason?: string; root?: string; confirmed?: boolean }, instruction };
  }
  /** Whether the agent's adapter can edit project files at all (its own declared capability, not a named provider list). */
  canImplement(id: AgentId): boolean { return this.adapters[id]?.productionWorkspace === 'project'; }
  /** Why canEdit is false for this project and agent, or undefined when it is true. */
  editBlock(pid: string, id: AgentId): string | undefined {
    if (!this.canImplement(id)) return `${this.labelOf(id)} has no editing tools.`;
    const p = this.project(pid);
    if (p.folderless) return 'This project has no folder.';
    return refusal(p, id) ?? undefined;
  }
  /**
   * MADS-066: whether an owner message lets an addressed engineer edit: every addressed engineer that can edit does.
   * Who edits which files is project policy (MADS.md), not code. There is no per-message Plan: legacy
   * 'plan' values are ignored. A connector message lets Codex edit only through the launcher-approved route (codexMode 'edits').
   */
  ownerEdits(pid: string, req: { recipients: string[]; codexMode?: string; client?: string }, agent: AgentId): boolean {
    if (!req.recipients.includes(agent) || !this.canEdit(pid, agent)) return false;
    return req.client !== 'connector' || agent === 'claude' || agent === 'codex' && req.codexMode === 'edits';
  }
  /** The owner message a run descends from (directly, or through hand-offs). */
  originOwner(run: RunRow): MessageRow | undefined {
    let m = this.store.message(run.input_message_id);
    for (let guard = 0; m && m.sender !== 'owner' && guard < 50; guard++) {
      if(m.sender==='system' && JSON.parse(m.provenance||'{}').todo)return this.teamOwner(m);
      if (m.run_id) m = this.store.message(this.store.run_(m.run_id)!.input_message_id);
      else { const o = JSON.parse(m.provenance || '{}').origin; m = o ? this.store.message(o) : undefined; }   // a MADS continue
    }
    return m?.sender === 'owner' ? this.teamOwner(m) : undefined;
  }
  /** The message that owns a Team now: the owner's answer to a question takes over the Team the question held. */
  teamOwner(m: MessageRow): MessageRow {
    m = this.store.message(m.id) ?? m;   // a turn already running holds the copy it started with
    for (let guard = 0; guard < 50; guard++) {
      const next = JSON.parse(m.provenance || '{}').routing?.continuedBy, row = next && this.store.message(next);
      if (!row) return m;
      m = row;
    }
    return m;
  }
  answeredTeam(...a: Rest<typeof teamChat.answeredTeam>) { return teamChat.answeredTeam(this, ...a); }


  resolveCheckout=teamCheckout;
  reviewPackets=new Map<string,ReturnType<typeof difference>>();

  teamResult(...a: Rest<typeof teamChat.teamResult>) { return teamChat.teamResult(this, ...a); }

  fillTeamBatch(...a: Rest<typeof teamChat.fillTeamBatch>) { return teamChat.fillTeamBatch(this, ...a); }
  teamStop(...a: Rest<typeof teamChat.teamStop>) { return teamChat.teamStop(this, ...a); }

  recoverConsultation(...a: Rest<typeof handoffs.recoverConsultation>) { return handoffs.recoverConsultation(this, ...a); }

  /** Messages already sent mid-turn, per running turn, so the final reply does not send them again. */
  remarks = new Map<string,string[]>();
  sendRemark(...a: Rest<typeof handoffs.sendRemark>) { return handoffs.sendRemark(this, ...a); }

  unsentMention(...a: Rest<typeof handoffs.unsentMention>) { return handoffs.unsentMention(this, ...a); }

  recoverDeliveries(...a: Rest<typeof handoffs.recoverDeliveries>) { return handoffs.recoverDeliveries(this, ...a); }
  handedOff(...a: Rest<typeof handoffs.handedOff>) { return handoffs.handedOff(this, ...a); }
  handOff(...a: Rest<typeof handoffs.handOff>) { return handoffs.handOff(this, ...a); }
  handoffBudget(...a: Rest<typeof handoffs.handoffBudget>) { return handoffs.handoffBudget(this, ...a); }
  dispatchHandoff(...a: Rest<typeof handoffs.dispatchHandoff>) { return handoffs.dispatchHandoff(this, ...a); }

  labelOf(id: string): string { return this.adapters[id]?.displayName ?? (Object.hasOwn(LABEL,id) ? LABEL[id] : undefined) ?? this.store.historicalAgentName(id) ?? id; }
  messageAuthor(message: MessageRow, provenance = JSON.parse(message.provenance || '{}')): string {
    return provenance.agentName ?? this.labelOf(message.sender);
  }

  /** Hand-offs held until their target finishes. `offered` is the run a live offer is awaiting acknowledgement from. */
  waiting: { team?:string;held?:string;offered?:string;conv: string; from: AgentId; depth: number; replyId: string; target: AgentId }[] = [];
  /** Waiting hand-offs are kept in the database too, so a restart (an update) does not lose them. */
  saveWaiting() { this.store.setSetting('handoffWaiting', JSON.stringify(this.waiting)); }
  /**
   * MADS-057: a live offer is recorded before it is sent. One still awaiting acknowledgement when MADS stopped may already
   * have been accepted, so on startup it is held (visible, never replayed), for hand-offs and owner messages alike.
   */
  /**
   * Team budgets sized for a whole feature: saved values still equal to the old defaults (8 calls,
   * 30 minutes, one agent at a time) were never chosen, so they move to the new defaults once.
   */
  private raiseOldBudgets() {
    if (this.store.getSetting('budgetDefaults') === '2026-12-20') return;
    const keys = this.store.all<{ key: string; value: string }>("SELECT key,value FROM settings WHERE key='teamDefaults' OR key LIKE 'teamPolicy:%'");
    this.store.tx(() => {
      for (const { key, value } of keys) {
        let o: any; try { o = JSON.parse(value); } catch { continue; }
        if (!o || typeof o !== 'object') continue;
        if (o.calls === 8) o.calls = defaults.calls;
        if (o.minutes === 30) o.minutes = defaults.minutes;
        if (o.parallel === 1 || o.parallel === 2) o.parallel = defaults.parallel;   // 12-20: five at once, no minutes limit; saved values equal to the old defaults were never chosen
        if (o.minutes === 240) o.minutes = defaults.minutes;
        this.store.setSetting(key, JSON.stringify(o));
      }
      this.store.setSetting('budgetDefaults', '2026-12-20');
      // Per-project slot counts saved as the old default (2) are the default, not a choice.
      this.store.run("DELETE FROM settings WHERE key LIKE 'projectSlots:%' AND value='2'");
    });
  }
  private recoverOffers() {
    const reason = 'Delivery unconfirmed: MADS stopped while it was being offered. Check the reply before resending.';
    if (this.waiting.some(w => w.offered)) {
      for (const w of this.waiting) if (w.offered) { w.held = reason; delete w.offered; }
      this.saveWaiting();
    }
    const q = this.ownerQueue();
    if (q.some(x => x.offering))
      this.store.setSetting('ownerQueue', JSON.stringify(q.map(x => { if (!x.offering) return x; const { offering, ...rest } = x; return { ...rest, held: true, reason }; })));
  }
  /**
   * Maintenance (GPT review, 2026-12-13): before an update, MADS starts nothing new (hand-offs wait, owner-away continues
   * and schedules pause) until the running work finishes. A restart ends it.
   */
  get appAccess(){ return evaluateAccess(this.accessSource); }
  get wholeWorkspaceAllowed(){return this.appAccess.wholeWorkspace;}
  refreshAccess(...a: Rest<typeof projectsOps.refreshAccess>) { return projectsOps.refreshAccess(this, ...a); }
  /** What this app includes and may start right now (features.ts). Chat never depends on it. */
  get features(): Features { return NO_FEATURES; }
  /**
   * Work a Pro feature starts is waiting: the owner paused it ('on'), the subscription ended and the owner has not resumed
   * since ('access'), or the feature is not available. Chat uses workPaused.
   */
  automationPaused(feature: Feature = 'automation') { this.refreshAccess(); return this.automationHeld(feature); }
  /** The same answer as automationPaused, without recording the hold (read-only views). */
  automationHeld(feature: Feature = 'automation') { return ['on', 'access'].includes(this.store.getSetting('automationHold') ?? '') || this.features[feature] !== 'on'; }
  /** The owner's own Pause, which also holds hand-offs in chat. Free has no Pause or Resume, so an old one is ignored there. */
  workPaused() { return this.features.automation !== 'off' && this.store.getSetting('automationHold') === 'on'; }
  /** Whether what follows from this message waits: chat only for the owner's Pause, Pro work for its feature too. */
  startPaused(messageId: string, peek = false) {
    const feature = startedBy(this, messageId);
    return !feature ? this.workPaused() : peek ? this.automationHeld(feature) : this.automationPaused(feature);
  }
  maintenance(): boolean { return this.store.getSetting('maintenance') === 'on'; }
  setMaintenance(on: boolean) { if (on) this.store.setSetting('maintenance', 'on'); else { this.store.run(`DELETE FROM settings WHERE key = 'maintenance'`); oq.drainWaiting(this); this.resumeSessionWaiters(); } return this.idleState(); }
  /** What still runs: agent runs. Idle when none. */
  idleState() { return { maintenance: this.maintenance(), runs: this.store.get<{ n: number }>(`SELECT COUNT(*) n FROM runs WHERE status IN ('queued','running')`)!.n }; }
  claudeModelPreferences(...a: Rest<typeof projectsOps.claudeModelPreferences>) { return projectsOps.claudeModelPreferences(this, ...a); }
  claudeModelChoices(...a: Rest<typeof projectsOps.claudeModelChoices>) { return projectsOps.claudeModelChoices(this, ...a); }
  codexModelPreferences(...a: Rest<typeof projectsOps.codexModelPreferences>) { return projectsOps.codexModelPreferences(this, ...a); }
  codexModelChoices(...a: Rest<typeof projectsOps.codexModelChoices>) { return projectsOps.codexModelChoices(this, ...a); }
  setCodexModelPreferences(...a: Rest<typeof projectsOps.setCodexModelPreferences>) { return projectsOps.setCodexModelPreferences(this, ...a); }
  gptModelPreferences(...a: Rest<typeof projectsOps.gptModelPreferences>) { return projectsOps.gptModelPreferences(this, ...a); }
  gptModelChoices(...a: Rest<typeof projectsOps.gptModelChoices>) { return projectsOps.gptModelChoices(this, ...a); }
  setGptModelPreferences(...a: Rest<typeof projectsOps.setGptModelPreferences>) { return projectsOps.setGptModelPreferences(this, ...a); }
  sameClaudeModel(...a: Rest<typeof projectsOps.sameClaudeModel>) { return projectsOps.sameClaudeModel(this, ...a); }
  setClaudeModelPreferences(...a: Rest<typeof projectsOps.setClaudeModelPreferences>) { return projectsOps.setClaudeModelPreferences(this, ...a); }
  /**
   * Owner first: a pending owner message in this conversation takes precedence over any automated start, not only one
   * addressed to the same agent, so owner intervention is not overtaken by the next Team hand-off. (The design's
   * per-recipient narrowing, §6.2, waits until delivery and priority share one effective destination: C-068 Q2.2, Q2.3.)
   */
  protected ownerFirst(convId: string, agent?: AgentId): boolean {
    return this.ownerQueue().some(q => !q.held && q.conv === convId && (!agent || q.req.recipients.includes(agent)));
  }
  /** The agent's provider session in this conversation is in use by a turn that resumes it. Independent rounds and production
   *  work and plan turns start fresh sessions (runLaunch), so they hold no session and never make an agent "busy". */
  sessionBusy(convId: string, agent: AgentId): boolean {
    return !!this.store.get(`SELECT r.id FROM runs r LEFT JOIN messages m ON m.id = r.input_message_id WHERE r.conversation_id = ? AND r.agent = ? AND r.status IN ('queued','running')
      AND r.mode != 'independent' AND coalesce(json_extract(m.provenance,'$.kind'),'') NOT IN ('mads-work','mads-plan') LIMIT 1`, convId, agent);
  }
  /**
   * Dispatcher phase 3 (design §6.2): the one eligibility check for automated starts in a conversation (hand-offs,
   * MADS-started turns, the Work view). Returns why the agent cannot start now ('' = it can). `peek` reads state only:
   * it never records the automation hold.
   */
  startBlocker(convId: string, projectId: string, a: AgentId, opts: { replyId?: string; peek?: boolean; turn?: boolean } = {}): string {
    // Check order matters (C-069): the automation check records the persistent hold, so it must run before any check that
    // returns early, exactly as before. MADS-started turns first yield to an owner message addressed to their agent.
    const paused = () => opts.replyId && !opts.turn ? this.startPaused(opts.replyId, opts.peek) : opts.peek ? this.automationHeld() : this.automationPaused();
    if (opts.turn) {
      if (this.ownerFirst(convId, a)) return 'an owner message is waiting';
      if (paused()) return 'Automation paused';
    }
    if (paused()) return 'Automation paused';
    if (this.maintenance()) return 'MADS is about to restart for an update';
    if (this.ownerFirst(convId)) return 'an owner message is waiting';
    return oq.handoffBusy(this, convId, projectId, a, opts.replyId, opts.peek, true);
  }
  steeringHandoffs = new Set<string>();
  offering = new Set<string>();         // run IDs with a live offer awaiting acknowledgement (owner or agent)
  returnsConsumed = new Set<string>();
  /** Conversations with outstanding work. One definition for the conversation list (archive, Working) and Pro's production loop. */
  busyConversations(): Set<string> {
    return new Set(this.store.all<{ id: string }>(`SELECT DISTINCT conversation_id id FROM runs WHERE status IN ('queued','running')`).map(r => r.id));
  }
  /** Drop waiting hand-offs in a conversation (the owner pressed Stop). */
  dropWaiting(conversationId: string) { this.waiting = this.waiting.filter(w => w.conv !== conversationId); this.saveWaiting(); }

  // ---------- Subscription pools (pools.ts): a usage limit suspends the pool until its reset ----------
  poolState(pool: PoolId, now = Date.now()): PoolState {
    let s: PoolState; try { s = JSON.parse(this.store.getSetting(`pool:${pool}`) ?? '{"status":"available"}'); } catch { s = { status: 'available' }; }
    return s.status !== 'available' && s.until && now >= s.until ? { status: 'available' } : s;
  }
  pools() { return { claude: { ...this.poolState('claude'), label: POOL_LABEL.claude }, chatgpt: { ...this.poolState('chatgpt'), label: POOL_LABEL.chatgpt } }; }
  /** Why MADS must not start this agent now ('' = it may). Manual choices still respect authoritative limits. */
  poolBlock(agent: AgentId, now = Date.now()): string {
    const pool = POOL_OF[agent]; if (!pool) return '';
    const s = this.poolState(pool, now);
    if (s.status === 'exhausted') return `the ${POOL_LABEL[pool]} limit is used up until ${s.until ? clock(s.until) : 'its reset'}${s.known ? '' : ' (no reset time was reported, so MADS tries once then)'}`;
    if (s.status === 'rate_limited') return `the ${POOL_LABEL[pool]} is rate limited until ${clock(s.until!)}`;
    if (s.status === 'unreachable') return `the ${POOL_LABEL[pool]} could not be reached; MADS tries again at ${clock(s.until!)}`;
    return '';
  }
  /** A run failed: a usage limit or rate limit suspends the agent's pool (provider metadata first, then the error text). */
  poolFailed(convId: string, agent: AgentId, err: string) {
    const f = classifyFailure(err);
    if (f.kind === 'quota' && agent === 'claude') {
      const rl = (this.adapters.claude as any)?.rateLimits as Record<string, { status: string; resetsAt?: number }> | undefined;
      const resets = Object.values(rl ?? {}).filter(r => r.resetsAt && !/^allowed/.test(r.status)).map(r => r.resetsAt! < 1e12 ? r.resetsAt! * 1000 : r.resetsAt!);
      if (resets.length && Math.max(...resets) > Date.now()) { f.until = Math.max(...resets) + RESET_GRACE_MS; f.known = true; }
    }
    const pool = POOL_OF[agent];
    if (!pool) return;
    const was = this.poolState(pool);
    if (f.kind === 'network') {
      // Persist the retry deadline so automatic work waits instead of retrying at once; never replace a usage or rate limit.
      if (was.status !== 'available' && was.status !== 'unreachable') return;
      this.store.setSetting(`pool:${pool}`, JSON.stringify({ status: 'unreachable', until: f.until, reason: err.slice(0, 200), at: nowIso() } satisfies PoolState));
      this.log(`pool ${pool}: network failure, retry after ${new Date(f.until!).toISOString()}`);
      return;
    }
    if (f.kind !== 'quota' && f.kind !== 'rate') return;
    this.store.setSetting(`pool:${pool}`, JSON.stringify({ status: f.kind === 'quota' ? 'exhausted' : 'rate_limited', until: f.until, known: f.known, reason: err.slice(0, 200), at: nowIso() } satisfies PoolState));
    if (was.status !== 'available') return;
    const msg = f.kind === 'quota'
      ? `The ${POOL_LABEL[pool]} limit is used up${f.known ? `; it resets at ${clock(f.until! - RESET_GRACE_MS)}` : ' (no reset time reported)'}. MADS starts no ${POOL_AGENTS[pool].map(a => this.labelOf(a)).join(' or ')} work before ${clock(f.until!)}; hand-offs and owner-away work wait and go on after.`
      : `The ${POOL_LABEL[pool]} is rate limited; MADS waits until ${clock(f.until!)}.`;
    this.notice(convId, msg); this.log(`pool ${pool}: ${f.kind} until ${new Date(f.until!).toISOString()}`);
    this.poolLimited(pool, f.kind, f.until!);
  }
  /** Every 30 s: a plan whose limit has reset is available again, and what waited for it goes on. */
  tick(now = Date.now()) {
    if (this.maintenance()) return;
    for (const p of ['claude', 'chatgpt'] as PoolId[]) {
      const raw = this.store.getSetting(`pool:${p}`);
      if (!raw || JSON.parse(raw).status === 'available' || this.poolState(p, now).status !== 'available') continue;
      this.store.setSetting(`pool:${p}`, JSON.stringify({ status: 'available', at: new Date(now).toISOString() })); this.log(`pool ${p}: reset time passed`);
    }
    oq.drainWaiting(this);
  }
  poolWorked(agent: AgentId) {
    const pool = POOL_OF[agent]; if (!pool) return;
    const raw = this.store.getSetting(`pool:${pool}`); if (!raw || JSON.parse(raw).status === 'available') return;
    this.store.setSetting(`pool:${pool}`, JSON.stringify({ status: 'available', at: nowIso() }));
  }

  startHandoff(convId: string, from: AgentId | 'system', depth: number, replyId: string, a: AgentId) {
    const conv = this.conversation(convId); const reply = this.store.message(replyId)!;
    // The queue entry leaves with the run in one transaction (a restart between them would start the delivery twice or lose it).
    const left = this.waiting.filter(w => !(w.conv === convId && w.target === a && w.replyId===replyId));   // keep other requests and their return addresses
    {
      const runId = newId('run'), roundId = newId('round');
      this.store.tx(() => {
        const out = this.store.insertMessage({ conversationId: conv.id, sender: a, recipients: ['owner'], status: 'queued', body: '', replyTo: replyId, runId,
          provenance: { mode: 'direct', roundId, handoff: from === 'system' ? undefined : { from, depth, ...(this.store.historicalAgentName(from) ? { fromName: this.labelOf(from) } : {}) } } });
        this.store.run(`INSERT INTO runs (id, conversation_id, agent, status, input_message_id, output_message_id, mode, created_at, round_id) VALUES (?, ?, ?, 'queued', ?, ?, 'direct', ?, ?)`,
          runId, conv.id, a, replyId, out.id, nowIso(), roundId);
        this.store.setSetting('handoffWaiting', JSON.stringify(left));
      });
      this.waiting = left;
      const r = this.store.run_(runId)!;
      this.emit(conv.id, runId, 'run.queued', { runId, agent: a, messageId: r.output_message_id, message: this.store.message(r.output_message_id) });
      const last = this.store.get<{ n: number }>('SELECT MAX(seq) n FROM messages WHERE conversation_id = ?', conv.id)?.n ?? reply.seq;
      void this.execute(runId, Math.max(reply.seq, last),from==='system'?JSON.parse(reply.provenance).purpose:undefined);   // a waiting hand-off sees what happened while it waited
    }
  }

  /** Set by main.ts: the standalone app (true) or the browser MVP. */
  appHost = false;
  /** Where studio.config.json lives (set by main.ts), so projects added in the UI persist. */
  configDir?: string;

  addProject(...a: Rest<typeof projectsOps.addProject>) { return projectsOps.addProject(this, ...a); }

  updateProject(...a: Rest<typeof projectsOps.updateProject>) { return projectsOps.updateProject(this, ...a); }
  project(id: string): ProjectConfig {
    const p = this.cfg.projects.find(x => x.id === id);
    if (!p) throw new BadRequest(`unknown project ${id}`);
    return p;
  }
  conversation(id: string) {
    const c = this.store.get<{ id: string; project_id: string; title: string }>('SELECT * FROM conversations WHERE id = ?', id);
    if (!c) throw new BadRequest('unknown conversation');
    return c;
  }

  /** Crash recovery: runs that were in flight when the broker stopped are never replayed automatically. */
  private recover() {
    this.store.run("UPDATE settings SET value=json_set(value,'$.status','failed','$.detail','MADS restarted before the refresh completed.') WHERE key LIKE 'sessionRefresh:%' AND json_valid(value) AND json_extract(value,'$.status')='applying'");
    // Access prompts belong to an in-process provider wait. A reboot cannot grant them.
    this.store.run("UPDATE messages SET provenance=json_set(provenance,'$.accessRequest.status','cancelled') WHERE sender='system' AND json_extract(provenance,'$.accessRequest.status')='pending'");
    // Legacy Team requests that were waiting for the owner's Accept/Decline are settled as accepted.
    for (const m of this.store.all<MessageRow>("SELECT * FROM messages WHERE json_extract(provenance,'$.routing.status')='review'")) this.checkpoint(m.id, { status: 'accepted' });
    settleLegacySubmits(this.store);
    this.recovering = this.exchange.recoverPublishing();
    // Dispatcher 2A: a run recorded before its provider call (waiting, admitted or preparing) resumes after startup in its
    // original order, like a request that was waiting for a session; a run past that point is never replayed.
    this.starts.reconcile();
    for (const x of this.starts.resumable())
      if (!this.store.getSetting('sessionWait:' + x.run_id))
        this.store.setSetting('sessionWait:' + x.run_id, JSON.stringify({ at: x.ready_at, snapshot: x.snapshot ?? undefined, purpose: x.purpose ?? undefined }));
    // Recover checkpoints even across the gap between a completed run and a queued return.
    for(const m of this.store.all<MessageRow>("SELECT * FROM messages WHERE sender IN ('owner','system') AND json_extract(provenance,'$.routing.status')='active'")){
      const route=JSON.parse(m.provenance).routing;
      const last=route.calls.at(-1);
      // A Team whose latest call was only waiting for a session never reached a provider. It resumes with that call.
      const waitingCall=last && this.store.getSetting('sessionWait:'+last.id) && this.store.run_(last.id)?.status==='queued' && !this.store.run_(last.id)?.started_at;
      if(waitingCall && this.cfg.projects.some(p=>p.id===route.project))continue;
      if(this.cfg.projects.some(p=>p.id===route.project))this.holdTeam(m,route.edit && last?'reconcile':'held',last?this.store.run_(last.id):undefined);
      else this.checkpoint(m.id,{status:'held'});
    }
    // A queued run that never started did not reach a provider. Runs waiting for a session resume
    // after startup (resumeSessionWaiters); other never-started runs are not replayed.
    for (const r of this.store.all<RunRow>(`SELECT * FROM runs WHERE status='queued' AND started_at IS NULL`)) {
      if (this.store.getSetting('sessionWait:'+r.id)) continue;
      this.store.tx(() => {
        this.store.run(`UPDATE runs SET status = 'interrupted', ended_at = ?, error = ? WHERE id = ?`, nowIso(), 'broker restarted before this run started; not replayed', r.id);
        this.store.run(`UPDATE messages SET status = 'interrupted', completed_at = ? WHERE id = ? AND status IN ('queued','streaming')`, nowIso(), r.output_message_id);
      });
      this.emit(r.conversation_id, r.id, 'run.interrupted', { runId: r.id, messageId: r.output_message_id, status: 'interrupted', reason: 'broker restart before start' });
    }
    const stale = this.store.all<RunRow>(`SELECT * FROM runs WHERE status IN ('queued','running','waiting_approval')`);
    for (const r of stale) {
      if (r.status === 'queued' && !r.started_at && this.store.getSetting('sessionWait:' + r.id)) continue;   // resumes after startup
      this.store.tx(() => {
        this.store.run(`UPDATE runs SET status = 'cancel_uncertain', ended_at = ?, error = ? WHERE id = ?`, nowIso(),
          'broker restarted while this run was in flight; provider state unknown; not replayed', r.id);
        this.store.run(`UPDATE messages SET status = 'interrupted', completed_at = ? WHERE id = ? AND status IN ('queued','streaming')`, nowIso(), r.output_message_id);
      });
      this.emit(r.conversation_id, r.id, 'run.interrupted', { runId: r.id, messageId: r.output_message_id, status: 'cancel_uncertain', reason: 'broker restart' });
    }
    this.starts.reconcile();
  }

  emit(conv: string, runId: string | null, type: string, payload: any) {
    const seq = this.store.appendEvent(conv, runId, type, payload);
    this.broadcast(conv, seq, type, payload);
  }

  async probeAll(only?:string, startup=false) {
    await Promise.all(Object.entries(this.adapters).map(async ([k,a]) => {
      if (only && only!==k) return;
      if (startup && !this.cfg.projects.some(p => { const a=access(p,k as Provider); return a.enabled && a.share; })) return;
      if (!only && this.cfg.projects.length && !this.cfg.projects.some(p => access(p,k as Provider).enabled)) return;
      try {
        const c = this.capabilities[k as AgentId] = await a!.probe();
        if (c.available) this.store.setSetting('providerSuccess:'+k,nowIso());
      }
      catch { delete this.capabilities[k as AgentId]; this.log('Connection check failed for '+k); }
    }));
    this.capabilities.chatgpt = {
      agent: 'chatgpt', available: true, streaming: false, imageInput: 'documented', sessionResume: 'unsupported', cancel: 'owner-only',
      automatedInvocation: false, account: 'owner-launched ChatGPT Work task',
      notes: ['No supported interface starts or injects a ChatGPT turn. The owner launches Work on a published exchange folder; the Studio imports the response files.',
        'Work local-folder round trip: proven only once a real response is imported (Gate C).'],
      probedAt: nowIso(),
    };
    return this.capabilities;
  }

  createConversation(projectId: string, title: string) {
    this.project(projectId);
    const t = title.trim().slice(0, 120) || 'Untitled';
    const id = this.store.createConversation(projectId, t);
    const team=this.routingOptions(projectId);
    if(team.enabled)this.store.setSetting('teamDefault:'+id,'on');
    return id;
  }

  /**
   * The owner's picks for a chat: which agents take part and each one's role in this conversation.
   * Set from the New chat dialog or the conversation settings; conversations agents open have none (every agent).
   */
  chatTeam(conv: string): { agents: AgentId[]; roles: Record<string, string> } | undefined {
    const v = this.store.getSetting('chatTeam:' + conv);
    if (!v) return;
    try { const t = JSON.parse(v); return { agents: (t.agents ?? []).filter((a: string) => this.agentIds().includes(a)), roles: t.roles ?? {} }; } catch { return; }
  }
  setChatTeam(conv: string, value: any, fallbackDriver?: 'auto') {
    const team = this.chatTeamValue(this.conversation(conv).project_id, value);
    // The Lead chip is the chat's lead (MADS-083): saved with the team so the two never disagree.
    const lead = Broker.chatLead(team.roles) ?? fallbackDriver;
    this.store.tx(() => { this.store.setSetting('chatTeam:' + conv, JSON.stringify(team)); this.store.setSetting('teamDriver:' + conv, lead ?? ''); });
    return team;
  }
  /** An agent may lead when its adapter reports it can be invoked by MADS (its own probe, not a list of provider names). */
  canLead(id: AgentId): boolean { return !!this.adapters[id] && this.capabilities[id]?.automatedInvocation !== false; }
  /** Chat roles are comma lists such as "Lead, Implementer". */
  static hasChatRole(role: string | undefined, name: string) { return !!role && role.split(',').some(r => r.trim().toLowerCase() === name.toLowerCase()); }
  static chatLead(roles: Record<string, string>) { return Object.keys(roles).find(a => Broker.hasChatRole(roles[a], 'Lead')); }
  /** Checks the owner's picks against the project's agents (on, shared, with the access they need). */
  chatTeamValue(projectId: string, value: any) {
    const p = this.project(projectId);
    const agents = [...new Set<string>(Array.isArray(value?.agents) ? value.agents : [])]
      .filter(a => typeof a === 'string' && this.agentIds().includes(a) && !!this.adapters[a] && !refusal(p, a as AgentId)) as AgentId[];
    if (!agents.length) throw new BadRequest('Choose at least one agent that can work in this project.');
    const roles: Record<string, string> = {};
    for (const a of agents) { const r = value?.roles?.[a]; if (typeof r === 'string' && r.trim()) roles[a] = r.replace(/\s+/g, ' ').trim().slice(0, 200); }
    const leads = agents.filter(a => Broker.hasChatRole(roles[a], 'Lead'));
    if (leads.length > 1) throw new BadRequest('Only one agent can lead a chat.');
    if (leads[0] && !this.canLead(leads[0])) throw new BadRequest(this.labelOf(leads[0]).replace(/\s*\(.*$/,'') + ' can’t lead a chat: its adapter cannot be started by MADS.');
    return { agents, roles };
  }

  renameConversation(id: string, title: string) {
    this.conversation(id); const t = title.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!t) throw new BadRequest('title is empty');
    this.store.run('UPDATE conversations SET title = ? WHERE id = ?', t, id);
  }

  /** Owner posts a message; the server assigns sender, sequence and time. Idempotent on idempotencyKey. */
  historyPage(conv:string,before=Number.MAX_SAFE_INTEGER) {
    this.conversation(conv);
    if (!Number.isSafeInteger(before) || before < 1) throw new BadRequest('Invalid history cursor');
    const rows = this.store.all<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? AND seq < ? ORDER BY seq DESC LIMIT 81',conv,before);
    return {messages:rows.slice(0,80).reverse(),more:rows.length>80};
  }
  ownerQueue(): { conv: string; req: PostMessage; reason?: string; held?:boolean; offering?: string; interrupted?: string[]; preflight?: boolean }[] {
    return JSON.parse(this.store.getSetting('ownerQueue') ?? '[]');
  }
  liveInputs=new Map<string,ModelSettings & {send:Parameters<NonNullable<RunInput['onSteer']>>[0],scope:string,write:boolean}>();
  sendingInputs=new Map<string,Promise<{queued:boolean;why?:string}>>();
  // A running turn (keyed runId:conv:idempotencyKey) that declined a live follow-up, so the automatic
  // drain does not re-offer it to the same turn; cleared when that run ends, falling back to its next turn.
  steerDeclined=new Set<string>();
  deliveryModes(){
    return Object.fromEntries(this.agentIds().map(id=>[id,this.adapters[id]?.delivery??'queue']));
  }
  drainingOwner = false;
  postOwnerMessage(conversationId: string, req: PostMessage): { message: MessageRow; runs: string[]; notice?: string } {
    const conv = this.conversation(conversationId);
    const dup = this.store.get<MessageRow>('SELECT * FROM messages WHERE idempotency_key = ?', `${conversationId}:${req.idempotencyKey}`);
    if (dup) return { message: dup, runs: this.store.all<{ id: string }>('SELECT id FROM runs WHERE input_message_id = ?', dup.id).map(r => r.id) };
    const settings = this.settingsRequest(conversationId, req);
    if (settings) {
      const { target, confirmation, card } = settings;
      const answer = (label: string) => ANSWER_PREFIX + '\n\n' + answerText([confirmation!.question], [[label]], []);
      if (confirmation && !confirmation.question.options.some(({ label }) => req.body === answer(label)))
        throw new BadRequest('Choose Remove agent or Cancel on the question card.');
      const message = this.store.insertMessage({ conversationId, sender: 'owner', recipients: [], status: 'completed', body: req.body,
        replyTo: req.replyTo, idempotencyKey: `${conversationId}:${req.idempotencyKey}`, provenance: { client: req.client, mode: req.mode } });
      this.emit(conversationId, null, 'message.committed', { message });
      let result: string;
      try {
        if (target && confirmation) {
          const { agent, revision } = confirmation;
          const otherAnswers = this.store.all<{ body: string }>("SELECT body FROM messages WHERE reply_to=? AND sender='owner' AND id<>?", target.id, message.id);
          if (otherAnswers.some(item => isAnswer(item.body))) throw new BadRequest('This question was already answered.');
          if (req.body === answer('Cancel')) result = 'Agent removal cancelled.';
          else {
            if ((this.store.getSetting('agentRegistration:' + agent) ?? null) !== revision)
              throw new BadRequest('Agent registration changed after the question was opened. Ask to remove the agent again.');
            const name = this.labelOf(agent);
            void this.detachAgent(agent);
            result = `${name} was removed from MADS.`;
          }
        } else if (target && card) {
          const otherAnswers = this.store.all<{ body: string }>("SELECT body FROM messages WHERE reply_to=? AND sender='owner' AND id<>?", target.id, message.id);
          if (otherAnswers.some(item => isAnswer(item.body))) throw new BadRequest('This question was already answered.');
          result = card.answer(req.body);
        } else result = '';
      } catch (e) {
        result = e instanceof BadRequest ? e.message : 'MADS could not complete the settings request. Check the current settings before retrying.';
        if (!(e instanceof BadRequest)) this.log('Chat settings operation failed.');
      }
      if (result) this.notice(conversationId, result);
      return { message, runs: [] };
    }
    if (this.toolSetupRequest(req)) return this.postToolSetup(conversationId, conv.project_id, req);
    rejectRetiredRecipient(req);
    req=oq.prepareQuote(this, conversationId,req);
    // /status is answered by MADS from its records: no agent turn, no plan usage.
    if (!req.quoteSource && !req.replyTo && req.body.trim().toLowerCase()==='/status' && !(req.attachments ?? []).length) {
      const message = this.store.insertMessage({ conversationId, sender: 'owner', recipients: [], status: 'completed', body: req.body, idempotencyKey: `${conversationId}:${req.idempotencyKey}`, provenance: { mode: req.mode } });
      this.emit(conversationId, null, 'message.committed', { message });
      this.notice(conversationId, this.statusReport(conversationId));
      return { message, runs: [] };
    }
    if(req.queuedScope && this.agentIds().some(a=>req.recipients.includes(a) && !this.authorityHolds(conversationId,a,req.queuedScope?.[a])))
      throw new BadRequest('Permissions changed since queueing. Review and resend.');
    const answered=this.answeredTeam(conversationId,req);
    // Outside a Team, an agent that asked while answering a teammate still owes that teammate its answer.
    const asked=!answered && req.replyTo && isAnswer(req.body)?JSON.parse(this.store.message(req.replyTo)?.provenance||'{}'):undefined;
    const returnTo=asked?.returning && asked.handoffTo?.length?[...asked.handoffTo,...(asked.returnTo??[])]:undefined;
    if(answered)req={...req,routing:answered.routing as PostMessage['routing']};
    if(req.team)req=this.automatic(conversationId,req);
    if(req.todo && req.routing?.fallback)throw new BadRequest('Waiting for the selected lead.');
    // Fixed order (R001 Q05): CLAUDE answers before CODEX in a discussion, whatever order the recipients were picked in.
    const live = this.agentIds().filter(r => req.recipients.includes(r));
    if (req.replyTo) {
      const target = this.store.message(req.replyTo);
      if (!target || target.conversation_id !== conversationId) throw new BadRequest('replyTo is not a message in this conversation');
    }
    for (const a of live) {
      const denied = refusal(this.project(conv.project_id),a);
      if (denied) throw new BadRequest(denied);
      if (!this.adapters[a]) throw new BadRequest(`${a} adapter is not configured`);
      const busy = this.sessionBusy(conversationId, a);
      if (busy && !(req.client==='web-ui' && req.mode==='direct' && this.adapters[a]?.delivery==='parallel')) throw new BadRequest(`${a} is still answering in this conversation; wait or cancel it first`);
    }
    const project = this.project(conv.project_id);
    if (live.includes('codex') && req.codexMode === 'edits' && !this.canEdit(project.id,'codex'))
      throw new BadRequest('Codex cannot edit this project: share its folder and files with Codex in Privacy & Data.');
    const atts = (req.attachments ?? []).map(id => { const a = this.availableFile(conversationId,id); if (!a) throw new BadRequest('File not shared in this project'); return { id: a.id, name: a.name, mime: a.mime, kind: a.kind, size: a.size }; });
    const policy = codexPolicyFor(project);
    if (req.purpose && live.includes('codex') && !policy.purposes[req.purpose]) throw new BadRequest(`unknown Codex purpose ${req.purpose}`);

    const roundId = newId('round');
    const { message, runs } = this.store.tx(() => {
      const message = this.store.insertMessage({ conversationId, sender: req.todo?'system':'owner', recipients: req.recipients, status: 'completed', body: req.body,
        idempotencyKey: `${conversationId}:${req.idempotencyKey}`, replyTo: req.replyTo, provenance: { returnTo, assignedTasks:req.assignedTasks, todo:req.todo, routing:req.routing, queuedScope:req.queuedScope, mode: req.mode, purpose: req.purpose, quoteSource:req.quoteSource, reviewNote:req.client==='connector' && !live.length && req.idempotencyKey.startsWith('conn-note-') || undefined, codexMode: live.includes('codex') || req.routing ? req.codexMode : undefined, claude: live.includes('claude') || req.routing || req.claude?.mode==='plan' ? req.claude : undefined, attachments: atts.length ? atts : undefined, roundId, client: req.client ?? 'unspecified' } });
      if(req.routing){
        const p=JSON.parse(message.provenance);
        Object.assign(p.routing,{requestedMode:req.team,id:message.id,status:'active',started:Date.now(),calls:[],initiator:live[0],
          current:req.routing.coordinate?{planning:true}:undefined,
          workspace:req.routing.edit?'primary':'read-only',budget:this.routingOptions(conv.project_id)});
        if(answered)Object.assign(p.routing,{requestedMode:answered.routing.requestedMode,calls:answered.routing.calls,current:answered.routing.current,initiator:answered.routing.initiator});
        message.provenance=JSON.stringify(p);
        this.store.run('UPDATE messages SET provenance=? WHERE id=?',message.provenance,message.id);
      }
      const runs: string[] = [];
      for (const a of live) {
        const runId = newId('run');
        const out = this.store.insertMessage({ conversationId, sender: a, recipients: ['owner'], status: 'queued', body: '', replyTo: message.id, runId,
          provenance: { mode: req.mode, roundId } });
        this.store.run(`INSERT INTO runs (id, conversation_id, agent, status, input_message_id, output_message_id, mode, created_at, round_id) VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?)`,
          runId, conversationId, a, message.id, out.id, req.mode, nowIso(), roundId);
        runs.push(runId);
      }
      if(answered){
        const p=JSON.parse(answered.owner.provenance);
        if(answered.whole)Object.assign(p.routing,{status:'complete',continuedBy:message.id});
        else delete p.routing.asked[req.replyTo!];
        this.store.run('UPDATE messages SET provenance=? WHERE id=?',JSON.stringify(p),answered.owner.id);
      }
      return { message, runs };
    });
    this.emit(conversationId, null, 'message.committed', { message });
    if(answered)this.emit(conversationId,null,'message.updated',{message:this.store.message(answered.owner.id)});
    if(answered?.whole)for(const [key,packet] of [...this.reviewPackets])if(key.startsWith(answered.owner.id+':')){
      this.reviewPackets.set(message.id+key.slice(answered.owner.id.length),packet);this.reviewPackets.delete(key);
    }
    if (conv.title === 'New conversation' && message.seq === 1) {   // name a new conversation after its first message
      const t = req.body.replace(/[#*_`>\[\]]/g, '').replace(/\s+/g, ' ').trim();
      if (t) this.store.run('UPDATE conversations SET title = ? WHERE id = ?', t.length > 60 ? `${t.slice(0, 57).replace(/\s+\S*$/, '')}…` : t, conversationId);
    }
    for (const runId of runs) { const r = this.store.run_(runId)!; this.emit(conversationId, runId, 'run.queued', { runId, agent: r.agent, messageId: r.output_message_id, message: this.store.message(r.output_message_id) }); }

    // Independent round (F01): fresh provider sessions, and every agent gets the identical input (the owner's message only),
    // in parallel; their answers are released to each other only when the whole round has finished.
    // Direct: the agent's ongoing session plus everything newly eligible, up to the owner's message.
    // Discussion: runs go one after another, each seeing the previous agents' committed replies (budget = one turn each).
    const snapshot = message.seq;
    if (req.mode === 'discussion') {
      void (async () => { for (const runId of runs) { await this.execute(runId, undefined, req.purpose); } })();
    } else {
      for (const runId of runs) void this.execute(runId, snapshot, req.purpose);
    }
    const notice = req.recipients.includes('chatgpt')
      ? 'ChatGPT is not live in this chat. Publish a Work handoff for it (Handoff panel); the owner launches it in ChatGPT Work.' : undefined;
    if (notice) {
      const n = this.store.insertMessage({ conversationId, sender: 'system', recipients: ['owner'], status: 'completed', body: notice, provenance: { kind: 'studio-notice' } });
      this.emit(conversationId, null, 'message.committed', { message: n });
    }
    return { message, runs, notice };
  }

  /** Whether a run belongs to an independent round (its session is fresh and used once). */
  fromFreshRun(m: MessageRow): boolean {
    if (!m.run_id) return false;
    const r = this.store.run_(m.run_id);
    return !!r && r.mode === 'independent' && !!r.round_id;
  }

  /** An independent round is complete only if every run completed; a failed or uncertain peer leaves it incomplete (C-056). */
  private roundState(roundId: string): { open: number; incomplete: string[] } {
    const rs = this.store.all<{ agent: string; status: string }>('SELECT agent, status FROM runs WHERE round_id = ?', roundId);
    return { open: rs.filter(r => !['completed', 'failed', 'interrupted', 'cancel_uncertain'].includes(r.status)).length,
      incomplete: rs.filter(r => ['failed', 'interrupted', 'cancel_uncertain'].includes(r.status)).map(r => `${this.labelOf(r.agent)} ${r.status}`) };
  }

  /**
   * The one eligibility policy for everything a reviewer is given: live agent context AND Work transcripts (F01, F02, C-056).
   * - a reply from an independent round only once every run of that round has ended;
   * - an imported ChatGPT response only if it is "complete", not superseded, and the owner confirmed its origin;
   * - owner messages always; Studio notices and unfinished, failed or interrupted output never.
   * A message that is not eligible yet stays pending: the per-message ledger forwards it on a later turn.
   */
  eligible(m: MessageRow): boolean {
    if (m.status === 'completed') {
      if (m.sender === 'system') return !!JSON.parse(m.provenance||'{}').todo || ['continuation-summary', 'mads-continue', 'mads-failover', 'mads-review', 'mads-job', 'mads-work', 'mads-plan', 'mads-task'].includes(JSON.parse(m.provenance || '{}').kind);   // MADS continues and task openings (MADS-060) are for the agents
      if (m.sender === 'owner' && JSON.parse(m.provenance || '{}').kind === 'tool-setup-request') return false;
      if (!m.run_id) return true;
      const r = this.store.run_(m.run_id);
      if (!r || r.mode !== 'independent' || !r.round_id) return true;
      return this.roundState(r.round_id).open === 0;
    }
    if (m.status === 'imported' && m.sender === 'chatgpt') {
      const p = JSON.parse(m.provenance || '{}');
      return p.status === 'complete' && p.ownerConfirmed === true && !p.supersededBy;
    }
    return false;
  }

  /** One round description for every renderer (C-057): from the run's actual mode, never from a provenance field. */
  roundNote(m: MessageRow): string {
    if (m.sender === 'owner' || !this.fromFreshRun(m)) return '';
    const st = this.roundState(this.store.run_(m.run_id!)!.round_id!);
    return `independent round answered in a separate fresh session${st.incomplete.length ? `; ROUND INCOMPLETE (${st.incomplete.join(', ')}), pending retry or owner waiver` : ''}`;
  }

  pendingApprovals() { return approvals.pendingApprovals(this); }
  memory(...a: Rest<typeof memoryOps.memory>) { return memoryOps.memory(this, ...a); }
  saveMemory(...a: Rest<typeof memoryOps.saveMemory>) { return memoryOps.saveMemory(this, ...a); }
  ownerMemory(...a: Rest<typeof memoryOps.ownerMemory>) { return memoryOps.ownerMemory(this, ...a); }
  memoryRoot(...a: Rest<typeof memoryOps.memoryRoot>) { return memoryOps.memoryRoot(this, ...a); }
  projectDocument(...a: Rest<typeof memoryOps.projectDocument>) { return memoryOps.projectDocument(this, ...a); }
  ownerDocument(...a: Rest<typeof memoryOps.ownerDocument>) { return memoryOps.ownerDocument(this, ...a); }
  instructionSummary(...a: Rest<typeof memoryOps.instructionSummary>) { return memoryOps.instructionSummary(this, ...a); }
  instructionFile(...a: Rest<typeof memoryOps.instructionFile>) { return memoryOps.instructionFile(this, ...a); }
  ownerInstructionFile(...a: Rest<typeof memoryOps.ownerInstructionFile>) { return memoryOps.ownerInstructionFile(this, ...a); }
  sharedMemoryAccess(...a: Rest<typeof memoryOps.sharedMemoryAccess>) { return memoryOps.sharedMemoryAccess(this, ...a); }
  memoryContext(...a: Rest<typeof memoryOps.memoryContext>) { return memoryOps.memoryContext(this, ...a); }
  updateDocument(...a: Rest<typeof memoryOps.updateDocument>) { return memoryOps.updateDocument(this, ...a); }
  applyMadsBlocks(...a: Rest<typeof madsOps.applyMadsBlocks>) { return madsOps.applyMadsBlocks(this, ...a); }
  applyMemoryBlocks(...a: Rest<typeof memoryOps.applyMemoryBlocks>) { return memoryOps.applyMemoryBlocks(this, ...a); }
  /** A Team review's verdict block. Earlier replies, reviews included, travel in the assignment's findings. */
  teamReviewPacket(dependencies: string[]): string {
    return reviewBlockSpec('item', dependencies.length === 1 ? dependencies[0] : '<implementation dependency ID>', 'pass');
  }

  routingOptions(pid?:string):Options { return {...defaults,...savedOptions(this.store.getSetting('teamDefaults')),...this.teamPatch(pid)}; }
  teamPatch(pid?:string){return pid?savedOptions(this.store.getSetting('teamPolicy:'+pid)):{};}
  chatDriver(conv:string){return (this.store.getSetting('teamDriver:'+conv)||undefined) as Options['driver']|undefined;}
  setRoutingOptions(...a: Rest<typeof projectsOps.setRoutingOptions>) { return projectsOps.setRoutingOptions(this, ...a); }
  sessionRefresh(conv:string,agent:string): SessionRefresh | undefined {
    const saved = this.store.getSetting('sessionRefresh:'+conv+':'+agent);
    return saved ? JSON.parse(saved) : undefined;
  }
  chatSessionRefreshes(conv:string) {
    return ['codex','claude'].flatMap(agent=>{
      const request=this.sessionRefresh(conv,agent);
      const previous = request?.previousFailure?.detail;
      return request ? [{agent,id:request.id,status:request.status,detail:request.detail ?? (previous?'Previous attempt · '+previous:undefined)}] : [];
    });
  }
  refreshChatSession(conv:string,agent:string,clear?:string) {
    this.conversation(conv);
    if(agent!=='codex' && agent!=='claude')throw new BadRequest('Select an engineer with a resumable session.');
    const key='sessionRefresh:'+conv+':'+agent;
    const epoch='sessionEpoch:'+conv+':'+agent;
    const current=this.sessionRefresh(conv,agent);
    if(clear){
      if(current?.id!==clear || current.status==='applying')throw new BadRequest('This refresh request has changed. Review its current status.');
      this.store.tx(()=>{
        if(current.status==='pending'){
          if(current.previousEpoch===undefined)this.store.run('DELETE FROM settings WHERE key=?',epoch);
          else this.store.setSetting(epoch,current.previousEpoch);
        }
        if(current.status==='pending' && current.previousFailure)
          this.store.setSetting(key,JSON.stringify({...current.previousFailure,agent,status:'failed'}));
        else this.store.run('DELETE FROM settings WHERE key=?',key);
      });
      return {status:'cleared',agent};
    }
    if(this.store.get("SELECT id FROM runs WHERE conversation_id=? AND agent=? AND status IN ('queued','running')",conv,agent)
      || this.ownerQueue().some(q=>q.conv===conv && q.req.recipients.includes(agent)))
      throw new BadRequest('Wait for this agent to finish its queued and active work before refreshing.');
    const request:SessionRefresh={status:'pending',agent,id:newId('refresh'),
      previousFailure:current?.status==='failed'?{id:current.id,detail:current.detail}:current?.previousFailure,
      previousEpoch:current?.status==='pending'?current.previousEpoch:this.store.getSetting(epoch)};
    this.store.tx(()=>{
      this.store.setSetting(epoch,request.id);
      this.store.setSetting(key,JSON.stringify(request));
    });
    return {status:request.status,agent,id:request.id};
  }
  updateSessionRefresh(conv:string,agent:string,id:string,status:SessionRefresh['status'],detail?:string){
    const request=this.sessionRefresh(conv,agent);
    if(request?.id===id)this.store.setSetting('sessionRefresh:'+conv+':'+agent,JSON.stringify({...request,status,detail,
      previousFailure:status==='effective'?undefined:request.previousFailure}));
  }
  setChatDriver(conv:string,driver:string,expected?:Partial<Options>){
    this.conversation(conv);
    if(expected!==undefined && (!expected || typeof expected!=='object' || Array.isArray(expected) ||
        this.chatDriver(conv)!==expected.driver))throw new BadRequest('Chat lead changed. Review the current selection.');
    if(typeof driver!=='string')throw new BadRequest('Unknown driver');
    if(driver && driver!=='auto' && !this.agentIds().includes(driver as Live))throw new BadRequest('Unknown driver');
    // The Lead chip and this setting are one value (MADS-083): moving the lead moves the chip.
    const team=this.chatTeam(conv);
    if(team && driver && driver!=='auto' && !team.agents.includes(driver as AgentId))throw new BadRequest('Add '+this.labelOf(driver).replace(/\s*\(.*$/,'')+' to this chat before making it the lead.');
    this.store.tx(()=>{
      if(team){
        const roles:Record<string,string>={};
        for(const a of team.agents){
          const rest=(team.roles[a]??'').split(',').map(r=>r.trim()).filter(r=>r && r.toLowerCase()!=='lead');
          const next=[...(a===driver?['Lead']:[]),...rest].join(', ');
          if(next)roles[a]=next;
        }
        this.store.setSetting('chatTeam:'+conv,JSON.stringify({agents:team.agents,roles}));
      }
      this.store.setSetting('teamDriver:'+conv,driver);
    });
    return {ok:true};
  }
  checkpoint(id:string,change:Record<string,unknown>){
    let m=this.store.message(id);if(!m)return;
    m=this.teamOwner(m);id=m.id;
    const p=JSON.parse(m.provenance);
    if(!p.routing)return;
    // A Team waiting for the owner's answer keeps its review packets for when it continues.
    if(change.status && change.status!=='active' && !(change.status==='held' && Object.keys(p.routing.asked??{}).length))for(const k of [...this.reviewPackets.keys()])if(k===id||k.startsWith(id+':'))this.reviewPackets.delete(k);
    Object.assign(p.routing,change);
    this.store.run('UPDATE messages SET provenance=? WHERE id=?',JSON.stringify(p),id);
    this.emit(m.conversation_id,null,'message.updated',{message:this.store.message(id)});
  }
  workloadFacts(projectId:string,approved:readonly Live[]=this.agentIds()){
    const project=this.project(projectId);
    const routing=this.routing(projectId,{includeExclusiveEffort:true});
    const engineers=buildEngineers({routing,approved,pools:this.pools(),now:Date.now()});
    const branches=project.folderless || project.missing || !project.root?[]:[...teamCheckouts(project.root).keys()];
    return {engineers,branches};
  }
  routing(projectId:string,{includeExclusiveEffort=false}={}):Routing {
    const project=this.project(projectId);
    const claude=this.adapters.claude as any;
    const plan=claude?.planUsage;
    const limit=(this.adapters.codex as any)?.lastRateLimit;
    const windows=[limit,limit?.secondary].filter(w=>w?.usedPercent!=null);
    const short=windows.find(w=>!w.windowMins || w.windowMins<=1440);
    const week=windows.find(w=>w.windowMins>1440);
    const routes=this.store.all<{route:string}>(`SELECT json_extract(m.provenance,'$.routing') route FROM messages m
      JOIN conversations c ON m.conversation_id=c.id WHERE c.project_id=? AND m.sender IN ('owner','system') AND m.created_at>=?
      AND json_type(m.provenance,'$.routing')='object'`,projectId,new Date(Date.now()-7*86400000).toISOString()).map(x=>JSON.parse(x.route));
    // Count time in write-enabled turns per engineer, independently of who
    // answered first. Read-only research and final summaries carry no edit time.
    const durations=new Map(this.store.all<{id:string;ms:number}>(`SELECT r.id,
      (julianday(coalesce(r.ended_at,'now'))-julianday(r.started_at))*86400000 ms
      FROM runs r JOIN messages m ON m.id=r.output_message_id JOIN conversations c ON c.id=r.conversation_id
      WHERE c.project_id=? AND r.started_at>=? AND
      (json_extract(m.provenance,'$.chatEdit')=1 OR json_extract(m.provenance,'$.projectEditor')=1)`,
      projectId,new Date(Date.now()-7*86400000).toISOString()).map(t=>[t.id,t.ms]));
    const ledger=routes.flatMap(r=>{
      const minutes=new Map<Live,number>();
      for(const c of r.calls??[]){
        const ms=durations.get(c.id);
        if(ms!=null)minutes.set(c.agent,(minutes.get(c.agent)??0)+Math.max(0,ms)/60000);
      }
      if(!minutes.size)return [r];
      return [...minutes].map(([agent,time],i)=>({...r,agent,effort:Math.max(1,Math.round(time)),calls:i===0?r.calls:[]}));
    });
    // Planning needs all committed effort in the breakdown. Regular routing reports its transferable components.
    const effortLedger=includeExclusiveEffort?ledger.map(r=>({...r,exclusive:false,pinnedExecutor:false})):ledger;
    const scheduled=this.runningWork(projectId);
    const policy=codexPolicyFor(project);
    return {options:this.routingOptions(projectId),candidates:this.agentIds().map(id=>{
      const grants=access(project,id);
      const totals=teamTotals(effortLedger,id);
      const running=scheduled.find(w=>w.agent===id)?.points??0;
      totals.points+=running;
      if(includeExclusiveEffort)totals.pending+=running;
      const over=id==='claude' && !grants.paidOverage && (claude?.overage?.inUse || claude?.overage?.status==='allowed');
      const cw=(name:string,kind:string)=>windowInfo(plan?.[name]?.pct,claude?.rateLimits?.[kind]?.resetsAt,Date.now(),plan?.at,'plan');
      const caps=this.capabilities[id];
      const block=refusal(project,id) ||
        (!this.adapters[id]?'Disconnected':
        this.poolBlock(id)?(this.poolState(POOL_OF[id]).status==='unreachable'?'Temporarily unavailable':'Usage limit reached'):!caps?.available?'Unavailable':
        id==='codex' && !caps.models?.includes(policy.purposes[policy.defaultPurpose].model)?'Model unavailable':
        caps.separateBilling && !grants.paidOverage?'Separate billing not allowed':
        over || id==='claude' && (claude?.overage?.inUse || claude?.overage?.status==='allowed')?'Extra usage enabled':undefined);
      return {id,ready:!block,block,
        files:grants.files && !(id==='gpt' && (this.adapters.gpt as any)?.toolsRefused),
        web:grants.web && !(id==='gpt' && (this.adapters.gpt as any)?.webRefused),edit:this.canEdit(projectId,id),
        busy:!!this.store.get("SELECT id FROM runs WHERE agent=? AND status IN ('queued','running')",id),
        short:id==='claude'?cw('session','five_hour'):windowInfo(short?.usedPercent,short?.resetsAt,Date.now(),(this.adapters.codex as any)?.meterAt,id==='gpt'?'shared':'plan'),
        week:id==='claude'?cw('week','seven_day'):windowInfo(week?.usedPercent,week?.resetsAt,Date.now(),(this.adapters.codex as any)?.meterAt,id==='gpt'?'shared':'plan'),
        ...totals,pool:POOL_OF[id]};
    })};
  }
  recentLead(conv:string){
    const latest=(editing:boolean)=>this.store.get<{sender:Live}>(`SELECT m.sender FROM messages m JOIN messages owner ON m.reply_to=owner.id
      WHERE m.conversation_id=? AND owner.sender='owner' AND m.status='completed' AND m.sender IN ('claude','codex','gpt')
      AND (?=0 OR json_extract(m.provenance,'$.chatEdit')=1 OR json_extract(m.provenance,'$.projectEditor')=1)
      ORDER BY m.seq DESC LIMIT 1`,conv,Number(editing))?.sender;
    const incumbent=this.store.get<{driver:Live}>(`SELECT json_extract(m.provenance,'$.routing.driver') driver FROM messages m
      WHERE m.sender='owner' AND m.conversation_id=? ORDER BY seq DESC LIMIT 1`,conv);
    return {last:incumbent?.driver??latest(false),lastEditor:latest(true)};
  }
  holdTeam(owner:MessageRow,status:string,run?:RunRow){
    owner=this.teamOwner(owner);
    const route=JSON.parse(owner.provenance).routing;if(!route)return;
    const pid=route.project;
    const jobs=this.runningJobs(pid);
    const approvals=this.pendingApprovals().filter(x=>x.projectId===pid).map(x=>x.id);
    const files=ownerFiles(owner.body);
    const current=files.length?teamSnapshot(this.project(pid).root,files):undefined;
    this.checkpoint(owner.id,{status,evidence:run?.output_message_id,checkpoint:{goal:owner.id,decisions:route.done??[],
      remaining:(route.pending??[]).map((x:Assignment)=>x.id),jobs,approvals,
      observed:current?sha(JSON.stringify(current)):undefined,verified:route.diff??null}});
  }
  preflightFallback(run:RunRow,owner:MessageRow,reason:string){
    const p=JSON.parse(owner.provenance),r=p.routing;
    if(!r?.failover || r.retried || r.calls.length || this.startPaused(owner.id) || run.input_message_id!==owner.id)return false;
    const prior=run.agent as Live;
    if(!this.authorityHolds(owner.conversation_id,prior,r.scope[prior]))return false;
    let next:PostMessage;
    try{
      next=this.automatic(owner.conversation_id,{mode:'direct',body:owner.body,team:r.mode,recipients:[prior],
        purpose:p.purpose,routing:r,idempotencyKey:owner.id},prior);
    }catch{return false;}
    const route=next.routing!;
    const first=route.coordinate?route.driver:route.agent;
    if(this.agentBusy(owner.conversation_id,r.project,first) || route.driver===prior)return false;
    this.failBeforeStart(run,reason);
    p.routing={...r,...route,initiator:first,current:route.coordinate?{planning:true}:null,retried:true,status:'active',prior};
    p.codexMode=next.codexMode;p.claude=next.claude;
    this.store.run('UPDATE messages SET provenance=?,recipients=? WHERE id=?',JSON.stringify(p),JSON.stringify(next.recipients),owner.id);
    this.emit(owner.conversation_id,null,'message.updated',{message:this.store.message(owner.id)});
    this.notice(owner.conversation_id,'Team switched from '+this.labelOf(prior)+' to '+this.labelOf(first)+' before dispatch. No work was sent to the original provider.');
    this.startHandoff(owner.conversation_id,'system',0,owner.id,first);
    return true;
  }
  /**
   * A stored authority fingerprint still holds: it matches now, or it was recorded before the MADS-066 upgrade (which removed
   * the per-project write settings from the fingerprint) and nothing else has changed since. Queued and routed work from
   * before the upgrade then continues instead of failing with a stale permission error.
   */
  authorityHolds(conv:string,id:Live,stored:string|undefined){
    return stored===this.authority(conv,id) || id!=='gpt' && stored===this.legacyAuthority(conv,id);
  }
  /** The pre-MADS-066 fingerprint, rebuilt from the write settings the upgrade left in place (now unused). */
  private legacyAuthority(conv:string,id:Live){
    const pid=this.conversation(conv).project_id,p=this.project(pid),open=!p.folderless && !refusal(p,id);
    const codex=open && this.store.getSetting('codexChatWrites:'+pid)===p.root;
    const claude=open && (this.store.getSetting('claudeWrites:'+pid) ?? (p.privateDefaults?'off':'on'))==='on';
    return sha(JSON.stringify([pid,p.root,p.folderless,access(p,id),id==='codex'?[codex,p.codexCwd,codexPolicyFor(p)]:
      id==='claude'?[claude,p.claudeCwd,p.claudeCommands]:this.accessGrants(conv),this.store.getSetting('teamEpoch:'+pid+':'+id)]));
  }
  authority(conv:string,id:Live){
    const pid=this.conversation(conv).project_id,p=this.project(pid);
    return sha(JSON.stringify([pid,p.root,p.folderless,access(p,id),id==='codex'?[this.canEdit(pid,'codex'),p.codexCwd,codexPolicyFor(p)]:
      id==='claude'?[this.canEdit(pid,'claude'),p.claudeCwd,p.claudeCommands]:this.accessGrants(conv),this.store.getSetting('teamEpoch:'+pid+':'+id)]));
  }
  chatMessageAuthority(conv:string){
    return Object.fromEntries(this.agentIds().map(agent=>[agent,this.authority(conv,agent)]));
  }
  /** A stamp saved from chatMessageAuthority still holds for every agent (pre-MADS-066 stamps included). */
  messageAuthorityHolds(conv:string,stored:string){
    let saved:Record<string,string>;
    try{saved=JSON.parse(stored)}catch{return false}
    return !!saved && typeof saved==='object' && Object.keys(saved).length===this.agentIds().length &&
      this.agentIds().every(agent=>this.authorityHolds(conv,agent,saved[agent]));
  }
  invalidateTeam(pid:string,id:Live){
    this.store.setSetting('teamEpoch:'+pid+':'+id,newId('epoch'));
  }
  /** MADS-066: Team work may edit wherever canEdit allows; a stored or legacy 'plan' choice no longer restricts it. */
  teamMode(_conv:string,_mode:'auto'|'edit'|'plan'):'edit'{
    return 'edit';
  }
  private conversationRouting(conv:string):Routing{
    const pid=this.conversation(conv).project_id;
    const state:Routing={...this.routing(pid),...this.recentLead(conv),override:this.chatDriver(conv)};
    return Broker.applyChatTeam(state,this.chatTeam(conv));
  }
  /** The owner's chat picks drive routing (MADS-083): agents outside the chat get no work in it; Implementer, Reviewer
   *  and Researcher chips choose who does each job; a job with no chip uses the project's Team & Roles, limited to the chat. */
  static applyChatTeam(state:Routing,team?:{agents:string[];roles:Record<string,string>}):Routing{
    if(!team?.agents.length)return state;
    const inChat=(id:string)=>team.agents.includes(id);
    const chip=(name:string)=>team.agents.filter(a=>Broker.hasChatRole(team.roles[a],name));
    const jobs:Partial<Record<Role,string[]>>={implementation:chip('Implementer'),review:chip('Reviewer'),validation:chip('Reviewer'),research:chip('Researcher')};
    const o=state.options;
    const assignments=Object.fromEntries(Object.entries(o.assignments).map(([role,ids])=>{
      const picked=jobs[role as Role];
      return [role,picked?.length?picked:(ids as string[]).filter(inChat)];
    })) as Options['assignments'];
    return {...state,candidates:state.candidates.filter(c=>inChat(c.id)),
      override:state.override && state.override!=='auto' && !inChat(state.override)?undefined:state.override,
      options:{...Broker.chatSwitches(o,team),assignments,fallback:o.fallback.filter(inChat),driver:o.driver!=='auto' && !inChat(o.driver)?'auto':o.driver}};
  }
  /** A chat with a Lead chip is a Team chat: Team and delegation are on in it whatever the project's switches say. */
  static chatSwitches<T extends {enabled:boolean;delegate:boolean}>(o:T,team?:{roles:Record<string,string>}):T{
    return team && Broker.chatLead(team.roles) ? {...o,enabled:true,delegate:true} : o;
  }
  /** The project's Team options as they apply in one chat. */
  chatOptions(conv:string):Options{ return Broker.chatSwitches(this.routingOptions(this.conversation(conv).project_id),this.chatTeam(conv)); }
  /** Whether the chat's Lead chip turns Team on in it. */
  chatTeamOn(conv:string){ const t=this.chatTeam(conv); return !!t && !!Broker.chatLead(t.roles); }
  // Run the regular composer decision without posting, reserving work or calling providers.
  previewTeam(conv:string,body:string,mode:'auto'|'plan'|'edit'='auto'){
    if(typeof body!=='string' || !body.trim() || !['auto','plan','edit'].includes(mode))
      throw new BadRequest('Supply a regular chat request and a valid mode.');
    const state=this.conversationRouting(conv), o=state.options;
    const facts={enabled:o.enabled,preset:o.preset,...this.previewFacts(this.conversation(conv).project_id),
      delegation:o.delegate,roles:o.assignments,parallel:o.parallel,callLimit:o.calls};
    const result=this.unattended(conv)||this.workPaused()?{error:'Team needs active regular chat.'}
      :this.addressed(body).length?{error:'Explicit recipients bypass Team selection.'}
      :previewRoute(state,body,this.teamMode(conv,mode));
    return {...facts,lead:state.override??o.driver,projectLead:o.driver,...result};
  }
  automatic(conv:string,req:PostMessage,exclude?:AgentId):PostMessage{
    const pid=this.conversation(conv).project_id;
    const state=this.conversationRouting(conv);
    const prior=req.routing;
    if(this.unattended(conv)||this.workPaused())throw new BadRequest('Team needs active regular chat.');
    if(!prior && (req.recipients.length || req.mode!=='direct' || this.addressed(req.body).length))
      throw new BadRequest('Choose Team or explicit recipients.');
    const mode=this.teamMode(conv,prior?.mode??req.team??'auto');
    const revision=sha(JSON.stringify([state.options,state.override]));
    const scope=prior?.scope??Object.fromEntries(state.candidates.filter(c=>c.ready).map(c=>[c.id,this.authority(conv,c.id)]));
    if(prior){
      if(prior.project!==pid || prior.conversation!==conv || prior.revision!==revision || !this.authorityHolds(conv,prior.agent,scope[prior.agent]))
        throw new BadRequest('Team policy or permissions changed. Review and resend.');
      state.candidates=state.candidates.filter(c=>this.authorityHolds(conv,c.id,scope[c.id]));
    }
    if(exclude)state.candidates=state.candidates.filter(c=>c.id!==exclude);
    const dispatchMode=prior && !prior.edit?'plan':mode;
    const {route,error}=previewRoute(state,req.body,dispatchMode);
    if(!route)throw new BadRequest(error);
    if(prior && (route.edit!==prior.edit || (!prior.failover && (prior.agent!==route.agent || prior.driver!==route.driver))))
      throw new BadRequest('Team route changed. Review and resend.');
    return {...req,recipients:[route.coordinate?route.driver:route.agent],routing:{...route,revision,scope,mode,project:pid,conversation:conv,
      failover:state.options.failover,fallback:route.fallback || !!exclude || !!prior && prior.agent!==route.agent},
      codexMode:route.agent==='codex' && route.edit?'edits':'plan',
      claude:req.claude};   // Claude keeps the owner's mode (Auto by default); Team never narrows it to Accept edits
  }

  /**
   * MADS-053: agent questions still waiting for the owner, across every conversation. Other chat messages never close one:
   * only an owner answer or Dismiss, the asker's `question-withdrawn` block, or its age (QUESTION_TTL_MS).
   * The parser and answer rule are shared with the web app.
   */
  pendingQuestions(){
    const questionSenders=[...this.agentIds(), 'system'];
    // The partial index ix_messages_question holds only messages with question blocks (asks and withdrawals).
    const rows=this.store.all<{id:string;seq:number;sender:string;conversation:string;project_id:string;title:string;at:string;body:string;replies:string}>(
      `SELECT m.id,m.seq,m.sender,m.conversation_id conversation,c.project_id,c.title,COALESCE(m.completed_at,m.created_at) at,m.body,
         (SELECT json_group_array(substr(a.body,1,64)) FROM messages a WHERE a.reply_to=m.id AND a.sender='owner') replies
       FROM messages m INDEXED BY ix_messages_question JOIN conversations c ON c.id=m.conversation_id
       WHERE instr(m.body,'\`\`\`question')>0 AND m.status='completed' AND m.sender IN (${questionSenders.map(()=>'?').join(',')})
         AND (m.sender<>'system' OR json_type(m.provenance,'$.agentRemoval')='object')
         AND json_extract(m.provenance,'$.questionDismissed') IS NULL
         AND COALESCE(m.completed_at,m.created_at)>?
       ORDER BY m.conversation_id,m.seq`,...questionSenders,new Date(Date.now()-QUESTION_TTL_MS).toISOString());
    if(!rows.length)return [];
    const queued=new Map<string,string[]>();
    for(const q of this.ownerQueue())if(q.req.replyTo)queued.set(q.req.replyTo,[...(queued.get(q.req.replyTo)??[]),q.req.body]);
    return openQuestions(rows.map(r=>({...r,replies:[...JSON.parse(r.replies??'[]') as string[],...(queued.get(r.id)??[])]})))
      .sort((a,b)=>a.at<b.at?-1:a.at>b.at?1:0)
      .map(r=>({messageId:r.id,seq:r.seq,agent:r.sender,conversationId:r.conversation,projectId:r.project_id,title:r.title,at:r.at,
        question:(parseQuestions(r.body).questions[0]?.question ?? '').slice(0,200)}));
  }

  /** The owner closes a question without answering it. Nothing is sent to the agent. */
  dismissQuestion(messageId: string) {
    if (!this.pendingQuestions().some(q => q.messageId === messageId)) throw new BadRequest('This question is already closed.');
    const m = this.store.message(messageId)!;
    this.store.run('UPDATE messages SET provenance=? WHERE id=?', JSON.stringify({ ...JSON.parse(m.provenance || '{}'), questionDismissed: nowIso() }), messageId);
    this.emit(m.conversation_id, null, 'message.updated', { message: this.store.message(messageId) });
  }

  chatConstraints(projectId: string) {
    const inspections=this.store.all<{id:string;seq:number;conversation_id:string;provenance:string}>(
      "SELECT id,seq,conversation_id,provenance FROM messages WHERE sender IN ('owner','system') AND json_extract(provenance,'$.routing.project')=? AND json_extract(provenance,'$.routing.status')='reconcile' ORDER BY created_at",projectId)
      .map(({id,seq,conversation_id,provenance})=>{
        const r=JSON.parse(provenance).routing;
        const resume=tr.resumeState(this, r).state;
        if(resume==='done')return undefined;   // MADS-055: resolved by a completed resume turn
        return {id,seq,conversationId:conversation_id,agent:tr.interruptedRun(this, r)?.agent ?? r.agent,resuming:resume==='active',activity:tr.interruptionEvidence(this, r),changes:r.changes??[],jobs:r.checkpoint?.jobs??[],
          approvals:r.checkpoint?.approvals??[]};
      }).filter(<T,>(x:T|undefined):x is T=>x!==undefined);
    // Interruptions are evidence for the originating conversation. Other chats stay available.
    return {inspections};
  }

  /**
   * MADS-066: the one editing rule for every route (chat, Team, hand-off, scheduled, unattended).
   * Claude and Codex may edit a project whose folder is shared with them. Only genuine limits apply: no folder,
   * Privacy & Data withholding the files, or app access. When and what to edit is project guidance (AGENTS.md,
   * CLAUDE.md, MADS.md), not a MADS switch.
   */
  canEdit(pid:string,id:AgentId):boolean{ return !this.editBlock(pid,id); }
  /** Display value for the UI and readiness, derived from canEdit; nothing is stored. */
  chatMode(pid:string,id:Live):'read-only'|'auto' { return this.canEdit(pid,id)?'auto':'read-only'; }

  /**
   * F03 / D-019: dispatch authority, checked before any content is sent. The probe must be newer than the adapter's current
   * process (a restarted app-server is re-probed) and at most 10 minutes old; for Codex the requested model must be in the
   * model list the account reports (no silent fallback; an unknown list is not proof).
   */
  async readiness(agent: AgentId, model?: string): Promise<string | undefined> {
    let c = this.capabilities[agent];
    const gen = (this.adapters[agent] as any)?.generation as number | undefined;
    const stale = !c || !c.available || Date.now() - Date.parse(c.probedAt) > 10 * 60_000 || (gen !== undefined && c.generation !== gen);
    const probe = async () => {
      try { c = this.capabilities[agent] = await this.adapters[agent]!.probe(); return undefined; }
      catch (e: any) { return `readiness check failed: ${e?.message ?? e}`; }
    };
    const check = () => {
      if (!c?.available) return c?.blocker ?? 'agent not available';
      if (agent === 'codex' && model) {
        if (!c.models?.length) return `could not verify that model ${model} is available to this account`;
        if (!c.models.includes(model)) return `model ${model} is not available to this account (no silent fallback)`;
      }
      return undefined;
    };
    if (stale) return (await probe()) ?? check();
    return check() === undefined ? undefined : ((await probe()) ?? check());   // a cached refusal is confirmed by a fresh probe
  }

  // ---------- MADS-047: Max concurrent sessions (app-wide) ----------
  // A run MADS could not confirm stopped keeps its slot until process evidence resolves it.
  // Dispatcher 2B: capacity is counted from the start records (Starts.admit decides); the gate orders waiters.
  readonly sessions = new SessionGate(() => this.maxSessions(), () => this.starts.used(), () => this.starts.live(), () => this.starts.unconfirmed());
  /**
   * Dispatcher 2C: a run's origin class (design §6.3; GPT's assessment 2026-12-17), recorded once when it is first owned.
   * 1 the owner's own chat message (also exempt from the project slot limit); 2 live owner Team work, connector requests
   * and the hand-offs that descend from the owner's chat; 3 owner-started board work, TODO starts, manual production and
   * MADS work without an owner origin; 4 scheduled and owner-away work. Production work takes its production run's class
   * (scheduled 4, manual 3) before anything else, so a manual run's owner-away switch never demotes it, and a connector
   * request in the same conversation stays 2.
   */
  startClass(run: RunRow): { cls: number; exempt: boolean } {
    const input = this.store.message(run.input_message_id), prov = JSON.parse(input?.provenance || '{}');
    const production = this.productionClass(run, prov);
    if (production) return production;
    const origin = input?.sender === 'owner' ? input : this.originOwner(run);
    if (!origin || origin.sender !== 'owner') return { cls: 3, exempt: false };
    const o = JSON.parse(origin.provenance || '{}');
    if (o.todo || o.client === 'board') return { cls: 3, exempt: false };
    if (o.client === 'schedule') return { cls: 4, exempt: false };
    if (origin.id === input?.id && o.client === 'web-ui' && !o.routing) return { cls: 1, exempt: true };
    if (this.store.getSetting('unattended:' + run.conversation_id) === 'on') return { cls: 4, exempt: false };   // owner-away
    return { cls: 2, exempt: false };
  }
  /**
   * Per-project slot limit (design §6.3, §17 Q3; dispatcher phase 7a): agent turns at once in a project, shared by Team,
   * board, production and scheduled work by priority. Default 2; the owner sets any whole number, or 0 for no limit. The owner's own
   * chat messages are exempt.
   */
  static readonly PROJECT_SLOTS_DEFAULT = 5;
  projectSlots(projectId: string) {
    const v = this.store.getSetting('projectSlots:' + projectId);
    if (v === undefined || v === null) return Broker.PROJECT_SLOTS_DEFAULT;
    const n = Number(v); return Number.isSafeInteger(n) && n >= 0 ? n : Broker.PROJECT_SLOTS_DEFAULT;
  }
  /** Empty restores the default (5); 0 means no limit. */
  setProjectSlots(projectId: string, value: unknown) {
    this.project(projectId);
    if (value === null || value === undefined || value === '') this.store.run('DELETE FROM settings WHERE key=?', 'projectSlots:' + projectId);
    else {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 0) throw new BadRequest('Project slots must be a whole number, 0 for no limit, or empty for the default (5).');
      this.store.setSetting('projectSlots:' + projectId, String(n));
    }
    this.sessions.drain();
    return this.projectSlots(projectId);
  }
  /** 0 = no limit (the default, so existing capacity is unchanged). */
  maxSessions() { return Number(this.store.getSetting('maxSessions') ?? 0) || 0; }
  setMaxSessions(value: unknown) {
    const n = value === null || value === '' || value === 0 ? 0 : Number(value);
    if (!Number.isInteger(n) || n < 0) throw new BadRequest('Max concurrent sessions must be a whole number, or empty for no limit.');
    if (n) this.store.setSetting('maxSessions', String(n)); else this.store.run("DELETE FROM settings WHERE key='maxSessions'");
    this.sessions.drain();   // raising the limit admits waiting work at once; lowering it lets running work finish
    return this.sessionState();
  }
  sessionState() {
    const s = this.sessions.state();
    const title = (id: string) => this.store.get<{ title: string }>('SELECT title FROM conversations WHERE id=?', id)?.title ?? '';
    return { active: s.active, unconfirmed: s.unconfirmed, max: s.max, waiting: s.waiting.map(w => ({ ...w, title: title(w.conversationId) })) };
  }
  /** Process evidence confirmed these runs stopped (priorProcesses.ts): free their slots and tasks. */
  processesConfirmed(runIds: string[]) {
    for (const id of runIds) {
      const r = this.store.run_(id);
      if (!r) continue;
      this.emit(r.conversation_id, id, 'run.interrupted', { runId: id, messageId: r.output_message_id, status: 'interrupted', reason: 'provider processes confirmed stopped' });
      this.boardChanged(this.conversation(r.conversation_id).project_id);
    }
    this.starts.reconcile();
    this.sessions.drain();
    this.resumeSessionWaiters();   // a run waiting for its assignment's unconfirmed attempt may go now
  }
  /** Requests that were waiting for a session survive a restart: they start again, in order, under current permissions. */
  resumeSessionWaiters() {
    if (this.maintenance()) return;
    const waits = this.store.all<{ key: string; value: string }>("SELECT key,value FROM settings WHERE key GLOB 'sessionWait:*'")
      .map(x => ({ runId: x.key.slice('sessionWait:'.length), ...JSON.parse(x.value) as { at: string; snapshot?: number; purpose?: string } }))
      .sort((a, b) => a.at.localeCompare(b.at));
    for (const w of waits) {
      const run = this.store.run_(w.runId);
      const live = run?.status === 'queued' && !run.started_at && this.store.get('SELECT id FROM conversations WHERE id=?', run.conversation_id);
      if (!live) { this.store.run('DELETE FROM settings WHERE key=?', 'sessionWait:' + w.runId); continue; }
      void this.execute(w.runId, w.snapshot, w.purpose);
    }
  }
  sessionWaiting(run: RunRow, waiting: boolean, saved?: { snapshot?: number; purpose?: string }, reason = 'Waiting for an available session', blocked = false) {
    // A start keeps its original ready time (dispatcher 2A), so a request that waits again keeps its place. `blocked`:
    // it waits for another start of the same work or resources to settle, not for a free slot.
    if (waiting) this.store.setSetting('sessionWait:' + run.id, JSON.stringify({ at: this.starts.get(run.id)?.ready_at ?? nowIso(), ...saved, reason, ...(blocked && { blocked: true }) }));
    else this.store.run('DELETE FROM settings WHERE key=?', 'sessionWait:' + run.id);
    // Shown on the queued reply in its chat.
    this.store.run(`UPDATE messages SET provenance=${waiting ? "json_set(provenance,'$.waitingFor',?)" : "json_remove(provenance,'$.waitingFor')"} WHERE id=?`, ...(waiting ? [reason] : []), run.output_message_id);
    this.emit(run.conversation_id, run.id, 'message.updated', { message: this.store.message(run.output_message_id) });
  }

  // ---------- Dispatcher 2A: one execution owner per run (starts.ts) ----------
  readonly starts: Starts;
  /** The one in-process execution of each run, registered before its first await: a second request joins it. */
  owners = new Map<string, Promise<void>>();
  /** Startup barrier: closed while restored work is registered, so nothing new is admitted ahead of it. */
  admission: { open: boolean; waiters: (() => void)[] } = { open: true, waiters: [] };
  holdAdmission() { this.admission.open = false; }
  openAdmission() { this.admission.open = true; for (const go of this.admission.waiters.splice(0)) go(); }

  /** Every agent turn. Holds one session slot while the provider turn is in flight. */
  protected execute(runId: string, snapshot: number | undefined, purpose?: string): Promise<void> { return runLaunch.execute(this, runId, snapshot, purpose); }

  failBeforeStart(run: RunRow, err: string, modelSelection?: AssignmentModelSelection) { return runLaunch.failBeforeStart(this, run, err, modelSelection); }

  bufferDelta(conv: string, runId: string, msgId: string, text: string) {
    let b = this.deltaBuf.get(runId);
    if (!b) { b = { conv, text: '' }; this.deltaBuf.set(runId, b); }
    b.text += text; this.partials.set(msgId, (this.partials.get(msgId) ?? '') + text);
    b.timer ??= setTimeout(() => this.flushDelta(runId, msgId), 200);
  }
  flushDelta(runId: string, msgId?: string) {
    const b = this.deltaBuf.get(runId); if (!b) return;
    if (b.timer) clearTimeout(b.timer);
    this.deltaBuf.delete(runId);
    const id = msgId ?? this.store.run_(runId)?.output_message_id;
    if (b.text && !(id && continueBelow(this, runId, id, b.text))) this.emit(b.conv, runId, 'message.delta', { runId, messageId: id, text: b.text });
  }

  /** byOwner: the owner's Stop. Started task work then stays stopped until the owner resumes it. */
  cancel(runId: string, byOwner=false): { status: string } {
    const r = this.store.run_(runId);
    if (!r) throw new BadRequest('unknown run');
    if (TERMINAL_RUN.has(r.status)) return { status: r.status };
    if (byOwner) this.stoppedByOwner(r);
    this.dropWaiting(r.conversation_id);
    const owner=this.originOwner(r);if(owner)this.holdTeam(owner,r.started_at && JSON.parse(owner.provenance).routing?.edit?'reconcile':'cancelled',r);
    const ac = this.active.get(runId);
    if (ac) { ac.abort(); this.emit(r.conversation_id, runId, 'run.cancel_requested', { runId }); return { status: 'cancelling' }; }
    // queued but not started (e.g. later step of a discussion): stop scheduling it
    this.store.tx(() => {
      this.store.run(`UPDATE runs SET status = 'interrupted', ended_at = ?, error = 'cancelled before start' WHERE id = ?`, nowIso(), runId);
      this.store.run(`UPDATE messages SET status = 'interrupted', completed_at = ? WHERE id = ?`, nowIso(), r.output_message_id);
    });
    this.emit(r.conversation_id, runId, 'run.interrupted', { runId, status: 'interrupted', error: 'cancelled before start', message: this.store.message(r.output_message_id) });
    queueMicrotask(()=>oq.drainOwner(this));
    return { status: 'interrupted' };
  }

  exportMarkdown(conversationId: string): string {
    const conv = this.conversation(conversationId);
    const msgs = this.store.all<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq', conversationId);
    return `# ${conv.title}\n\n` + msgs.map(m => {
      const p = JSON.parse(m.provenance || '{}');
      return `## ${m.seq}. ${this.messageAuthor(m, p)} · ${m.status} · ${m.created_at}\n\n${m.body}\n\n<details><summary>provenance</summary>\n\n\`\`\`json\n${JSON.stringify(p, null, 2)}\n\`\`\`\n</details>`;
    }).join('\n\n');
  }

  // ---------- What Pro adds ----------
  // This class is the Free app. Pro's class (pro/broker.ts) extends it and overrides these; here each is what an app
  // without Pro does. Nothing in this file or in the modules it uses may import from pro/.
  /** Called early in the constructor, before anything can ask for Pro's parts. */
  protected setup() {}
  /** Called in the constructor before recovery: what Pro settles after a restart. */
  protected startup() {}
  /** Called by main.ts once the app is ready: Pro's own timers. */
  startWork(_o: StartOptions) {}
  /** The steps of one agent turn (turn.ts). */
  turn(facts: TurnFacts): Turn { return new Turn(this, facts); }
  /** HTTP requests for Pro's screens and connector tools. True when it answered. */
  async route(_c: RouteCall): Promise<boolean> { return false; }
  /** A `mads` operation that belongs to a Pro feature. */
  featureOp(_conv: string, _projectId: string, _action: MadsOp): string { return ''; }
  statusReport(convId: string): string { return statusReport(this, convId); }
  /** Pro facts for one project in the app's state. */
  projectView(_projectId: string): Record<string, unknown> { return {}; }
  protected previewFacts(_projectId: string): Record<string, unknown> { return {}; }

  // Tasks.
  taskConversations(_projectId: string): Record<string, string> { return {}; }
  tasksByChat(projectId: string) { return new Map(Object.entries(this.taskConversations(projectId)).map(([task, chat]) => [chat, task])); }
  hasTask(_projectId: string, _task: string): boolean { return false; }
  boardChanged(_projectId: string) {}
  /** The tasks a run is about, those recorded on it so far, and (for every running reply at once) those still open. */
  runTaskLinks(_run: RunRow, _projectId: string): string[] { return []; }
  recordedRunTasks(_run: RunRow, _projectId: string, _provenance?: any): string[] { return []; }
  protected tasksNow(): (run: RunRow, projectId: string, provenance: any) => string[] { return () => []; }
  appendRunTasks(_run: RunRow, _tasks: string[]) {}
  openTaskConversation(_owner: MessageRow, _run: RunRow, _text: string) {}
  ownerTasks(): unknown[] { return []; }
  /** Tasks for the build record (build.ts). */
  buildTasks(_projectId: string): { id: string; status: string; statusNote?: string }[] { return []; }
  /** The model an assignment ran with. */
  modelUsed(_projectId: string, _agent: string, _runId: string, _selection: AssignmentModelSelection, _actual: ModelSettings) {}
  /** A question card Pro posted: who may answer it and what the answer does. */
  protected cardRequest(_provenance: any, _messageId: string): { ownerOnly: string; answer: (body: string) => string } | undefined { return undefined; }
  protected stoppedByOwner(_run: RunRow) {}

  // Work MADS starts by itself.
  unattended(_convId: string): boolean { return false; }
  unattendedState(_convId: string): AwayState { return { on: false, tasks: [], open: [], blocked: [], nudges: 0 }; }
  /** A connector message that also asks for owner-away work: checked first; the returned step starts it after the message. */
  awayRequest(_convId: string, _text: string): () => void { requireFeature(this, 'automation'); return () => {}; }
  drainTurns() {}
  kickDispatch() {}
  agentBusy(convId: string, _projectId: string, agent: AgentId): boolean { return this.sessionBusy(convId, agent); }
  protected poolLimited(_pool: PoolId, _kind: 'quota' | 'rate', _until: number) {}
  protected runningWork(_projectId: string): { agent: string; points: number }[] { return []; }
  protected runningJobs(_projectId: string): unknown[] { return []; }
  protected productionClass(_run: RunRow, _provenance: any): { cls: number; exempt: boolean } | undefined { return undefined; }
  /** Unfinished jobs or production runs: in one project or anywhere. `recovery` also counts jobs a restart interrupted. */
  workUnderway(_projectId?: string, _recovery = false): boolean { return false; }
  /** Conversations with an unfinished production run, and those a schedule opened. */
  unfinishedConversations(): string[] { return []; }
  scheduledConversations(): Set<string> { return new Set(); }
  /** Records that keep a conversation in its project. */
  tiedToProject(_convId: string): boolean { return false; }

  // Approved jobs and evidence.
  toolSetupRequest(_req: PostMessage): boolean { return false; }
  postToolSetup(_convId: string, _projectId: string, _req: PostMessage): { message: MessageRow; runs: string[] } { throw new BadRequest('Approved jobs are not part of this version of MADS.'); }
  /** Folders outside the project that file tools may read. */
  extraReadRoots(_projectId: string): string[] { return []; }
}
