// ChatGPT Work exchange: the owner-run, folder-based review route. A request package is built once, previewed (kept
// privately and published only by digest), published into the exchange folder, and the owner-launched Work task's
// response is scanned and imported as an attributed message. Moved out of core.ts; the broker owns one instance.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Broker } from './core.ts';
import { newId, nowIso, type MessageRow } from './store.ts';
import { BadRequest, EXCHANGE_ID } from './contracts.ts';
import type { ProjectConfig } from './config.ts';
import { capture } from './proc.ts';
import { originLabel } from './messageOrigin.ts';
import { buildRequest, savePackage, loadPackage, writeRequest, scanResponse, LAUNCH_PROMPT, STAGING_PREFIX, publishedMatches, captureEvidence,
  HandoffError, writeExchangeInstructions, evidenceRefusal, type SourceRevision, type RequestPackage } from './handoff.ts';

const PREVIEW_TTL = 3_600_000;

export class WorkExchange {
  private scans = new Map<string, ReturnType<WorkExchange['scanExchangeOnce']>>();
  private previews = new Map<string, { conversationId: string; exchangeId: string; requestSha: string; dir: string; handoffRoot: string; createdAt: number }>();
  private readonly b: Broker;
  constructor(b: Broker) { this.b = b; }

  /** Startup: previews staged by an earlier process are abandoned (C-057). */
  clearStagedPreviews() { fs.rmSync(this.previewRoot(), { recursive: true, force: true }); }

  handoffRoot(project: ProjectConfig): string { return project.resolvedHandoffRoot ?? this.b.dirs.handoff; }

  nextExchangeId(project: ProjectConfig, area: string): string {
    const a = area.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16) || 'GEN';
    const rows = this.b.store.all<{ id: string }>('SELECT id FROM exchanges WHERE id LIKE ?', `${project.exchangePrefix}-${a}-R%`);
    let n = rows.reduce((m, r) => Math.max(m, Number(r.id.slice(-3))), 0) + 1;
    let id: string;
    do { id = `${project.exchangePrefix}-${a}-R${String(n++).padStart(3, '0')}`; } while (this.exchangeTaken(project, id));
    return id;
  }

  private exchangeTaken(project: ProjectConfig, x: string, exceptPreview?: string): boolean {
    for (const [id, p] of this.previews) if (id !== exceptPreview && p.exchangeId === x && Date.now() - p.createdAt <= PREVIEW_TTL) return true;   // held by a live preview
    return !!this.b.store.get('SELECT id FROM exchanges WHERE id = ?', x) || fs.existsSync(path.join(this.b.dirs.handoff, x)) || fs.existsSync(path.join(this.handoffRoot(project), x)) ||
      (project.existingExchangeDirs ?? []).some(d => fs.existsSync(path.join(project.root, d, x)));   // never reuse a ZIP-flow ID
  }

  /** F04: the revision the evidence comes from. Git only; anything else (ExampleGame uses Perforce) is reported unknown. */
  private async sourceRevision(root: string, rels: string[]): Promise<SourceRevision> {
    const head = await capture(['git', '-C', root, 'rev-parse', 'HEAD'], root);
    if (head.code !== 0) return { vcs: 'unknown', detail: 'no git repository detected (for Perforce, record the changelist in the reading notes)' };
    if (!rels.length) return { vcs: 'git', commit: head.out.trim(), uncommitted: [] };   // never an unrestricted status (C-056)
    const st = await capture(['git', '-C', root, 'status', '--porcelain=v1', '--', ...rels], root);
    if (st.code !== 0) return { vcs: 'git', commit: head.out.trim(), detail: 'could not read uncommitted state; treat the evidence as possibly uncommitted' };
    const uncommitted = st.out.split('\n').map(l => l.slice(3).trim()).filter(Boolean);
    return { vcs: 'git', commit: head.out.trim(), uncommitted };
  }

  private previewRoot() { return path.join(path.dirname(this.b.dirs.imports), 'previews'); }

  /** Build the exact request package once; preview it (stored privately) or publish it. Nothing is read again later. */
  private async buildPackage(conversationId: string, opts: { area: string; title: string; questions: string[]; evidence: string[]; readingNotes?: string }, reservedId?: string) {
    const conv = this.b.conversation(conversationId);
    const project = this.b.project(conv.project_id);
    if (opts.questions.length > 30 || opts.evidence.length > 50) throw new BadRequest('too many questions or evidence files');
    const evidence = [];
    const handoffRoot = this.handoffRoot(project);
    const canonHandoff = fs.existsSync(handoffRoot) ? fs.realpathSync.native(handoffRoot) : handoffRoot;
    for (const rel of opts.evidence) {
      const refusal = evidenceRefusal(rel);
      if (refusal) throw new BadRequest(`evidence ${rel}: ${refusal}`);
      const anchor = this.b.anchors.get(project.id);
      if (!anchor) throw new BadRequest(`evidence ${rel}: the project folder could not be anchored when the Studio started`);
      const inHandoff = (path.join(anchor.real, ...rel.split(/[\\/]+/)) + path.sep).toLowerCase().startsWith((canonHandoff + path.sep).toLowerCase());
      if (inHandoff) throw new BadRequest(`evidence ${rel}: inside the exchange folders`);
      let v: { rel: string; bytes: Buffer };
      try { v = await captureEvidence(anchor, rel); }   // canonical spelling is required, so the checks above saw the real path
      catch (e: any) { throw new BadRequest(`evidence ${rel}: ${e.message}`); }
      const rr = evidenceRefusal(v.rel);
      if (rr) throw new BadRequest(`evidence ${rel}: ${rr}`);
      evidence.push(v);   // the captured bytes: hashed once, published as-is (B)
    }
    const sourceRevision = await this.sourceRevision(project.root, opts.evidence);
    // One eligibility policy (C-056): the transcript Work sees is exactly what a live agent could be given now.
    const msgs = this.b.store.all<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq', conversationId).filter(m => this.b.eligible(m));
    const withheld = this.b.store.get<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?', conversationId)!.n - msgs.length;
    const transcript = `# Conversation: ${conv.title}\nProject: ${project.name}. Frozen ${nowIso()} (UTC). Each message is labeled with its real author. ` +
      `Included: owner messages, completed agent replies (independent rounds only once the whole round ended), and imported ChatGPT reviews the owner confirmed as complete. ` +
      `Withheld: ${withheld} other entries (Studio notices, unfinished, failed or interrupted replies, open rounds, unconfirmed, partial or superseded imports).\n\n` +
      msgs.map(m => {
        const p = JSON.parse(m.provenance || '{}');
      const rn = this.b.roundNote(m);
        const rr = Array.isArray(p.rerouted) ? ` · MODEL REROUTED mid-turn (${p.rerouted.map((r: any) => `${r.from ?? '?'} to ${r.to ?? '?'}`).join(', ')})` : '';
        const meta = m.sender === 'claude' || m.sender === 'codex' || m.sender === 'gpt' ? ` · model ${p.model ?? 'unknown'}${rr}${rn ? ` · ${rn}` : ''}` : '';
        const scripted = m.sender === 'owner' && p.client === 'api' ? ' · posted through the API by a script' : '';
        const rt = m.sender === 'owner' && m.reply_to ? this.b.store.message(m.reply_to) : undefined;
        const replying = rt ? ` · replying to ${this.b.labelOf(rt.sender)} message ${rt.seq}` : '';
        return `## ${this.b.labelOf(m.sender)} · message ${m.seq} · ${m.created_at}${meta}${replying}${scripted}${originLabel(m.sender, m.provenance, id => this.b.store.message(id))}\n\n${m.body}`;
      }).join('\n\n');
    const exchangeId = reservedId ?? this.nextExchangeId(project, opts.area);
    try {
      const pkg = await buildRequest({ exchangeId, handoffRoot, title: opts.title, conversationMarkdown: transcript,
        questions: opts.questions, evidence, projectName: project.name, readingNotes: opts.readingNotes, sourceRevision });
      return { conv, project, handoffRoot, pkg, sourceRevision, transcriptMessages: msgs.length, withheld };
    } catch (e: any) { if (e instanceof HandoffError) throw new BadRequest(e.message); throw e; }
  }

  private expirePreviews() {
    for (const [id, p] of this.previews) if (Date.now() - p.createdAt > PREVIEW_TTL) { this.previews.delete(id); fs.rmSync(p.dir, { recursive: true, force: true }); }
  }

  /** F04: the owner sees exactly what would leave the machine; the bytes are kept privately and published only by digest. */
  async previewHandoff(conversationId: string, opts: { area: string; title: string; questions: string[]; evidence: string[]; readingNotes?: string }) {
    this.expirePreviews();
    const project = this.b.project(this.b.conversation(conversationId).project_id);
    // D: the ID is reserved synchronously, before any await, by a placeholder preview; two previews can't pick the same ID.
    const previewId = newId('preview');
    const dir = path.join(this.previewRoot(), previewId);
    const exchangeId = this.nextExchangeId(project, opts.area);
    this.previews.set(previewId, { conversationId, exchangeId, requestSha: '', dir, handoffRoot: this.handoffRoot(project), createdAt: Date.now() });
    let b: Awaited<ReturnType<WorkExchange['buildPackage']>>;
    try { b = await this.buildPackage(conversationId, opts, exchangeId); await savePackage(dir, b.pkg); }
    catch (e) { this.previews.delete(previewId); fs.rmSync(dir, { recursive: true, force: true }); throw e; }
    this.previews.set(previewId, { conversationId, exchangeId, requestSha: b.pkg.requestSha, dir, handoffRoot: b.handoffRoot, createdAt: Date.now() });
    const text = (p: string) => b.pkg.files.find(f => f.path === p)?.bytes.toString('utf8') ?? '';
    return { previewId, exchangeId: b.pkg.exchangeId, requestSha: b.pkg.requestSha, handoffRoot: b.handoffRoot, sourceRevision: b.sourceRevision,
      transcriptMessages: b.transcriptMessages, withheld: b.withheld,
      files: b.pkg.files.map(f => ({ path: f.path, bytes: f.bytes.length, sha256: createHash('sha256').update(f.bytes).digest('hex') })),
      readFirst: text('READ_FIRST.md'), conversation: text('CONVERSATION.md') };
  }

  /**
   * Publish. With previewId + requestSha: exactly the previewed bytes (re-verified against the digest the owner approved).
   * Without: built once and published at once (scripts); prefer the preview path from the UI.
   */
  async publishHandoff(conversationId: string, opts: { area?: string; title?: string; questions?: string[]; evidence?: string[]; readingNotes?: string;
    dryRun?: boolean; previewId?: string; requestSha?: string }) {
    const base = { area: opts.area ?? 'GEN', title: opts.title ?? 'Independent review', questions: opts.questions ?? [], evidence: opts.evidence ?? [], readingNotes: opts.readingNotes };
    if (opts.dryRun) return { dryRun: true, ...(await this.previewHandoff(conversationId, base)) };
    let pkg: RequestPackage; let handoffRoot: string;
    const project = this.b.project(this.b.conversation(conversationId).project_id);
    if (opts.previewId) {
      this.expirePreviews();   // expiry is enforced on use, not only when another preview is made (C-057)
      const pv = this.previews.get(opts.previewId);
      if (!pv || pv.conversationId !== conversationId) throw new BadRequest('unknown or expired preview; preview again');
      if (!pv.requestSha) throw new BadRequest('this preview is still being built; wait for it');
      if (pv.requestSha !== opts.requestSha) throw new BadRequest('the approved digest does not match this preview');
      try { pkg = await loadPackage(pv.dir, pv.requestSha); } catch (e: any) { throw new BadRequest(e.message); }
      handoffRoot = pv.handoffRoot;
    } else {
      // Direct publish (scripts): the same synchronous reservation, held until the claim below.
      const hold = newId('preview'); const id = this.nextExchangeId(project, base.area);
      this.previews.set(hold, { conversationId, exchangeId: id, requestSha: '', dir: path.join(this.previewRoot(), hold), handoffRoot: this.handoffRoot(project), createdAt: Date.now() });
      try { const b = await this.buildPackage(conversationId, base, id); pkg = b.pkg; handoffRoot = b.handoffRoot; }
      finally { this.previews.delete(hold); }   // released synchronously, right before the synchronous claim
    }
    const exchangeId = pkg.exchangeId;
    // Claim the ID atomically before writing (C-057); a failed write releases it, and the preview stays usable for a retry.
    const claimed = this.b.store.tx(() => {
      if (this.exchangeTaken(project, exchangeId, opts.previewId)) return false;
      const t0 = nowIso();
      this.b.store.run(`INSERT INTO exchanges (id, conversation_id, status, folder, request_sha, created_at, updated_at) VALUES (?, ?, 'publishing', ?, ?, ?, ?)`,
        exchangeId, conversationId, path.join(handoffRoot, exchangeId), pkg.requestSha, t0, t0);
      return true;
    });
    if (!claimed) throw new BadRequest(`${exchangeId} was taken since the preview; preview again`);
    let pub;
    try { pub = await writeRequest(handoffRoot, pkg); }
    catch (e: any) {
      this.b.store.run(`DELETE FROM exchanges WHERE id = ? AND status = 'publishing'`, exchangeId);
      if (e instanceof HandoffError) throw new BadRequest(e.message); throw e;
    }
    if (opts.previewId) { const pv = this.previews.get(opts.previewId); this.previews.delete(opts.previewId); if (pv) fs.rmSync(pv.dir, { recursive: true, force: true }); }
    const prompt = LAUNCH_PROMPT(exchangeId, pub.folder);
    const note = this.b.store.insertMessage({ conversationId, sender: 'system', recipients: ['owner'], status: 'awaiting_handoff',
      body: `**Work handoff ${exchangeId} published: awaiting Work launch.** ChatGPT has not been contacted. In the ChatGPT desktop app, start a Work task in a local project that has the folder below (or a folder containing it) attached, and paste the prompt.\n\nFolder: \`${pub.folder}\``,
      provenance: { kind: 'handoff', exchangeId, folder: pub.folder, requestManifestSha256: pub.requestSha, prompt, files: pub.files.length, fromPreview: !!opts.previewId } });
    const t = nowIso();
    this.b.store.run(`UPDATE exchanges SET status = 'awaiting_work', folder = ?, message_id = ?, updated_at = ? WHERE id = ? AND status = 'publishing'`, pub.folder, note.id, t, exchangeId);
    this.b.emit(conversationId, null, 'handoff.ready', { exchangeId, folder: pub.folder, prompt, requestSha: pub.requestSha, message: note });
    return { exchangeId, folder: pub.folder, prompt, requestSha: pub.requestSha, files: pub.files };
  }

  /** One scan per exchange at a time: the 5 s poller and a manual "Scan now" share the in-flight scan (C-054). */
  scanExchange(exchangeId: string, acceptRevisionSha?: string): Promise<Awaited<ReturnType<typeof scanResponse>>> {
    if (!EXCHANGE_ID.test(exchangeId)) return Promise.reject(new BadRequest('bad exchange id'));
    const inflight = this.scans.get(exchangeId);
    if (inflight && !acceptRevisionSha) return inflight;
    const p = (inflight ? inflight.catch(() => undefined) : Promise.resolve()).then(() => this.scanExchangeOnce(exchangeId, acceptRevisionSha)).finally(() => { if (this.scans.get(exchangeId) === p) this.scans.delete(exchangeId); });
    this.scans.set(exchangeId, p);
    return p;
  }

  private async scanExchangeOnce(exchangeId: string, acceptRevisionSha?: string) {
    type X = { id: string; conversation_id: string; status: string; folder: string; request_sha: string; response_sha: string | null; response_message_id: string | null; candidate_sha: string | null };
    const x = this.b.store.get<X>('SELECT * FROM exchanges WHERE id = ?', exchangeId);
    if (!x) throw new BadRequest('unknown exchange');
    const r = await scanResponse({ exchangeId, responseDir: path.join(x.folder, 'response'), expectedRequestSha: x.request_sha,
      importsRoot: this.b.dirs.imports, previousResponseSha: x.response_sha, requestDir: path.join(x.folder, 'request'), acceptRevisionSha: acceptRevisionSha ?? null });
    if (r.status === 'none' || r.status === 'duplicate') {
      // The folder no longer holds a different candidate: clear a stale one (conditional on nothing having changed meanwhile).
      if (x.candidate_sha) this.b.store.run('UPDATE exchanges SET candidate_sha = NULL WHERE id = ? AND candidate_sha = ? AND response_sha IS ?', exchangeId, x.candidate_sha, x.response_sha);
      return r;
    }
    if (r.status === 'rejected') {
      // An accepted exchange keeps its status and response; a different candidate is only recorded for the owner (C-056).
      // Otherwise auto-polling stops at 'rejected' (conditional: a stale scan never overwrites a newer state).
      if (x.response_sha) this.b.store.run(`UPDATE exchanges SET candidate_sha = ?, updated_at = ? WHERE id = ? AND response_sha = ?`, r.candidateSha ?? null, nowIso(), exchangeId, x.response_sha);
      else this.b.store.run(`UPDATE exchanges SET status = 'rejected', detail = ?, updated_at = ? WHERE id = ? AND status = ? AND response_sha IS NULL`, r.detail, nowIso(), exchangeId, x.status);
      this.b.emit(x.conversation_id, null, 'handoff.rejected', { exchangeId, detail: r.detail, candidateSha: r.candidateSha });
      return r;
    }
    const importedAt = nowIso();
    const body = r.readFirst!;
    const msg = this.b.store.tx(() => {
      // Conditional claim (F02/F09): BEGIN IMMEDIATE holds the write lock, so re-read the exchange; if another scan (or a
      // second broker on this store) already recorded a response, this one does not add a second message.
      const cur = this.b.store.get<X>('SELECT * FROM exchanges WHERE id = ?', exchangeId)!;
      if (cur.response_sha !== x.response_sha) return undefined;
      const m = this.b.store.insertMessage({ conversationId: x.conversation_id, sender: 'chatgpt', recipients: ['owner', 'claude', 'codex', 'gpt'], status: 'imported', body,
        provenance: { source: 'chatgpt-work-folder',
          delivery: r.ready?.delivery === 'owner-saved' ? 'owner-saved from ChatGPT output (Work could not write files); not a live session' : 'file delivery, not a live session', exchangeId, importedAt, responseSha256: r.responseSha,
          requestManifestSha256: x.request_sha, files: r.files!.map(f => ({ path: f.path, sha256: f.sha256, bytes: f.bytes })), limitations: r.ready?.limitations ?? null,
          status: r.ready?.status ?? null, questionIds: r.questionIds ?? null, missingQuestions: r.missingQuestions ?? [], supersedes: x.response_message_id && r.supersedes ? x.response_message_id : null,
          modelSelfReported: typeof r.ready?.model === 'string' ? r.ready.model.slice(0, 80) : null, identity: 'attributed by the owner-run handoff; not cryptographically verified', ownerConfirmed: false } });
      this.b.store.run(`UPDATE exchanges SET status = 'imported', response_sha = ?, response_message_id = ?, detail = ?, candidate_sha = NULL, updated_at = ? WHERE id = ?`, r.responseSha!, m.id, r.detail, importedAt, exchangeId);
      if (x.response_message_id && r.supersedes) {   // the earlier response stays visible but is never forwarded again
        const old = this.b.store.message(x.response_message_id);
        if (old) { const p = JSON.parse(old.provenance); p.supersededBy = m.id; this.b.store.run('UPDATE messages SET provenance = ? WHERE id = ?', JSON.stringify(p), old.id); }
      }
      return m;
    });
    if (!msg) {
      const cur = this.b.store.get<X>('SELECT * FROM exchanges WHERE id = ?', exchangeId)!;
      return cur.response_sha === r.responseSha ? { status: 'duplicate' as const, detail: 'another scan recorded this response first', responseSha: r.responseSha }
        : { status: 'rejected' as const, detail: `another scan recorded a different response first (digest ${String(cur.response_sha).slice(0, 12)}…); scan again`, responseSha: r.responseSha };
    }
    if (x.response_message_id && r.supersedes) this.b.emit(x.conversation_id, null, 'message.updated', { message: this.b.store.message(x.response_message_id) });
    this.b.emit(x.conversation_id, null, 'handoff.imported', { exchangeId, message: msg });
    return r;
  }

  /** F02 / C-056: the owner accepts one specific revised response, by digest; the earlier one is kept and marked superseded. */
  async acceptRevision(exchangeId: string, responseSha: string) {
    if (!EXCHANGE_ID.test(exchangeId)) throw new BadRequest('bad exchange id');
    const x = this.b.store.get<{ status: string; candidate_sha: string | null }>('SELECT status, candidate_sha FROM exchanges WHERE id = ?', exchangeId);
    if (!x) throw new BadRequest('unknown exchange');
    if (x.status !== 'imported') throw new BadRequest(`exchange is ${x.status}; nothing to revise`);
    if (!/^[0-9a-f]{64}$/.test(responseSha) || x.candidate_sha !== responseSha) throw new BadRequest('that is not the revised response found by the last scan; scan again');
    return this.scanExchange(exchangeId, responseSha);
  }

  confirmProvenance(messageId: string) {
    const m = this.b.store.message(messageId);
    if (!m || m.sender !== 'chatgpt') throw new BadRequest('only imported ChatGPT messages carry handoff provenance');
    const p = JSON.parse(m.provenance); p.ownerConfirmed = true; p.ownerConfirmedAt = nowIso();
    this.b.store.run('UPDATE messages SET provenance = ? WHERE id = ?', JSON.stringify(p), messageId);
    this.b.emit(m.conversation_id, null, 'message.updated', { message: this.b.store.message(messageId) });
  }

  /** The current launch prompt for an exchange (the generator may have improved since it was published). */
  launchPrompt(exchangeId: string): { exchangeId: string; folder: string; prompt: string } {
    if (!EXCHANGE_ID.test(exchangeId)) throw new BadRequest('bad exchange id');
    const x = this.b.store.get<{ folder: string }>('SELECT folder FROM exchanges WHERE id = ?', exchangeId);
    if (!x) throw new BadRequest('unknown exchange');
    return { exchangeId, folder: x.folder, prompt: LAUNCH_PROMPT(exchangeId, x.folder) };
  }

  /** Make sure every open exchange carries the scoped reviewer AGENTS.md (request/ and READY.json are never touched). */
  async refreshExchangeInstructions() {
    for (const x of this.b.store.all<{ id: string; folder: string }>(`SELECT id, folder FROM exchanges WHERE status = 'awaiting_work'`)) {
      try { await writeExchangeInstructions(path.dirname(x.folder), x.id); }
      catch (e: any) { this.b.log(`exchange ${x.id}: could not write AGENTS.md: ${e?.message ?? e}`); }
    }
  }

  pendingExchanges() { return this.b.store.all<{ id: string }>(`SELECT id FROM exchanges WHERE status = 'awaiting_work'`).map(r => r.id); }
  /** A publish interrupted by a restart (D). The folder appears only by one rename, so: no folder means nothing was
   *  published and the ID is released; a folder that verifies against the stored digest completes the transition; any
   *  other folder is left untouched (never erased) and the row is marked, so the ID stays taken. */
  recoverPublishing(): Promise<void> {
    const { b } = this;
    return (async () => {
      for (const x of b.store.all<{ id: string; folder: string; request_sha: string }>(`SELECT id, folder, request_sha FROM exchanges WHERE status = 'publishing'`)) {
        if (!fs.existsSync(x.folder)) { b.store.run(`DELETE FROM exchanges WHERE id = ? AND status = 'publishing'`, x.id); continue; }
        const ok = await publishedMatches(x.folder, x.id, x.request_sha);
        b.store.run(`UPDATE exchanges SET status = ?, detail = ?, updated_at = ? WHERE id = ? AND status = 'publishing'`,
          ok ? 'awaiting_work' : 'failed', ok ? 'published; the broker restarted before the chat note was written'
            : 'the folder does not match what was being published; left untouched for the owner to inspect', nowIso(), x.id);
      }
      // Leftover staging folders belong to this broker (their names can never be an exchange): best-effort cleanup.
      for (const p of b.cfg.projects) {
        const root = this.handoffRoot(p);
        for (const d of fs.existsSync(root) ? fs.readdirSync(root) : []) if (d.startsWith(STAGING_PREFIX)) fs.rmSync(path.join(root, d), { recursive: true, force: true });
      }
    })().catch(e => b.log(`publish recovery: ${e?.message ?? e}`));
  }
}
