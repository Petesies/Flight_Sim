// Draws the Aerie icon (a gold aircraft on a sky-blue rounded square) and writes
// assets/aerie.ico (PNG-compressed ICO, 16..256 px) and assets/aerie.png. No dependencies.
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const PLANE = [[32, 5], [37.5, 28], [60, 37], [60, 43], [37.5, 38.5], [36, 51], [44, 57], [44, 61], [32, 58], [20, 61], [20, 57], [28, 51], [26.5, 38.5], [4, 43], [4, 37], [26.5, 28]];

function inside(poly, x, y) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

function render(size) {
  const px = new Uint8Array(size * size * 4);
  const ss = 4, r = size * 0.2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bg = 0, fg = 0;
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
        const fx = x + (sx + 0.5) / ss, fy = y + (sy + 0.5) / ss;
        const dx = Math.max(r - fx, 0, fx - (size - r)), dy = Math.max(r - fy, 0, fy - (size - r));
        if (dx * dx + dy * dy <= r * r) bg++;
        if (inside(PLANE, (fx / size) * 64, (fy / size) * 64)) fg++;
      }
      const a = bg / (ss * ss), f = fg / (ss * ss);
      const t = y / size; // sky gradient
      const sky = [30 + 40 * t, 80 + 60 * t, 150 + 60 * t];
      const gold = [240, 180, 41];
      const o = (y * size + x) * 4;
      for (let k = 0; k < 3; k++) px[o + k] = sky[k] * (1 - f) + gold[k] * f;
      px[o + 3] = Math.round(255 * a);
    }
  }
  return png(size, px);
}

function png(size, rgba) {
  const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; Buffer.from(rgba.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = sizes.map(render);
const header = Buffer.alloc(6); header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let offset = 6 + 16 * sizes.length;
const dir = sizes.map((s, i) => {
  const e = Buffer.alloc(16);
  e[0] = s >= 256 ? 0 : s; e[1] = s >= 256 ? 0 : s; e[2] = 0; e[3] = 0;
  e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(images[i].length, 8); e.writeUInt32LE(offset, 12);
  offset += images[i].length;
  return e;
});
mkdirSync(new URL('../assets/', import.meta.url), { recursive: true });
writeFileSync(new URL('../assets/aerie.ico', import.meta.url), Buffer.concat([header, ...dir, ...images]));
writeFileSync(new URL('../assets/aerie.png', import.meta.url), images[sizes.length - 1]);
console.log('wrote assets/aerie.ico and assets/aerie.png');
