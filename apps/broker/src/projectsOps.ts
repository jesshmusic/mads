// Projects, access grants, connector mode, owner profile, model preferences and routing options (moved out of core.ts unchanged).
import type { Broker } from './core.ts';
import { BadRequest, parseClaudeModelPreferences, parseAgentModelPreferences, type AgentModelPreferences, type ModelSettings, type AgentId, type ClaudeModelPreferences } from './contracts.ts';
import type { ConnectorMode } from './connector.ts';
import fs from 'node:fs';
import path from 'node:path';
import { newId } from './store.ts';
import { access, forgetChat } from './privacy.ts';
import { codexPolicyFor, handoffRootFor, saveConfig, type ProjectConfig } from './config.ts';
import { resolveCodexChoice } from './modelResolve.ts';
import { validOptions, live as teamAgents, type Options } from './routing.ts';
import { anchorRoot } from './handoff.ts';
import { initializeGuidance, type InitialGuidance } from './guidanceInit.ts';

export function setGptModel(b: Broker, value?: string) {
  if (!b.gpt) throw new BadRequest('Sign in with ChatGPT is not available.');
  b.gpt.setModel(value);
  delete b.capabilities.gpt;
  return { ok: true };
}

export function setConnectorMode(b: Broker, mode: ConnectorMode) {
  if (!b.connector) throw new BadRequest('Connector unavailable.');
  try { b.connector.setMode(mode); }
  catch { throw new BadRequest('Could not set connector mode. Check its current setting before retrying.'); }
  return { mode: b.connector.mode() };
}

/** GPT asks; a system card with Allow / Deny appears; the reply waits (up to 15 minutes, or until cancelled). */
export function askAccess(b: Broker, conversationId: string, runId: string, rawPath: string, reason: string, signal: AbortSignal): Promise<boolean> {
  if(signal.aborted)return Promise.resolve(false);
  const run=b.store.run_(runId),origin=run && b.originOwner(run);
  let real: string;
  try { real = fs.realpathSync.native(path.resolve(rawPath)); } catch { return Promise.resolve(false); }
  if (b.accessGrants(conversationId).some(g => real.toLowerCase() === g.toLowerCase() || real.toLowerCase().startsWith((g.endsWith(path.sep) ? g : g + path.sep).toLowerCase()))) return Promise.resolve(true);
  const id = newId('acc');
  const m = b.store.insertMessage({ conversationId, sender: 'system', recipients: ['owner'], status: 'completed',
    body: `GPT asks to read **${real}**: ${reason.replace(/\s+/g, ' ').slice(0, 300)}`,
    provenance: { accessRequest: { id, runId, requestedBy:'gpt',ownerId:origin?.id,operation:'read',path: real, reason: reason.slice(0, 300), status: 'pending' } } });
  b.emit(conversationId, null, 'message.committed', { message: m });
  return new Promise<boolean>(resolve => {
    const done = (ok: boolean, status: string) => {
      if (!b.accessWaits.has(id)) return; b.accessWaits.delete(id); clearTimeout(timer);
      const cur = b.store.message(m.id)!; const p = JSON.parse(cur.provenance || '{}'); p.accessRequest.status = status;
      b.store.run('UPDATE messages SET provenance = ? WHERE id = ?', JSON.stringify(p), m.id);
      b.emit(conversationId, null, 'message.updated', { message: b.store.message(m.id) });
      resolve(ok);
    };
    const timer = setTimeout(() => done(false, 'expired'), 15 * 60_000);
    signal.addEventListener('abort', () => done(false, 'cancelled'), { once: true });
    b.accessWaits.set(id, ok => {
      if(ok && run && (b.store.run_(runId)?.status!=='running'||!access(b.project(b.conversation(conversationId).project_id),'gpt').files))
        return done(false,'cancelled');
      if (ok) b.store.setSetting(`gptAccess:${conversationId}`, JSON.stringify([...new Set([...b.accessGrants(conversationId), real])]));
      done(ok, ok ? 'allowed' : 'denied');
    });
  });
}

/** The owner answers an access request (only while its reply is still waiting). */
export function answerAccess(b: Broker, requestId: string, allow: boolean): { ok: boolean } {
  const w = b.accessWaits.get(requestId); if (!w) throw new BadRequest('this request is no longer waiting');
  w(allow); return { ok: true };
}

/** What the chat calls the owner: their own choice in Settings, else the first name from the ChatGPT sign-in. */
export function ownerName(b: Broker): { name: string | null; source: 'settings' | 'chatgpt' | null } {
  const own = b.store.getSetting('ownerName'); if (own) return { name: own, source: 'settings' };
  const n = b.gpt?.firstName() ?? null; return { name: n, source: n ? 'chatgpt' : null };
}

export function setOwnerTheme(b: Broker, x: any) {
  const t: Record<string, string> = {};
  for (const k of ['name', 'icon', 'tint']) { const v = String(x?.[k] ?? '').trim(); if (v && !/^#[0-9a-f]{6}$/i.test(v)) throw new BadRequest(`${k} must be a color like #3a7bd5`); t[k] = v.toLowerCase(); }
  b.store.setSetting('ownerTheme', JSON.stringify(t)); return b.ownerTheme();
}

export function setOwnerIcon(b: Broker, x: any) {
  if (x === null || x === undefined || x === '') { b.store.run('DELETE FROM settings WHERE key = ?', 'ownerIcon'); return; }
  const name = String(x?.name ?? ''), w = Number(x?.w), h = Number(x?.h), d = String(x?.d ?? '');
  if (!/^[a-z0-9-]{1,60}$/.test(name) || !(w > 0 && w <= 2048) || !(h > 0 && h <= 2048) || !d || d.length > 20_000 || !/^[0-9A-Za-z .,\-]+$/.test(d)) throw new BadRequest('not an icon');
  b.store.setSetting('ownerIcon', JSON.stringify({ name, w, h, d }));
}

// The configured model default for an agent outside any specific launch purpose.
export function modelDefaults(b: Broker, projectId: string, agent: string): ModelSettings {
  if (agent !== 'codex') return {};
  const policy = codexPolicyFor(b.project(projectId));
  return policy.purposes[policy.defaultPurpose] ?? {};
}

// Every default the agent may launch with (the general one first): each Codex purpose can pick its own model.
export function modelLaunchDefaults(b: Broker, projectId: string, agent: string): ModelSettings[] {
  if (agent !== 'codex') return [{}];
  const policy = codexPolicyFor(b.project(projectId));
  // The owner's Settings default (not a per-chat pick) sits over the project's policy, as at launch, so "Inherit" shows what will run.
  const policyDefault = modelDefaults(b, projectId, agent);
  const owner = agentModelPreferences(b, 'codex') ?? {};
  const r = resolveCodexChoice(b.capabilities.codex?.available ? b.capabilities.codex.modelConfigurations : undefined, owner, policyDefault);
  const general = r.ok && (owner.model || owner.effort) ? { model: r.model, effort: r.effort } : policyDefault;
  const all = [general, ...Object.values(policy.purposes)];
  return all.filter((d, i) => all.findIndex(x => x.model === d.model && x.effort === d.effort) === i);
}

export function refreshAccess(b: Broker) {
  const access=b.appAccess;
  // Recorded so that Pro work waits for the owner's Resume after access returns. An owner's own Pause ('on') is kept.
  if (b.features.automation === 'view' && b.store.getSetting('automationHold') !== 'on') b.store.setSetting('automationHold','access');
  return access;
}

export function claudeModelPreferences(b: Broker, conversation?: string): ClaudeModelPreferences | null {
  const key = conversation ? 'claudeModelDefaults:' + conversation : 'claudeModelDefaults';
  return JSON.parse(b.store.getSetting(key) ?? 'null');
}

export function claudeModelChoices(b: Broker, conversation: string, message?: ModelSettings, task?: ModelSettings): ModelSettings {
  return {...claudeModelPreferences(b), ...claudeModelPreferences(b, conversation),
    ...(task?.model ? {model:task.model} : {}), ...(task?.effort ? {effort:task.effort} : {}),
    ...(message?.model ? {model:message.model} : {}), ...(message?.effort ? {effort:message.effort} : {})};
}

export function sameClaudeModel(b: Broker, conversation: string, active: ModelSettings, message?: ModelSettings): boolean {
  const requested = claudeModelChoices(b, conversation,message);
  return (requested.model ?? 'default') === (active.model ?? 'default') &&
    (requested.effort ?? 'default') === (active.effort ?? 'default');
}

export function setClaudeModelPreferences(b: Broker, input: {conversation?: string; preferences?: unknown; migrate?: boolean}) {
  if (input.conversation !== undefined) b.conversation(input.conversation);
  const key = input.conversation ? 'claudeModelDefaults:' + input.conversation : 'claudeModelDefaults';
  const preferences = input.preferences;
  const reset = input.conversation && preferences && typeof preferences === 'object' && !Array.isArray(preferences)
    ? Object.entries(preferences).filter(([key, value]) => (key === 'model' || key === 'effort') && value === null).map(([key])=>key as keyof ClaudeModelPreferences)
    : [];
  const patch = parseClaudeModelPreferences(reset.length ? Object.fromEntries(Object.entries(preferences as object).filter(([key]) => !reset.includes(key as keyof ClaudeModelPreferences))) : preferences);
  const current = claudeModelPreferences(b, input.conversation);
  if (input.migrate === true && current) return current;
  const next = {...current, ...patch};
  for (const field of reset) delete next[field];
  b.store.setSetting(key, JSON.stringify(next));
  return next;
}

// Codex and GPT defaults mirror Claude's: one global default and an optional per-session choice, keyed by agent.
// 'default' (or nothing) keeps the agent's own setting; the owner's model/effort replace it when the agent offers them.
type PickAgent = 'codex' | 'gpt';
const prefKey = (agent: PickAgent, conversation?: string) => `${agent}ModelDefaults` + (conversation ? ':' + conversation : '');
export function agentModelPreferences(b: Broker, agent: PickAgent, conversation?: string): AgentModelPreferences | null {
  return JSON.parse(b.store.getSetting(prefKey(agent, conversation)) ?? 'null');
}

/** The owner's effective choice for a session ('default' entries dropped). */
export function agentModelChoices(b: Broker, agent: PickAgent, conversation: string): ModelSettings {
  const merged = { ...agentModelPreferences(b, agent), ...agentModelPreferences(b, agent, conversation) };
  return Object.fromEntries(Object.entries(merged).filter(([, v]) => v && v !== 'default'));
}

export function setAgentModelPreferences(b: Broker, agent: PickAgent, input: {conversation?: string; preferences?: unknown}) {
  if (input.conversation !== undefined) b.conversation(input.conversation);
  const prefs = input.preferences;
  const isObj = !!prefs && typeof prefs === 'object' && !Array.isArray(prefs);
  const reset = input.conversation && isObj
    ? Object.entries(prefs as object).filter(([k, v]) => (k === 'model' || k === 'effort') && v === null).map(([k]) => k as keyof AgentModelPreferences) : [];
  const patch = parseAgentModelPreferences(reset.length ? Object.fromEntries(Object.entries(prefs as object).filter(([k]) => !reset.includes(k as keyof AgentModelPreferences))) : prefs, agent === 'gpt' ? 'GPT' : 'Codex');
  const next = { ...agentModelPreferences(b, agent, input.conversation), ...patch };
  for (const field of reset) delete next[field];
  b.store.setSetting(prefKey(agent, input.conversation), JSON.stringify(next));
  return next;
}
export const codexModelPreferences = (b: Broker, conversation?: string) => agentModelPreferences(b, 'codex', conversation);
export const codexModelChoices = (b: Broker, conversation: string) => agentModelChoices(b, 'codex', conversation);
export const setCodexModelPreferences = (b: Broker, input: {conversation?: string; preferences?: unknown}) => setAgentModelPreferences(b, 'codex', input);
export const gptModelPreferences = (b: Broker, conversation?: string) => agentModelPreferences(b, 'gpt', conversation);
export const gptModelChoices = (b: Broker, conversation: string) => agentModelChoices(b, 'gpt', conversation);
export const setGptModelPreferences = (b: Broker, input: {conversation?: string; preferences?: unknown}) => setAgentModelPreferences(b, 'gpt', input);

/** Add a project from the UI (folder chosen with a picker). The ID and exchange prefix are derived from the name. */
export function addProject(b: Broker, name: string, root: string, folderless = false, guidance?: InitialGuidance): { id: string } {
  name = name.trim();
  if (name.length < 1 || name.length > 60) throw new BadRequest('Give the project a name (up to 60 characters).');
  if (!folderless && !root.trim()) throw new BadRequest('Choose a folder or start without one.');
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'project';
  let id = /^[a-z0-9]/.test(slug) && slug.length >= 2 ? slug : `p-${slug}`;
  const base = path.join(b.configDir ?? path.dirname(b.dirs.handoff),'chat-workspaces');
  for (let n = 2; b.cfg.projects.some(p => p.id === id) || folderless && fs.existsSync(path.join(base,id)); n++) id = `${slug}-${n}`;
  if (folderless) {
    root = path.join(base,id);
    fs.mkdirSync(root,{recursive:true});
  }
  let real: string;
  try { real = fs.realpathSync.native(root); if (!fs.statSync(real).isDirectory()) throw new Error('not a folder'); }
  catch { throw new BadRequest('That folder could not be opened. Choose an existing folder.'); }
  if (b.cfg.projects.some(p => p.root.toLowerCase() === real.toLowerCase())) throw new BadRequest('That folder is already a project.');
  const letters = (name.match(/[A-Za-z]+/g) ?? ['PRJ']).map(w => w[0]).join('').toUpperCase();
  let prefix = (letters.length >= 2 ? letters : (name.replace(/[^A-Za-z]/g, '') + 'XX')).slice(0, 4).toUpperCase();
  for (let n = 0; b.cfg.projects.some(p => p.exchangePrefix === prefix); n++) prefix = (prefix.slice(0, 3) + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[n % 26]).toUpperCase();
  const p: ProjectConfig = { id, name, root: real, exchangePrefix: prefix, folderless, privateDefaults:true, gptFiles:false, gptWeb:false };
  p.resolvedHandoffRoot = handoffRootFor(p, path.dirname(b.dirs.handoff));
  b.cfg.projects.push(p);
  b.store.ensureProject(p.id, p.name);
  try { b.anchors.set(p.id, anchorRoot(p.root)); } catch (e: any) { b.log(`project ${p.id}: root not anchored (${e.message})`); }
  if (b.configDir) saveConfig(b.configDir, b.cfg);
  // Folderless projects start with the standard guidance unless declined; a folder gets a MADS.md only when asked for.
  if ((guidance ?? (folderless ? 'standard' : 'none')) === 'standard') initializeGuidance(b, id);
  return { id };
}

export function updateProject(b: Broker, id:string, name:string, folder?:string) {
  const p=b.project(id);
  if (!name.trim() || name.length>60) throw new BadRequest('Enter a project name of up to 60 characters.');
  const updated={...p,name:name.trim()};
  if (folder) {
    if (b.store.get("SELECT id FROM runs WHERE status IN ('queued','running')") || b.workUnderway(id) ||
        b.ownerQueue().some(q=>b.conversation(q.conv).project_id===id))
      throw new BadRequest('Finish current work and queued messages before changing folders.');
    const root=fs.realpathSync.native(folder);
    if(!fs.statSync(root).isDirectory()||b.cfg.projects.some(x=>x!==p && x.root.toLowerCase()===root.toLowerCase())) throw new BadRequest('Choose a different folder.');
    Object.assign(updated,{root,missing:false,folderless:false,privateDefaults:true,permissions:{},gptFiles:false,gptWeb:false});
    updated.resolvedHandoffRoot=handoffRootFor(updated,b.configDir ?? path.dirname(b.dirs.handoff));
    const anchor=anchorRoot(root);
    b.store.run('DELETE FROM agent_sessions WHERE conversation_id IN (SELECT id FROM conversations WHERE project_id=?)',id);
    for(const key of ['boardFile','jobs']) b.store.run('DELETE FROM settings WHERE key=?',key+':'+id);   // bound to the old folder
    delete updated.claudeCommands;
    for(const key of ['boardMorning']) b.store.setSetting(key+':'+id,'off');
    for(const c of b.store.all<{id:string}>('SELECT id FROM conversations WHERE project_id=?',id)) {
      forgetChat(b, c.id);
      b.store.run('DELETE FROM settings WHERE key=?','gptAccess:'+c.id);
    }
    b.anchors.set(id,anchor);
  }
  if(b.configDir)saveConfig(b.configDir,{...b.cfg,projects:b.cfg.projects.map(x=>x===p?updated:x)});
  Object.assign(p,updated);
  b.store.run('UPDATE projects SET name=? WHERE id=?',updated.name,id);
  return {id};
}

export function setRoutingOptions(b: Broker, patch:Partial<Options>,pid?:string,reset=false,expected?:Partial<Options>) {
  if(pid)b.project(pid);
  if(expected!==undefined){
    const fields=Object.keys(patch??{}) as (keyof Options)[];
    if(reset || !expected || typeof expected!=='object' || Array.isArray(expected) ||
        Object.keys(expected).length!==fields.length || fields.some(field=>!Object.hasOwn(expected,field)))
      throw new BadRequest('Settings save must include the saved value for each changed field.');
    const current=b.routingOptions(pid);
    if(fields.some(field=>JSON.stringify(current[field])!==JSON.stringify(expected[field])))
      throw new BadRequest('A setting changed since this edit began. Review the current value before saving.');
  }
  const edits=reset?{}:{...b.teamPatch(pid),...patch};
  const options=reset?b.routingOptions():{...b.routingOptions(),...edits};
  if(!validOptions(options,b.agentIds().length===teamAgents.length?teamAgents:b.agentIds()))throw new BadRequest('Check registered agents, roles, reserves, skills and budgets.');
  b.store.setSetting(pid?'teamPolicy:'+pid:'teamDefaults',JSON.stringify(pid?edits:options));
  return options;
}
