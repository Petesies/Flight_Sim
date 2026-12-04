// Regenerates the README screenshots in docs/ by flying the real app in headless Chrome on the GPU.
// Usage: node tools/screenshots.mjs [--chrome path]
import { spawn } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const ci = args.indexOf('--chrome');
const chrome = [ci >= 0 ? args[ci + 1] : null, process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
].filter(Boolean).find((p) => existsSync(p));
if (!chrome) { console.error('No Chrome/Edge found. Pass --chrome <path>.'); process.exit(2); }
const out = join(root, 'docs');
mkdirSync(out, { recursive: true });

const port = 8000 + Math.floor(Math.random() * 900);
const server = spawn(process.execPath, [join(root, 'server/serve.mjs'), '--port', String(port)], { stdio: 'pipe' });
await new Promise((r) => server.stdout.on('data', (d) => { if (String(d).includes('running')) r(); }));
const browser = await puppeteer.launch({
  executablePath: chrome, headless: true,
  args: ['--window-size=1600,900', '--enable-gpu', '--ignore-gpu-blocklist', '--force-high-performance-gpu'],
  defaultViewport: { width: 1600, height: 900 },
});
const page = await browser.newPage();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fly(settings) {
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'load' });
  await page.evaluate((s) => localStorage.setItem('aerie.settings', JSON.stringify(s)), settings);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__aerie && window.__aerie.terrain, { timeout: 30000 });
  await page.click('[data-fly]');
  await page.waitForFunction(() => window.__aerie.mode === 'flying', { timeout: 90000 });
  await sleep(2500);
}
const shot = async (name) => { await page.screenshot({ path: join(out, name) }); console.log('wrote docs/' + name); };
const base = { seed: 'aerie', clouds: 'scattered', wind: 'calm', viewDistance: 'far', volume: 0 };

try {
  // Skylark climbing out in the chase view.
  await fly({ ...base, aircraft: 'skylark', start: 'air', time: 'morning' });
  await page.keyboard.press('Digit2');
  await page.keyboard.press('KeyH');
  await sleep(3000);
  await shot('chase.png');
  await page.keyboard.press('KeyH');

  // Skylark cockpit on the runway.
  await fly({ ...base, aircraft: 'skylark', start: 'runway', time: 'morning' });
  await sleep(1500);
  await shot('cockpit-skylark.png');
  await page.keyboard.press('KeyM');
  await sleep(4000);
  await shot('map.png');

  // Swift cockpit in the afternoon, and the orbit view at dusk.
  await fly({ ...base, aircraft: 'swift', start: 'air', time: 'afternoon' });
  await sleep(1500);
  await shot('cockpit-swift.png');
  await fly({ ...base, aircraft: 'swift', start: 'approach', time: 'dusk' });
  await page.keyboard.press('Digit3');
  await page.keyboard.press('KeyH');
  await sleep(2500);
  await shot('dusk-approach.png');
} finally {
  await browser.close();
  server.kill();
}
