// The one Free/Pro feature policy (docs/distribution/FREE_PRO_SPLIT.md). Four switches, held by the broker and separate
// from the store: chat, hand-offs, Team, editing, files and memory never depend on them, so a payment problem cannot stop
// chat. A Free app has none of the four. In Pro, an ended subscription keeps them readable but starts nothing.
import { BadRequest, type Feature, type Features } from './contracts.ts';
import { KIND_FEATURE } from './messageKinds.ts';
import type { Broker } from './core.ts';

export type { Feature, Features, FeatureState } from './contracts.ts';
export type Edition = 'free' | 'pro';

/** MADS_EDITION=free starts an app that has Pro as Free. It can only remove features. */
export const editionFrom = (env: Record<string, string | undefined>): Edition => env.MADS_EDITION === 'free' ? 'free' : 'pro';
/** An app without Pro. */
export const NO_FEATURES: Features = { board: 'off', scheduling: 'off', automation: 'off', jobs: 'off' };

const NAMES: Record<Feature, string> = { board: 'The Task Board', scheduling: 'Scheduling', automation: 'Automation', jobs: 'Approved jobs' };
export function requireFeature(b: Broker, feature: Feature) {
  const state = b.features[feature];
  if (state === 'on') return;
  const name = NAMES[feature], are = feature === 'jobs' ? 'are' : 'is';
  throw new BadRequest(state === 'off' ? `${name} ${are} not part of this version of MADS.`
    : `${name} ${are} on hold because the MADS subscription is not active. You can still view and export everything.`);
}

/** The feature that started the work a message belongs to, found through its hand-offs; undefined for the owner's own chat. */
export function startedBy(b: Broker, messageId: string): Feature | undefined {
  let m = b.store.message(messageId);
  for (let guard = 0; m && guard < 50; guard++) {
    const p = JSON.parse(m.provenance || '{}');
    if (p.kind && KIND_FEATURE[p.kind]) return KIND_FEATURE[p.kind];
    if (p.client === 'schedule') return 'scheduling';
    if (p.todo || p.client === 'board') return 'board';
    if (m.sender === 'owner') return undefined;
    m = m.run_id ? b.store.message(b.store.run_(m.run_id)?.input_message_id ?? '') : p.origin ? b.store.message(p.origin) : undefined;
  }
  return undefined;
}
