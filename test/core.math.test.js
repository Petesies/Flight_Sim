import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Quat, Vec3, headingPitchRoll, toAero, fromAero, angleDiff } from '../src/core/math.js';
import { mulberry32, hash2 } from '../src/core/rng.js';
import { atmosphere } from '../src/core/units.js';

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} expected ${b}, got ${a}`);

test('heading/pitch/roll round-trips through a quaternion', () => {
  for (const [h, p, r] of [[0, 0, 0], [90, 10, -20], [237, -35, 60], [359, 80, 170], [12, -5, -179]]) {
    const q = Quat.fromHeadingPitchRoll(h, p, r);
    const o = headingPitchRoll(q);
    near(angleDiff(o.heading, h), 0, 1e-6, 'heading');
    near(o.pitch, p, 1e-6, 'pitch');
    near(angleDiff(o.roll, r), 0, 1e-6, 'roll');
  }
});

test('frame conventions: heading 90 points the nose east, + roll drops the right wing', () => {
  const east = Quat.fromHeadingPitchRoll(90, 0, 0).rotate(new Vec3(0, 0, -1));
  near(east.x, 1, 1e-9); near(east.z, 0, 1e-9);
  const rightWing = Quat.fromHeadingPitchRoll(0, 0, 30).rotate(new Vec3(1, 0, 0));
  assert.ok(rightWing.y < 0, 'right wing should be lower in a right bank');
  const nose = Quat.fromHeadingPitchRoll(0, 20, 0).rotate(new Vec3(0, 0, -1));
  assert.ok(nose.y > 0, 'nose should point up with positive pitch');
});

test('aero frame mapping is a proper rotation and invertible', () => {
  const v = new Vec3(1.5, -2, 3.25);
  const back = fromAero(toAero(v));
  assert.deepEqual(back.toArray(), v.toArray());
  // Forward (-z) is aero +x; up (+y) is aero -z; right (+x) is aero +y.
  assert.deepEqual(toAero(new Vec3(0, 0, -1)).toArray(), [1, 0, -0]);
  assert.deepEqual(toAero(new Vec3(0, 1, 0)).toArray(), [-0, 0, -1]);
  // Cross products are preserved (right-handedness): aero x × aero y = aero z.
  const z = new Vec3().crossVectors(toAero(new Vec3(0, 0, -1)), toAero(new Vec3(1, 0, 0)));
  assert.deepEqual(z.toArray().map((n) => n + 0), toAero(new Vec3(0, -1, 0)).toArray().map((n) => n + 0));
});

test('seeded randomness is deterministic', () => {
  const a = mulberry32(42), b = mulberry32(42);
  for (let i = 0; i < 100; i++) assert.equal(a(), b());
  assert.equal(hash2(3, -7, 99), hash2(3, -7, 99));
  assert.notEqual(hash2(3, -7, 99), hash2(3, -7, 100));
});

test('ISA atmosphere matches reference values', () => {
  near(atmosphere(0).rho, 1.225, 0.001);
  near(atmosphere(3000).rho, 0.9093, 0.002);
  near(atmosphere(11000).T, 216.65, 0.01);
});
