// Render a top-down biome/height map of the world to a PNG, for checking terrain design.
// Usage: node tools/worldmap.mjs [seed] [sizeKm] [pixels] [out.png]
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { createWorld, BIOME_COLORS, BIOME } from '../src/core/world/world.js';
import { townsNear } from '../src/core/world/features.js';

const seed = Number(process.argv[2] ?? 1);
const sizeKm = Number(process.argv[3] ?? 120);
const px = Number(process.argv[4] ?? 512);
const out = process.argv[5] ?? 'worldmap.png';

const world = createWorld(seed);
const half = sizeKm * 500;
const step = (sizeKm * 1000) / px;
const img = new Uint8Array(px * px * 3);
const t0 = performance.now();
let minH = Infinity, maxH = -Infinity, water = 0;
for (let py = 0; py < px; py++) {
  for (let pxi = 0; pxi < px; pxi++) {
    const x = -half + (pxi + 0.5) * step, z = -half + (py + 0.5) * step;
    const h = world.heightAt(x, z);
    minH = Math.min(minH, h); maxH = Math.max(maxH, h);
    const hx = world.heightAt(x + step, z), hz = world.heightAt(x, z + step);
    const slope = 1 - step / Math.hypot(hx - h, step, hz - h);
    const b = world.biomeAt(x, z, h, slope);
    let [r, g, bl] = BIOME_COLORS[b];
    if (b === BIOME.WATER) { water++; const d = Math.min(1, -h / 150); r = 0.15 - d * 0.08; g = 0.35 - d * 0.15; bl = 0.55 - d * 0.15; }
    // hillshade
    const shade = Math.max(0.35, Math.min(1.3, 1 + ((h - hx) + (h - hz)) / step * 0.9));
    const o = (py * px + pxi) * 3;
    img[o] = Math.min(255, r * shade * 255); img[o + 1] = Math.min(255, g * shade * 255); img[o + 2] = Math.min(255, bl * shade * 255);
  }
}
const ms = performance.now() - t0;
const airports = world.airportsNear(0, 0, half * 1.42).filter((a) => Math.abs(a.x) < half && Math.abs(a.z) < half);
const towns = townsNear(world, 0, 0, half * 1.42).filter((t) => Math.abs(t.x) < half && Math.abs(t.z) < half);
const mark = (x, z, rgb, rad) => {
  const cx = Math.floor((x + half) / step), cy = Math.floor((z + half) / step);
  for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
    const X = cx + dx, Y = cy + dy;
    if (X < 0 || Y < 0 || X >= px || Y >= px) continue;
    const o = (Y * px + X) * 3; img[o] = rgb[0]; img[o + 1] = rgb[1]; img[o + 2] = rgb[2];
  }
};
for (const t of towns) mark(t.x, t.z, [255, 140, 0], 1);
for (const a of airports) mark(a.x, a.z, a.home ? [255, 0, 255] : [255, 0, 0], 3);

// Minimal PNG encoder.
const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const raw = Buffer.alloc(px * (px * 3 + 1));
for (let y = 0; y < px; y++) { raw[y * (px * 3 + 1)] = 0; Buffer.from(img.buffer, y * px * 3, px * 3).copy(raw, y * (px * 3 + 1) + 1); }
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(px, 0); ihdr.writeUInt32BE(px, 4); ihdr[8] = 8; ihdr[9] = 2;
writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
console.log(JSON.stringify({ seed, sizeKm, px, ms: Math.round(ms), perSampleUs: +(ms * 1000 / (px * px * 3)).toFixed(2), minH: Math.round(minH), maxH: Math.round(maxH), waterPct: +(100 * water / (px * px)).toFixed(1), airports: airports.length, towns: towns.length, home: world.homeAirport() }, null, 0));
