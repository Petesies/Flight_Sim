// Contract tests for src/audio/audio.js against a fake AudioContext (Node has no Web Audio).
// The fake records node creation and throws on non-finite AudioParam values, like browsers do.
// What it cannot check (actual sound) is covered by test/audio-render.test.mjs in Chrome.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { AIRCRAFT } from '../src/core/aircraft/aircraft.js';
import { createAudio } from '../src/audio/audio.js';

// ---- Fake Web Audio ---------------------------------------------------------------------------
class FakeParam {
  constructor(v = 0) { this.value = v; this.events = 0; }
  #check(v) { if (!Number.isFinite(v)) throw new TypeError(`non-finite AudioParam value ${v}`); this.events++; }
  setTargetAtTime(v, t, tau) { this.#check(v); this.#check(t); this.#check(tau); }
  setValueAtTime(v, t) { this.#check(v); this.#check(t); }
  linearRampToValueAtTime(v, t) { this.#check(v); this.#check(t); }
  exponentialRampToValueAtTime(v, t) { this.#check(v); this.#check(t); }
  cancelScheduledValues() {}
}
class FakeNode {
  constructor(ctx) { this.ctx = ctx; ctx.created++; }
  connect(n) { return n; }
  disconnect() {}
}
class FakeSource extends FakeNode {
  start() { this.started = true; }
  stop() { if (this.onended) queueMicrotask(() => this.onended()); }
}
const instances = [];
class FakeAudioContext {
  constructor() {
    this.created = 0; this.currentTime = 0; this.sampleRate = 8000; this.state = 'suspended';
    this.resumed = 0; this.closed = false; this.destination = {};
    instances.push(this);
  }
  resume() { this.resumed++; this.state = 'running'; return Promise.resolve(); }
  close() { this.closed = true; this.state = 'closed'; return Promise.resolve(); }
  createGain() { const n = new FakeNode(this); n.gain = new FakeParam(1); return n; }
  createBiquadFilter() {
    const n = new FakeNode(this);
    n.frequency = new FakeParam(350); n.Q = new FakeParam(1); n.gain = new FakeParam(0); return n;
  }
  createOscillator() { const n = new FakeSource(this); n.frequency = new FakeParam(440); return n; }
  createBufferSource() { return new FakeSource(this); }
  createDynamicsCompressor() {
    const n = new FakeNode(this);
    for (const k of ['threshold', 'knee', 'ratio', 'attack', 'release']) n[k] = new FakeParam(0);
    return n;
  }
  createBuffer(ch, len) { const d = new Float32Array(len); return { getChannelData: () => d }; }
}

let saved;
beforeEach(() => { saved = globalThis.AudioContext; globalThis.AudioContext = FakeAudioContext; instances.length = 0; });
afterEach(() => { globalThis.AudioContext = saved; });

function state(def, over = {}) {
  return {
    tas: 50, groundSpeed: 0, onGround: false, surface: null, stallWarning: false, crashed: false,
    controls: { flaps: 0, flapsTarget: 0, gear: 1, gearDown: true },
    engine: { type: def.engine.type, running: true, rpm: 2300, n1: 0.8, thrust: 8000, power: 0.7 },
    ...over,
  };
}

for (const def of [AIRCRAFT.skylark, AIRCRAFT.swift]) {
  test(`${def.id}: every method is a safe no-op before start()`, () => {
    const a = createAudio(def);
    a.update(state(def), 1 / 60, 'external');
    a.onEvent({ type: 'touchdown', wheel: 'nose', sinkRate: 2 });
    a.onEvent({ type: 'crash', reason: 'x' });
    a.onEvent(undefined);
    a.setPaused(true);
    a.setVolume(0.5);
    a.dispose();
    assert.equal(instances.length, 0, 'no AudioContext created before start()');
  });

  test(`${def.id}: start() twice is harmless (one context, resumed)`, () => {
    const a = createAudio(def);
    a.start();
    const created = instances[0].created;
    a.start();
    assert.equal(instances.length, 1);
    assert.equal(instances[0].created, created, 'second start() builds nothing');
    assert.ok(instances[0].resumed >= 1);
    a.dispose();
  });

  test(`${def.id}: update() creates no nodes and tolerates garbage state`, () => {
    const a = createAudio(def);
    a.start();
    const ctx = instances[0];
    const before = ctx.created;
    for (let i = 0; i < 200; i++) {
      ctx.currentTime = i / 60;
      a.update(state(def, { tas: i, onGround: i % 2 === 0, surface: i % 3 ? 'grass' : 'runway', groundSpeed: i / 4 }),
        1 / 60, i % 2 ? 'cockpit' : 'external');
    }
    a.update({ tas: NaN, engine: { rpm: NaN, n1: Infinity, thrust: NaN, power: NaN }, controls: {} }, NaN, 'x');
    a.update(null, 0, undefined);
    assert.equal(ctx.created, before, 'no nodes created by update()');
    a.dispose();
  });

  test(`${def.id}: node budget stays within 40, even with a touchdown burst and a crash`, async () => {
    const a = createAudio(def);
    a.start();
    const ctx = instances[0];
    const persistent = ctx.created;
    // Three wheels touching down and the tail scraping twice in the same frame, then a crash, then
    // an overlapping second crash (splash). Nothing ends in between (the fake fires onended later).
    for (const wheel of ['left main', 'right main', 'nose']) a.onEvent({ type: 'touchdown', wheel, sinkRate: 3 });
    a.onEvent({ type: 'scrape', part: 'tail', speed: 4 });
    a.onEvent({ type: 'scrape', part: 'tail', speed: 4 });
    a.onEvent({ type: 'crash', reason: 'Gear collapsed', speed: 20 });
    a.onEvent({ type: 'crash', reason: 'Ditched in the water', speed: 20 });
    const total = ctx.created;
    console.log(`# ${def.id}: persistent nodes ${persistent}, worst case with one-shots ${total}`);
    assert.ok(persistent <= 30, `persistent ${persistent}`);
    assert.ok(total <= 40, `total ${total}`);
    a.dispose();
  });

  test(`${def.id}: scrape before touchdowns still leaves room for the crash`, () => {
    const a = createAudio(def);
    a.start();
    const ctx = instances[0];
    const persistent = ctx.created;
    a.onEvent({ type: 'scrape', part: 'tail', speed: 2 });
    for (const wheel of ['left main', 'right main', 'nose']) a.onEvent({ type: 'touchdown', wheel, sinkRate: 2 });
    const beforeCrash = ctx.created;
    a.onEvent({ type: 'crash', reason: 'The tail struck the ground hard', speed: 10 });
    assert.equal(ctx.created - beforeCrash, 3, 'the crash burst always plays');
    assert.ok(ctx.created <= 40, `total ${ctx.created} (persistent ${persistent})`);
    a.dispose();
  });

  test(`${def.id}: dispose() closes the context, later calls are no-ops, start() works again`, () => {
    const a = createAudio(def);
    a.setVolume(0.3);
    a.start();
    a.dispose();
    assert.equal(instances[0].closed, true);
    a.update(state(def), 1 / 60, 'external');
    a.onEvent({ type: 'crash', reason: 'x' });
    a.dispose();
    a.start();
    assert.equal(instances.length, 2, 'fresh context after dispose');
    a.dispose();
  });
}

test('crash events with any speed value never throw (B-0003a)', () => {
  for (const speed of [undefined, null, NaN, -5, 0, 5, 60, 1e9, Infinity, -Infinity, 'fast']) {
    const a = createAudio(AIRCRAFT.skylark);
    a.start();
    a.onEvent({ type: 'crash', reason: 'test', speed });
    a.dispose();
  }
});

test('scrape and splash events with odd values never throw (B-0003b)', () => {
  for (const speed of [undefined, null, NaN, -5, 0, 2, 5, 1e9, Infinity, -Infinity, 'fast']) {
    const a = createAudio(AIRCRAFT.swift);
    a.start();
    a.onEvent({ type: 'scrape', part: 'tail', speed });
    a.onEvent({ type: 'scrape' });
    a.onEvent({ type: 'crash', reason: 'Ditched in the water', speed });
    a.onEvent({ type: 'crash', reason: undefined, speed });
    a.onEvent({ type: 'unknown-event', speed });
    a.dispose();
  }
});

test('start() without Web Audio runs silently', () => {
  globalThis.AudioContext = undefined;
  const a = createAudio(AIRCRAFT.skylark);
  a.start();
  a.update(state(AIRCRAFT.skylark), 1 / 60, 'external');
  a.dispose();
});
