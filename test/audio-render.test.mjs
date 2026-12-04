// Render checks for the audio graph in headless Chrome (opt-in: needs Chrome and takes ~10 s).
//
//   AUDIO_RENDER=1 node --test test/audio-render.test.mjs
//
// Skipped under a plain `node --test test/`. Nobody can listen during review, so instead of "by ear"
// this renders each sound with an OfflineAudioContext and checks measurable facts: pitch (Goertzel
// scan), RMS levels, high-frequency energy, silence after crash and pause, no NaN and no clipping.
// It also loads tools/audio-preview.html, drives it, and records its console.
// Evidence goes to smoke-output/audio/ (gitignored).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ENABLED = process.env.AUDIO_RENDER === '1';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'smoke-output', 'audio');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

let server, browser, page, base;
const consoleLog = [];
let results;

async function setup() {
  await mkdir(OUT, { recursive: true });
  // Start the dev server on a free-ish port (it moves up if the port is taken) and read its URL.
  server = spawn(process.execPath, [join(ROOT, 'server', 'serve.mjs'), '--port', '8180'], { cwd: ROOT });
  base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start')), 10000);
    server.stdout.on('data', (d) => {
      const m = /http:\/\/localhost:(\d+)\//.exec(String(d));
      if (m) { clearTimeout(timer); resolve(`http://localhost:${m[1]}`); }
    });
    server.on('exit', (code) => reject(new Error(`server exited ${code}`)));
  });
  const puppeteer = (await import('puppeteer-core')).default;
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--mute-audio'] });
  page = await browser.newPage();
  page.on('console', (m) => consoleLog.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => consoleLog.push(`[pageerror] ${e.message}`));
  page.on('requestfailed', (r) => consoleLog.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => { if (r.status() >= 400) consoleLog.push(`[http ${r.status()}] ${r.url()}`); });
}

async function teardown() {
  if (browser) await browser.close();
  if (server) server.kill();
}

test('audio render checks (headless Chrome)', { skip: !ENABLED && 'set AUDIO_RENDER=1' }, async (top) => {
  await setup();
  try {
    await previewPage(top);
    await offlineRenders(top);
  } finally {
    await teardown();
  }
});

// ---- 1. The preview page --------------------------------------------------------------------
async function previewPage(top) { await top.test('preview page loads, plays every sound, and logs no console errors', async () => {
  const url = `${base}/tools/audio-preview.html`;
  consoleLog.push(`# ${new Date().toISOString()} ${url}`);
  await page.goto(url, { waitUntil: 'networkidle0' });
  await page.click('#start'); // the user gesture
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const check = (id) => page.$eval(id, (el) => { el.checked = !el.checked; el.dispatchEvent(new Event('change')); });
  const select = (id, v) => page.select(id, v);
  for (const aircraft of ['skylark', 'swift']) {
    await select('#aircraft', aircraft);
    await pause(300);
    await check('#onGround'); await select('#surface', 'grass'); await pause(200);
    await check('#stall'); await check('#flapsMoving'); await check('#gearMoving'); await pause(200);
    await select('#view', 'cockpit'); await pause(200);
    await page.click('#touchdown'); await pause(200);
    await page.click('#scrape'); await pause(300);
    await check('#paused'); await pause(200); await check('#paused');
    await page.click('#crash'); await pause(400);
    await page.click('#reset'); await pause(200);
    await page.click('#splash'); await pause(400);
    await page.click('#reset');
    await check('#onGround'); await check('#stall'); await check('#flapsMoving'); await check('#gearMoving');
    await select('#view', 'external');
  }
  const status = await page.$eval('#status', (el) => el.textContent);
  const ctxState = await page.evaluate(() => 'AudioContext' in window);
  consoleLog.push(`# status after drive: ${status}; AudioContext available: ${ctxState}`);
  await writeFile(join(OUT, 'preview-console.log'), consoleLog.join('\n') + '\n');
  const bad = consoleLog.filter((l) => /^\[(error|pageerror|requestfailed|http)/.test(l));
  assert.deepEqual(bad, [], 'no console errors, page errors or failed requests');
}); }

// ---- 2. Offline renders ---------------------------------------------------------------------
async function offlineRenders(top) { await top.test('offline renders', async (t) => {
  results = await page.evaluate(renderAll);
  await writeFile(join(OUT, 'render-results.json'), JSON.stringify(results, null, 2) + '\n');

  await t.test('no NaN and no clipping (peak <= 1) in any render', () => {
    for (const [name, r] of Object.entries(results.renders)) {
      assert.equal(r.nan, 0, `${name}: NaN samples`);
      assert.ok(r.peak <= 1, `${name}: peak ${r.peak}`);
    }
  });

  await t.test('piston fundamental is rpm/60 x 2 Hz', () => {
    for (const r of results.piston) {
      assert.ok(Math.abs(r.peakHz - r.expectedHz) <= 1.5, `rpm ${r.rpm}: peak ${r.peakHz} Hz, expected ${r.expectedHz}`);
    }
  });

  await t.test('piston engine off is silent apart from the windmill whir', () => {
    assert.ok(results.pistonOff.stoppedRms < 1e-4, `stopped prop rms ${results.pistonOff.stoppedRms}`);
    assert.ok(results.pistonOff.windmillRms > 1e-3, `windmill rms ${results.pistonOff.windmillRms}`);
  });

  await t.test('jet whine pitch tracks n1 and roar tracks thrust', () => {
    const [lo, hi] = results.jet.whine;
    assert.ok(Math.abs(lo.peakHz - lo.expectedHz) <= 3, `n1 ${lo.n1}: ${lo.peakHz} vs ${lo.expectedHz}`);
    assert.ok(Math.abs(hi.peakHz - hi.expectedHz) <= 3, `n1 ${hi.n1}: ${hi.peakHz} vs ${hi.expectedHz}`);
    assert.ok(results.jet.roarFull > results.jet.roarIdle * 1.5, JSON.stringify(results.jet));
  });

  await t.test('wind RMS rises with tas', () => {
    const w = results.wind;
    for (let i = 1; i < w.length; i++) assert.ok(w[i].rms > w[i - 1].rms, JSON.stringify(w));
  });

  await t.test('cockpit view has less high-frequency energy than external', () => {
    const v = results.view;
    assert.ok(v.cockpitHf < v.externalHf * 0.25, JSON.stringify(v));
  });

  await t.test('stall warning: Skylark horn is steady, Swift beeps', () => {
    const s = results.stall;
    assert.ok(s.skylark.rms > 1e-3 && s.swift.rms > 1e-3, JSON.stringify(s));
    assert.ok(s.skylark.envMin / s.skylark.envMax > 0.7, `skylark steady ${JSON.stringify(s.skylark)}`);
    assert.ok(s.swift.envMin / s.swift.envMax < 0.1, `swift beeps ${JSON.stringify(s.swift)}`);
    assert.ok(s.off < 1e-4, `no horn without stallWarning: ${s.off}`);
  });

  await t.test('ground rumble scales with groundSpeed and grass sounds different', () => {
    const g = results.ground;
    assert.ok(g.runwayFast > g.runwaySlow, JSON.stringify(g));
    assert.ok(g.airborne < 1e-4, JSON.stringify(g));
    assert.ok(g.grassCentroid > g.runwayCentroid * 1.3, JSON.stringify(g));
  });

  await t.test('touchdown one-shot scales with sinkRate', () => {
    const d = results.touchdown;
    assert.ok(d.soft > 1e-3 && d.hard > d.soft, JSON.stringify(d));
  });

  await t.test('motor whirr only while flaps/gear move', () => {
    const m = results.motor;
    assert.ok(m.moving > 1e-3 && m.still < 1e-4, JSON.stringify(m));
  });

  await t.test('silence after crash and after pause; crash burst is heard first', () => {
    const c = results.crash;
    assert.ok(c.before > 1e-2, JSON.stringify(c));
    // Gain staging: normal cruise should sit well below the limiter (threshold -6 dBFS = 0.5 at its input,
    // 0.425 at the output after OUTPUT_HEADROOM). Filtered noise has a crest factor of about 3.5, so rare
    // peaks may brush the threshold; that is what the limiter is for. RMS is the meaningful check.
    assert.ok(c.before < 0.15, `cruise RMS leaves headroom (< -16.5 dBFS): ${JSON.stringify(c)}`);
    assert.ok(c.beforePeak < 0.6, `cruise peaks well below full scale: ${JSON.stringify(c)}`);
    assert.ok(c.burst > c.before * 1.5, `burst louder than before: ${JSON.stringify(c)}`);
    assert.ok(c.after < 1e-3, `silent after crash: ${JSON.stringify(c)}`);
    const p = results.pause;
    assert.ok(p.before > 1e-2 && p.after < 1e-3, JSON.stringify(p));
    assert.ok(p.resumed > 1e-2, `sound returns after unpause: ${JSON.stringify(p)}`);
  });

  await t.test('crash burst: faster impacts are louder and longer (B-0003a)', () => {
    const c = results.crashSpeed;
    for (let i = 1; i < c.length; i++) {
      assert.ok(c[i].level > c[i - 1].level, `level rises ${JSON.stringify(c)}`);
      assert.ok(c[i].length > c[i - 1].length, `length rises ${JSON.stringify(c)}`);
    }
    const at = (v) => c.find((x) => x.speed === v);
    assert.ok(at(60).level > at(5).level * 2, `60 m/s clearly louder than 5 m/s: ${JSON.stringify(c)}`);
    assert.ok(at(60).length > at(5).length * 2, `60 m/s clearly longer than 5 m/s: ${JSON.stringify(c)}`);
  });

  await t.test('tail scrape: audible, short, louder when harder (B-0003b)', () => {
    const s = results.scrape;
    for (const x of s) {
      assert.ok(x.level > 5e-3, `audible ${JSON.stringify(x)}`);
      assert.ok(x.length <= 0.8, `short ${JSON.stringify(x)}`);
    }
    for (let i = 1; i < s.length; i++) assert.ok(s[i].level > s[i - 1].level, `louder with speed ${JSON.stringify(s)}`);
  });

  await t.test('water splash is spectrally duller than the impact burst at the same speed (B-0003b)', () => {
    for (const x of results.splash) {
      assert.ok(x.splashCentroid < x.impactCentroid * 0.5, `centroid ${JSON.stringify(x)}`);
      assert.ok(x.splashHf < x.impactHf * 0.05, `high-frequency energy ${JSON.stringify(x)}`);
      assert.ok(x.splashLevel > 1e-2, `the splash is still clearly audible ${JSON.stringify(x)}`);
    }
  });
}); }

// Runs inside the page. Everything it needs is imported from the served modules.
async function renderAll() {
  const { createAudioGraph } = await import('/src/audio/graph.js');
  const M = await import('/src/audio/mapping.js');
  const { AIRCRAFT } = await import('/src/core/aircraft/aircraft.js');
  const SR = 48000;
  const SKY = AIRCRAFT.skylark, SWIFT = AIRCRAFT.swift;
  const renders = {};

  const baseState = (def) => ({
    tas: 0, groundSpeed: 0, onGround: false, surface: null, stallWarning: false, crashed: false,
    controls: { flaps: 0, flapsTarget: 0, gear: 1, gearDown: true },
    engine: { type: def.engine.type, running: false, rpm: 0, n1: 0, thrust: 0, power: 0 },
  });
  const merge = (a, b) => {
    const o = { ...a };
    for (const [k, v] of Object.entries(b || {})) o[k] = v && typeof v === 'object' ? { ...a[k], ...v } : v;
    return o;
  };

  /** Render `seconds` of `def` with a list of [time, stateOverrides, view, extra(graph, when)] steps. */
  async function render(name, def, seconds, steps) {
    const ctx = new OfflineAudioContext(1, Math.round(SR * seconds), SR);
    const g = createAudioGraph(ctx, def);
    const p = M.createParams();
    for (const [when, over, view = 'external', extra] of steps) {
      if (over) g.apply(M.computeParams(merge(baseState(def), over), def, view, p), when);
      if (extra) extra(g, when);
    }
    const data = (await ctx.startRendering()).getChannelData(0);
    let peak = 0, nan = 0;
    for (const x of data) { if (Number.isNaN(x)) nan++; else if (Math.abs(x) > peak) peak = Math.abs(x); }
    renders[name] = { peak: +peak.toFixed(4), nan, nodes: g.persistentNodes };
    return data;
  }
  const rms = (d, t0, t1) => {
    const a = Math.floor(t0 * SR), b = Math.floor(t1 * SR);
    let s = 0;
    for (let i = a; i < b; i++) s += d[i] * d[i];
    return Math.sqrt(s / (b - a));
  };
  /** Goertzel power at frequency f over [t0, t1). */
  const power = (d, f, t0, t1) => {
    const a = Math.floor(t0 * SR), b = Math.floor(t1 * SR);
    const w = (2 * Math.PI * f) / SR, c = 2 * Math.cos(w);
    let s1 = 0, s2 = 0;
    for (let i = a; i < b; i++) { const s0 = d[i] + c * s1 - s2; s2 = s1; s1 = s0; }
    return (s1 * s1 + s2 * s2 - c * s1 * s2) / ((b - a) * (b - a));
  };
  const peakFreq = (d, lo, hi, step, t0, t1) => {
    let best = lo, bestP = -1;
    for (let f = lo; f <= hi; f += step) { const pw = power(d, f, t0, t1); if (pw > bestP) { bestP = pw; best = f; } }
    return best;
  };
  const hfEnergy = (d, t0, t1) => { let s = 0; for (let f = 3000; f <= 9000; f += 250) s += power(d, f, t0, t1); return s; };
  const centroid = (d, t0, t1) => {
    let num = 0, den = 0;
    for (let f = 40; f <= 4000; f += 20) { const pw = power(d, f, t0, t1); num += f * pw; den += pw; }
    return num / den;
  };
  const centroidWide = (d, t0, t1) => {
    let num = 0, den = 0;
    for (let f = 40; f <= 10000; f += 40) { const pw = power(d, f, t0, t1); num += f * pw; den += pw; }
    return num / den;
  };
  /** Seconds from t0 until the 20 ms envelope last exceeds -40 dB of its loudest window. */
  const soundLength = (d, t0, t1) => {
    const win = 0.02, env = [];
    for (let t = t0; t + win <= t1; t += win) env.push([t, rms(d, t, t + win)]);
    const loudest = Math.max(...env.map((e) => e[1]));
    let lastAbove = t0;
    for (const [t, r] of env) if (r > loudest * 0.01) lastAbove = t + win;
    return lastAbove - t0;
  };
  const envelope = (d, t0, t1, win = 0.02) => {
    let mn = Infinity, mx = 0;
    for (let t = t0; t + win <= t1; t += win) { const r = rms(d, t, t + win); mn = Math.min(mn, r); mx = Math.max(mx, r); }
    return { envMin: mn, envMax: mx };
  };
  const r6 = (x) => +x.toPrecision(4);
  const peakOf = (d, t0, t1) => { let m = 0; for (let i = Math.floor(t0 * SR); i < Math.floor(t1 * SR); i++) m = Math.max(m, Math.abs(d[i])); return m; };

  const out = { renders };

  // Piston pitch at three rpm settings (no wind, so the engine is alone).
  out.piston = [];
  for (const rpm of [1200, 2000, 2700]) {
    const d = await render(`piston ${rpm} rpm`, SKY, 2, [[0, { engine: { running: true, rpm, power: 0.6 } }]]);
    out.piston.push({ rpm, expectedHz: r6(M.firingFrequency(rpm)), peakHz: r6(peakFreq(d, 10, 300, 0.25, 1, 2)) });
  }
  {
    const stopped = await render('piston stopped', SKY, 1.5, [[0, { engine: { running: false, rpm: 0 } }]]);
    const windmill = await render('piston windmilling', SKY, 1.5, [[0, { engine: { running: false, rpm: 1100 } }]]);
    out.pistonOff = { stoppedRms: r6(rms(stopped, 0.5, 1.5)), windmillRms: r6(rms(windmill, 0.5, 1.5)) };
  }

  // Jet whine pitch and roar level.
  out.jet = { whine: [] };
  for (const n1 of [0.6, 1.0]) {
    const d = await render(`jet n1 ${n1}`, SWIFT, 2, [[0, { engine: { running: true, n1, thrust: 0.2 * SWIFT.engine.maxThrust } }]]);
    const p = M.computeParams(merge(baseState(SWIFT), { engine: { running: true, n1 } }), SWIFT, 'external', M.createParams());
    out.jet.whine.push({ n1, expectedHz: r6(p.whineFreq), peakHz: r6(peakFreq(d, p.whineFreq - 200, p.whineFreq + 200, 1, 1, 2)) });
  }
  {
    const idle = await render('jet roar idle', SWIFT, 1.5, [[0, { engine: { running: true, n1: 0, thrust: 0.06 * SWIFT.engine.maxThrust } }]]);
    const full = await render('jet roar full', SWIFT, 1.5, [[0, { engine: { running: true, n1: 0, thrust: SWIFT.engine.maxThrust } }]]);
    out.jet.roarIdle = r6(rms(idle, 0.5, 1.5)); out.jet.roarFull = r6(rms(full, 0.5, 1.5));
  }

  // Wind vs tas (engine off and stopped).
  out.wind = [];
  for (const tas of [15, 40, 70]) {
    const d = await render(`wind tas ${tas}`, SKY, 1.5, [[0, { tas }]]);
    out.wind.push({ tas, rms: r6(rms(d, 0.7, 1.5)) });
  }

  // Cockpit vs external high-frequency energy, same state.
  {
    const st = { tas: 60, engine: { running: true, rpm: 2400, power: 0.8 } };
    const ext = await render('view external', SKY, 1.5, [[0, st, 'external']]);
    const cock = await render('view cockpit', SKY, 1.5, [[0, st, 'cockpit']]);
    out.view = { externalHf: hfEnergy(ext, 0.8, 1.5), cockpitHf: hfEnergy(cock, 0.8, 1.5),
      externalRms: r6(rms(ext, 0.8, 1.5)), cockpitRms: r6(rms(cock, 0.8, 1.5)) };
    out.view.ratio = r6(out.view.cockpitHf / out.view.externalHf);
  }

  // Stall warning.
  {
    const sky = await render('stall skylark', SKY, 1.5, [[0, { stallWarning: true }]]);
    const swift = await render('stall swift', SWIFT, 1.5, [[0, { stallWarning: true }]]);
    const off = await render('stall off', SKY, 1, [[0, {}]]);
    const es = envelope(sky, 0.5, 1.5), ew = envelope(swift, 0.5, 1.5);
    out.stall = {
      skylark: { rms: r6(rms(sky, 0.5, 1.5)), envMin: r6(es.envMin), envMax: r6(es.envMax) },
      swift: { rms: r6(rms(swift, 0.5, 1.5)), envMin: r6(ew.envMin), envMax: r6(ew.envMax) },
      off: r6(rms(off, 0.3, 1)),
    };
  }

  // Ground roll.
  {
    const slow = await render('runway slow', SKY, 1.5, [[0, { onGround: true, surface: 'runway', groundSpeed: 8 }]]);
    const fast = await render('runway fast', SKY, 1.5, [[0, { onGround: true, surface: 'runway', groundSpeed: 30 }]]);
    const grass = await render('grass fast', SKY, 1.5, [[0, { onGround: true, surface: 'grass', groundSpeed: 30 }]]);
    const air = await render('airborne gs', SKY, 1.5, [[0, { onGround: false, groundSpeed: 30 }]]);
    out.ground = {
      runwaySlow: r6(rms(slow, 0.5, 1.5)), runwayFast: r6(rms(fast, 0.5, 1.5)), airborne: r6(rms(air, 0.5, 1.5)),
      runwayCentroid: r6(centroid(fast, 0.5, 1.5)), grassCentroid: r6(centroid(grass, 0.5, 1.5)),
    };
  }

  // Touchdown one-shots (silent background), measured over 0.3 s after the event.
  {
    const td = (sink) => (g, when) => g.touchdown(M.touchdownParams(sink), when);
    const soft = await render('touchdown soft', SKY, 1.5, [[0, {}], [0.5, null, 'external', td(0.5)]]);
    const hard = await render('touchdown hard', SKY, 1.5, [[0, {}], [0.5, null, 'external', td(4)]]);
    out.touchdown = { soft: r6(rms(soft, 0.5, 0.8)), hard: r6(rms(hard, 0.5, 0.8)) };
  }

  // Flap / gear motor.
  {
    const moving = await render('motor moving', SWIFT, 1, [[0, { controls: { gear: 0.5, gearDown: false } }]]);
    const still = await render('motor still', SWIFT, 1, [[0, { controls: { gear: 0, gearDown: false } }]]);
    out.motor = { moving: r6(rms(moving, 0.4, 1)), still: r6(rms(still, 0.4, 1)) };
  }

  // Crash: engine and wind running at 50 m/s, crash at 1.0 s with that impact speed.
  {
    const st = { tas: 50, engine: { running: true, rpm: 2400, power: 0.8 } };
    const d = await render('crash', SKY, 5, [
      [0, st],
      [1.0, { ...st, crashed: true, engine: { running: false, rpm: 0, power: 0 } }, 'external',
        (g, when) => g.crash(M.crashParams(50), when)],
    ]);
    out.crash = { beforePeak: r6(peakOf(d, 0.5, 1.0)), before: r6(rms(d, 0.5, 1.0)), burst: r6(rms(d, 1.0, 1.2)), after: r6(rms(d, 4.0, 5.0)) };
  }

  // Crash burst alone (silent background) at several impact speeds, crash at 0.2 s.
  // level = RMS of the first 0.3 s; length = time from impact until the 20 ms envelope last
  // exceeds -40 dB relative to its loudest window.
  out.crashSpeed = [];
  for (const speed of [5, 30, 60, 100]) {
    const d = await render(`crash alone ${speed} m/s`, SKY, 4, [[0, {}], [0.2, null, 'external', (g, when) => g.crash(M.crashParams(speed), when)]]);
    const win = 0.02, env = [];
    for (let t = 0.2; t + win <= 4; t += win) env.push([t, rms(d, t, t + win)]);
    const loudest = Math.max(...env.map((e) => e[1]));
    let lastAbove = 0.2;
    for (const [t, r] of env) if (r > loudest * 0.01) lastAbove = t + win;
    out.crashSpeed.push({ speed, level: r6(rms(d, 0.2, 0.5)), peak: r6(peakOf(d, 0.2, 4)), length: r6(lastAbove - 0.2) });
  }

  // B-0003b: tail scrape alone at several skid sink speeds, scrape at 0.2 s.
  out.scrape = [];
  for (const speed of [0.5, 1.5, 4]) {
    const d = await render(`scrape ${speed} m/s`, SKY, 1.5, [[0, {}], [0.2, null, 'external', (g, when) => g.scrape(M.scrapeParams(speed), when)]]);
    const len = soundLength(d, 0.2, 1.5);
    out.scrape.push({ speed, level: r6(rms(d, 0.2, 0.2 + Math.max(len, 0.05))), length: r6(len), peak: r6(peakOf(d, 0.2, 1.5)) });
  }

  // B-0003b: water splash vs impact burst at the same speed, each alone, at 0.2 s. Spectra over the first 0.5 s.
  out.splash = [];
  for (const speed of [10, 30, 60]) {
    const imp = await render(`impact ${speed} m/s`, SKY, 3, [[0, {}], [0.2, null, 'external', (g, when) => g.crash(M.crashParams(speed), when)]]);
    const spl = await render(`splash ${speed} m/s`, SKY, 3, [[0, {}], [0.2, null, 'external',
      (g, when) => g.crash(M.crashSoundParams({ type: 'crash', reason: 'Ditched in the water', speed }), when)]]);
    out.splash.push({
      speed,
      impactCentroid: r6(centroidWide(imp, 0.2, 0.7)), splashCentroid: r6(centroidWide(spl, 0.2, 0.7)),
      impactHf: hfEnergy(imp, 0.2, 0.7), splashHf: hfEnergy(spl, 0.2, 0.7),
      impactLevel: r6(rms(imp, 0.2, 0.7)), splashLevel: r6(rms(spl, 0.2, 0.7)),
      impactLength: r6(soundLength(imp, 0.2, 3)), splashLength: r6(soundLength(spl, 0.2, 3)),
    });
  }

  // Pause at 1.0 s, unpause at 2.5 s.
  {
    const st = { tas: 50, engine: { running: true, rpm: 2400, power: 0.8 } };
    const d = await render('pause', SKY, 3.5, [
      [0, st],
      [1.0, null, 'external', (g, when) => g.setPaused(true, when)],
      [2.5, null, 'external', (g, when) => g.setPaused(false, when)],
    ]);
    out.pause = { before: r6(rms(d, 0.5, 1.0)), after: r6(rms(d, 1.8, 2.5)), resumed: r6(rms(d, 3.0, 3.5)) };
  }

  // Stress: everything on at once, plus a touchdown burst and a crash, to look for clipping.
  {
    const loud = (def) => ({
      tas: def.limits.vne, groundSpeed: 60, onGround: true, surface: 'grass', stallWarning: true,
      controls: { flaps: 0.5, flapsTarget: 1, gear: 0.5, gearDown: false },
      engine: { running: true, rpm: def.engine.maxRpm || 0, n1: 1.05, thrust: def.engine.maxThrust || 0, power: 1 },
    });
    for (const def of [SKY, SWIFT]) {
      await render(`stress ${def.id}`, def, 3, [
        [0, loud(def)],
        [1.0, null, 'external', (g, when) => {
          g.scrape(M.scrapeParams(5), when);
          for (let i = 0; i < 3; i++) g.touchdown(M.touchdownParams(5), when);
        }],
        [2.0, null, 'external', (g, when) => g.crash(M.crashParams(100), when)], // the loudest crash
      ]);
      await render(`stress splash ${def.id}`, def, 3, [
        [0, loud(def)],
        [1.0, null, 'external', (g, when) => g.scrape(M.scrapeParams(5), when)],
        [1.0, { ...loud(def), crashed: true }, 'external',
          (g, when) => g.crash(M.crashSoundParams({ type: 'crash', reason: 'Ditched in the water', speed: 100 }), when)],
      ]);
    }
  }
  return out;
}
