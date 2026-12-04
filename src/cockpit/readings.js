// State -> instrument readings and control poses. Pure maths (no three.js, no DOM), unit-tested.
//
// Every dial is described by a spec created once per aircraft by createDialSpecs(def). The dial
// faces are drawn from the same specs, so needle angles and printed markings always agree.
//
// Angle convention ("dial angle"): radians, CLOCKWISE from 12 o'clock as the pilot sees the dial.
// A three.js mesh facing the pilot (+z) turns clockwise for a negative rotation.z, so meshes use
// rotation.z = -dialAngle.
import { DEG, clamp } from '../core/math.js';
import { MS_TO_KT, M_TO_FT, MS_TO_FPM } from '../core/units.js';

const TAU = Math.PI * 2;
const mod = (a, n) => ((a % n) + n) % n;

/** Linear dial: value in [spec.min, spec.max] -> angle in [spec.a0, spec.a1], clamped. */
export function dialAngle(spec, value) {
  const t = clamp((value - spec.min) / (spec.max - spec.min), 0, 1);
  return spec.a0 + (spec.a1 - spec.a0) * t;
}

/**
 * Build the dial specs for an aircraft from its definition. Called once in createCockpit.
 * Fallbacks for data the definition doesn't carry (each documented where it is used):
 * Vno = limits.vno or 0.8 x Vne; the rpm green arc starts at 78% of maxRpm (typical light piston).
 */
export function createDialSpecs(def) {
  const kt = (ms) => ms * MS_TO_KT;
  const jet = def.engine.type === 'jet';
  const vneKt = kt(def.limits.vne);
  const asiStep = vneKt > 300 ? 100 : 20;

  // Full-flap stall speed from the lift curve: Vs0 = Vs1 * sqrt(CLmax_clean / CLmax_fullflap).
  const a = def.aero;
  const clMax = a.CL0 + a.CLa * a.alphaStall;
  const fullFlap = def.flaps[def.flaps.length - 1];
  const vs1 = kt(def.vSpeeds.stall);
  const vs0 = vs1 * Math.sqrt(clMax / (clMax + fullFlap.dCL));
  const vno = kt(def.limits.vno ?? 0.8 * def.limits.vne);

  const airspeed = {
    min: 0, max: Math.ceil((vneKt * 1.2) / asiStep) * asiStep, a0: 0, a1: 330 * DEG,
    major: jet ? 50 : 10, label: jet ? 100 : 20, unit: 'KNOTS',
    arcs: [
      { color: 'white', from: vs0, to: kt(def.vSpeeds.flapsMax), inner: true },
      { color: 'green', from: vs1, to: vno },
      { color: 'yellow', from: vno, to: vneKt },
    ],
    redline: vneKt,
  };

  const maxRpm = def.engine.maxRpm ?? 2700;
  const rpm = {
    min: 0, max: Math.ceil((maxRpm * 1.25) / 500) * 500, a0: -135 * DEG, a1: 135 * DEG,
    major: 500, minor: 100, label: 500, labelScale: 0.01, unit: 'RPM x100',
    arcs: [{ color: 'green', from: Math.round((0.78 * maxRpm) / 100) * 100, to: maxRpm }],
    redline: maxRpm,
  };

  const n1 = {
    min: 0, max: 110, a0: -135 * DEG, a1: 135 * DEG, major: 10, minor: 5, label: 20, unit: 'N1 %',
    arcs: [{ color: 'green', from: Math.round((def.engine.idleN1 ?? 0.55) * 100), to: 100 }],
    redline: 100,
  };

  const maxFpm = jet ? 6000 : 2000;
  const vsi = {
    min: -maxFpm, max: maxFpm, a0: -260 * DEG, a1: 80 * DEG, // zero at 9 o'clock, +-170 deg sweep
    major: jet ? 1000 : 500, minor: jet ? 500 : 100, label: jet ? 2000 : 500, labelScale: jet ? 0.001 : 0.01,
    labelAbs: true, unit: jet ? 'FPM x1000' : 'FPM x100',
  };

  const gMin = def.limits.gMin, gMax = def.limits.gMax;
  const g = {
    min: Math.floor(gMin), max: Math.ceil(gMax) + 1, a0: -150 * DEG, a1: 150 * DEG,
    major: 1, label: jet ? 2 : 1, unit: 'G', limitLow: gMin, limitHigh: gMax,
  };

  const aoa = {
    min: -5, max: 30, a0: -135 * DEG, a1: 135 * DEG, major: 5, label: 10, unit: 'AOA deg',
    stall: a.alphaStall / DEG,
  };

  const stagesDeg = def.flaps.map((f) => f.deg);
  const flaps = {
    min: 0, max: stagesDeg[stagesDeg.length - 1], a0: -60 * DEG, a1: 60 * DEG, stages: stagesDeg, unit: 'FLAPS',
  };

  return {
    airspeed, rpm, n1, vsi, g, aoa, flaps,
    altimeter: { unit: 'FT' },
    // Turn coordinator: standard rate (3 deg/s) lands on the "L/R" marks at 20 deg.
    turn: { standardRate: 3, standardRateAngle: 20 * DEG, maxAngle: 35 * DEG, ballMax: 0.3 },
    // Attitude ball: the visible window spans +-windowDeg of pitch; the texture spans +-90 deg.
    attitude: { windowDeg: jet ? 40 : 30, spanDeg: 90 },
  };
}

/** A readings object with every field present, so update() never allocates or changes shape. */
export function createReadings() {
  return {
    airspeedKt: 0, airspeed: 0,
    altitudeFt: 0, alt100: 0, alt1000: 0, alt10000: 0,
    vsiFpm: 0, vsi: 0,
    headingDeg: 0, headingCard: 0,
    pitch: 0, roll: 0, bank: 0,
    turnSymbol: 0, slipBall: 0,
    rpmValue: 0, rpm: 0,
    n1Pct: 0, n1: 0,
    flapDeg: 0, flapAngle: 0, flapLever: 0,
    trim: 0,
    gLoad: 1, g: 0, alphaDeg: 0, aoa: 0, mach: 0,
    gearLight: 'off',
    stallLight: false, brakeLight: false, masterCaution: false,
    fpmValid: false, fpmElev: 0, fpmAz: 0,
  };
}

/**
 * Fill `out` with readings from a sim state (see src/core/state.md). Allocation-free.
 * @param {object} def aircraft definition
 * @param {object} specs from createDialSpecs(def)
 * @param {object} s sim state (read only)
 * @param {object} out from createReadings()
 */
export function computeReadings(def, specs, s, out) {
  out.airspeedKt = s.ias * MS_TO_KT;
  out.airspeed = dialAngle(specs.airspeed, out.airspeedKt);

  const ft = s.altitude * M_TO_FT;
  out.altitudeFt = ft;
  out.alt100 = (mod(ft, 1000) / 1000) * TAU;
  out.alt1000 = (mod(ft, 10000) / 10000) * TAU;
  out.alt10000 = (mod(ft, 100000) / 100000) * TAU;

  out.vsiFpm = s.verticalSpeed * MS_TO_FPM;
  out.vsi = dialAngle(specs.vsi, out.vsiFpm);

  out.headingDeg = s.heading;
  out.headingCard = -s.heading * DEG;

  out.pitch = s.pitch;
  out.roll = s.roll;
  out.bank = -s.roll * DEG; // the bank pointer turns with the horizon: anticlockwise for right roll

  const t = specs.turn;
  out.turnSymbol = clamp((s.turnRate / t.standardRate) * t.standardRateAngle, -t.maxAngle, t.maxAngle);
  // An inclinometer ball settles along the apparent vertical: atan(lateral / normal acceleration).
  out.slipBall = clamp(Math.atan2(s.lateralG, Math.max(s.gLoad, 0.2)), -t.ballMax, t.ballMax);

  const e = s.engine;
  out.rpmValue = e.rpm || 0;
  out.rpm = dialAngle(specs.rpm, out.rpmValue);
  out.n1Pct = (e.n1 || 0) * 100;
  out.n1 = dialAngle(specs.n1, out.n1Pct);

  const c = s.controls, stages = specs.flaps.stages, last = stages.length - 1;
  const f = clamp(c.flaps, 0, last), i0 = Math.floor(f), i1 = Math.min(i0 + 1, last);
  out.flapDeg = stages[i0] + (stages[i1] - stages[i0]) * (f - i0);
  out.flapAngle = dialAngle(specs.flaps, out.flapDeg);
  out.flapLever = last > 0 ? clamp(c.flapsTarget, 0, last) / last : 0;
  out.trim = clamp(c.trim, -1, 1);

  out.gLoad = s.gLoad;
  out.g = dialAngle(specs.g, s.gLoad);
  out.alphaDeg = s.alpha;
  out.aoa = dialAngle(specs.aoa, s.alpha);
  out.mach = s.mach || 0;

  out.gearLight = c.gear >= 0.999 ? 'green' : c.gear <= 0.001 ? 'off' : 'red';
  out.stallLight = !!s.stallWarning;
  out.brakeLight = !!c.parkingBrake;
  out.masterCaution = !!(s.stallWarning || s.overspeed || s.overstress);

  // Flight-path marker: world velocity rotated into the body frame (inverse of the body->world quaternion).
  const q = s.quaternion, v = s.velocity;
  const qx = -q.x, qy = -q.y, qz = -q.z, qw = q.w; // conjugate
  const tx = 2 * (qy * v.z - qz * v.y), ty = 2 * (qz * v.x - qx * v.z), tz = 2 * (qx * v.y - qy * v.x);
  const bx = v.x + qw * tx + (qy * tz - qz * ty);
  const by = v.y + qw * ty + (qz * tx - qx * tz);
  const bz = v.z + qw * tz + (qx * ty - qy * tx);
  const fwd = -bz;
  out.fpmValid = fwd > 5;
  out.fpmElev = out.fpmValid ? Math.atan2(by, fwd) : 0;
  out.fpmAz = out.fpmValid ? Math.atan2(bx, fwd) : 0;
  return out;
}

/**
 * UV transform (row-major 3x3) for the attitude ball texture shown in a circular window.
 * The texture is drawn with the horizon at v = 0.5, sky above, spanning +-spanDeg vertically
 * (and the same degrees-per-unit horizontally). The window shows +-windowDeg.
 * Right roll turns the horizon anticlockwise; nose-up moves it down.
 */
export function attitudeUvMatrix(pitchDeg, rollDeg, windowDeg, spanDeg, out) {
  const k = windowDeg / spanDeg, r = rollDeg * DEG, c = Math.cos(r), s = Math.sin(r);
  out[0] = k * c; out[1] = k * s; out[2] = 0.5 - 0.5 * k * (c + s);
  out[3] = -k * s; out[4] = k * c; out[5] = 0.5 + pitchDeg / (2 * spanDeg) - 0.5 * k * (c - s);
  out[6] = 0; out[7] = 0; out[8] = 1;
  return out;
}

/**
 * Control positions from state.controls (ADR-0003 signs: + = nose up / roll right / yaw right).
 * Offsets in metres along body axes and rotations in radians about body axes (x right, y up, z back):
 * - yokeAft: + = toward the pilot. yokeRoll: about +z; roll right = clockwise from the seat = negative.
 * - stickPitch: about +x; pull = top aft = positive. stickRoll: about +z; right = negative.
 * - pedalLeft/Right: z offset; right rudder = right pedal forward (-z).
 * - throttleKnob: push-pull knob z offset (in = full). throttleLever: about +x; forward = negative.
 * - flapLever: 0 (up) .. 1 (full), from the selected stage.
 */
export function controlPose(def, c, out) {
  out.yokeAft = c.elevator * 0.07;
  out.yokeRoll = -c.aileron * 50 * DEG;
  out.stickPitch = c.elevator * 14 * DEG;
  out.stickRoll = -c.aileron * 14 * DEG;
  out.pedalRight = -c.rudder * 0.05;
  out.pedalLeft = c.rudder * 0.05;
  out.throttleKnob = 0.07 - 0.06 * clamp(c.throttle, 0, 1);
  out.throttleLever = -(clamp(c.throttle, 0, 1) - 0.5) * 60 * DEG;
  const last = def.flaps.length - 1;
  out.flapLever = last > 0 ? clamp(c.flapsTarget, 0, last) / last : 0;
  return out;
}
