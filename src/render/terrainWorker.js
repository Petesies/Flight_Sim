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
      self.postMessage({ type: 'tile', id: m.id, ...r }, [r.positions.buffer, r.normals.buffer, r.colors.buffer, r.weights.buffer, r.indices.buffer, r.trees.buffer]);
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

// ADR-0007: an indexed grid with smooth normals and per-vertex material weights. Normals use
// central differences over a one-vertex ring outside the tile, so neighbouring tiles agree
// exactly and lighting is seamless. Skirts (hiding LOD cracks) reuse the edge normals.
function heightAt(x, z) {
  const s = world.sampleBase(x, z);
  return { h: world.applyAirports(x, z, s.h), river: s.river };
}

function buildTile({ x0, z0, size, segments, trees }) {
  const N = segments, V = N + 1, E = V + 2, step = size / N;
  const cx = x0 + size / 2, cz = z0 + size / 2;
  // Extended height grid: indices -1..V in both directions.
  const HE = new Float32Array(E * E), RE = new Float32Array(E * E);
  for (let j = -1; j <= V; j++) {
    for (let i = -1; i <= V; i++) {
      const s = heightAt(x0 + i * step, z0 + j * step);
      HE[(j + 1) * E + (i + 1)] = s.h;
      RE[(j + 1) * E + (i + 1)] = s.river;
    }
  }
  const he = (i, j) => HE[(j + 1) * E + (i + 1)];
  const skirt = 8 + size * 0.015;
  const vCount = V * V + 4 * V;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const colors = new Uint8Array(vCount * 3);
  const weights = new Uint8Array(vCount * 4); // rock, snow, sand, forest
  let minH = Infinity, maxH = -Infinity;
  for (let j = 0; j < V; j++) {
    for (let i = 0; i < V; i++) {
      const k = j * V + i, x = x0 + i * step, z = z0 + j * step, h = he(i, j);
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const dx = (he(i + 1, j) - he(i - 1, j)) / (2 * step);
      const dz = (he(i, j + 1) - he(i, j - 1)) / (2 * step);
      const inv = 1 / Math.hypot(dx, 1, dz);
      const nx = -dx * inv, ny = inv, nz = -dz * inv;
      positions[k * 3] = x - cx; positions[k * 3 + 1] = h; positions[k * 3 + 2] = z - cz;
      normals[k * 3] = nx; normals[k * 3 + 1] = ny; normals[k * 3 + 2] = nz;
      const slope = 1 - ny;
      let rgb, biome;
      if (h < SEA_LEVEL - 0.3) { rgb = underwaterColor(h); biome = BIOME.BEACH; }
      else { biome = world.biomeAt(x, z, h, slope, RE[(j + 1) * E + (i + 1)]); rgb = BIOME_COLORS[biome]; }
      const hsh = hash2(Math.floor(x * 0.11), Math.floor(z * 0.11), 7);
      const jitter = 0.94 + ((hsh & 255) / 255) * 0.12;
      colors[k * 3] = Math.min(255, rgb[0] * jitter * 255) | 0;
      colors[k * 3 + 1] = Math.min(255, rgb[1] * jitter * 255) | 0;
      colors[k * 3 + 2] = Math.min(255, rgb[2] * jitter * 255) | 0;
      weights[k * 4] = biome === BIOME.ROCK ? 255 : 0;
      weights[k * 4 + 1] = biome === BIOME.SNOW ? 255 : 0;
      weights[k * 4 + 2] = biome === BIOME.BEACH || biome === BIOME.DESERT ? 255 : 0;
      weights[k * 4 + 3] = biome === BIOME.FOREST ? 255 : 0;
    }
  }
  // Skirt vertices: a copy of each edge vertex, dropped by `skirt` metres.
  const edges = [
    (k) => k, // north edge (j = 0)
    (k) => N * V + k, // south edge (j = N)
    (k) => k * V, // west edge (i = 0)
    (k) => k * V + N, // east edge (i = N)
  ];
  let v = V * V;
  const skirtBase = [];
  for (const edge of edges) {
    skirtBase.push(v);
    for (let k = 0; k < V; k++, v++) {
      const s = edge(k);
      positions[v * 3] = positions[s * 3]; positions[v * 3 + 1] = positions[s * 3 + 1] - skirt; positions[v * 3 + 2] = positions[s * 3 + 2];
      normals.copyWithin(v * 3, s * 3, s * 3 + 3);
      colors.copyWithin(v * 3, s * 3, s * 3 + 3);
      weights.copyWithin(v * 4, s * 4, s * 4 + 4);
    }
  }
  // Indices: grid (alternating diagonals), then skirts with both windings.
  const indices = new Uint16Array(N * N * 6 + 4 * N * 12);
  let ii = 0;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = j * V + i, b = a + 1, c = a + V, d = c + 1;
      if ((i + j) & 1) { indices.set([a, c, b, b, c, d], ii); } else { indices.set([a, c, d, a, d, b], ii); }
      ii += 6;
    }
  }
  edges.forEach((edge, e) => {
    for (let k = 0; k < N; k++) {
      const t0 = edge(k), t1 = edge(k + 1), b0 = skirtBase[e] + k, b1 = b0 + 1;
      indices.set([t0, t1, b0, t1, b1, b0, t0, b0, t1, t1, b0, b1], ii);
      ii += 12;
    }
  });

  let treeData = new Float32Array(0);
  if (trees) {
    const towns = townsNear(world, cx, cz, size);
    treeData = treesInRect(world, x0, z0, size, towns);
    for (let k = 0; k < treeData.length; k += 5) { treeData[k] -= cx; treeData[k + 2] -= cz; }
  }
  return { positions, normals, colors, weights, indices, trees: treeData, minH, maxH };
}

function buildTown(town) {
  const list = townBuildings(world, town);
  const out = new Float32Array(list.length * 9);
  list.forEach((b, k) => {
    out.set([b.x - town.x, b.y, b.z - town.z, b.w, b.d, b.h, b.rot, b.roof, b.color], k * 9);
  });
  return out;
}
