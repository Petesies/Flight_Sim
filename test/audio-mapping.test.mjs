// Tests for the pure state -> audio-parameter mapping (src/audio/mapping.js).
// No Web Audio here: this covers the maths only. Browser rendering is checked separately
// by test/audio-render.test.mjs (opt-in, needs Chrome).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIRCRAFT } from '../src/core/aircraft/aircraft.js';
import {
  createParams, computeParams, firingFrequency, touchdownParams, crashParams,
  scrapeParams, splashParams, isWaterCrash, crashSoundParams,
  VIEW_CUTOFF, COCKPIT_WIND_FACTOR,
} from '../src/audio/mapping.js';

const SKY = AIRCRAFT.skylark;
const SWIFT = AIRCRAFT.swift;

/** A minimal state object with the fields the audio reads (see src/core/state.md). */
function makeState(def, over = {}) {
  const s = {
    tas: 0, groundSpeed: 0,
    controls: { flaps: 0, flapsTarget: 0, gear: 1, gearDown: true },
    engine: def.engine.type === 'piston'
      ? { type: 'piston', running: true, rpm: def.engine.idleRpm, n1: 0, thrust: 0, power: 0.04 }
      : { type: 'jet', running: true, rpm: 0, n1: def.engine.idleN1, thrust: 1000, power: 0.06 },
    onGround: false, surface: null, stallWarning: false, crashed: false,
  };
  for (const [k, v] of Object.entries(over)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) s[k] = { ...s[k], ...v };
    else s[k] = v;
  }
  return s;
}

function params(def, over, view = 'external') {
  return computeParams(makeState(def, over), def, view, createParams());
}

function allFinite(p) {
  for (const [k, v] of Object.entries(p)) assert.ok(Number.isFinite(v), `${k} = ${v} is not finite`);
}

test('firing frequency of a 4-cylinder four-stroke is rpm/60 x 2', () => {
  assert.equal(firingFrequency(2700), 90);
  assert.equal(firingFrequency(700), 700 / 30);
  assert.equal(firingFrequency(0), 0);
});

test('piston: oscillator follows rpm and loudness follows power', () => {
  const idle = params(SKY, { engine: { rpm: 700, power: 0.04 } });
  const full = params(SKY, { engine: { rpm: 2700, power: 1 } });
  assert.equal(idle.pistonFreq, firingFrequency(700));
  assert.equal(full.pistonFreq, firingFrequency(2700));
  assert.ok(full.pistonGain > idle.pistonGain, 'louder at full power');
  assert.ok(full.pistonCutoff > idle.pistonCutoff, 'brighter at full power');
  assert.ok(full.roughGain > 0, 'roughness noise present');
  assert.equal(full.whirGain, 0, 'no windmill whir while running');
  assert.equal(full.whineGain, 0, 'no jet sounds on a piston aircraft');
  assert.equal(full.roarGain, 0);
});

test('piston: engine off is silent apart from a windmilling whir that follows rpm', () => {
  const windmill = params(SKY, { engine: { running: false, rpm: 900, power: 0 } });
  assert.equal(windmill.pistonGain, 0);
  assert.equal(windmill.roughGain, 0);
  assert.ok(windmill.whirGain > 0);
  const stopped = params(SKY, { engine: { running: false, rpm: 0, power: 0 } });
  assert.equal(stopped.whirGain, 0, 'a stopped propeller makes no whir');
  const faster = params(SKY, { engine: { running: false, rpm: 1500, power: 0 } });
  assert.ok(faster.whirFreq > windmill.whirFreq);
});

test('jet: whine pitch follows n1 and roar follows thrust', () => {
  const idle = params(SWIFT, { engine: { n1: 0.55, thrust: 0.06 * SWIFT.engine.maxThrust } });
  const full = params(SWIFT, { engine: { n1: 1.0, thrust: SWIFT.engine.maxThrust } });
  assert.ok(full.whineFreq > idle.whineFreq);
  assert.ok(full.whineGain > idle.whineGain);
  assert.ok(full.roarGain > idle.roarGain);
  assert.ok(full.roarCutoff > idle.roarCutoff);
  assert.equal(full.pistonGain, 0, 'no piston sounds on a jet');
  assert.equal(full.whirGain, 0);
});

test('jet: spooling down after shutdown still whines by n1, with no roar once thrust is zero', () => {
  const p = params(SWIFT, { engine: { running: false, n1: 0.3, thrust: 0 } });
  assert.ok(p.whineGain > 0);
  assert.equal(p.roarGain, 0);
});

test('wind level and cutoff rise with tas', () => {
  let prev = params(SKY, { tas: 0 });
  assert.equal(prev.windGain, 0, 'no wind noise when stationary');
  for (const tas of [10, 30, 60, 80]) {
    const p = params(SKY, { tas });
    assert.ok(p.windGain > prev.windGain, `gain rises at tas ${tas}`);
    assert.ok(p.windCutoff > prev.windCutoff, `cutoff rises at tas ${tas}`);
    prev = p;
  }
  assert.ok(params(SWIFT, { tas: 400 }).windGain <= 1, 'gain capped');
});

test('cockpit view: low-pass the exterior sounds and lower the wind', () => {
  const ext = params(SKY, { tas: 50 }, 'external');
  const cock = params(SKY, { tas: 50 }, 'cockpit');
  assert.equal(ext.viewCutoff, VIEW_CUTOFF.external);
  assert.equal(cock.viewCutoff, VIEW_CUTOFF.cockpit);
  assert.ok(cock.viewCutoff < ext.viewCutoff);
  assert.ok(Math.abs(cock.windGain - ext.windGain * COCKPIT_WIND_FACTOR) < 1e-12);
});

test('stall horn only while stallWarning (and not after a crash)', () => {
  assert.equal(params(SKY, {}).stallGain, 0);
  assert.ok(params(SKY, { stallWarning: true }).stallGain > 0);
  assert.equal(params(SKY, { stallWarning: true, crashed: true }).stallGain, 0);
});

test('ground roll: rumble only on the ground, scaled by groundSpeed, different on grass', () => {
  assert.equal(params(SKY, { groundSpeed: 20 }).runwayGain, 0, 'airborne: no rumble');
  const slow = params(SKY, { onGround: true, surface: 'runway', groundSpeed: 5 });
  const fast = params(SKY, { onGround: true, surface: 'runway', groundSpeed: 25 });
  assert.ok(fast.runwayGain > slow.runwayGain);
  assert.equal(fast.grassGain, 0, 'runway uses the runway voice only');
  const grass = params(SKY, { onGround: true, surface: 'grass', groundSpeed: 25 });
  assert.ok(grass.grassGain > 0);
  assert.ok(grass.runwayGain > 0, 'grass still has a low rumble');
  assert.ok(grass.runwayCutoff !== fast.runwayCutoff || grass.grassGain > 0, 'grass sounds different');
  const still = params(SKY, { onGround: true, surface: 'runway', groundSpeed: 0 });
  assert.equal(still.runwayGain, 0, 'no rumble when stopped');
});

test('flap and gear motor whirr only while in transit', () => {
  assert.equal(params(SKY, {}).motorGain, 0);
  assert.ok(params(SKY, { controls: { flaps: 0.4, flapsTarget: 1 } }).motorGain > 0, 'flaps moving');
  assert.equal(params(SKY, { controls: { flaps: 1, flapsTarget: 1 } }).motorGain, 0, 'flaps settled');
  assert.ok(params(SWIFT, { controls: { gear: 0.5, gearDown: false } }).motorGain > 0, 'gear in transit');
  assert.equal(params(SWIFT, { controls: { gear: 0, gearDown: false } }).motorGain, 0, 'gear up and locked');
  assert.equal(params(SWIFT, { controls: { gear: 1, gearDown: true } }).motorGain, 0, 'gear down and locked');
});

test('crashed: live bus goes silent; otherwise it is on', () => {
  assert.equal(params(SKY, {}).live, 1);
  assert.equal(params(SKY, { crashed: true }).live, 0);
});

test('garbage in (NaN, undefined, Infinity, missing objects) never produces non-finite params', () => {
  for (const def of [SKY, SWIFT]) {
    const bad = {
      tas: NaN, groundSpeed: Infinity, onGround: true, surface: 'grass', stallWarning: true,
      engine: { running: true, rpm: NaN, n1: undefined, thrust: -Infinity, power: NaN },
      controls: { flaps: NaN, flapsTarget: 1, gear: undefined },
    };
    allFinite(computeParams(bad, def, 'cockpit', createParams()));
    allFinite(computeParams({}, def, 'nonsense', createParams()));
    allFinite(computeParams(null, def, undefined, createParams()));
  }
});

test('computeParams writes into the object it is given and returns it (no per-frame allocation)', () => {
  const out = createParams();
  const keys = Object.keys(out).join();
  const r1 = computeParams(makeState(SKY, { tas: 40 }), SKY, 'external', out);
  const r2 = computeParams(makeState(SKY, { tas: 60 }), SKY, 'cockpit', out);
  assert.equal(r1, out);
  assert.equal(r2, out);
  assert.equal(Object.keys(out).join(), keys, 'shape is stable');
});

test('touchdown: chirp and thump scale with sinkRate and stay bounded', () => {
  const soft = touchdownParams(0.5);
  const hard = touchdownParams(4);
  assert.ok(hard.thumpGain > soft.thumpGain);
  assert.ok(hard.chirpGain >= soft.chirpGain);
  for (const p of [soft, hard, touchdownParams(100), touchdownParams(NaN), touchdownParams(-3)]) {
    for (const [k, v] of Object.entries(p)) assert.ok(Number.isFinite(v) && v >= 0, `${k}=${v}`);
    assert.ok(p.thumpGain <= 1 && p.chirpGain <= 1);
  }
});

test('crash burst parameters are finite, bounded, and short', () => {
  for (const v of [0, 5, 30, 60, 100, 500]) {
    const p = crashParams(v);
    assert.ok(p.gain > 0 && p.gain <= 1, `gain at ${v}`);
    assert.ok(p.duration > 0 && p.duration <= 2, `duration at ${v}`);
    assert.ok(p.cutoff > 0 && p.cutoff < 20000, `cutoff at ${v}`);
  }
});

test('crash burst scales with impact speed: monotonic, clearly different, capped', () => {
  const speeds = [0, 2, 5, 10, 20, 40, 60, 80, 100, 150, 300];
  for (let i = 1; i < speeds.length; i++) {
    const a = crashParams(speeds[i - 1]), b = crashParams(speeds[i]);
    for (const k of ['gain', 'duration', 'cutoff']) {
      assert.ok(b[k] >= a[k], `${k} non-decreasing ${speeds[i - 1]} -> ${speeds[i]}`);
    }
  }
  const prang = crashParams(5), impact = crashParams(60);
  assert.ok(impact.gain >= prang.gain * 2, `60 m/s at least twice the level of 5 m/s: ${prang.gain} vs ${impact.gain}`);
  assert.ok(impact.duration >= prang.duration * 2, `60 m/s at least twice as long: ${prang.duration} vs ${impact.duration}`);
  assert.deepEqual(crashParams(100), crashParams(1000), 'capped at 100 m/s');
  assert.deepEqual(crashParams(0), crashParams(5), 'floor at 5 m/s');
});

test('crash speed missing, NaN, Infinity or negative is handled safely (missing/NaN = moderate)', () => {
  const moderate = crashParams(30);
  assert.deepEqual(crashParams(), moderate);
  assert.deepEqual(crashParams(undefined), moderate);
  assert.deepEqual(crashParams(NaN), moderate);
  assert.deepEqual(crashParams(null), moderate);
  assert.deepEqual(crashParams('fast'), moderate);
  assert.deepEqual(crashParams(Infinity), crashParams(100), 'infinite speed is the cap');
  assert.deepEqual(crashParams(-20), crashParams(0), 'negative is treated as no speed');
  for (const p of [crashParams(), crashParams(NaN), crashParams(Infinity), crashParams(-1)]) {
    for (const [k, v] of Object.entries(p)) assert.ok(Number.isFinite(v), `${k}=${v}`);
  }
});

// ---- B-0003b: scrape and water splash ------------------------------------------------------
const finiteAll = (p) => { for (const [k, v] of Object.entries(p)) assert.ok(Number.isFinite(v), `${k}=${v}`); };

test('scrape: short, bounded, and scales with speed (0..5 m/s skid sink speed)', () => {
  const speeds = [0, 0.5, 1, 2, 3, 4, 5, 20];
  for (let i = 1; i < speeds.length; i++) {
    const a = scrapeParams(speeds[i - 1]), b = scrapeParams(speeds[i]);
    assert.ok(b.gain >= a.gain && b.duration >= a.duration, `non-decreasing ${speeds[i - 1]} -> ${speeds[i]}`);
  }
  assert.ok(scrapeParams(4).gain > scrapeParams(0.5).gain * 1.5, 'a hard scrape is clearly louder');
  for (const v of speeds) {
    const p = scrapeParams(v);
    finiteAll(p);
    assert.ok(p.gain > 0 && p.gain <= 1, `gain ${p.gain}`);
    assert.ok(p.duration > 0 && p.duration <= 0.8, `short: ${p.duration}`);
    assert.ok(p.freq > 200 && p.freq < 8000, `freq ${p.freq}`);
  }
  assert.deepEqual(scrapeParams(5), scrapeParams(500), 'capped');
});

test('scrape: missing, NaN, negative, Infinity or non-number speed is safe (missing/NaN = moderate)', () => {
  const moderate = scrapeParams(1.5);
  for (const v of [undefined, null, NaN, 'hard']) assert.deepEqual(scrapeParams(v), moderate, String(v));
  assert.deepEqual(scrapeParams(Infinity), scrapeParams(5));
  assert.deepEqual(scrapeParams(-3), scrapeParams(0));
  for (const v of [undefined, NaN, Infinity, -Infinity, -3]) finiteAll(scrapeParams(v));
});

test('isWaterCrash keys off the crash reason', () => {
  assert.equal(isWaterCrash('Ditched in the water'), true);
  assert.equal(isWaterCrash('ditched in the WATER'), true, 'case-insensitive');
  assert.equal(isWaterCrash('The left wingtip struck the ground'), false);
  assert.equal(isWaterCrash('Gear collapsed'), false);
  for (const r of [undefined, null, 42, {}, '']) assert.equal(isWaterCrash(r), false, String(r));
});

test('splash: duller, softer-attacked and lower than the impact burst at the same speed', () => {
  for (const v of [5, 30, 60, 100, undefined, NaN]) {
    const s = splashParams(v), c = crashParams(v);
    finiteAll(s);
    assert.ok(s.cutoff < c.cutoff * 0.5, `cutoff ${s.cutoff} vs ${c.cutoff} at ${v}`);
    assert.ok(s.cutoffEnd < s.cutoff, 'cutoff falls (the splash settles)');
    assert.ok(s.attack > c.attack, `softer attack ${s.attack} vs ${c.attack}`);
    assert.ok(s.gain > 0 && s.gain <= 1 && s.duration > 0 && s.duration <= 2.5);
  }
  assert.ok(splashParams(60).gain > splashParams(5).gain, 'faster ditching is louder');
  assert.ok(splashParams(60).duration > splashParams(5).duration, 'and longer');
});

test('crashSoundParams picks the splash for a water crash and the impact burst otherwise', () => {
  assert.deepEqual(crashSoundParams({ type: 'crash', reason: 'Ditched in the water', speed: 40 }), splashParams(40));
  assert.deepEqual(crashSoundParams({ type: 'crash', reason: 'The nose struck the ground', speed: 40 }), crashParams(40));
  assert.deepEqual(crashSoundParams({ type: 'crash' }), crashParams(undefined));
  assert.deepEqual(crashSoundParams(undefined), crashParams(undefined));
});
