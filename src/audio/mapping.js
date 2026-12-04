// Pure mapping from the sim state (src/core/state.md) to audio parameters.
//
// No Web Audio dependency, so node:test can cover it. src/audio/graph.js applies these numbers to
// AudioParams. Every output is a finite number: garbage in (NaN, undefined, missing objects) maps
// to silence, because AudioParam.setTargetAtTime throws on non-finite values.
//
// Levels are staged so normal flight stays below the output limiter threshold (-6 dBFS), leaving
// headroom for the touchdown and crash one-shots.
//
// computeParams() writes into a caller-owned object and allocates nothing, so it is safe to call
// every frame.

/** Low-pass cutoff (Hz) applied to the exterior sounds for each view. */
export const VIEW_CUTOFF = Object.freeze({ cockpit: 1400, external: 18000 });
/** Wind level multiplier inside the cabin. */
export const COCKPIT_WIND_FACTOR = 0.35;

/** Firing frequency (Hz) of a 4-cylinder four-stroke: 2 firings per crank revolution. */
export function firingFrequency(rpm) {
  return (rpm / 60) * 2;
}

const fin = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const clamp01 = (x) => (x > 1 ? 1 : x > 0 ? x : 0); // NaN -> 0
const EMPTY = Object.freeze({});

/** The parameter object, with every field present so its shape never changes. */
export function createParams() {
  return {
    live: 1, // 0 after a crash: the continuous sounds fade out
    viewCutoff: VIEW_CUTOFF.external,
    // piston
    pistonFreq: 0, pistonGain: 0, pistonCutoff: 400, roughGain: 0, roughFreq: 100,
    whirFreq: 200, whirGain: 0,
    // jet
    whineFreq: 1000, whineGain: 0, roarCutoff: 300, roarGain: 0,
    // wind
    windGain: 0, windCutoff: 300,
    // stall warning
    stallGain: 0,
    // ground roll
    runwayGain: 0, runwayCutoff: 80, grassGain: 0, grassFreq: 500,
    // flap / gear motor
    motorGain: 0, motorFreq: 120,
  };
}

/**
 * Fill `out` from the sim state. Returns `out`.
 * @param {object} state  sim.state (read only)
 * @param {object} def    aircraft definition
 * @param {'cockpit'|'external'} view
 * @param {ReturnType<typeof createParams>} out
 */
export function computeParams(state, def, view, out) {
  const s = state || EMPTY;
  const eng = s.engine || EMPTY;
  const ctl = s.controls || EMPTY;
  const cockpit = view === 'cockpit';
  const crashed = !!s.crashed;
  const running = !!eng.running && !crashed;
  const isJet = def.engine.type === 'jet';

  out.live = crashed ? 0 : 1;
  out.viewCutoff = cockpit ? VIEW_CUTOFF.cockpit : VIEW_CUTOFF.external;

  // ---- Piston engine ---------------------------------------------------------------------
  if (!isJet) {
    const rpm = Math.max(0, fin(eng.rpm));
    const power = clamp01(fin(eng.power));
    const f0 = firingFrequency(rpm);
    out.pistonFreq = f0;
    out.pistonGain = running ? 0.05 + 0.15 * power : 0;
    out.pistonCutoff = 250 + 6 * f0 + 2500 * power;
    out.roughGain = running ? 0.02 + 0.04 * power : 0;
    out.roughFreq = 60 + 3 * f0;
    // Windmilling propeller: a soft whir that follows rpm (2 blades, upper harmonics).
    out.whirGain = running ? 0 : 0.1 * clamp01(rpm / 1200);
    out.whirFreq = 150 + 0.25 * rpm;
  } else {
    out.pistonFreq = 0; out.pistonGain = 0; out.roughGain = 0; out.whirGain = 0;
  }

  // ---- Jet -------------------------------------------------------------------------------
  if (isJet) {
    const n1 = clamp01(fin(eng.n1) / 1.05);
    const thrustFrac = clamp01(fin(eng.thrust) / def.engine.maxThrust);
    // The whine follows the spool, so it fades down naturally after shutdown.
    out.whineFreq = 600 + 4400 * n1;
    out.whineGain = crashed ? 0 : 0.05 * n1 * n1;
    out.roarGain = crashed ? 0 : 0.3 * thrustFrac;
    out.roarCutoff = 250 + 3000 * thrustFrac;
  } else {
    out.whineGain = 0; out.roarGain = 0;
  }

  // ---- Wind ------------------------------------------------------------------------------
  const tas = Math.max(0, fin(s.tas));
  const vRef = def.limits.vne;
  const w = clamp01(tas / vRef);
  const windGain = 0.18 * w * w + 0.07 * w; // at most 0.25 (noise has a high peak-to-RMS ratio)
  out.windGain = cockpit ? windGain * COCKPIT_WIND_FACTOR : windGain;
  out.windCutoff = 300 + 7000 * w;

  // ---- Stall warning ---------------------------------------------------------------------
  out.stallGain = s.stallWarning && !crashed ? 0.15 : 0;

  // ---- Ground roll -----------------------------------------------------------------------
  const gs = Math.max(0, fin(s.groundSpeed));
  const rolling = !!s.onGround && s.surface !== 'water';
  const roll = rolling ? clamp01(gs / 40) : 0;
  const grass = s.surface === 'grass';
  out.runwayGain = 0.3 * roll;
  out.runwayCutoff = (grass ? 140 : 80) + 6 * Math.min(gs, 60);
  out.grassGain = grass ? 0.2 * roll : 0;
  out.grassFreq = 300 + 15 * Math.min(gs, 60);

  // ---- Flap / gear motor -----------------------------------------------------------------
  const flaps = fin(ctl.flaps), flapsTarget = fin(ctl.flapsTarget);
  const flapsMoving = Math.abs(flaps - flapsTarget) > 1e-3;
  let gearMoving = false;
  if (def.gear.retractable && typeof ctl.gear === 'number' && Number.isFinite(ctl.gear)) {
    const want = ctl.gearDown ? 1 : 0;
    gearMoving = Math.abs(ctl.gear - want) > 1e-3;
  }
  out.motorGain = (flapsMoving || gearMoving) && !crashed ? 0.04 : 0;
  out.motorFreq = gearMoving ? 95 : 140;

  return out;
}

/** One-shot touchdown sound, scaled by sink rate (m/s). Allocation is fine: events are rare. */
export function touchdownParams(sinkRate) {
  const v = Math.max(0, fin(sinkRate));
  const k = clamp01(v / 4);
  return {
    chirpGain: 0.08 + 0.3 * clamp01(v / 2),
    chirpDuration: 0.08 + 0.1 * k,
    thumpGain: 0.15 + 0.75 * k,
    thumpFreq: 70 - 25 * k,
    thumpDuration: 0.18 + 0.2 * k,
  };
}

/** Impact speeds (m/s) that map to the quietest and loudest crash, and the stand-in for an unknown speed. */
export const CRASH_SPEED_MIN = 5; // a soft gear collapse
export const CRASH_SPEED_MAX = 100; // a high-speed impact; faster sounds the same
export const CRASH_SPEED_UNKNOWN = 30; // missing or NaN speed: treat as moderate

/**
 * One-shot crash noise burst, scaled by impact speed (m/s, from the crash event's `speed`).
 * Loudness, length and brightness rise with log(speed) between CRASH_SPEED_MIN and CRASH_SPEED_MAX,
 * because loudness is perceived roughly logarithmically: 5 -> 10 m/s should be as audible a step
 * as 50 -> 100 m/s.
 */
export function crashParams(speed) {
  const k = crashSpeedFactor(speed);
  return {
    gain: 0.3 + 0.7 * k,
    duration: 0.4 + 1.6 * k,
    cutoff: 1200 + 4800 * k,
    cutoffEnd: 200, // the low-pass closes down to this as the burst decays
    attack: 0.005, // s: a sharp hit
  };
}

/** 0..1 log-scaled impact speed (see crashParams). Missing/NaN speed = moderate. */
function crashSpeedFactor(speed) {
  let v;
  if (typeof speed !== 'number' || Number.isNaN(speed)) v = CRASH_SPEED_UNKNOWN;
  else v = Math.min(Math.max(speed, CRASH_SPEED_MIN), CRASH_SPEED_MAX); // also clamps +-Infinity
  return Math.log(v / CRASH_SPEED_MIN) / Math.log(CRASH_SPEED_MAX / CRASH_SPEED_MIN);
}

/** True for a crash into water. Keys off the event's `reason` ('Ditched in the water' from the core). */
export function isWaterCrash(reason) {
  return typeof reason === 'string' && /water|ditch/i.test(reason);
}

/**
 * Water ditching: a duller, lower splash instead of the impact burst. Same speed scaling, but a much
 * lower, closing low-pass (no metallic crack), a softer attack (a whoosh, not a hit) and a longer tail.
 * Same shape as crashParams, so graph.crash() plays either.
 */
export function splashParams(speed) {
  const k = crashSpeedFactor(speed);
  return {
    gain: 0.3 + 0.6 * k,
    duration: 0.8 + 1.4 * k,
    cutoff: 300 + 900 * k,
    cutoffEnd: 120,
    attack: 0.04 + 0.04 * k,
  };
}

/** The one-shot for a crash event: a splash for a water crash, the impact burst otherwise. */
export function crashSoundParams(event) {
  const e = event || EMPTY;
  return isWaterCrash(e.reason) ? splashParams(e.speed) : crashParams(e.speed);
}

/** Scrape speeds (m/s): the skid point's sink speed. Above 5 m/s the core calls it a crash instead. */
export const SCRAPE_SPEED_MAX = 5;
export const SCRAPE_SPEED_UNKNOWN = 1.5;

/**
 * Tail-skid scrape: a short band-passed noise grind, scaled by the skid's sink speed. A square-root
 * curve, so even a light touch is audible (you should know you over-rotated).
 */
export function scrapeParams(speed) {
  let v;
  if (typeof speed !== 'number' || Number.isNaN(speed)) v = SCRAPE_SPEED_UNKNOWN;
  else v = Math.min(Math.max(speed, 0), SCRAPE_SPEED_MAX);
  const k = Math.sqrt(v / SCRAPE_SPEED_MAX);
  return {
    gain: 0.12 + 0.4 * k,
    duration: 0.2 + 0.35 * k,
    freq: 700 + 900 * k, // grind band centre; it slides down as the scrape decays
  };
}
