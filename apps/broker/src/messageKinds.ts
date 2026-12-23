// The kinds of message MADS itself starts turns with (provenance.kind). Chat delivery and the Free/Pro policy read this
// list; the code that starts those turns is elsewhere and may be absent (docs/distribution/FREE_PRO_SPLIT.md).
import type { Feature } from './contracts.ts';

/** Turns MADS's production dispatcher starts: their replies report back to the run, never to a teammate. */
export const PRODUCTION_KINDS = ['mads-failover', 'mads-work', 'mads-plan', 'mads-review'];
/** The feature that starts each kind. */
export const KIND_FEATURE: Record<string, Feature> = {
  ...Object.fromEntries(PRODUCTION_KINDS.map(kind => [kind, 'automation' as const])),
  'mads-continue': 'automation', 'mads-job': 'jobs', 'mads-result': 'jobs', 'mads-task': 'board',
};
