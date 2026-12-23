// Owner model/effort choices for Codex and GPT (Settings defaults, composer chip): what the agent reports, per session.
import { useState } from 'react';
import { post } from './api.ts';
import { codexPickList } from '../../broker/src/modelResolve.ts';

export type PickAgent = 'codex' | 'gpt';
type Pref = { model?: string; effort?: string };

/** Models and efforts the owner can pick for an agent, from what it reports. GPT efforts follow the model it would use. */
export function agentPickList(state: any, agent: PickAgent, model?: string) {
  const configs = (state.capabilities?.[agent]?.modelConfigurations ?? []).map((c: any) => ({ ...c, selectable: true }));
  const base = agent === 'gpt' ? state.gpt?.selectedModel ?? state.gpt?.preferredModel ?? undefined : undefined;
  return codexPickList(configs, model && model !== 'default' ? model : base);
}

/** The agent's session choice, effective values (session over Settings default) and a saver for the composer chip. */
export function useAgentModel(state: any, agent: PickAgent, convId: string, refresh: () => Promise<void>, onError: (m: string) => void) {
  const conversation: Pref = state[`${agent}ConversationModels`]?.[convId] ?? {};
  const effective = { model: 'default', effort: 'default', ...state[`${agent}ModelDefaults`], ...conversation };
  const list = agentPickList(state, agent, effective.model);
  const [saving, setSaving] = useState(false);
  const set = async (field: 'model' | 'effort', value: string) => {
    setSaving(true);
    try { await post(`/api/${agent}/model-preferences`, { conversation: convId, preferences: { [field]: value === 'inherit' ? null : value } }); await refresh(); }
    catch (e: any) { onError(e.message); }
    finally { setSaving(false); }
  };
  return { conversation, effective, list, saving, set };
}
