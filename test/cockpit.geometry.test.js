// Tests for the pure mesh builder (src/cockpit/geometry.js): triangle counts, winding, bounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MeshBuilder } from '../src/cockpit/geometry.js';

/** For every triangle, the face normal must point away from `inside` (outward winding = CCW). */
function assertOutward(b, inside) {
  const p = b.positions;
  for (let i = 0; i < p.length; i += 9) {
    const ax = p[i], ay = p[i + 1], az = p[i + 2];
    const e1 = [p[i + 3] - ax, p[i + 4] - ay, p[i + 5] - az];
    const e2 = [p[i + 6] - ax, p[i + 7] - ay, p[i + 8] - az];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const c = [(ax + p[i + 3] + p[i + 6]) / 3, (ay + p[i + 4] + p[i + 7]) / 3, (az + p[i + 5] + p[i + 8]) / 3];
    const out = n[0] * (c[0] - inside[0]) + n[1] * (c[1] - inside[1]) + n[2] * (c[2] - inside[2]);
    assert.ok(out > 0, `triangle ${i / 9} faces inward`);
  }
}

test('box: 12 triangles, outward winding, one colour per vertex', () => {
  const b = new MeshBuilder();
  b.box([1, 2, 3], [2, 4, 6], 0xff0000);
  assert.equal(b.positions.length, 36 * 3);
  assert.equal(b.colors.length, 36 * 3);
  assertOutward(b, [1, 2, 3]);
  assert.deepEqual(b.colors.slice(0, 3), [1, 0, 0]);
  const bb = b.bounds();
  assert.deepEqual(bb.min, [0, 0, 0]);
  assert.deepEqual(bb.max, [2, 4, 6]);
});

test('hexa from 8 corners keeps outward winding even when skewed', () => {
  const b = new MeshBuilder();
  // A slanted block: top face shifted back.
  b.hexa([
    [-1, 0, -1], [1, 0, -1], [1, 0, 1], [-1, 0, 1],
    [-1, 1, 0], [1, 1, 0], [1, 1, 2], [-1, 1, 2],
  ], 0x00ff00);
  assert.equal(b.positions.length, 36 * 3);
  assertOutward(b, [0, 0.5, 0.5]);
});

test('beam between two points is centred on the segment, outward, and has the right length', () => {
  for (const [a, c] of [[[0, 0, 0], [0, 2, 0]], [[0, 0, 0], [3, 0, 0]], [[1, 1, 1], [2, 3, -1]]]) {
    const b = new MeshBuilder();
    b.beam(a, c, 0.1, 0.1, 0x0000ff);
    const mid = a.map((v, i) => (v + c[i]) / 2);
    assertOutward(b, mid);
    const bb = b.bounds();
    const span = Math.hypot(...bb.max.map((v, i) => v - bb.min[i]));
    const len = Math.hypot(...c.map((v, i) => v - a[i]));
    assert.ok(span >= len && span <= len + 0.25, `span ${span} vs length ${len}`);
  }
});

test('cylinder: closed, outward, n sides', () => {
  const b = new MeshBuilder();
  b.cylinder([0, 0, 0], [0, 0, 1], 0.2, 8, 0x888888);
  // 8 sides x 2 triangles + 2 caps x 8 triangles = 32 triangles.
  assert.equal(b.positions.length / 9, 32);
  assertOutward(b, [0, 0, 0.5]);
});

test('transform offset applies to everything added while it is set', () => {
  const b = new MeshBuilder();
  b.setOffset([10, 0, 0]);
  b.box([0, 0, 0], [1, 1, 1], 0xffffff);
  b.setOffset([0, 0, 0]);
  const bb = b.bounds();
  assert.deepEqual(bb.min, [9.5, -0.5, -0.5]);
  assert.equal(b.triangleCount, 12);
});
