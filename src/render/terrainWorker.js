// Web Worker: builds terrain tile meshes, tree placements and town buildings from the
// headless world functions (ADR-0004). Results are transferred as typed arrays.
import { createWorld, BIOME, BIOME_COLORS, SEA_LEVEL } from '../core/world/world.js';
import { treesInRect, townsNear, townBuildings } from '../core/world/features.js';
import { hash2 } from '../core/rng.js';

let world = null;

self.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      world = createWorld(m.seed);
      self.postMessage({ type: 'ready' });
    } else if (m.type === 'tile') {
      const r = buildTile(m);
      self.postMessage({ type: 'tile', id: m.id, ...r }, [r.positions.buffer, r.colors.buffer, r.trees.buffer]);
    } else if (m.type === 'town') {
      const b = buildTown(m.town);
      self.postMessage({ type: 'town', id: m.id, buildings: b }, [b.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: String(err && err.stack || err) });
  }
};

function underwaterColor(h) {
  const d = Math.min(1, -h / 60);
  return [0.62 - d * 0.45, 0.6 - d * 0.32, 0.45 - d * 0.1];
}

function buildTile({ x0, z0, size, segments, trees }) {
  const N = segments, V = N + 1, step = size / N;
  const cx = x0 + size / 2, cz = z0 + size / 2;
  const H = new Float32Array(V * V), R = new Float32Array(V * V);
  for (let j = 0; j < V; j++) {
    for (let i = 0; i < V; i++) {
      const x = x0 + i * step, z = z0 + j * step;
      const s = world.sampleBase(x, z);
      const river = s.river;
      H[j * V + i] = world.applyAirports(x, z, s.h);
      R[j * V + i] = river;
    }
  }
  const skirt = 8 + size * 0.015;
  const triCount = N * N * 2 + 4 * N * 2 * 2;
  const positions = new Float32Array(triCount * 9);
  const colors = new Uint8Array(triCount * 9);
  let pi = 0;

  const put = (x, y, z, c) => {
    positions[pi] = x - cx; positions[pi + 1] = y; positions[pi + 2] = z - cz;
    colors[pi] = c[0]; colors[pi + 1] = c[1]; colors[pi + 2] = c[2];
    pi += 3;
  };
  const faceColor = (ax, az, ah, bx, bz, bh, ccx, ccz, ch, river) => {
    // Face normal (y component) for slope.
    const ux = bx - ax, uy = bh - ah, uz = bz - az;
    const vx = ccx - ax, vy = ch - ah, vz = ccz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    const slope = 1 - Math.abs(ny) / nl;
    const mx = (ax + bx + ccx) / 3, mz = (az + bz + ccz) / 3, mh = (ah + bh + ch) / 3;
    let rgb;
    if (mh < SEA_LEVEL - 0.3) rgb = underwaterColor(mh);
    else rgb = BIOME_COLORS[world.biomeAt(mx, mz, mh, slope, river)];
    const hsh = hash2(Math.floor(mx * 0.37), Math.floor(mz * 0.37), 7);
    const jitter = 0.93 + (hsh & 255) / 255 * 0.14;
    const light = 0.97 + Math.min(0.08, Math.max(-0.08, (mh - 600) / 8000));
    return [
      Math.min(255, rgb[0] * jitter * light * 255) | 0,
      Math.min(255, rgb[1] * jitter * light * 255) | 0,
      Math.min(255, rgb[2] * jitter * light * 255) | 0,
    ];
  };

  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const xa = x0 + i * step, za = z0 + j * step, xb = xa + step, zb = za + step;
      const ha = H[j * V + i], hb = H[j * V + i + 1], hc = H[(j + 1) * V + i], hd = H[(j + 1) * V + i + 1];
      const ra = R[j * V + i], rb = R[j * V + i + 1], rc = R[(j + 1) * V + i], rd = R[(j + 1) * V + i + 1];
      // Alternate the diagonal for a less regular look.
      if ((i + j) & 1) {
        let c = faceColor(xa, za, ha, xa, zb, hc, xb, za, hb, (ra + rc + rb) / 3);
        put(xa, ha, za, c); put(xa, hc, zb, c); put(xb, hb, za, c);
        c = faceColor(xb, za, hb, xa, zb, hc, xb, zb, hd, (rb + rc + rd) / 3);
        put(xb, hb, za, c); put(xa, hc, zb, c); put(xb, hd, zb, c);
      } else {
        let c = faceColor(xa, za, ha, xa, zb, hc, xb, zb, hd, (ra + rc + rd) / 3);
        put(xa, ha, za, c); put(xa, hc, zb, c); put(xb, hd, zb, c);
        c = faceColor(xa, za, ha, xb, zb, hd, xb, za, hb, (ra + rd + rb) / 3);
        put(xa, ha, za, c); put(xb, hd, zb, c); put(xb, hb, za, c);
      }
    }
  }
  // Skirts hide cracks between tiles of different detail. Emitted with both windings.
  const skirtColor = [70, 80, 60];
  const edge = (ax, az, ah, bx, bz, bh) => {
    put(ax, ah, az, skirtColor); put(bx, bh, bz, skirtColor); put(ax, ah - skirt, az, skirtColor);
    put(bx, bh, bz, skirtColor); put(bx, bh - skirt, bz, skirtColor); put(ax, ah - skirt, az, skirtColor);
    put(ax, ah, az, skirtColor); put(ax, ah - skirt, az, skirtColor); put(bx, bh, bz, skirtColor);
    put(bx, bh, bz, skirtColor); put(ax, ah - skirt, az, skirtColor); put(bx, bh - skirt, bz, skirtColor);
  };
  for (let k = 0; k < N; k++) {
    const a = x0 + k * step, b = a + step, za = z0 + k * step, zb = za + step;
    edge(a, z0, H[k], b, z0, H[k + 1]);
    edge(a, z0 + size, H[N * V + k], b, z0 + size, H[N * V + k + 1]);
    edge(x0, za, H[k * V], x0, zb, H[(k + 1) * V]);
    edge(x0 + size, za, H[k * V + N], x0 + size, zb, H[(k + 1) * V + N]);
  }

  let treeData = new Float32Array(0);
  if (trees) {
    const towns = townsNear(world, cx, cz, size);
    treeData = treesInRect(world, x0, z0, size, towns);
    for (let k = 0; k < treeData.length; k += 5) { treeData[k] -= cx; treeData[k + 2] -= cz; }
  }
  let minH = Infinity, maxH = -Infinity;
  for (let k = 0; k < H.length; k++) { if (H[k] < minH) minH = H[k]; if (H[k] > maxH) maxH = H[k]; }
  return { positions, colors, trees: treeData, minH, maxH };
}

function buildTown(town) {
  const list = townBuildings(world, town);
  const out = new Float32Array(list.length * 9);
  list.forEach((b, k) => {
    out.set([b.x - town.x, b.y, b.z - town.z, b.w, b.d, b.h, b.rot, b.roof, b.color], k * 9);
  });
  return out;
}
