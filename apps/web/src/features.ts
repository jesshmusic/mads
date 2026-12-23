import type { Feature, Features } from '../../broker/src/contracts.ts';

// What this app includes (broker features.ts). It is set from every state load and never changes from off to on while MADS
// runs, so screens can ask directly. Without it (samples, previews) everything is shown.
let current: Partial<Features> = {};
export const setFeatures = (features?: Partial<Features>) => { current = features ?? {}; };
/** The feature's screens exist: on, or read-only after a subscription ends. */
export const hasFeature = (feature: Feature) => current[feature] !== 'off';
