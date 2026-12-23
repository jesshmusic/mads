import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ART } from './src/logo/logoArt.ts';
import { WEIGHTS, COOLDOWN_MS, REST_MS, FIRST_MS, DURATION, pickMove, actionFor, durationOf, createLogoScheduler } from './src/logo/logoMotion.ts';

const dark = fs.readFileSync(new URL('./src/logo/MADS-Dark.svg', import.meta.url), 'utf8');
const light = fs.readFileSync(new URL('./src/logo/MADS-Light.svg', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('./src/logo/logoMotion.css', import.meta.url), 'utf8');

test('the component geometry is the approved artwork, character for character', () => {
  for (const d of [...ART.triangles.map(t => t.d), ART.ground, ART.lids, ART.aperOpen, ART.tailCap, ART.tailJoint, ART.tail, ART.brow, ART.word])
    assert.ok(dark.includes('"' + d + '"') || light.includes('"' + d + '"'), d.slice(0, 40));
  for (const g of ART.grads) for (const [offset, color] of g.stops) assert.ok(dark.includes(`offset="${offset}" style="stop-color:${color}`));
  assert.match(light, /id="triangle-ground" fill="#191E28"/);   // the preview placeholder color; the app uses --dark-panel instead
  assert.match(css, /\.ml-ground \{[^}]*var\(--dark-panel/);
});

test('the blink keyframes are the supplied lid and aperture shapes', () => {
  assert.ok(css.includes(ART.lids) && css.includes(ART.blinkClosed) && css.includes(ART.aperClosed));
});

test('weights: blink most common, glow rarest; no immediate repeat; every move reachable', () => {
  const ws = Object.entries(WEIGHTS);
  assert.equal(ws.sort((a, b) => b[1] - a[1])[0][0], 'blink');
  assert.equal(ws.sort((a, b) => a[1] - b[1])[0][0], 'glow');
  const seen = new Set(); let last;
  for (let i = 0; i < 2000; i++) { const m = pickMove(Math.random, last); assert.notEqual(m, last); seen.add(m); last = m; }
  assert.equal(seen.size, Object.keys(WEIGHTS).length);
  assert.equal(pickMove(() => 0, undefined), 'blink');
  assert.equal(pickMove(() => 0.999999, undefined), 'glanceBlink'.length ? Object.keys(WEIGHTS).at(-1) : '');
});

test('combined move picks its own direction; durations match the approved timings', () => {
  assert.equal(actionFor('glanceBlink', () => 0.1), 'glance-left-blink');
  assert.equal(actionFor('glanceBlink', () => 0.9), 'glance-right-blink');
  assert.equal(durationOf('blink'), 315); assert.equal(durationOf('glow'), 3330); assert.equal(durationOf('brow'), 1480);
  assert.equal(durationOf('glance-left'), 1070); assert.equal(durationOf('glance-right-blink'), 1070);
  assert.equal(DURATION.blinkAfterGlance, 555);
});

function fakeClock() {
  let now = 0, id = 0; const timers = new Map();
  return {
    now: () => now,
    setTimer: (fn, ms) => { timers.set(++id, { at: now + ms, fn }); return id; },
    clearTimer: i => timers.delete(i),
    get pending() { return timers.size; },
    tick(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at; timers.delete(due[0]); due[1].fn();
      }
      now = end;
    },
  };
}

test('scheduler: random first delay, one movement at a time, rest of 1-5 minutes, then the next', () => {
  const clock = fakeClock(), plays = [], rests = [];
  const s = createLogoScheduler({ ...clock, random: () => 0, play: a => plays.push(a), rest: () => rests.push(1) });
  s.start(); s.start();   // starting twice (React Strict Mode) never double-schedules
  assert.equal(clock.pending, 1);
  clock.tick(FIRST_MS.min - 1); assert.equal(plays.length, 0);
  clock.tick(1); assert.deepEqual(plays, ['blink']);
  clock.tick(DURATION.blink); assert.equal(rests.length, 1);
  clock.tick(REST_MS.min - 1); assert.equal(plays.length, 1);
  clock.tick(1); assert.equal(plays.length, 2); assert.notEqual(plays[1], 'blink');
  s.stop(); assert.equal(clock.pending, 0); assert.equal(s.running, false);
  clock.tick(10 * 60_000); assert.equal(plays.length, 2);   // nothing fires after stop
});

test('scheduler: bounds of the random waits', () => {
  assert.deepEqual([REST_MS.min, REST_MS.max, FIRST_MS.min, FIRST_MS.max], [60_000, 300_000, 60_000, 300_000]);
  const clock = fakeClock(), plays = [];
  const s = createLogoScheduler({ ...clock, random: () => 0.999999, play: a => plays.push(a), rest() {} });
  s.start(); clock.tick(FIRST_MS.max - 1); assert.equal(plays.length, 0); clock.tick(1); assert.equal(plays.length, 1);
});

test('scheduler: a click plays a movement now, never overlaps one, and does nothing when stopped', () => {
  const clock = fakeClock(), plays = [];
  const s = createLogoScheduler({ ...clock, random: () => 0.3, play: a => plays.push(a), rest() {} });
  s.trigger(); assert.equal(plays.length, 0);   // not running (reduced motion or hidden)
  s.start(); s.trigger(); assert.equal(plays.length, 1);
  s.trigger(); assert.equal(plays.length, 1);   // still playing
  const rest = REST_MS.min + (REST_MS.max - REST_MS.min) * 0.3;
  clock.tick(durationOfLast(plays) + rest - 1); assert.equal(plays.length, 1);
  clock.tick(1); assert.equal(plays.length, 2);   // the usual rest follows the click
  function durationOfLast(p) { return durationOf(p.at(-1)); }
});

test('click cooldown: ignored for a hidden 20-60 seconds after a click plays', () => {
  assert.deepEqual([COOLDOWN_MS.min, COOLDOWN_MS.max], [20_000, 60_000]);
  const clock = fakeClock(), plays = [];
  const s = createLogoScheduler({ ...clock, random: () => 0, play: a => plays.push(a), rest() {} });   // cooldown 20 s
  s.start(); s.trigger(); assert.equal(plays.length, 1);
  clock.tick(durationOf(plays[0]));                  // movement over; the 1-minute rest is running
  s.trigger(); assert.equal(plays.length, 1);        // 1.3 s after the click: still cooling down
  clock.tick(COOLDOWN_MS.min); s.trigger(); assert.equal(plays.length, 2);   // cooldown over: a click plays again
});
