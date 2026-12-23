import { BadRequest, type Capabilities, type ModelSelection, type ModelSettings } from './contracts.ts';
import type { Broker } from './core.ts';
import type { Provider } from './privacy.ts';
import { resolveModelPair, type ModelLayer } from './modelResolve.ts';
import { POOL_OF } from './pools.ts';

// Dispatch resolution. Uses the same resolveModelPair as the owner save path and the Board editor, so a
// saved setting is the setting that runs (MADS-056). Layers: owner override, then recommendations in
// priority order (assignment, task), then the configured default.
export const DEFAULT_FALLBACK = ' Using the configured default.';
export function selectModelSettings(
  capabilities: Capabilities | undefined,
  defaults: ModelSettings,
  recommendations: ModelLayer[],
  override: ModelSettings | undefined,
  messageOverride: ModelSettings | undefined,
): ModelSelection | undefined {
  const set = (s?: ModelSettings) => !!(s?.model || s?.effort);
  const recs = recommendations.filter(l => set(l.settings));
  if (!recs.length && !set(override)) return undefined;
  const clean = (s: ModelSettings): ModelSettings => Object.fromEntries(Object.entries({ model: s.model, effort: s.effort }).filter(([, v]) => v));
  const recommended = recs.length ? clean({ model: recs.find(l => l.settings!.model)?.settings!.model,
    effort: recs.find(l => l.settings!.effort)?.settings!.effort }) : undefined;
  const explicit = set(messageOverride);
  const source = explicit ? 'owner-message' : set(override) ? 'owner-task' : recs[0].source as 'assignment' | 'task';
  const cleanDefaults = { model: defaults.model, effort: defaults.effort };
  if (explicit) return { recommended, source, requested: cleanDefaults };
  const r = resolveModelPair(capabilities?.available ? capabilities.modelConfigurations : undefined, override,
    [...recs, { source: 'default', settings: cleanDefaults }]);
  if (!r.ok) return { recommended, source, requested: cleanDefaults, reason: r.reason + DEFAULT_FALLBACK };
  return { recommended, source, requested: clean({ model: r.model, effort: r.effort }), ...(r.reason ? { reason: r.reason } : {}) };
}

/**
 * The model and effort an assignment runs with: the assignment's and task's recommendations over the configured
 * defaults, the owner's task override first, and Claude's own model/effort choices (message or settings) above all.
 * A review never changes them. `messagePick` says Claude's choice came from the owner's message.
 */
export function assignmentModelSelection(capabilities: Capabilities | undefined, configured: ModelSettings,
  assignment: ModelSettings | undefined, task: ModelSettings | undefined, taskOverride: ModelSettings | undefined,
  claudePreferences: ModelSettings | undefined, messagePick: boolean): ModelSelection | undefined {
  const recommendations = [{ source: 'assignment', settings: assignment }, { source: 'task', settings: task }];
  let selection = selectModelSettings(capabilities, configured, recommendations, taskOverride, undefined);
  if (selection && claudePreferences && (claudePreferences.model || claudePreferences.effort)) {
    const inherited = recommendations.map(({source,settings}) => ({source,settings:{
      model: claudePreferences.model ? undefined : settings?.model,
      effort: claudePreferences.effort ? undefined : settings?.effort,
    }}));
    const resolved = resolveModelPair(capabilities?.modelConfigurations, {
      model: claudePreferences.model === 'default' ? undefined : claudePreferences.model,
      effort: claudePreferences.effort === 'default' ? undefined : claudePreferences.effort,
    }, inherited);
    selection = { ...selection, source: messagePick ? 'owner-message' : taskOverride ? 'owner-task' : 'owner-settings',
      requested: {
        model: claudePreferences.model ?? (resolved.ok ? resolved.model : undefined),
        effort: claudePreferences.effort ?? (resolved.ok ? resolved.effort : undefined),
      }, reason: inherited.some(layer=>layer.settings.model || layer.settings.effort) ? resolved.reason : undefined };
  }
  return selection;
}

export type Distribution = {
  providers?: Array<Provider | 'copilot'>;
  reportUrl?: string;
  privacyUrl?: string;
  termsUrl?: string;
  supportUrl?: string;
  licensesUrl?: string;
  updateUrl?: string;
};
export type ConnectionState = 'Not connected'|'Connecting'|'Connected'|'Ready'|'Missing software'|'Authentication expired'|'Usage limit reached'|'Temporarily unavailable'|'Incompatible version'|'Connection error';
export function connection(b:Broker,id:Provider,gpt?:{signedIn?:boolean;signInPending?:boolean;selectedModel?:string|null}) {
  const c=b.capabilities[id];
  const problem=c?.blocker ?? '';
  let state:ConnectionState='Not connected';
  if(!b.adapters[id])state='Not connected';
  else if(id==='gpt' && gpt?.signInPending) state='Connecting';
  else if(id==='gpt' && !gpt?.signedIn) state='Not connected';
  else if(b.poolBlock(id)) state=b.poolState(POOL_OF[id]).status==='unreachable'?'Temporarily unavailable':'Usage limit reached';
  else if(/quota|usage limit|rate limit/i.test(problem)) state='Usage limit reached';
  else if(c?.available) state='Ready';
  else if(/paused for this launch/i.test(problem))state='Temporarily unavailable';
  else if(/auth method|plan usage was not granted/i.test(problem))state='Connected';
  else if(/not found|not installed|ENOENT|missing executable/i.test(problem)) state='Missing software';
  else if(/expired|log in again|reauth/i.test(problem)) state='Authentication expired';
  else if(/unsupported|incompatible|version/i.test(problem)) state='Incompatible version';
  else if(/timeout|offline|network|temporar/i.test(problem)) state='Temporarily unavailable';
  else if(/not signed|not logged|sign in/i.test(problem)) state='Not connected';
  else if(id==='gpt' && gpt?.signedIn) state='Connected';
  else if(problem) state='Connection error';
  const ready=state==='Ready';
  return {id,state,ready,lastSuccess:b.store.getSetting('providerSuccess:'+id) ?? null,
    version:c?.version, model:id==='gpt'?gpt?.selectedModel:undefined,
    billing:ready ? (c?.separateBilling?'Claude Code sign-in · usage may be billed separately':id==='claude'?'Claude account · check your plan and extra usage':'ChatGPT plan · usage limits apply'):'Billing unverified',
    signIn:id==='gpt'?'browser':'external',web:id==='gpt'};
}
