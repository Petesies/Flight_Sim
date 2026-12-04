// Tests for the pure state -> instrument mapping (src/cockpit/readings.js).
// No three.js or DOM: the mapping is plain maths, so it runs under node:test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getAircraft } from '../src/core/aircraft/aircraft.js';
import { Simulation } from '../src/core/sim.js';
import { Quat, DEG } from '../src/core/math.js';
import { MS_TO_KT, FT_TO_M, KT_TO_MS } from '../src/core/units.js';
import {
  createDialSpecs, createReadings, computeReadings, dialAngle, attitudeUvMatrix, controlPose,
} from '../src/cockpit/readings.js';

const skylark = getAircraft('skylark');
const swift = getAircraft('swift');
const close = (a, b, eps = 1e-9, msg) => assert.ok(Math.abs(a - b) <= eps, msg ?? `${a} != ${b} (eps ${eps})`);

/** A state object shaped like FlightModel.state, with defaults for level flight. */
function fakeState(def, o = {}) {
  const base = new Simulation({ aircraft: def.id, start: 'air' }).state;
  const s = structuredClone({ ...base, quaternion: undefined, position: undefined, velocity: undefined, omega: undefined, wind: undefined });
  s.quaternion = new Quat();
  s.position = { x: 0, y: 1000, z: 0 };
  s.velocity = { x: 0, y: 0, z: -50 };
  s.omega = { x: 0, y: 0, z: 0 };
  s.wind = { x: 0, y: 0, z: 0 };
  Object.assign(s, o);
  if (o.controls) s.controls = { ...base.controls, ...o.controls };
  if (o.engine) s.engine = { ...base.engine, ...o.engine };
  return s;
}

test('dialAngle maps linearly and clamps to the sweep', () => {
  const spec = { min: 0, max: 100, a0: 0, a1: Math.PI };
  close(dialAngle(spec, 0), 0);
  close(dialAngle(spec, 50), Math.PI / 2);
  close(dialAngle(spec, 100), Math.PI);
  close(dialAngle(spec, -20), 0, 1e-12, 'clamped low');
  close(dialAngle(spec, 500), Math.PI, 1e-12, 'clamped high');
});

test('airspeed arcs come from the aircraft definition', () => {
  const asi = createDialSpecs(skylark).airspeed;
  const kt = (ms) => ms * MS_TO_KT;
  const arc = (c) => asi.arcs.find((a) => a.color === c);
  close(arc('green').from, kt(skylark.vSpeeds.stall), 1e-9);
  close(arc('white').to, kt(skylark.vSpeeds.flapsMax), 1e-9);
  close(arc('yellow').to, kt(skylark.limits.vne), 1e-9);
  close(asi.redline, kt(skylark.limits.vne), 1e-9);
  // Full-flap stall speed is derived from CLmax, so it must sit below the clean stall speed.
  assert.ok(arc('white').from < arc('green').from, 'Vs0 < Vs1');
  assert.ok(arc('white').from > 30 && arc('white').from < 48, `Vs0 plausible, got ${arc('white').from}`);
  assert.ok(asi.max >= kt(skylark.limits.vne), 'scale covers Vne');
  const sw = createDialSpecs(swift).airspeed;
  assert.ok(sw.max >= kt(swift.limits.vne), 'swift scale covers Vne');
});

test('airspeed needle reads IAS in knots', () => {
  const specs = createDialSpecs(skylark);
  const r = createReadings();
  computeReadings(skylark, specs, fakeState(skylark, { ias: 100 * KT_TO_MS }), r);
  close(r.airspeedKt, 100, 1e-9);
  close(r.airspeed, dialAngle(specs.airspeed, 100), 1e-12);
});

test('altimeter pointers: 100 ft, 1000 ft and 10 000 ft hands', () => {
  const specs = createDialSpecs(skylark);
  const r = createReadings();
  computeReadings(skylark, specs, fakeState(skylark, { altitude: 3250 * FT_TO_M }), r);
  close(r.altitudeFt, 3250, 1e-6);
  close(r.alt100, ((3250 % 1000) / 1000) * 2 * Math.PI, 1e-6);
  close(r.alt1000, ((3250 % 10000) / 10000) * 2 * Math.PI, 1e-6);
  close(r.alt10000, (3250 / 100000) * 2 * Math.PI, 1e-6);
});

test('VSI: zero at 9 o\'clock, climb moves clockwise toward 12', () => {
  const specs = createDialSpecs(skylark);
  const r = createReadings();
  computeReadings(skylark, specs, fakeState(skylark, { verticalSpeed: 0 }), r);
  close(r.vsi, -Math.PI / 2, 1e-12);
  computeReadings(skylark, specs, fakeState(skylark, { verticalSpeed: 1000 / 196.85 }), r);
  assert.ok(r.vsi > -Math.PI / 2, 'climb is clockwise of 9 o\'clock');
  close(r.vsiFpm, 1000, 0.01);
  computeReadings(skylark, specs, fakeState(skylark, { verticalSpeed: -1000 / 196.85 }), r);
  assert.ok(r.vsi < -Math.PI / 2, 'descent is anticlockwise');
});

test('heading card turns so the current heading is at the top', () => {
  const specs = createDialSpecs(skylark);
  const r = createReadings();
  computeReadings(skylark, specs, fakeState(skylark, { heading: 90 }), r);
  // The card is drawn with N at the top; E (90 deg clockwise) must come to the top,
  // so the card turns anticlockwise by 90 deg: dial angle -90 deg.
  close(r.headingCard, -90 * DEG, 1e-12);
});

test('turn coordinator: right turn banks the symbol right, slip ball follows lateralG', () => {
  const specs = createDialSpecs(skylark);
  const r = createReadings();
  computeReadings(skylark, specs, fakeState(skylark, { turnRate: 3, lateralG: 0.1, gLoad: 1 }), r);
  assert.ok(r.turnSymbol > 0, 'standard-rate right turn: symbol rotates clockwise');
  close(r.turnSymbol, specs.turn.standardRateAngle, 1e-12, 'standard rate lands on the mark');
  assert.ok(r.slipBall > 0, 'positive lateralG: ball to the right');
  close(r.slipBall, Math.atan2(0.1, 1), 1e-12, 'ball angle = atan(lateral/normal)');
  computeReadings(skylark, specs, fakeState(skylark, { turnRate: -30, lateralG: -5 }), r);
  assert.ok(r.turnSymbol >= -specs.turn.maxAngle - 1e-12, 'symbol clamped');
  assert.ok(r.slipBall >= -specs.turn.ballMax - 1e-12, 'ball clamped to the tube');
});

test('tachometer and N1', () => {
  const r = createReadings();
  const ss = createDialSpecs(skylark);
  computeReadings(skylark, ss, fakeState(skylark, { engine: { rpm: 2400 } }), r);
  close(r.rpm, dialAngle(ss.rpm, 2400), 1e-12);
  assert.equal(ss.rpm.redline, skylark.engine.maxRpm);
  const ws = createDialSpecs(swift);
  computeReadings(swift, ws, fakeState(swift, { engine: { n1: 0.85 } }), r);
  close(r.n1Pct, 85, 1e-9);
  close(r.n1, dialAngle(ws.n1, 85), 1e-12);
});

test('flap indicator interpolates degrees between stages; lever shows the selection', () => {
  const r = createReadings();
  const ss = createDialSpecs(skylark);
  computeReadings(skylark, ss, fakeState(skylark, { controls: { flaps: 1.5, flapsTarget: 2 } }), r);
  close(r.flapDeg, 15, 1e-9); // halfway between 10 and 20 deg
  close(r.flapLever, 2 / 3, 1e-12); // stage 2 of 0..3
});

test('gear lights: green down and locked, red in transit, off when up', () => {
  const r = createReadings();
  const ws = createDialSpecs(swift);
  computeReadings(swift, ws, fakeState(swift, { controls: { gear: 1 } }), r);
  assert.equal(r.gearLight, 'green');
  computeReadings(swift, ws, fakeState(swift, { controls: { gear: 0.4 } }), r);
  assert.equal(r.gearLight, 'red');
  computeReadings(swift, ws, fakeState(swift, { controls: { gear: 0 } }), r);
  assert.equal(r.gearLight, 'off');
});

test('warnings: stall light, brake light, master caution', () => {
  const r = createReadings();
  const ss = createDialSpecs(skylark);
  computeReadings(skylark, ss, fakeState(skylark, { stallWarning: true, controls: { parkingBrake: true } }), r);
  assert.equal(r.stallLight, true);
  assert.equal(r.brakeLight, true);
  const ws = createDialSpecs(swift);
  for (const flag of ['stallWarning', 'overspeed', 'overstress']) {
    computeReadings(swift, ws, fakeState(swift, { [flag]: true }), r);
    assert.equal(r.masterCaution, true, flag);
  }
  computeReadings(swift, ws, fakeState(swift), r);
  assert.equal(r.masterCaution, false);
});

test('G meter and AoA dials', () => {
  const r = createReadings();
  const ws = createDialSpecs(swift);
  computeReadings(swift, ws, fakeState(swift, { gLoad: 4, alpha: 8 }), r);
  close(r.g, dialAngle(ws.g, 4), 1e-12);
  close(r.aoa, dialAngle(ws.aoa, 8), 1e-12);
  close(ws.aoa.stall, swift.aero.alphaStall / DEG, 1e-9);
  assert.equal(ws.g.limitHigh, swift.limits.gMax);
  assert.equal(ws.g.limitLow, swift.limits.gMin);
});

test('flight-path marker: zero when velocity is along the nose, below the nose when sinking', () => {
  const r = createReadings();
  const ws = createDialSpecs(swift);
  // Identity attitude: nose points north (-z). Velocity straight ahead.
  computeReadings(swift, ws, fakeState(swift, { velocity: { x: 0, y: 0, z: -100 } }), r);
  assert.equal(r.fpmValid, true);
  close(r.fpmElev, 0, 1e-12);
  close(r.fpmAz, 0, 1e-12);
  computeReadings(swift, ws, fakeState(swift, { velocity: { x: 10, y: -10, z: -100 } }), r);
  close(r.fpmElev, Math.atan2(-10, 100), 1e-12, 'sinking: FPM below boresight');
  close(r.fpmAz, Math.atan2(10, 100), 1e-12, 'drifting right: FPM right of boresight');
  computeReadings(swift, ws, fakeState(swift, { velocity: { x: 0, y: 0, z: 0 } }), r);
  assert.equal(r.fpmValid, false, 'no FPM when stationary');
});

test('attitude UV matrix: pitch shows sky at the centre, right roll puts ground on the right', () => {
  const m = new Array(9);
  const apply = (u, v) => [m[0] * u + m[1] * v + m[2], m[3] * u + m[4] * v + m[5]];
  const window = 30, span = 90; // window shows +/-30 deg, texture covers +/-90 deg
  attitudeUvMatrix(0, 0, window, span, m);
  close(apply(0.5, 0.5)[1], 0.5, 1e-12, 'level: horizon at the centre');
  attitudeUvMatrix(10, 0, window, span, m);
  close(apply(0.5, 0.5)[1], 0.5 + 10 / (2 * span), 1e-12, 'nose up 10: centre shows 10 deg above horizon');
  attitudeUvMatrix(0, 30, window, span, m);
  assert.ok(apply(1, 0.5)[1] < 0.5, 'right bank: right edge samples ground');
  assert.ok(apply(0, 0.5)[1] > 0.5, 'right bank: left edge samples sky');
});

test('control pose: pull = aft, roll right = clockwise, right rudder = right pedal forward', () => {
  const p = controlPose(skylark, { elevator: 1, aileron: 1, rudder: 1, throttle: 1, flapsTarget: 0 }, {});
  assert.ok(p.yokeAft > 0, 'pull: yoke moves aft (+z)');
  assert.ok(p.yokeRoll < 0, 'roll right: yoke turns clockwise as seen by the pilot (negative about +z)');
  assert.ok(p.pedalRight < 0 && p.pedalLeft > 0, 'right rudder: right pedal forward (-z), left aft');
  const q = controlPose(swift, { elevator: 1, aileron: 1, rudder: 0, throttle: 1, flapsTarget: 0 }, {});
  assert.ok(q.stickPitch > 0, 'pull: stick top rotates aft (positive about +x moves +y toward +z)');
  assert.ok(q.stickRoll < 0, 'roll right: stick top moves +x (negative about +z)');
  assert.ok(q.throttleLever < 0, 'full throttle: lever top forward (negative about +x)');
  const n = controlPose(swift, { elevator: 0, aileron: 0, rudder: 0, throttle: 0, flapsTarget: 0 }, {});
  assert.ok(n.throttleLever > q.throttleLever, 'idle is aft of full');
});

test('readings work on a live simulation state for both aircraft (no NaN)', () => {
  for (const id of ['skylark', 'swift']) {
    const sim = new Simulation({ aircraft: id, start: 'air' });
    for (let i = 0; i < 240; i++) sim.advance(1 / 60);
    const def = getAircraft(id);
    const r = createReadings();
    computeReadings(def, createDialSpecs(def), sim.state, r);
    for (const [k, v] of Object.entries(r)) {
      if (typeof v === 'number') assert.ok(Number.isFinite(v), `${id}.${k} = ${v}`);
    }
    assert.ok(r.airspeedKt > 40, `${id} airborne IAS ${r.airspeedKt}`);
  }
});
