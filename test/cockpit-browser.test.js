// Browser checks for the cockpit in headless Chrome (opt-in: needs Chrome, takes ~20 s).
//
//   COCKPIT_BROWSER=1 node --test test/cockpit-browser.test.js
//
// Skipped under a plain `node --test test/`. Loads tools/cockpit-preview.html for each aircraft and
// checks: no console errors, the draw-call and update-time budgets, control directions on the real
// meshes, needle angles matching the tested pure mapping, and no GPU resource leak on dispose.
// Evidence (screenshots, console log, stats JSON) goes to smoke-output/cockpit/ (gitignored).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { getAircraft } from '../src/core/aircraft/aircraft.js';
import { createDialSpecs, dialAngle } from '../src/cockpit/readings.js';

const ENABLED = process.env.COCKPIT_BROWSER === '1';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'smoke-output', 'cockpit');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BUDGET = { drawCalls: 120, updateMs: 1.5 };

let server, browser, page, base;
const consoleLog = [];

async function setup() {
  await mkdir(OUT, { recursive: true });
  server = spawn(process.execPath, [join(ROOT, 'server', 'serve.mjs'), '--port', '8280'], { cwd: ROOT });
  base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start')), 10000);
    server.stdout.on('data', (d) => {
      const m = /http:\/\/localhost:(\d+)\//.exec(String(d));
      if (m) { clearTimeout(timer); resolve(`http://localhost:${m[1]}`); }
    });
    server.on('exit', (code) => reject(new Error(`server exited ${code}`)));
  });
  const puppeteer = (await import('puppeteer-core')).default;
  browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('console', (m) => consoleLog.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => consoleLog.push(`[pageerror] ${e.message}`));
  page.on('requestfailed', (r) => consoleLog.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => { if (r.status() >= 400) consoleLog.push(`[http ${r.status()}] ${r.url()}`); });
}

async function teardown() {
  if (browser) await browser.close();
  if (server) server.kill();
}

const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);
const P = (expr, ...args) => page.evaluate(expr, ...args);

async function load(query) {
  await page.goto(`${base}/tools/cockpit-preview.html?${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__cockpitPreview?.ready === true, { timeout: 15000 });
}

/** Set a state override, render one frame, return probes. */
async function poseProbe(override, names) {
  return P((o, n) => {
    const p = window.__cockpitPreview;
    p.setOverride(o); p.renderOnce();
    const out = {};
    for (const k of n) out[k] = p.probe(k);
    return out;
  }, override, names);
}

test('cockpit in headless Chrome', { skip: !ENABLED && 'set COCKPIT_BROWSER=1' }, async (top) => {
  await setup();
  const results = {};
  try {
    for (const id of ['skylark', 'swift']) {
      await top.test(`${id}: loads, renders, and stays within budget`, async () => {
        await load(`aircraft=${id}&t=37&ui=0`);
        await new Promise((r) => setTimeout(r, 2500)); // let ~2 s of frames run for timing stats
        const s = await P(() => window.__cockpitPreview.stats());
        results[id] = s;
        await page.screenshot({ path: join(OUT, `${id}.png`) });
        assert.ok(s.calls > 10, `cockpit renders something: ${s.calls} calls`);
        assert.ok(s.calls <= BUDGET.drawCalls, `draw calls ${s.calls} <= ${BUDGET.drawCalls}`);
        assert.ok(s.frames >= 30, `enough frames timed: ${s.frames}`);
        assert.ok(s.updateMsMean <= BUDGET.updateMs, `mean update ${s.updateMsMean} ms <= ${BUDGET.updateMs}`);
        assert.ok(s.updateMsP95 <= BUDGET.updateMs, `p95 update ${s.updateMsP95} ms <= ${BUDGET.updateMs}`);
      });

      await top.test(`${id}: panel close-up with warning lamps lit`, async () => {
        // t chosen so the fake state has the stall warning (and Skylark parking brake / Swift gear) active.
        const view = id === 'skylark' ? 't=8&tilt=31&fov=30' : 't=12&tilt=34&fov=40';
        await load(`aircraft=${id}&${view}&ui=0`);
        await new Promise((r) => setTimeout(r, 500));
        const lit = await P(() => window.__cockpitPreview.state);
        assert.equal(lit.stallWarning, true, 'stall warning active in the chosen frame');
        await page.screenshot({ path: join(OUT, `${id}-panel.png`) });
      });

      await top.test(`${id}: night lighting renders`, async () => {
        await load(`aircraft=${id}&t=37&ui=0&night=1`);
        await new Promise((r) => setTimeout(r, 500));
        await page.screenshot({ path: join(OUT, `${id}-night.png`) });
      });

      await top.test(`${id}: needles match the pure mapping`, async () => {
        const def = getAircraft(id), specs = createDialSpecs(def);
        const rot = await P(() => {
          const p = window.__cockpitPreview;
          p.setOverride({ ias: 100 * 0.514444, altitude: 3250 * 0.3048, verticalSpeed: 0, heading: 90 });
          p.renderOnce();
          return { asi: p.rotation('airspeed-needle'), card: p.rotation('heading-card') };
        });
        close(rot.asi[2], -dialAngle(specs.airspeed, 100), 1e-4, 'ASI needle at 100 kt');
        close(rot.card[2], 90 * Math.PI / 180, 1e-9, 'heading card at 090');
      });

      await top.test(`${id}: controls move the right way`, async () => {
        const neutral = { controls: { elevator: 0, aileron: 0, rudder: 0, throttle: 0 } };
        const names = id === 'skylark'
          ? ['yoke-left', 'yoke-left-grip-right', 'pedal-left', 'pedal-right', 'throttle']
          : ['stick-top', 'throttle-top', 'pedal-left', 'pedal-right'];
        const n = await poseProbe(neutral, names);
        const pull = await poseProbe({ controls: { elevator: 1, aileron: 0, rudder: 0, throttle: 0 } }, names);
        const right = await poseProbe({ controls: { elevator: 0, aileron: 1, rudder: 0, throttle: 0 } }, names);
        const rudder = await poseProbe({ controls: { elevator: 0, aileron: 0, rudder: 1, throttle: 0 } }, names);
        const full = await poseProbe({ controls: { elevator: 0, aileron: 0, rudder: 0, throttle: 1 } }, names);
        if (id === 'skylark') {
          assert.ok(pull['yoke-left'][2] > n['yoke-left'][2] + 0.05, 'pull: yoke aft (+z)');
          assert.ok(right['yoke-left-grip-right'][1] < n['yoke-left-grip-right'][1] - 0.02, 'roll right: right grip goes down (clockwise)');
          assert.ok(full.throttle[2] < n.throttle[2] - 0.03, 'full throttle: knob pushed in (-z)');
        } else {
          assert.ok(pull['stick-top'][2] > n['stick-top'][2] + 0.05, 'pull: stick top aft (+z)');
          assert.ok(right['stick-top'][0] > n['stick-top'][0] + 0.05, 'roll right: stick top right (+x)');
          assert.ok(full['throttle-top'][2] < n['throttle-top'][2] - 0.05, 'full throttle: lever top forward (-z)');
        }
        assert.ok(rudder['pedal-right'][2] < n['pedal-right'][2] - 0.02, 'right rudder: right pedal forward');
        assert.ok(rudder['pedal-left'][2] > n['pedal-left'][2] + 0.02, 'right rudder: left pedal aft');
        await P(() => window.__cockpitPreview.setOverride(null));
      });
    }

    await top.test('dispose frees GPU resources (switching aircraft does not leak)', async () => {
      await load('aircraft=skylark&t=10&ui=0');
      const m = await P(async () => {
        const p = window.__cockpitPreview, out = [];
        for (const id of ['skylark', 'swift', 'skylark', 'swift', 'skylark']) {
          p.setAircraft(id); p.renderOnce();
          out.push(p.memory());
        }
        return out;
      });
      results.memory = m;
      assert.deepEqual(m[2], m[0], 'skylark -> swift -> skylark returns to the same counts');
      assert.deepEqual(m[4], m[2], 'no growth on repeated switching');
    });

    await top.test('no console errors or warnings', () => {
      // SwiftShader logs a 'GPU stall due to ReadPixels' performance note when a screenshot reads the
      // framebuffer. That comes from the test harness, not the page, so it is the one message ignored.
      const harness = /GL Driver Message .*GPU stall due to ReadPixels/;
      const bad = consoleLog.filter((l) => /^\[(error|warn|warning|pageerror|requestfailed|http)/.test(l) && !harness.test(l));
      assert.deepEqual(bad, []);
    });
  } finally {
    await writeFile(join(OUT, 'preview-console.log'), `# ${new Date().toISOString()} ${base}/tools/cockpit-preview.html\n${consoleLog.join('\n')}\n`);
    await writeFile(join(OUT, 'stats.json'), JSON.stringify(results, null, 2));
    await teardown();
  }
});
