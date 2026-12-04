// Procedural audio for Aerie (B-0003). Everything is synthesised with the Web Audio API: no asset files.
//
// Contract (see Architecture.md, "Plug-in contracts"):
//   createAudio(def) -> { start(), update(state, dt, view), onEvent(e), setPaused(p), setVolume(v), dispose() }
//
// Every method is a safe no-op before start() and after dispose(). start() is idempotent.
// update() allocates nothing: it maps the state into a reused params object (mapping.js) and
// sets AudioParams with setTargetAtTime (graph.js).
import { createParams, computeParams, touchdownParams, scrapeParams, crashSoundParams } from './mapping.js';
import { createAudioGraph } from './graph.js';

const clamp01 = (x) => (x > 1 ? 1 : x > 0 ? x : 0); // NaN -> 0

/** @param {object} def aircraft definition (src/core/aircraft/aircraft.js) */
export function createAudio(def) {
  /** @type {AudioContext|null} */
  let ctx = null;
  let graph = null;
  let volume = 1;
  let paused = false;
  const params = createParams();

  return {
    /** Call from a user gesture (the "Fly" click). Creates and resumes the AudioContext. */
    start() {
      if (!ctx) {
        const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!AC) return; // no Web Audio: run silently
        ctx = new AC();
        graph = createAudioGraph(ctx, def);
        graph.setVolume(volume, ctx.currentTime);
        graph.setPaused(paused, ctx.currentTime);
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    },

    /** Every frame. `view` is 'cockpit' or 'external'. */
    update(state, dt, view) {
      if (!graph) return;
      computeParams(state, def, view, params);
      graph.apply(params, ctx.currentTime);
    },

    /** Events drained from state.events by the app. */
    onEvent(event) {
      if (!graph || !event) return;
      if (event.type === 'touchdown') graph.touchdown(touchdownParams(event.sinkRate), ctx.currentTime);
      else if (event.type === 'scrape') graph.scrape(scrapeParams(event.speed), ctx.currentTime);
      else if (event.type === 'crash') graph.crash(crashSoundParams(event), ctx.currentTime); // splash if ditched
    },

    /** Fade to silence while paused. */
    setPaused(p) {
      paused = !!p;
      if (graph) graph.setPaused(paused, ctx.currentTime);
    },

    /** Master volume 0..1. Remembered if called before start(). */
    setVolume(v) {
      volume = clamp01(v);
      if (graph) graph.setVolume(volume, ctx.currentTime);
    },

    /** Stop everything and close the context. start() may be called again afterwards. */
    dispose() {
      if (graph) graph.stop();
      if (ctx) ctx.close().catch(() => {});
      graph = null;
      ctx = null;
    },
  };
}
