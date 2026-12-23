import { desktopResources, finishBuildStartup } from './build.ts';
import { privateBuild } from './entitlement.ts';
import { editionFrom } from './features.ts';
// Entry point: `npm start` (broker + built web UI on 127.0.0.1). Prints a one-time launch link.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import { Store } from './store.ts';
import { randomUUID } from 'node:crypto';
import { buildIdentity, latestBackup, ProfileError, protectProfile, recordIdentity, restoreLatest } from './profileRecovery.ts';
import { Broker } from './core.ts';
import { StudioServer } from './server.ts';
import { Connector } from './connector.ts';
import { DEFAULT_POLICY, REPO_ROOT, dataDir, loadConfig, codexPolicyFor } from './config.ts';
import { createAgentRoster, type RosterAdapterFactory } from './agentRoster.ts';
import type { AgentAdapter } from './contracts.ts';

// --host=app: started by the standalone app over an IPC channel. The app sends the launch secret as the first message (never
// on disk, argv or env); the broker answers with its port, writes no broker.json, and exits when the app says so or dies.
const appHost = process.argv.includes('--host=app') && typeof process.send === 'function';
const initSecret: Promise<string | undefined> = appHost
  ? new Promise(res => process.once('message', (m: any) => res(m?.type === 'init' && typeof m.launchSecret === 'string' && m.launchSecret.length >= 32 ? m.launchSecret : undefined)))
  : Promise.resolve(undefined);
const dir = dataDir();
const logFile = path.join(dir, 'broker.log');
const log = (m: string) => { const line = `${new Date().toISOString()} ${m}`; fs.appendFileSync(logFile, line + '\n'); if (process.env.STUDIO_VERBOSE) console.log(line); };
async function openProfile() {
  const recovery = appHost && process.env.STUDIO_RECOVERY_DIR;
  const file = path.join(dir,'studio.db');
  try {
    const build = recovery ? buildIdentity(process.env.STUDIO_WEB_DIST!) : '';
    const restored = recovery && process.env.STUDIO_RESTORE_LATEST === '1' ? await restoreLatest(dir,recovery) : undefined;
    if (restored) log(`restored from ${restored.from}; previous files are in ${restored.aside}`);
    // MADS reads nothing in AppData: earlier data there is moved by scripts/move-to-mads-folder.mjs.
    const first = !fs.existsSync(file);
    if (recovery) await protectProfile(dir,recovery,build);
    const cfg = loadConfig(dir, appHost);
    const store = new Store(file);
    if (recovery && first) await protectProfile(dir,recovery,build);
    if (recovery) {
      if (!store.getSetting('profileUid')) store.setSetting('profileUid',randomUUID());
      recordIdentity(recovery,store.getSetting('profileUid')!);
    }
    return {cfg,store};
  } catch (err) {
    if (recovery) {
      const known = err instanceof ProfileError || (err instanceof Error && !('code' in err) && !(err instanceof SyntaxError));
      const reason = known ? (err as Error).message : 'MADS could not check or back up your data. Nothing was changed.';
      log(`profile check failed: ${(err as Error)?.stack ?? err}`);
      const p = err instanceof ProfileError ? err : undefined;
      const last = p?.canRestore ? latestBackup(recovery) : null;
      const offer = last ? `\n\nLatest backup: ${last.at.toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}, ${last.counts.conversations} conversations, ${last.counts.tasks} tasks.`
        + '\nAfter restoring, automation, file editing, and the connector stay off until you turn them on.' : '';
      process.send!({type:'profile-error', canRestore: !!last,
        message:`${reason}${offer}\n\nData folder: ${dir}\nBackups: ${recovery}`},()=>process.exit(1));
      return await new Promise<never>(()=>{});
    }
    throw err;
  }
}
const setup = { team: process.env.STUDIO_TEAM_SETUP, morning: process.env.STUDIO_MORNING_SETUP, wake: process.env.STUDIO_RESUME_CLAUDE_AT };
for (const name of ['STUDIO_TEAM_SETUP','STUDIO_MORNING_SETUP','STUDIO_RESUME_CLAUDE_AT']) delete process.env[name];
const {cfg,store} = await openProfile();
// MADS-046/047: process evidence for runs MADS could not confirm stopped. Never confirmed by time alone.
const evidence = await import('./priorProcesses.ts');
evidence.recordBroker(store);
(await import('./proc.ts')).spawnHooks.push((runId, pid) => evidence.recordSpawn(store, runId, pid));
const handoff = path.join(dir, 'handoff'); const imports = path.join(dir, 'imports');
fs.mkdirSync(handoff, { recursive: true }); fs.mkdirSync(imports, { recursive: true });

const included = new Set<string>(cfg.distribution?.providers ?? ['claude','codex','gpt','copilot']);
const registrations = cfg.agents ?? [
  {id:'claude',kind:'claude',name:'Claude'},
  {id:'codex',kind:'codex',name:'Codex'},
  {id:'gpt',kind:'gpt',name:'GPT'},
  {id:'copilot',kind:'copilot',name:'Copilot'},
].filter(agent=>included.has(agent.kind));
const canonical = new Set(['claude','codex','gpt','copilot']);
for (const agent of registrations) {
  if (!included.has(agent.kind) || (canonical.has(agent.id) && agent.id!==agent.kind))
    throw new Error(`Unsupported provider registration for ${agent.id}.`);
  // Claude's allowance controls and GPT's sign-in and tool grants still use their canonical identities.
  if (agent.id!==agent.kind && agent.kind!=='codex')
    throw new Error(`The ${agent.kind} adapter requires its existing agent ID.`);
}
const kinds = new Set(registrations.map(agent=>agent.kind));
const codexInstances: import('./adapters/codex.ts').CodexAdapter[] = [];
const factories = new Map<string,RosterAdapterFactory>();
const native = new Map<string,AgentAdapter>();
if (kinds.has('codex')) {
  const {CodexAdapter} = await import('./adapters/codex.ts');
  factories.set('codex', registration=>{
    const adapter = new CodexAdapter(() => cfg.projects.flatMap(p => Object.values(codexPolicyFor(p).purposes).map(x => x.model)),log);
    codexInstances.push(adapter);
    if (registration.id==='codex') {
      native.set(registration.id,adapter);
      return adapter;
    }
    return adapter.projectAgent(registration.id,root=>{
      const project=cfg.projects.find(p=>p.root===root);
      return project ? codexPolicyFor(project) : DEFAULT_POLICY;
    });
  });
}
const claude = kinds.has('claude') ? new (await import('./adapters/claude.ts')).ClaudeAdapter(log) : undefined;
if (claude) { factories.set('claude',()=>claude);native.set('claude',claude); }
const webDist = process.env.STUDIO_WEB_DIST ?? path.join(REPO_ROOT, 'apps', 'web', 'dist');
const server: StudioServer = new StudioServer((): Broker => broker, webDist, log);
const siwc = kinds.has('gpt') ? new (await import('./siwc.ts')).SignInWithChatGPT(path.join(dir, 'siwc'), { log }) : undefined;
const gpt = siwc ? new (await import('./adapters/gpt.ts')).GptAdapter(siwc, log) : undefined;
if (gpt) { factories.set('gpt',()=>gpt);native.set('gpt',gpt); }
// GitHub Copilot: read-only, one ACP session per project; listed with its reason until ready.
const copilot = kinds.has('copilot') ? new (await import('./adapters/copilotAgent.ts')).CopilotAgent(() => cfg.projects.map(p => p.root), { log }) : undefined;
if (copilot) { factories.set('copilot',()=>copilot);native.set('copilot',copilot); }
const roster = createAgentRoster(registrations,factories);
const adapters = Object.fromEntries(roster.entries.map(({id,name,aliases})=>{
  const adapter = native.get(id);
  return [id,adapter ? Object.assign(adapter,{displayName:name,aliases}) : roster.adapter(id)!];
}));
// Pro is a folder a Free app does not have (docs/distribution/FREE_PRO_SPLIT.md). Core code never imports it.
const pro = path.join(import.meta.dirname, 'pro', 'broker.ts');
const hasPro = editionFrom(process.env) === 'pro' && fs.existsSync(pro);
const AppBroker: typeof Broker = hasPro ? (await import(pathToFileURL(pro).href)).ProBroker : Broker;
const broker: Broker = new AppBroker(store, cfg, adapters, { handoff, imports }, server.broadcast, log, privateBuild);
log('edition: ' + (hasPro ? 'Pro' : 'Free'));
broker.gpt = siwc;
broker.appHost = appHost; broker.configDir = dir;
// Dispatcher 2A startup barrier: restored requests are registered first; nothing (owner, connector, timers, hand-offs,
// production) is admitted until the agents are probed and admission opens, so fresh work cannot overtake restored work.
broker.holdAdmission();
broker.resumeSessionWaiters();

if (appHost) { const s = await initSecret; if (!s) { log('app host: no valid init message; exiting'); process.exit(2); } server.launchSecret = s; }
// The app keeps its port between runs (the Sign in with ChatGPT callback port), falling back to any free port.
const wanted = Number(process.env.STUDIO_PORT ?? (appHost ? store.getSetting('appPort') : cfg.port) ?? 0);
const port = await server.listen(wanted).catch(async (e: any) => { if (e?.code !== 'EADDRINUSE' || !wanted) throw e; log(`port ${wanted} busy; using another`); server.server.removeAllListeners('error'); return server.listen(0); });
server.connector = new Connector(store, path.join(dir, 'connector.json')); server.connector.refresh(port);
if (appHost) {
  store.setSetting('appPort', String(port));
  const resources = desktopResources(appHost, process.env.STUDIO_RECOVERY_DIR, REPO_ROOT, webDist);
  broker.installedBuild = await finishBuildStartup(store, resources, () => new Promise<void>((resolve, reject) => {
    process.send!({ type: 'ready', port }, (error: Error | null) => error ? reject(error) : resolve());
  }), cfg.projects, id => {
    try { return broker.buildTasks(id); }
    catch { log('Build task evidence unavailable.'); return []; }
  });
}
// broker.json lets `npm run open` mint a fresh one-time link; it is the local root of trust (user-only file). Dev only.
else fs.writeFileSync(path.join(dir, 'broker.json'), JSON.stringify({ port, pid: process.pid, launchSecret: server.launchSecret }), { mode: 0o600 });
console.log(`Multi-Agent Development Studio broker on http://127.0.0.1:${port}`);
console.log(`Data: ${dir}`);
if (!appHost) console.log(`Open (one-time link, 60 s): http://127.0.0.1:${port}/#t=${server.mintLaunchToken()}`);
console.log('Probing agents...');
const caps = await broker.probeAll(undefined,true);
broker.openAdmission();   // restored requests first, in their original order (MADS-047, dispatcher 2A)
for (const [k, c] of Object.entries(caps) as [string, import('./contracts.ts').Capabilities | undefined][]) console.log(`  ${k}: ${c?.available ? 'available' : 'NOT available'}${c?.account ? ' · ' + c.account : ''}${c?.blocker ? ' · ' + c.blocker : ''}`);
for (const codex of codexInstances) console.log(`  codex lockdown: ${codex.lockdown.verified ? 'verified' : 'NOT verified'} (${codex.lockdown.detail})`);

// Claude plan meters: read at start and every 10 minutes (Claude Code's /usage; no model call).
const usage = () => { if (claude && cfg.projects.some(p=>p.permissions?.claude?.enabled !== false && (!p.privateDefaults || p.permissions?.claude?.share))) void claude.readUsage(); };
usage(); setInterval(usage, 10 * 60_000).unref();

// A development replacement verifies the restored profile before the first queue mutation.
let verifying=appHost ? process.env.STUDIO_PROFILE_CHECK : undefined;
delete process.env.STUDIO_PROFILE_CHECK;
const ready = () => { if (verifying && fs.existsSync(verifying)) verifying = undefined; return !verifying; };
if (!claude || process.env.STUDIO_SKIP_CLAUDE !== '1') setup.wake = undefined;
broker.startWork({ appHost, setup, ready });
setInterval(() => { try { broker.tick(); } catch (e: any) { log(`tick: ${e.message}`); } }, 30_000).unref();
// Recheck runs MADS could not confirm stopped, and keep live runs' process evidence current.
let reconciling = false;
const reconcile = () => { if (reconciling) return; reconciling = true;
  void evidence.reconcileProcesses(store).then(ids => { if (ids.length) broker.processesConfirmed(ids); })
    .catch(e => log('process evidence: ' + e.message)).finally(() => { reconciling = false; }); };
reconcile(); setInterval(reconcile, 30_000).unref();

// Work responses: poll pending exchanges (a filesystem watcher would only be a hint; polling is the reconciliation).
await broker.exchange.refreshExchangeInstructions();
setInterval(async () => {
  for (const id of broker.exchange.pendingExchanges()) {
    try { const r = await broker.exchange.scanExchange(id); if (r.status !== 'none') log(`exchange ${id}: ${r.status} ${r.detail}`); }
    catch (e: any) { log(`scan ${id} failed: ${e.message}`); }
  }
}, 5000).unref();

const shutdown = async () => { console.log('Shutting down...'); await Promise.all(codexInstances.map(adapter=>adapter.shutdown())); store.db.close(); process.exit(0); };
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
if (appHost) { process.on('message', (m: any) => { if (m?.type === 'shutdown') void shutdown(); }); process.on('disconnect', () => void shutdown()); }
