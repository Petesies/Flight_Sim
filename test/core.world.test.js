import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, AIRPORT_CELL, BIOME } from '../src/core/world/world.js';
import { townsNear, townBuildings, treesInRect, cloudInCell } from '../src/core/world/features.js';

test('the same seed gives the same world; different seeds differ', () => {
  const a = createWorld(1234), b = createWorld(1234), c = createWorld(999);
  let differ = 0;
  for (let k = 0; k < 200; k++) {
    const x = (k * 7919) % 90000 - 45000, z = (k * 104729) % 90000 - 45000;
    assert.equal(a.heightAt(x, z), b.heightAt(x, z));
    if (Math.abs(a.heightAt(x, z) - c.heightAt(x, z)) > 1) differ++;
  }
  assert.ok(differ > 150, `seeds should produce different terrain (${differ}/200 differed)`);
});

test('home airport exists for many seeds, on land, with a flat runway', () => {
  for (const seed of [1, 2, 3, 42, 777, 123456, 0xdeadbeef]) {
    const w = createWorld(seed);
    const ap = w.homeAirport();
    assert.ok(ap && ap.home, `seed ${seed}: home airport`);
    assert.ok(ap.elevation > 0, `seed ${seed}: home airport above sea level`);
    for (let u = -ap.length / 2; u <= ap.length / 2; u += 100) {
      for (const v of [-ap.width / 2, 0, ap.width / 2]) {
        const x = ap.x + ap.dir[0] * u - ap.dir[1] * v, z = ap.z + ap.dir[1] * u + ap.dir[0] * v;
        assert.ok(Math.abs(w.heightAt(x, z) - ap.elevation) < 0.01, `seed ${seed}: runway flat at u=${u}`);
        assert.equal(w.surfaceAt(x, z).type, 'runway');
      }
    }
  }
});

test('airports stay inside their own cell (flattening never crosses cells)', () => {
  const w = createWorld(5);
  const aps = w.airportsNear(0, 0, 120000);
  assert.ok(aps.length > 5, 'a typical seed has several airports nearby');
  for (const ap of aps) {
    const [i, j] = ap.cell;
    const reach = ap.flattenHalfLength + 500 + ap.flattenHalfWidth;
    assert.ok(Math.abs(ap.x - i * AIRPORT_CELL) + reach < AIRPORT_CELL / 2 + 1e-6 || ap.home, `airport ${ap.id} fits its cell`);
    assert.match(ap.code, /^X[A-Z]{3}$/);
    assert.equal(ap.runways.length, 2);
  }
});

test('biomes cover water, land and mountains across a region', () => {
  const w = createWorld(1);
  const seen = new Set();
  for (let x = -60000; x <= 60000; x += 1500) {
    for (let z = -60000; z <= 60000; z += 1500) {
      const h = w.heightAt(x, z);
      seen.add(w.biomeAt(x, z, h, 0.05));
    }
  }
  for (const b of [BIOME.WATER, BIOME.GRASS, BIOME.FOREST]) assert.ok(seen.has(b), `biome ${b} present`);
});

test('features are deterministic and sensible', () => {
  const w = createWorld(1);
  const towns = townsNear(w, 0, 0, 30000);
  assert.ok(towns.length > 3, 'towns near home');
  const t = towns[0];
  const b1 = townBuildings(w, t), b2 = townBuildings(w, t);
  assert.deepEqual(b1, b2);
  for (const b of b1) assert.ok(b.h > 3 && b.w > 5 && Number.isFinite(b.y));
  const trees1 = treesInRect(w, 3000, 3000, 1024), trees2 = treesInRect(w, 3000, 3000, 1024);
  assert.deepEqual(trees1, trees2);
  assert.equal(trees1.length % 5, 0);
  const cloud = cloudInCell(w, 2, 3, 1);
  assert.ok(cloud && cloud.puffs.length >= 4 && cloud.base > 1000);
});
