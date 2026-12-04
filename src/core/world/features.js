// Deterministic placement of world features: towns, buildings, trees, clouds.
// Pure functions of the world seed and position, safe to call from workers.
import { rngFor } from '../rng.js';
import { BIOME, TOWN_CELL, placeName } from './world.js';

const TREE_SPACING = 30; // metres between candidate tree spots (global grid, so tiles line up)
export const CLOUD_CELL = 2600;

/** A town for town-grid cell (i, j), or null. */
export function townInCell(world, i, j) {
  const rand = rngFor(i, j, world.seed, 10);
  if (rand() > 0.5) return null;
  const x = (i + (rand() - 0.5) * 0.5) * TOWN_CELL;
  const z = (j + (rand() - 0.5) * 0.5) * TOWN_CELL;
  const h = world.heightAt(x, z);
  if (h < 4 || h > 1100) return null;
  const n = world.normalAt(x, z, 40);
  if (n[1] < 0.95) return null;
  if (world.inAirportZone(x, z, 400)) return null;
  const size = rand();
  const radius = 180 + size * size * 750;
  return {
    id: `${i},${j}`, cell: [i, j], name: placeName(rngFor(i, j, world.seed, 11)),
    x, z, elevation: h, radius, orient: rand() * Math.PI / 2, size,
  };
}

export function townsNear(world, x, z, radius) {
  const out = [];
  const r = Math.ceil(radius / TOWN_CELL) + 1;
  const ci = Math.floor(x / TOWN_CELL + 0.5), cj = Math.floor(z / TOWN_CELL + 0.5);
  for (let i = ci - r; i <= ci + r; i++) {
    for (let j = cj - r; j <= cj + r; j++) {
      const t = townInCell(world, i, j);
      if (t && Math.hypot(t.x - x, t.z - z) <= radius + t.radius) out.push(t);
    }
  }
  return out;
}

/**
 * Buildings of a town: array of { x, y, z, w, d, h, rot, roof (0 flat, 1 pitched), color (0..5) }.
 * y is the ground height at the footprint centre.
 */
export function townBuildings(world, town) {
  const rand = rngFor(town.cell[0], town.cell[1], world.seed, 12);
  const spacing = 26;
  const n = Math.ceil(town.radius / spacing);
  const cos = Math.cos(town.orient), sin = Math.sin(town.orient);
  const out = [];
  for (let gx = -n; gx <= n; gx++) {
    for (let gz = -n; gz <= n; gz++) {
      const a = rand(), b = rand(), c = rand(), d = rand(), e = rand(), f = rand();
      if (gx % 4 === 0 || gz % 5 === 0) continue; // streets
      const lx = gx * spacing + (a - 0.5) * 6;
      const lz = gz * spacing + (b - 0.5) * 6;
      const r = Math.hypot(lx, lz) / town.radius;
      if (r > 1 || c < r * r * 0.85) continue;
      const x = town.x + lx * cos - lz * sin;
      const z = town.z + lx * sin + lz * cos;
      const y = world.heightAt(x, z);
      if (y < 1.5) continue;
      if (world.inAirportZone(x, z, 80)) continue;
      const nrm = world.normalAt(x, z, 8);
      if (nrm[1] < 0.88) continue;
      const downtown = Math.max(0, 1 - r * 1.6) * town.size;
      const tall = downtown * downtown * 55 * e;
      const h = 4 + d * 5 + tall;
      out.push({
        x, y, z,
        w: 8 + f * 9 + tall * 0.15, d: 8 + a * 9 + tall * 0.15, h,
        rot: town.orient + (e < 0.1 ? Math.PI / 4 : 0),
        roof: h < 11 && b < 0.75 ? 1 : 0,
        color: Math.floor(c * 6),
      });
    }
  }
  return out;
}

/**
 * Trees inside the square [x0, x0+size) x [z0, z0+size).
 * Returns a flat Float32Array of [x, y, z, scale, kind] per tree (kind 0 = conifer, 1 = broadleaf).
 * `towns` (optional) is a list of towns to keep clear.
 */
export function treesInRect(world, x0, z0, size, towns = []) {
  const out = [];
  const i0 = Math.ceil(x0 / TREE_SPACING), i1 = Math.floor((x0 + size - 0.001) / TREE_SPACING);
  const j0 = Math.ceil(z0 / TREE_SPACING), j1 = Math.floor((z0 + size - 0.001) / TREE_SPACING);
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const rand = rngFor(i, j, world.seed, 20);
      const p = rand();
      if (p > 0.75) continue; // cheapest rejection first
      const x = i * TREE_SPACING + (rand() - 0.5) * TREE_SPACING * 0.9;
      const z = j * TREE_SPACING + (rand() - 0.5) * TREE_SPACING * 0.9;
      const y = world.heightAt(x, z);
      if (y < 1.5 || y > 1750) continue;
      const yx = world.heightAt(x + 4, z), yz = world.heightAt(x, z + 4);
      const slope = 1 - 4 / Math.hypot(yx - y, 4, yz - y);
      const biome = world.biomeAt(x, z, y, slope);
      let keep;
      switch (biome) {
        case BIOME.FOREST: keep = 0.72; break;
        case BIOME.GRASS: keep = 0.045; break;
        case BIOME.ALPINE: keep = 0.12; break;
        case BIOME.ROCK: keep = 0.02; break;
        default: keep = 0;
      }
      if (p > keep) continue;
      let blocked = false;
      for (const t of towns) {
        if (Math.hypot(t.x - x, t.z - z) < t.radius + 30) { blocked = true; break; }
      }
      if (blocked) continue;
      const conifer = biome === BIOME.ALPINE || y > 700 || rand() < 0.35;
      out.push(x, y, z, 0.7 + rand() * 0.7, conifer ? 0 : 1);
    }
  }
  return new Float32Array(out);
}

/**
 * Clouds in cloud-grid cell (i, j). cover in [0, 1].
 * Returns null or { x, z, base, puffs: [[dx, dy, dz, r], ...] }.
 */
export function cloudInCell(world, i, j, cover) {
  const rand = rngFor(i, j, world.seed, 30);
  if (rand() > cover) return null;
  const x = (i + rand() - 0.5) * CLOUD_CELL;
  const z = (j + rand() - 0.5) * CLOUD_CELL;
  const base = 1300 + rand() * 900;
  const size = 220 + rand() * 520;
  const puffs = [];
  const count = 4 + Math.floor(rand() * 7);
  for (let k = 0; k < count; k++) {
    const r = size * (0.35 + rand() * 0.45);
    puffs.push([(rand() - 0.5) * size * 1.8, r * 0.35 + rand() * size * 0.25, (rand() - 0.5) * size * 1.2, r]);
  }
  return { x, z, base, puffs };
}
