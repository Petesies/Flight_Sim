// Browser smoke test: serves the app, drives it in headless Chrome, captures screenshots and
// fails on any console error, page error or failed request.
// Usage: node tools/smoke.mjs [--gpu] [--headed] [--out smoke-output] [--chrome path]
//   --gpu  render on the real GPU (default is SwiftShader, which works everywhere but slowly)
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const out = resolve(root, opt('--out', 'smoke-output'));
const headed = args.includes('--headed');
const gpu = args.includes('--gpu');
const candidates = [
  opt('--chrome'), process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
].filter(Boolean);
const chrome = candidates.find((p) => existsSync(p));
if (!chrome) { console.error('No Chrome/Edge found. Pass --chrome <path>.'); process.exit(2); }
mkdirSync(out, { recursive: true });

const port = 8000 + Math.floor(Math.random() * 900);
const server = spawn(process.execPath, [join(root, 'server/serve.mjs'), '--port', String(port)], { stdio: 'pipe' });
await new Promise((r) => server.stdout.on('data', (d) => { if (String(d).includes('running')) r(); }));
const base = `http://localhost:${port}/`;

const problems = [];
const log = [];
const browser = await puppeteer.launch({
  executablePath: chrome, headless: !headed,
  args: ['--window-size=1280,720', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required',
    ...(gpu ? ['--enable-gpu', '--force-high-performance-gpu'] : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'])],
  defaultViewport: { width: 1280, height: 720 },
});
const page = await browser.newPage();
page.on('console', (m) => {
  const line = `[${m.type()}] ${m.text()}`;
  log.push(line);
  if (m.type() === 'error') problems.push(line);
});
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
page.on('requestfailed', (r) => problems.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`));
page.on('response', (r) => { if (r.status() >= 400) problems.push(`[http ${r.status()}] ${r.url()}`); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => { const p = join(out, `${name}.png`); await page.screenshot({ path: p }); return p; };
const state = () => page.evaluate(() => {
  const a = window.__aerie, s = a.sim?.state;
  return {
    mode: a.mode, view: a.cameraRig?.view, fps: a.fpsSmooth, errors: a.errors, tiles: a.terrain?.stats,
    s: s && { ias: s.ias, alt: s.altitude, agl: s.agl, gs: s.groundSpeed, onGround: s.onGround, crashed: s.crashed, reason: s.crashReason, thr: s.controls.throttle, heading: s.heading, pitch: s.pitch, roll: s.roll },
    cockpit: !!a.cockpit,
  };
});
const waitFor = async (pred, timeout = 60000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { const st = await state(); if (pred(st)) return st; await sleep(250); }
  throw new Error(`timeout waiting; last state ${JSON.stringify(await state())}`);
};
const results = {};
try {
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__aerie && window.__aerie.terrain, { timeout: 30000 });
  await sleep(6000);
  results.menu = { shot: await shot('01-menu'), state: await state() };

  // Flight 1: Skylark from the runway, morning.
  await page.evaluate(() => {
    localStorage.setItem('aerie.settings', JSON.stringify({ aircraft: 'skylark', start: 'runway', seed: 'aerie', time: 'morning', clouds: 'scattered', wind: 'light', viewDistance: 'medium' }));
  });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__aerie && window.__aerie.terrain, { timeout: 30000 });
  await page.click('[data-fly]');
  results.load1 = await waitFor((st) => st.mode === 'flying', 90000);
  await sleep(1500);
  results.cockpitRunway = { shot: await shot('02-skylark-cockpit-runway'), state: await state() };
  await page.keyboard.down('Shift'); await page.keyboard.press('KeyR'); await page.keyboard.up('Shift');
  await sleep(5000);
  results.takeoffRoll = { state: await state() };
  await page.keyboard.press('Digit2');
  await sleep(1500);
  results.chase = { shot: await shot('03-skylark-chase'), state: await state() };
  await page.keyboard.press('KeyM');
  await sleep(4000);
  results.map = { shot: await shot('04-map') };
  await page.keyboard.press('KeyM');
  await page.keyboard.press('F1');
  await sleep(500);
  results.help = { shot: await shot('05-help') };
  await page.keyboard.press('F1');

  // Flight 2: Swift in the air at dusk, orbit view.
  await page.keyboard.press('Escape');
  await sleep(500);
  await page.click('[data-ac=swift]');
  await page.click('[data-seg=start] [data-v=air]');
  await page.click('[data-seg=time] [data-v=dusk]');
  await page.click('[data-fly]');
  results.load2 = await waitFor((st) => st.mode === 'flying' && st.s && !st.s.onGround, 90000);
  await sleep(1500);
  results.swiftCockpit = { shot: await shot('06-swift-cockpit-dusk'), state: await state() };
  await page.keyboard.press('Digit3');
  await sleep(1500);
  results.swiftOrbit = { shot: await shot('07-swift-orbit-dusk'), state: await state() };
  // Night
  for (let k = 0; k < 4; k++) { await page.keyboard.press('KeyN'); await sleep(100); }
  await sleep(1500);
  results.night = { shot: await shot('08-swift-night'), state: await state() };
  const final = await state();
  if (final.errors.length) problems.push(...final.errors.map((e) => `[app] ${e}`));
} catch (err) {
  problems.push(`[smoke] ${err.stack || err}`);
  try { await shot('99-failure'); } catch { /* ignore */ }
} finally {
  writeFileSync(join(out, 'console.log'), log.join('\n'));
  writeFileSync(join(out, 'results.json'), JSON.stringify({ problems, results }, null, 2));
  await browser.close();
  server.kill();
}
console.log(JSON.stringify({ problems, summary: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.state ?? v])) }, null, 1));
process.exit(problems.length ? 1 : 0);
