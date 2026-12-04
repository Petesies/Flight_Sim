// The Web Audio graph for one aircraft. Built once; then only AudioParams change.
//
// Works with any BaseAudioContext (a live AudioContext in the app, or an OfflineAudioContext for
// render checks). Every method takes the context time `when`, so offline renders can schedule
// changes in advance.
//
// Signal flow:
//
//   engine voices ─┐
//   wind ──────────┤
//   ground roll ───┼─> viewLP ─> liveBus ─> pauseGain ─> limiter ─> volumeGain ─> destination
//   motor ─────────┤                ^          ^
//   touchdown*, scrape* ┘ stall horn ┘          └── crash burst / splash*   (* short-lived one-shots)
//
// viewLP is the cockpit "cabin" low-pass. The stall horn is a cockpit instrument, so it bypasses it.
// liveBus fades out after a crash. The crash burst bypasses liveBus so it is heard while the rest
// fades.

/** Time constant (s) for continuous parameter changes. Short enough to track, long enough to avoid zipper noise. */
export const TAU = 0.06;
const PAUSE_TAU = 0.08;
const CRASH_FADE_TAU = 0.2;
/** Output scale after the limiter. The compressor's attack lets brief transients past its threshold, so keep headroom. */
export const OUTPUT_HEADROOM = 0.85;
const NOISE_SECONDS = 2;
const MAX_TOUCHDOWN_VOICES = 2;
const MAX_SCRAPE_VOICES = 1;
/** Total node budget (persistent + live one-shots). One-shots that would exceed it are dropped. */
export const NODE_BUDGET = 40;
const CRASH_NODES = 3; // always kept free for the crash / splash burst

/** Deterministic white noise (LCG), so offline renders are repeatable. */
function makeNoiseBuffer(ctx) {
  const length = Math.floor(ctx.sampleRate * NOISE_SECONDS);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let seed = 0x2545f491;
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = (seed / 0x100000000) * 2 - 1;
  }
  return buffer;
}

/**
 * @param {BaseAudioContext} ctx
 * @param {object} def aircraft definition
 * @param {AudioNode} [destination]
 */
export function createAudioGraph(ctx, def, destination = ctx.destination) {
  const isJet = def.engine.type === 'jet';
  const sources = []; // persistent scheduled sources, stopped in stop()
  let persistent = 0; // persistent node count (excluding the destination)
  let transient = 0; // live one-shot nodes
  let touchdownVoices = 0;
  let maxTransient = 0;

  const node = (n) => { persistent++; return n; };
  const gain = (value) => { const g = node(ctx.createGain()); g.gain.value = value; return g; };
  const filter = (type, frequency, Q = 0.7071) => {
    const f = node(ctx.createBiquadFilter());
    f.type = type; f.frequency.value = frequency; f.Q.value = Q;
    return f;
  };
  const osc = (type, frequency) => {
    const o = node(ctx.createOscillator());
    o.type = type; o.frequency.value = frequency;
    sources.push(o);
    return o;
  };
  const noiseBuffer = makeNoiseBuffer(ctx);

  // ---- Output chain ------------------------------------------------------------------------
  const limiter = node(ctx.createDynamicsCompressor());
  limiter.threshold.value = -6; limiter.knee.value = 0; limiter.ratio.value = 20;
  limiter.attack.value = 0.002; limiter.release.value = 0.15;
  const volumeGain = gain(OUTPUT_HEADROOM); volumeGain.connect(destination);
  limiter.connect(volumeGain);
  const pauseGain = gain(1); pauseGain.connect(limiter);
  const liveBus = gain(1); liveBus.connect(pauseGain);
  const viewLP = filter('lowpass', 18000); viewLP.connect(liveBus);

  // One shared looping noise source feeds every noise voice.
  const noise = node(ctx.createBufferSource());
  noise.buffer = noiseBuffer; noise.loop = true;
  sources.push(noise);

  /** Connect noise through a filter into a gain into `out`. Returns [filter, gain]. */
  const noiseVoice = (type, freq, Q, out) => {
    const f = filter(type, freq, Q);
    const g = gain(0);
    noise.connect(f); f.connect(g); g.connect(out);
    return [f, g];
  };

  // ---- Engine ------------------------------------------------------------------------------
  let pistonOsc, pistonSub, pistonLP, pistonGain, roughBP, roughGain, whirBP, whirGain;
  let whineOsc, whineGain, roarLP, roarGain;
  if (!isJet) {
    pistonLP = filter('lowpass', 400, 1.2);
    pistonGain = gain(0);
    pistonLP.connect(pistonGain); pistonGain.connect(viewLP);
    pistonOsc = osc('sawtooth', 30); pistonOsc.connect(pistonLP);
    // A quieter sub-harmonic triangle gives the uneven "lumpy" beat of a real four-cylinder.
    pistonSub = osc('triangle', 15);
    const subGain = gain(0.3);
    pistonSub.connect(subGain); subGain.connect(pistonLP);
    [roughBP, roughGain] = noiseVoice('bandpass', 100, 1.5, viewLP);
    [whirBP, whirGain] = noiseVoice('bandpass', 200, 2.5, viewLP);
  } else {
    whineOsc = osc('triangle', 1000);
    whineGain = gain(0);
    whineOsc.connect(whineGain); whineGain.connect(viewLP);
    [roarLP, roarGain] = noiseVoice('lowpass', 300, 0.8, viewLP);
  }

  // ---- Wind, ground roll -------------------------------------------------------------------
  const [windLP, windGain] = noiseVoice('lowpass', 300, 0.9, viewLP);
  const [runwayLP, runwayGain] = noiseVoice('lowpass', 80, 1.0, viewLP);
  const [grassBP, grassGain] = noiseVoice('bandpass', 500, 0.9, viewLP);

  // ---- Flap / gear motor -------------------------------------------------------------------
  const motorOsc = osc('sawtooth', 140);
  const motorLP = filter('lowpass', 700, 1.5);
  const motorGain = gain(0);
  motorOsc.connect(motorLP); motorLP.connect(motorGain); motorGain.connect(viewLP);

  // ---- Stall warning (cockpit instrument: bypasses the cabin filter) ----------------------
  const stallGain = gain(0);
  stallGain.connect(liveBus);
  if (!isJet) {
    // Skylark: a steady reed horn.
    const horn = osc('sawtooth', 720);
    const hornBP = filter('bandpass', 1400, 1.2);
    horn.connect(hornBP); hornBP.connect(stallGain);
  } else {
    // Swift: a beeping tone, gated 0..1 by a 4 Hz square LFO (gate = 0.5 + 0.5 * square).
    const tone = osc('square', 1150);
    const gate = gain(0.5);
    const lfo = osc('square', 4);
    const lfoDepth = gain(0.5);
    lfo.connect(lfoDepth); lfoDepth.connect(gate.gain);
    tone.connect(gate); gate.connect(stallGain);
  }

  for (const s of sources) s.start(0);

  // ---- Parameter updates -------------------------------------------------------------------
  // Each slot remembers its last target, so unchanged values add no automation events.
  const SLOTS = 24;
  const last = new Float64Array(SLOTS).fill(NaN);
  function set(slot, param, value, when, tau = TAU) {
    if (value === last[slot]) return;
    last[slot] = value;
    param.setTargetAtTime(value, when, tau);
  }

  /** Apply a params object (src/audio/mapping.js). Allocation-free. */
  function apply(p, when) {
    set(0, liveBus.gain, p.live, when, p.live ? TAU : CRASH_FADE_TAU);
    set(1, viewLP.frequency, p.viewCutoff, when, 0.15);
    if (!isJet) {
      set(2, pistonOsc.frequency, p.pistonFreq, when);
      set(3, pistonSub.frequency, p.pistonFreq * 0.5, when);
      set(4, pistonGain.gain, p.pistonGain, when);
      set(5, pistonLP.frequency, p.pistonCutoff, when);
      set(6, roughGain.gain, p.roughGain, when);
      set(7, roughBP.frequency, p.roughFreq, when);
      set(8, whirGain.gain, p.whirGain, when, 0.2);
      set(9, whirBP.frequency, p.whirFreq, when);
    } else {
      set(10, whineOsc.frequency, p.whineFreq, when);
      set(11, whineGain.gain, p.whineGain, when);
      set(12, roarGain.gain, p.roarGain, when);
      set(13, roarLP.frequency, p.roarCutoff, when);
    }
    set(14, windGain.gain, p.windGain, when, 0.15);
    set(15, windLP.frequency, p.windCutoff, when, 0.15);
    set(16, stallGain.gain, p.stallGain, when, 0.02);
    set(17, runwayGain.gain, p.runwayGain, when);
    set(18, runwayLP.frequency, p.runwayCutoff, when);
    set(19, grassGain.gain, p.grassGain, when);
    set(20, grassBP.frequency, p.grassFreq, when);
    set(21, motorGain.gain, p.motorGain, when, 0.05);
    set(22, motorOsc.frequency, p.motorFreq, when);
  }

  function setPaused(paused, when) {
    pauseGain.gain.setTargetAtTime(paused ? 0 : 1, when, PAUSE_TAU);
  }

  function setVolume(v, when) {
    volumeGain.gain.setTargetAtTime(v * OUTPUT_HEADROOM, when, 0.03);
  }

  // ---- One-shots ---------------------------------------------------------------------------
  /** Can a non-crash one-shot of n nodes play without eating the crash reserve? */
  function affordable(n) {
    return persistent + transient + n + CRASH_NODES <= NODE_BUDGET;
  }

  function track(nodes, endSource, onDone) {
    transient += nodes.length;
    if (transient > maxTransient) maxTransient = transient;
    endSource.onended = () => {
      for (const n of nodes) n.disconnect();
      transient -= nodes.length;
      if (onDone) onDone();
    };
  }

  /** Tyre chirp and gear thump, scaled by touchdown params (mapping.touchdownParams). */
  function touchdown(t, when) {
    if (touchdownVoices >= MAX_TOUCHDOWN_VOICES) return false; // per-wheel events arrive together
    if (!affordable(5)) return false;
    touchdownVoices++;
    const end = when + Math.max(t.chirpDuration, t.thumpDuration) * 4;

    const chirp = ctx.createBufferSource();
    chirp.buffer = noiseBuffer;
    const chirpBP = ctx.createBiquadFilter();
    chirpBP.type = 'bandpass'; chirpBP.frequency.value = 2600; chirpBP.Q.value = 3;
    const chirpEnv = ctx.createGain();
    chirpEnv.gain.setValueAtTime(0, when);
    chirpEnv.gain.linearRampToValueAtTime(t.chirpGain, when + 0.004);
    chirpEnv.gain.setTargetAtTime(0, when + 0.01, t.chirpDuration / 3);
    chirp.connect(chirpBP); chirpBP.connect(chirpEnv); chirpEnv.connect(viewLP);

    const thump = ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(t.thumpFreq, when);
    thump.frequency.exponentialRampToValueAtTime(28, when + t.thumpDuration);
    const thumpEnv = ctx.createGain();
    thumpEnv.gain.setValueAtTime(0, when);
    thumpEnv.gain.linearRampToValueAtTime(t.thumpGain, when + 0.006);
    thumpEnv.gain.setTargetAtTime(0, when + 0.02, t.thumpDuration / 3);
    thump.connect(thumpEnv); thumpEnv.connect(viewLP);

    chirp.start(when, (when * 7.31) % NOISE_SECONDS); chirp.stop(end);
    thump.start(when); thump.stop(end);
    track([chirp, chirpBP, chirpEnv], chirp);
    track([thump, thumpEnv], thump, () => { touchdownVoices--; });
    return true;
  }

  /** Tail-skid scrape: a short band-passed noise grind (mapping.scrapeParams). */
  let scrapeVoices = 0;
  function scrape(sp, when) {
    if (scrapeVoices >= MAX_SCRAPE_VOICES || !affordable(3)) return false;
    scrapeVoices++;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(sp.freq, when);
    bp.frequency.exponentialRampToValueAtTime(sp.freq * 0.6, when + sp.duration);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, when);
    env.gain.linearRampToValueAtTime(sp.gain, when + 0.015);
    env.gain.setValueAtTime(sp.gain, when + sp.duration * 0.5);
    env.gain.setTargetAtTime(0, when + sp.duration * 0.5, sp.duration / 8);
    src.connect(bp); bp.connect(env); env.connect(viewLP);
    src.start(when, (when * 3.17) % NOISE_SECONDS); src.stop(when + sp.duration * 1.6);
    track([src, bp, env], src, () => { scrapeVoices--; });
    return true;
  }

  /**
   * Crash: a noise burst while everything else fades out. Plays the impact burst or the water
   * splash: both come as {gain, duration, cutoff, cutoffEnd, attack} (mapping.crashSoundParams).
   */
  function crash(c, when) {
    liveBus.gain.setTargetAtTime(0, when, CRASH_FADE_TAU);
    last[0] = 0;
    if (persistent + transient + CRASH_NODES > NODE_BUDGET) return false; // only if crashes overlap
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = c.cutoff;
    lp.frequency.setTargetAtTime(c.cutoffEnd, when + 0.05, c.duration / 3);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, when);
    env.gain.linearRampToValueAtTime(c.gain, when + c.attack);
    env.gain.setTargetAtTime(0, when + Math.max(0.05, c.attack), c.duration / 5);
    src.connect(lp); lp.connect(env); env.connect(pauseGain);
    src.start(when, 0.37); src.stop(when + c.duration * 1.5);
    track([src, lp, env], src);
    return true;
  }

  function stop() {
    for (const s of sources) { try { s.stop(); } catch { /* already stopped */ } }
    volumeGain.disconnect();
  }

  return {
    apply, setPaused, setVolume, touchdown, scrape, crash, stop,
    /** Persistent nodes built by start() (excludes the context destination). */
    get persistentNodes() { return persistent; },
    /** One-shot nodes alive right now, and the most there have been at once. */
    get transientNodes() { return transient; },
    get maxTransientNodes() { return maxTransient; },
  };
}
