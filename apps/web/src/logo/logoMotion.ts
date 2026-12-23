// Ambient logo motion: which movement plays next and when. Pure scheduling, no DOM and no React, so it can be tested with
// fake timers. Everything tunable is in the constants below.

export type Move = 'blink' | 'glanceLeft' | 'glanceRight' | 'glow' | 'brow' | 'glanceBlink';
export type LogoAction = 'blink' | 'glance-left' | 'glance-right' | 'glow' | 'brow' | 'glance-left-blink' | 'glance-right-blink';

/** Relative chances. A movement is never picked twice in a row. */
export const WEIGHTS: Record<Move, number> = { blink: 6, glanceLeft: 3, glanceRight: 3, brow: 2, glanceBlink: 2, glow: 1 };
/** How long each movement runs, in milliseconds. */
export const DURATION = { blink: 315, glance: 1070, glow: 3330, brow: 1480, blinkAfterGlance: 555 } as const;
/** A random rest after each movement ends, and before the very first one: one to five minutes. */
export const REST_MS = { min: 60_000, max: 300_000 } as const;
export const FIRST_MS = { min: 60_000, max: 300_000 } as const;
/** After a click plays a movement, further clicks are ignored for a random while (invisible: no hover, no feedback). */
export const COOLDOWN_MS = { min: 20_000, max: 60_000 } as const;

const between = (random: () => number, range: { min: number; max: number }) => range.min + (range.max - range.min) * random();

export function pickMove(random: () => number, last?: Move): Move {
  const choices = (Object.keys(WEIGHTS) as Move[]).filter(m => m !== last);
  let roll = random() * choices.reduce((sum, m) => sum + WEIGHTS[m], 0);
  for (const m of choices) { roll -= WEIGHTS[m]; if (roll < 0) return m; }
  return choices[choices.length - 1];
}

/** The action to play for a move. The combined move picks its glance direction on its own. */
export function actionFor(move: Move, random: () => number): LogoAction {
  switch (move) {
    case 'glanceLeft': return 'glance-left';
    case 'glanceRight': return 'glance-right';
    case 'glanceBlink': return random() < 0.5 ? 'glance-left-blink' : 'glance-right-blink';
    default: return move;
  }
}

export function durationOf(action: LogoAction): number {
  switch (action) {
    case 'blink': return DURATION.blink;
    case 'glow': return DURATION.glow;
    case 'brow': return DURATION.brow;
    case 'glance-left': case 'glance-right': return DURATION.glance;
    default: return Math.max(DURATION.glance, DURATION.blinkAfterGlance + DURATION.blink);
  }
}

export interface SchedulerOptions {
  /** Start the movement. */
  play: (action: LogoAction) => void;
  /** Return to the resting artwork (called when a movement ends and when the scheduler stops). */
  rest: () => void;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  now?: () => number;
}

/** A chained timer: wait, play one movement, wait for it to end, rest a random 1-5 minutes, repeat. */
export function createLogoScheduler(o: SchedulerOptions) {
  const random = o.random ?? Math.random;
  const set = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clear = o.clearTimer ?? (id => clearTimeout(id as ReturnType<typeof setTimeout>));
  const now = o.now ?? Date.now;
  let timer: unknown, running = false, playing = false, last: Move | undefined, coolUntil = 0;
  const after = (ms: number, fn: () => void) => { timer = set(() => { timer = undefined; fn(); }, ms); };
  const next = () => {
    last = pickMove(random, last);
    const action = actionFor(last, random);
    playing = true;
    o.play(action);
    after(durationOf(action), () => { playing = false; o.rest(); after(between(random, REST_MS), next); });
  };
  return {
    get running() { return running; },
    start() { if (running) return; running = true; after(between(random, FIRST_MS), next); },
    /** The owner clicked the logo: play a random movement now (ignored while one is playing, during the hidden cooldown, or when motion is off). The usual rest follows it. */
    trigger() {
      if (!running || playing || now() < coolUntil) return;
      coolUntil = now() + between(random, COOLDOWN_MS);
      if (timer !== undefined) clear(timer);
      timer = undefined; next();
    },
    stop() { if (!running) return; running = false; playing = false; if (timer !== undefined) clear(timer); timer = undefined; o.rest(); },
  };
}
