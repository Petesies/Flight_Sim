import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../src/core/sim.js';
import { G } from '../src/core/units.js';

const HZ = 120;

for (const aircraft of ['skylark', 'swift']) {
  test(`${aircraft}: rests on the runway without drifting or crashing`, () => {
    const sim = new Simulation({ aircraft, start: 'runway' });
    const p0 = sim.state.position.clone();
    sim.run(HZ * 5, { parkingBrake: true });
    const s = sim.state;
    assert.equal(s.crashed, false, s.crashReason);
    assert.ok(s.onGround);
    assert.ok(Math.hypot(s.position.x - p0.x, s.position.z - p0.z) < 0.5, 'drift < 0.5 m');
    assert.ok(Math.abs(s.verticalSpeed) < 0.05, 'settled');
  });

  test(`${aircraft}: trimmed air start holds altitude hands-off for 60 s`, () => {
    const sim = new Simulation({ aircraft, start: 'air' });
    const alt0 = sim.state.altitude;
    sim.run(HZ * 60);
    assert.equal(sim.state.crashed, false, sim.state.crashReason);
    assert.ok(Math.abs(sim.state.altitude - alt0) < 15, `altitude change ${sim.state.altitude - alt0}`);
    assert.ok(Math.abs(sim.state.roll) < 2 && Math.abs(sim.state.pitch) < 5);
  });

  test(`${aircraft}: controls move the aircraft the right way`, () => {
    let sim = new Simulation({ aircraft, start: 'air' });
    sim.run(HZ * 1, { roll: 1 });
    assert.ok(sim.state.roll > 10, `roll right gives + roll (${sim.state.roll})`);
    sim = new Simulation({ aircraft, start: 'air' });
    const p0 = sim.state.pitch;
    sim.run(HZ * 1, { pitch: 0.5 });
    assert.ok(sim.state.pitch > p0 + 2, `pull gives nose up (${sim.state.pitch})`);
    sim = new Simulation({ aircraft, start: 'air' });
    sim.run(HZ * 2, { yaw: 1 });
    assert.ok(sim.state.turnRate > 0.5 || sim.state.heading > 0.5, 'right rudder yaws right');
  });

  test(`${aircraft}: with the engine off, total energy only decreases (within integrator tolerance)`, () => {
    const sim = new Simulation({ aircraft, start: 'air' });
    const energy = (s) => 0.5 * s.velocity.lengthSq() + G * s.position.y; // per unit mass
    let prev = energy(sim.state);
    let maxGain = 0;
    sim.run(HZ * 40, (i, s) => {
      const e = energy(s);
      maxGain = Math.max(maxGain, e - prev);
      prev = e;
      return { engineOn: false, throttle: 0 };
    });
    // Semi-implicit Euler may gain a tiny amount per step; allow 0.05 J/kg per step.
    assert.ok(maxGain < 0.05, `energy gain per step ${maxGain}`);
    assert.ok(energy(sim.state) < energy(new Simulation({ aircraft, start: 'air' }).state), 'net energy lost');
  });

  test(`${aircraft}: same inputs give the same trajectory (determinism)`, () => {
    const script = (i) => ({ throttle: 0.8, pitch: Math.sin(i / 200) * 0.3, roll: Math.cos(i / 300) * 0.4 });
    const a = new Simulation({ aircraft, start: 'air', seed: 77 }).run(HZ * 30, script);
    const b = new Simulation({ aircraft, start: 'air', seed: 77 }).run(HZ * 30, script);
    assert.deepEqual(a.position.toArray(), b.position.toArray());
    assert.deepEqual([a.quaternion.x, a.quaternion.y, a.quaternion.z, a.quaternion.w], [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w]);
  });
}

test('skylark: steady glide ratio matches lift/drag', () => {
  // Engine off, trimmed for ~70 kt. After the phugoid damps, tan(glide angle) = D/L.
  const sim = new Simulation({ aircraft: 'skylark', start: 'air' });
  sim.state.position.y += 2000;
  sim.run(HZ * 150, { engineOn: false, throttle: 0, trim: 0.3 });
  const s = sim.state, f = s.forces;
  const glide = s.groundSpeed / -s.verticalSpeed;
  const ld = f.lift / (f.drag - f.thrust); // thrust is negative (windmilling drag) with the engine off
  assert.ok(glide > 7 && glide < 13, `plausible light-aircraft glide ratio (${glide.toFixed(2)})`);
  assert.ok(Math.abs(glide - ld) / ld < 0.1, `glide ${glide.toFixed(2)} vs L/D ${ld.toFixed(2)}`);
});

test('skylark: takes off within 600 m at full throttle', () => {
  const sim = new Simulation({ aircraft: 'skylark', start: 'runway' });
  const p0 = sim.state.position.clone();
  let liftoff = null;
  sim.run(HZ * 60, (i, s) => {
    if (!liftoff && !s.onGround && s.agl > 2) liftoff = Math.hypot(s.position.x - p0.x, s.position.z - p0.z);
    return { throttle: 1, pitch: s.ias > sim.def.vSpeeds.rotate ? 0.35 : 0 };
  });
  assert.ok(liftoff !== null && liftoff < 600, `lift-off distance ${liftoff}`);
});

for (const aircraft of ['skylark', 'swift']) {
  test(`${aircraft}: over-rotating on take-off scrapes the tail but does not crash`, () => {
    // A heavy-handed keyboard pilot: full back stick at rotation speed, held for 3 s.
    const sim = new Simulation({ aircraft, start: 'runway' });
    let rotateAt = null;
    const events = [];
    // Then hold about 10° nose-up, and stop 8 s after rotation (the hold is only a rough P-controller).
    for (let i = 0; i < HZ * 60 && !(rotateAt !== null && i - rotateAt > HZ * 8); i++) {
      const s = sim.state;
      events.push(...s.events.splice(0));
      if (rotateAt === null && s.ias > sim.def.vSpeeds.rotate) rotateAt = i;
      const pulling = rotateAt !== null && i - rotateAt < HZ * 3;
      const hold = Math.max(-1, Math.min(1, (10 - s.pitch) * 0.06 - s.omega.y * 0.3));
      sim.run(1, { throttle: 1, gearDown: true, pitch: pulling ? 1 : rotateAt !== null ? hold : 0 });
    }
    assert.equal(sim.state.crashed, false, sim.state.crashReason);
    assert.ok(events.some((e) => e.type === 'scrape' && e.part === 'tail'), 'tail scrape event');
    assert.ok(!sim.state.onGround && sim.state.agl > 2, `airborne after the scrape (agl ${sim.state.agl})`);
  });
}

for (const aircraft of ['skylark', 'swift']) {
  test(`${aircraft}: runway start is trimmed for take-off; after rotation it climbs out hands-off`, () => {
    // Pilot: full power, hold about 9° nose-up from Vr until 2 s after lift-off, then let go.
    const sim = new Simulation({ aircraft, start: 'runway' });
    let rot = null, air = null, minAgl = Infinity, minIas = Infinity;
    for (let i = 0; i < HZ * 75; i++) {
      const s = sim.state;
      s.events.length = 0;
      if (rot === null && s.ias > sim.def.vSpeeds.rotate) rot = i;
      if (rot !== null && air === null && !s.onGround && s.agl > 3) air = i;
      const holding = rot !== null && (air === null || i - air < HZ * 2);
      const pitch = holding ? Math.max(-1, Math.min(1, (9 - s.pitch) * 0.12 - s.omega.y * 0.5)) : 0;
      sim.run(1, { throttle: 1, pitch });
      if (air !== null && i - air > HZ * 3) { minAgl = Math.min(minAgl, s.agl); minIas = Math.min(minIas, s.ias); }
    }
    assert.equal(sim.state.crashed, false, sim.state.crashReason);
    assert.ok(air !== null && (air - rot) / HZ < 8, 'lifts off within 8 s of rotation');
    assert.ok(minAgl > 5, `stays airborne hands-off (min agl ${minAgl.toFixed(1)} m)`);
    assert.ok(minIas > sim.def.vSpeeds.stall * 1.1, `never near the stall hands-off (min ${(minIas * 1.944).toFixed(0)} kt)`);
  });
}

test('dropping the tail hard onto the runway is still a crash', () => {
  const sim = new Simulation({ aircraft: 'skylark', start: 'air' });
  const s = sim.state;
  const h = sim.world.heightAt(s.position.x, s.position.z);
  sim.fm.reset({ x: s.position.x, y: h + 3, z: s.position.z, heading: 0, pitch: 16, speed: 25 });
  sim.fm.state.velocity.y = -6;
  sim.run(HZ * 3, { throttle: 0 });
  assert.equal(sim.state.crashed, true);
  assert.match(sim.state.crashReason, /tail|gear/i);
});

test('flying into the ground is a crash with a reason', () => {
  // Hold a 25-degree dive with a simple pitch controller until impact.
  const sim = new Simulation({ aircraft: 'skylark', start: 'air' });
  sim.run(HZ * 120, (i, s) => ({ throttle: 0.5, pitch: Math.max(-1, Math.min(1, (-25 - s.pitch) * 0.05 - s.omega.y * 0.3)), roll: -s.roll * 0.03 }));
  assert.equal(sim.state.crashed, true);
  assert.ok(sim.state.crashReason.length > 5);
  assert.ok(sim.state.events.some((e) => e.type === 'crash'));
});

test('a normal approach start can land without crashing', () => {
  // Simple scripted pilot: hold the glide path to 15 m, then flare and cut power.
  const sim = new Simulation({ aircraft: 'skylark', start: 'approach' });
  sim.run(HZ * 240, (i, s) => {
    const flare = s.agl < 12;
    const targetVs = flare ? -0.6 : -1.8;
    const pitch = Math.max(-1, Math.min(1, (targetVs - s.verticalSpeed) * 0.15 - s.omega.y * 0.8));
    return {
      throttle: flare ? 0 : Math.max(0, Math.min(1, 0.35 + (sim.def.vSpeeds.approach - s.ias) * 0.05)),
      pitch, roll: -s.roll * 0.03, brake: s.onGround ? 0.6 : 0, flaps: 2,
    };
  });
  const s = sim.state;
  assert.equal(s.crashed, false, s.crashReason);
  assert.ok(s.onGround, 'ended on the ground');
  assert.ok(s.groundSpeed < 2, `stopped (gs ${s.groundSpeed})`);
});
