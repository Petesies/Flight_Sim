// Procedural world: terrain height, surface type, biomes and airports.
// Every function is a pure, deterministic function of (seed, x, z). This is what lets
// the renderer build tiles in Web Workers and the physics query the ground in Node tests,
// and both get the same answer (ADR-0001, ADR-0004).
import { createSimplex2, fbm, ridged } from '../noise.js';
import { hash2, rngFor } from '../rng.js';
import { clamp, lerp, smoothstep } from '../math.js';

export const SEA_LEVEL = 0;
export const AIRPORT_CELL = 16000; // metres; at most one airport per cell
export const TOWN_CELL = 6000;
const FLATTEN_FALLOFF = 500; // metres of blend from airport plateau to natural terrain

export const BIOME = {
  WATER: 0, BEACH: 1, GRASS: 2, FOREST: 3, DESERT: 4, ROCK: 5, ALPINE: 6, SNOW: 7, AIRFIELD: 8, RUNWAY: 9, RIVER: 10,
};
const RIVER_CORE = 0.72; // river strength above which the surface is water
export const BIOME_NAMES = Object.fromEntries(Object.entries(BIOME).map(([k, v]) => [v, k.toLowerCase()]));

// Base colours (linear-ish sRGB 0..1). Low-fi palette.
export const BIOME_COLORS = {
  [BIOME.WATER]: [0.16, 0.3, 0.36],
  [BIOME.BEACH]: [0.86, 0.8, 0.6],
  [BIOME.GRASS]: [0.42, 0.6, 0.28],
  [BIOME.FOREST]: [0.22, 0.42, 0.2],
  [BIOME.DESERT]: [0.82, 0.68, 0.45],
  [BIOME.ROCK]: [0.47, 0.44, 0.41],
  [BIOME.ALPINE]: [0.56, 0.6, 0.42],
  [BIOME.SNOW]: [0.94, 0.95, 0.98],
  [BIOME.AIRFIELD]: [0.5, 0.67, 0.33],
  [BIOME.RUNWAY]: [0.25, 0.25, 0.27],
  [BIOME.RIVER]: [0.2, 0.42, 0.55],
};

const SYL_A = ['Ash', 'Bel', 'Cor', 'Dun', 'El', 'Fen', 'Glen', 'Har', 'Ivy', 'Kel', 'Lin', 'Mar', 'Nor', 'Oak', 'Pen', 'Ros', 'Sto', 'Tor', 'Wyn', 'Ard', 'Bram', 'Cal', 'Hal', 'Kings', 'Red', 'Sil', 'Thorn', 'West', 'Ever', 'Alder'];
const SYL_B = ['ford', 'ton', 'wick', 'field', 'by', 'mere', 'dale', 'holm', 'stead', 'bury', 'moor', 'haven', 'ridge', 'brook', 'port', 'wood', 'cliff', 'water', 'gate', 'stone'];

export function placeName(rand) {
  return SYL_A[Math.floor(rand() * SYL_A.length)] + SYL_B[Math.floor(rand() * SYL_B.length)];
}

export function createWorld(seed = 1) {
  seed >>>= 0;
  const nWarp = createSimplex2(seed ^ 0x1001);
  const nCont = createSimplex2(seed ^ 0x2002);
  const nMask = createSimplex2(seed ^ 0x3003);
  const nRidge = createSimplex2(seed ^ 0x4004);
  const nHill = createSimplex2(seed ^ 0x5005);
  const nRiver = createSimplex2(seed ^ 0x6006);
  const nMoist = createSimplex2(seed ^ 0x7007);
  const nDetail = createSimplex2(seed ^ 0x8008);

  const _sample = { h: 0, river: 0 };
  /** Natural terrain height (metres MSL) before airports are flattened in. */
  function baseHeight(x, z) {
    return sampleBase(x, z).h;
  }

  /** River strength in [0, 1] at a point (1 = channel centre). */
  function riverAt(x, z) {
    return sampleBase(x, z).river;
  }

  /** Natural height and river strength. Returns a shared object: copy the values out. */
  function sampleBase(x, z) {
    const wx = x + 2200 * fbm(nWarp, x / 15000, z / 15000, 3);
    const wz = z + 2200 * fbm(nWarp, x / 15000 + 41.3, z / 15000 - 17.9, 3);
    const d0 = Math.hypot(x, z);

    // Continents and oceans.
    let c = fbm(nCont, wx / 70000, wz / 70000, 4) * 1.7 + 0.12;
    c = Math.max(c, 0.6 * (1 - smoothstep(6000, 24000, d0))); // the home region is always land
    const land = smoothstep(-0.1, 0.25, c);
    const coast = lerp(-160, 22, smoothstep(-0.4, 0.22, c));

    // Mountain ranges where the mask allows, stronger inland.
    const mask = smoothstep(0.08, 0.6, fbm(nMask, wx / 42000, wz / 42000, 3) + (c - 0.35) * 0.45);
    const r = ridged(nRidge, wx / 9000, wz / 9000, 6);
    const mountains = mask * r * r * 2900;

    // Rolling hills and uplands everywhere on land.
    const hills = (fbm(nHill, wx / 3500, wz / 3500, 5) * 0.5 + 0.5) * 150;
    const uplands = smoothstep(0.35, 1.0, c) * 260;
    const detail = fbm(nDetail, x / 600, z / 600, 3) * 6;

    let h = coast + land * (hills + uplands + mountains) + detail * land;

    // Rivers: carve a channel; its core is painted as water (BIOME.RIVER). Below ~40 m the
    // channel drops under sea level and fills with real sea water.
    const rv = Math.abs(fbm(nRiver, wx / 17000, wz / 17000, 4));
    const riverMask = 1 - smoothstep(0.006, 0.03, rv);
    const river = riverMask * land * (1 - smoothstep(700, 1300, h)) * smoothstep(4000, 9000, d0);
    h -= river * (16 + Math.min(h, 40) * 0.6);
    _sample.h = h;
    _sample.river = river;
    return _sample;
  }

  // ---- Airports -------------------------------------------------------------------------
  const airportCache = new Map();
  const cellKey = (i, j) => (i + 32768) * 65536 + (j + 32768);

  function makeAirport(i, j) {
    const rand = rngFor(i, j, seed, 1);
    const home = i === 0 && j === 0;
    let x, z, heading, length, width;
    if (home) {
      x = 0; z = 0; heading = 0; length = 1800; width = 30;
      rand(); rand(); rand(); rand(); rand();
    } else {
      if (rand() > 0.62) return null;
      x = (i + (rand() - 0.5) * 0.6) * AIRPORT_CELL;
      z = (j + (rand() - 0.5) * 0.6) * AIRPORT_CELL;
      heading = Math.floor(rand() * 18) * 10;
      length = 1200 + Math.floor(rand() * 15) * 100;
      width = length >= 2000 ? 45 : 30;
    }
    let elevation = baseHeight(x, z);
    const dx = Math.sin(heading * Math.PI / 180), dz = -Math.cos(heading * Math.PI / 180);
    if (!home) {
      if (elevation < 4 || elevation > 1600) return null;
      const probes = [
        [dx * length / 2, dz * length / 2], [-dx * length / 2, -dz * length / 2],
        [-dz * 250, dx * 250], [dz * 250, -dx * 250],
        [dx * length / 4 - dz * 150, dz * length / 4 + dx * 150],
        [-dx * length / 4 + dz * 150, -dz * length / 4 - dx * 150],
      ];
      for (const [ox, oz] of probes) {
        const ph = baseHeight(x + ox, z + oz);
        if (ph < 2 || Math.abs(ph - elevation) > 110) return null;
      }
    } else {
      elevation = Math.max(elevation, 12);
    }
    const nameRand = rngFor(i, j, seed, 2);
    const town = placeName(nameRand);
    const suffix = length >= 2300 ? 'International' : length >= 1700 ? 'Regional' : nameRand() < 0.5 ? 'Field' : 'Airfield';
    const code = 'X' + Array.from({ length: 3 }, () => String.fromCharCode(65 + Math.floor(nameRand() * 26))).join('');
    const rwyA = Math.round(heading / 10) || 36;
    const rwyB = ((rwyA + 18 - 1) % 36) + 1;
    return {
      id: `${i},${j}`, cell: [i, j], home, name: `${town} ${suffix}`, town, code,
      x, z, elevation, heading, length, width,
      dir: [dx, dz], // unit vector along runway heading `heading` (world x, z)
      runways: [String(rwyA).padStart(2, '0'), String(rwyB).padStart(2, '0')],
      // Apron/taxiway block on the right-hand side of runway heading.
      apronSide: 1,
      flattenHalfLength: length / 2 + 250,
      flattenHalfWidth: width / 2 + 200,
    };
  }

  function airportInCell(i, j) {
    const key = cellKey(i, j);
    if (!airportCache.has(key)) airportCache.set(key, makeAirport(i, j));
    return airportCache.get(key);
  }

  const cellOf = (v, size) => Math.floor(v / size + 0.5); // cells are centred on multiples of size

  /** Local runway coordinates: u along heading (m), v to the right (m). */
  function runwayLocal(ap, x, z) {
    const rx = x - ap.x, rz = z - ap.z;
    const u = rx * ap.dir[0] + rz * ap.dir[1];
    const v = rx * -ap.dir[1] + rz * ap.dir[0];
    return [u, v];
  }

  function airportAt(x, z) {
    return airportInCell(cellOf(x, AIRPORT_CELL), cellOf(z, AIRPORT_CELL));
  }

  /** Final terrain height including airport plateaus. */
  function heightAt(x, z) {
    return applyAirports(x, z, baseHeight(x, z));
  }

  /** Blend a natural height `h` at (x, z) into any airport plateau there. */
  function applyAirports(x, z, h) {
    const ap = airportAt(x, z);
    if (ap) {
      const [u, v] = runwayLocal(ap, x, z);
      const du = Math.max(0, Math.abs(u) - ap.flattenHalfLength);
      const dv = Math.max(0, Math.abs(v) - ap.flattenHalfWidth);
      const d = Math.hypot(du, dv);
      if (d < FLATTEN_FALLOFF) h = lerp(h, ap.elevation, 1 - smoothstep(0, FLATTEN_FALLOFF, d));
    }
    return h;
  }

  function normalAt(x, z, e = 2) {
    const hx = heightAt(x + e, z) - heightAt(x - e, z);
    const hz = heightAt(x, z + e) - heightAt(x, z - e);
    const nx = -hx, ny = 2 * e, nz = -hz;
    const l = Math.hypot(nx, ny, nz);
    return [nx / l, ny / l, nz / l];
  }

  function moistureAt(x, z) {
    return fbm(nMoist, x / 26000, z / 26000, 3) + fbm(nMoist, x / 3000, z / 3000, 2) * 0.15;
  }

  /** Is (x, z) on a runway surface? */
  function onRunway(x, z) {
    const ap = airportAt(x, z);
    if (!ap) return null;
    const [u, v] = runwayLocal(ap, x, z);
    return Math.abs(u) <= ap.length / 2 && Math.abs(v) <= ap.width / 2 ? ap : null;
  }

  function inAirportZone(x, z, margin = 0) {
    const ap = airportAt(x, z);
    if (!ap) return false;
    const [u, v] = runwayLocal(ap, x, z);
    return Math.abs(u) <= ap.flattenHalfLength + margin && Math.abs(v) <= ap.flattenHalfWidth + margin;
  }

  /**
   * Biome at a point given its height and slope (1 - normal.y). Pure and cheap enough to
   * call per terrain face.
   */
  function biomeAt(x, z, h, slope, river = riverAt(x, z)) {
    if (h < SEA_LEVEL - 0.3) return BIOME.WATER;
    if (inAirportZone(x, z, -60)) return BIOME.AIRFIELD;
    if (river > RIVER_CORE) return BIOME.RIVER;
    const jitter = fbm(nDetail, x / 900, z / 900, 2);
    const snowLine = 1850 + jitter * 250;
    if (h > snowLine && slope < 0.45) return BIOME.SNOW;
    if (slope > 0.42 || h > snowLine + 150) return BIOME.ROCK;
    if (h < 2.5 + jitter * 1.5) return BIOME.BEACH;
    if (h > 1350 + jitter * 150) return slope > 0.3 ? BIOME.ROCK : BIOME.ALPINE;
    const m = moistureAt(x, z);
    if (m < -0.28 && h < 1000) return BIOME.DESERT;
    if (m > 0.05 + jitter * 0.1) return BIOME.FOREST;
    return BIOME.GRASS;
  }

  /** Surface the wheels are touching: drives rolling friction and crash rules. */
  function surfaceAt(x, z) {
    const h = heightAt(x, z);
    if (h < SEA_LEVEL) return { type: 'water', height: SEA_LEVEL };
    if (onRunway(x, z)) return { type: 'runway', height: h };
    if (!inAirportZone(x, z) && riverAt(x, z) > RIVER_CORE) return { type: 'water', height: h };
    return { type: 'grass', height: h };
  }

  /** All airports whose cell centre lies within `radius` of (x, z). */
  function airportsNear(x, z, radius) {
    const out = [];
    const r = Math.ceil(radius / AIRPORT_CELL) + 1;
    const ci = cellOf(x, AIRPORT_CELL), cj = cellOf(z, AIRPORT_CELL);
    for (let i = ci - r; i <= ci + r; i++) {
      for (let j = cj - r; j <= cj + r; j++) {
        const ap = airportInCell(i, j);
        if (ap && Math.hypot(ap.x - x, ap.z - z) <= radius) out.push(ap);
      }
    }
    return out;
  }

  function nearestAirport(x, z, radius = 60000) {
    let best = null, bestD = Infinity;
    for (const ap of airportsNear(x, z, radius)) {
      const d = Math.hypot(ap.x - x, ap.z - z);
      if (d < bestD) { bestD = d; best = ap; }
    }
    return best ? { airport: best, distance: bestD } : null;
  }

  /** Start position on runway `end` (0 or 1) of an airport: threshold, facing down the runway. */
  function runwayStart(ap, end = 0, backoff = 40) {
    const sign = end === 0 ? 1 : -1;
    const heading = end === 0 ? ap.heading : (ap.heading + 180) % 360;
    const x = ap.x - sign * ap.dir[0] * (ap.length / 2 - backoff);
    const z = ap.z - sign * ap.dir[1] * (ap.length / 2 - backoff);
    return { x, z, heading, elevation: ap.elevation };
  }

  return {
    seed,
    baseHeight, sampleBase, riverAt, heightAt, applyAirports, normalAt, moistureAt, biomeAt, surfaceAt,
    onRunway, inAirportZone, airportInCell, airportAt, airportsNear, nearestAirport, runwayStart,
    runwayLocal,
    homeAirport: () => airportInCell(0, 0),
    hash: (i, j, salt = 0) => hash2(i, j, (seed + salt) | 0),
    clampHeight: (h) => clamp(h, -500, 9000),
  };
}
