import type { ModelConfiguration, ModelSettings } from './contracts.ts';

// One model+effort resolution used by the Board editor, the owner save path and dispatch (MADS-056), so a
// setting that saves is the setting that runs. Pure and type-only imports, so the web app can use it too.
//
// Rules: owner-set fields are fixed. Inherited fields (assignment recommendation, task recommendation,
// configured default, in that order) adapt: the first inherited model that is offered and can run the
// owner's effort, then the first inherited effort the resolved model supports. Skipped inherited values are
// recorded as notes, never applied silently. Only owner-set fields can make the pair invalid.

export type ModelField = 'model' | 'effort';
export interface ModelLayer { source: string; settings?: ModelSettings }
export interface ModelResolution {
  model?: string;
  effort?: string;
  modelSource: string;   // 'owner-task', a layer source, or 'provider' when the provider decides
  effortSource: string;
  ok: boolean;
  reason?: string;       // why the owner's pair can't run (ok=false), or what inherited value was skipped
}

const label = (source: string) => source === 'assignment' ? 'Assignment' : source === 'task' ? 'Recommended'
  : source === 'default' ? 'Configured default' : source;

export function offeredConfigs(configs: ModelConfiguration[] | undefined) {
  return (configs ?? []).filter(c => c.selectable);
}

// Efforts runnable with a model; with no model the provider picks one, so only efforts shared by every model.
export function effortsFor(configs: ModelConfiguration[] | undefined, model: string | undefined): string[] {
  const offered = offeredConfigs(configs);
  if (model) return offered.find(c => c.model === model)?.efforts ?? [];
  if (!offered.length) return [];
  return offered[0].efforts.filter(e => offered.every(c => c.efforts.includes(e)));
}

export function resolveModelPair(configs: ModelConfiguration[] | undefined, owner: ModelSettings | undefined,
  inherited: ModelLayer[]): ModelResolution {
  const offered = offeredConfigs(configs);
  const any = owner?.model || owner?.effort || inherited.some(l => l.settings?.model || l.settings?.effort);
  if (!offered.length) return { modelSource: 'provider', effortSource: 'provider', ok: !any,
    reason: any ? 'Assignment model settings are unavailable for this agent.' : undefined };
  const runs = (model: string | undefined, effort: string) => effortsFor(configs, model).includes(effort);
  const unreadable = (model: string | undefined) => (model ? offered.filter(c => c.model === model) : offered).every(c => !c.efforts.length);
  const pair = (m?: string, e?: string) => [m, e].filter(Boolean).join(' / ');
  const notes: string[] = [];

  let model = owner?.model, modelSource = model ? 'owner-task' : 'provider';
  if (model && !offered.some(c => c.model === model))
    return { modelSource, effortSource: 'owner-task', ok: false, reason: `Unsupported model or reasoning effort (${pair(model, owner?.effort)}).` };
  if (!model) for (const layer of inherited) {
    const m = layer.settings?.model; if (!m) continue;
    if (!offered.some(c => c.model === m)) { notes.push(`${label(layer.source)} model ${m} isn't offered by this agent.`); continue; }
    if (owner?.effort && !runs(m, owner.effort)) { notes.push(`${label(layer.source)} model ${m} can't run your reasoning effort ${owner.effort}.`); continue; }
    model = m; modelSource = layer.source; break;
  }

  let effort = owner?.effort, effortSource = effort ? 'owner-task' : 'provider';
  if (effort && !runs(model, effort))
    return { model, effort, modelSource, effortSource, ok: false, reason: unreadable(model) ? 'Could not read this agent\'s supported reasoning levels.'
      : `Unsupported model or reasoning effort (${pair(model, effort)}).` };
  if (!effort) for (const layer of inherited) {
    const e = layer.settings?.effort; if (!e) continue;
    if (!runs(model, e)) {
      notes.push(unreadable(model) ? 'Could not read this agent\'s supported reasoning levels.'
        : `${label(layer.source)} reasoning effort ${e} isn't supported by ${model ?? 'every model'}.`);
      continue;
    }
    effort = e; effortSource = layer.source; break;
  }
  return { model, effort, modelSource, effortSource, ok: true,
    reason: notes.length ? [...new Set(notes)].join(' ') + ' Using the next supported setting.' : undefined };
}

// Per-field owner edits with the value the owner saw. Applied over the live overrides, so a concurrent
// change to any other field is kept and a same-field change is reported, never overwritten (MADS-056).
export interface ModelEdit { cap: string; agent: string; field: ModelField; value: string | null; expected: string | null }
export type OverrideMap = Record<string, Record<string, ModelSettings>>;

export function applyModelEdits(current: OverrideMap | undefined, edits: ModelEdit[], checkExpected = true):
  { merged: OverrideMap; conflicts: (ModelEdit & { current: string | null })[] } {
  const merged: OverrideMap = JSON.parse(JSON.stringify(current ?? {}));
  const conflicts: (ModelEdit & { current: string | null })[] = [];
  for (const edit of edits) {
    const now = merged[edit.cap]?.[edit.agent]?.[edit.field] ?? null;
    if (checkExpected && now !== edit.expected && now !== edit.value) { conflicts.push({ ...edit, current: now }); continue; }
    const cell: ModelSettings = { ...(merged[edit.cap]?.[edit.agent] ?? {}) };
    if (edit.value) cell[edit.field] = edit.value; else delete cell[edit.field];
    merged[edit.cap] ??= {};
    if (cell.model || cell.effort) merged[edit.cap][edit.agent] = cell; else delete merged[edit.cap][edit.agent];
    if (!Object.keys(merged[edit.cap]).length) delete merged[edit.cap];
  }
  return { merged, conflicts };
}

const sameCell = (a: { cap: string; agent: string; field: string }, b: { cap: string; agent: string; field: string }) =>
  a.cap === b.cap && a.agent === b.agent && a.field === b.field;

// Queue an owner edit in the editor. While the same field is being saved, compare against the value in flight,
// so changing it back during a save is kept and sent once that save returns.
export function queueModelEdit(edits: ModelEdit[], inflight: ModelEdit[], overrides: OverrideMap,
  cell: { cap: string; agent: string; field: ModelField }, value: string | null): ModelEdit[] {
  const sending = inflight.find(e => sameCell(e, cell));
  const prior = edits.find(e => sameCell(e, cell) && e !== sending);
  const expected = sending ? sending.value : prior ? prior.expected : overrides[cell.cap]?.[cell.agent]?.[cell.field] ?? null;
  const rest = edits.filter(e => !sameCell(e, cell) || e === sending);
  return value === expected ? rest : [...rest, { ...cell, value, expected }];
}

// After a save returns: drop what was sent, rebase newer edits on the saved values, and fold a newer edit
// for a conflicting field into that conflict so the owner resolves it with their latest choice.
export function settleModelEdits(edits: ModelEdit[], sent: ModelEdit[], conflicts: (ModelEdit & { current: string | null })[]) {
  const pending = edits.filter(e => !sent.includes(e));
  // A newer edit (including a reset to Inherit, value null) replaces the conflicting one; drop it if it now matches.
  const folded = conflicts.map(c => { const newer = pending.find(e => sameCell(e, c)); return newer ? { ...c, value: newer.value } : c; })
    .filter(c => c.value !== c.current);
  const next = pending.filter(e => !conflicts.some(c => sameCell(c, e))).map(e => {
    const s = sent.find(x => sameCell(x, e));
    return s ? { ...e, expected: s.value } : e;
  }).filter(e => e.value !== e.expected);
  return { edits: next, conflicts: folded };
}

// Keep mine: resend the owner's choice against the value now saved.
export const keepMineModelEdit = (edits: ModelEdit[], c: ModelEdit & { current: string | null }): ModelEdit[] =>
  [...edits.filter(e => !sameCell(e, c)), { cap: c.cap, agent: c.agent, field: c.field, value: c.value, expected: c.current }];

// After a failed save nothing changed on the server: keep one edit per field, with the owner's latest value and the
// value they originally started from, ready for Retry.
export function recoverFailedModelSave(edits: ModelEdit[]): ModelEdit[] {
  const out: ModelEdit[] = [];
  for (const e of edits) {
    const i = out.findIndex(x => sameCell(x, e));
    if (i < 0) out.push({ ...e }); else out[i] = { ...out[i], value: e.value };
  }
  return out;
}

// An owner cell must run under every launch default the agent may use (e.g. each Codex purpose), not just
// the general one, so an effort-only setting can't save and then be dropped at launch.
export function resolveForLaunches(configs: ModelConfiguration[] | undefined, owner: ModelSettings | undefined,
  recommended: ModelSettings | undefined, launchDefaults: ModelSettings[]): ModelResolution {
  const all = launchDefaults.length ? launchDefaults : [{}];
  let first: ModelResolution | undefined;
  for (const d of all) {
    const r = resolveModelPair(configs, owner, [{ source: 'task', settings: recommended }, { source: 'default', settings: d }]);
    if (!r.ok) return d === all[0] ? r : { ...r, reason: `${r.reason} This agent also launches with ${[d.model, d.effort].filter(Boolean).join(' / ')}, which can't use it. Choose a model as well.` };
    first ??= r;
  }
  return first!;
}

/**
 * The model and effort a Codex turn runs with: the owner's Settings/composer choice over the project's Codex
 * policy. Unchosen fields keep the policy value. When discovery lists models, the owner's pair must be one Codex
 * offers (an unsupported combination is reported, never silently changed); with no discovery the choice is passed
 * through and the adapter verifies the model on the live app-server.
 */
export function resolveCodexChoice(configs: ModelConfiguration[] | undefined, owner: ModelSettings | undefined,
  policy: ModelSettings | undefined): { model?: string; effort?: string; ok: boolean; reason?: string } {
  const pick = { model: owner?.model && owner.model !== 'default' ? owner.model : undefined,
    effort: owner?.effort && owner.effort !== 'default' ? owner.effort : undefined };
  if (!pick.model && !pick.effort) return { model: policy?.model, effort: policy?.effort, ok: true };
  if (!offeredConfigs(configs).length) return { model: pick.model ?? policy?.model, effort: pick.effort ?? policy?.effort, ok: true };
  const r = resolveModelPair(configs, pick, [{ source: 'default', settings: { model: policy?.model, effort: policy?.effort } }]);
  if (!r.ok) return { ok: false, reason: (r.reason ?? 'Unsupported model or reasoning effort.') + ' Pick another Codex model or effort in Settings or the composer.' };
  if (!r.model && policy?.model) return { ok: false, reason: (r.reason ?? 'The project\'s Codex model can\'t run this choice.') + ' Pick a Codex model too.' };
  // A picked model that can't run the policy's effort gets the first effort it supports.
  return { model: r.model, effort: r.effort ?? effortsFor(configs, r.model)[0] ?? policy?.effort, ok: true };
}

/** What the owner can pick for Codex: offered models and the efforts the chosen model (or every model) runs. 'default' is added by the UI. */
export function codexPickList(configs: ModelConfiguration[] | undefined, model?: string): { models: string[]; efforts: string[] } {
  const offered = offeredConfigs(configs);
  return { models: offered.map(c => c.model), efforts: effortsFor(configs, model && model !== 'default' ? model : undefined) };
}

/**
 * The model and effort a GPT turn runs with. GPT has no project policy: with no owner pick the connection's own
 * model (Settings, else GPT-6.3 Astra) runs and the effort is left to OpenAI. A picked model must be one the account
 * offers, and a picked effort one the effective model reports; anything else is refused, never substituted.
 * `models` is the live list (efforts as reported); `base` is the model GPT would use with no owner pick.
 */
export function resolveGptChoice(models: { slug: string; efforts: string[] }[], owner: ModelSettings | undefined, base: string | undefined):
  { model?: string; effort?: string; ok: boolean; reason?: string } {
  const pickModel = owner?.model && owner.model !== 'default' ? owner.model : undefined;
  const pickEffort = owner?.effort && owner.effort !== 'default' ? owner.effort : undefined;
  const model = pickModel ?? base;
  if (pickModel && !models.some(m => m.slug === pickModel))
    return { ok: false, reason: `GPT model ${pickModel} isn't offered to this account. Pick another GPT model in Settings or the composer.` };
  if (!pickEffort) return { model: pickModel, ok: true };
  const efforts = models.find(m => m.slug === model)?.efforts ?? [];
  if (!efforts.includes(pickEffort))
    return { ok: false, reason: efforts.length ? `${model} doesn't support ${pickEffort} reasoning effort (it reports ${efforts.join(', ')}). Pick another GPT effort or model.`
      : `GPT doesn't report reasoning effort levels for ${model ?? 'this account'}, so ${pickEffort} can't be used. Set GPT's effort to Default.` };
  return { model: pickModel, effort: pickEffort, ok: true };
}
