// Aircraft definitions. Pure data, used by the flight model, renderer, cockpit and audio.
//
// Geometry is in the BODY frame (metres, origin at the centre of gravity):
//   x = right, y = up, z = back (forward is -z).
// Aero coefficients use the "command" sign convention: a positive control command is
// pitch up / roll right / yaw right, so e.g. Cm_de > 0 and Cl_da > 0.
// Coefficients are per radian; rates are non-dimensionalised (p*b/2V, q*c/2V, r*b/2V).
import { DEG } from '../math.js';
import { KT_TO_MS } from '../units.js';

export const AIRCRAFT = {
  skylark: {
    id: 'skylark',
    name: 'Skylark T-1',
    role: 'Four-seat high-wing piston trainer',
    description: 'Forgiving, stable and slow. Fixed gear, 160 hp, steam-gauge panel. The one to learn on.',
    mass: 1043,
    inertia: { Ixx: 1285, Iyy: 1825, Izz: 2667, Ixz: 0 },
    wing: { S: 16.17, b: 10.97, c: 1.49, e: 0.75 },
    aero: {
      CL0: 0.31, CLa: 5.143, CLq: 3.9, CLde: -0.43,
      alphaStall: 15 * DEG, stallSharpness: 30,
      CD0: 0.031,
      CYb: -0.31, CYdr: -0.187,
      Clb: -0.089, Clp: -0.47, Clr: 0.096, Clda: 0.178, Cldr: -0.0147,
      Cm0: 0.03, Cma: -0.89, Cmq: -12.4, Cmde: 1.28,
      Cnb: 0.065, Cnp: -0.03, Cnr: -0.099, Cnda: -0.02, Cndr: 0.0657,
    },
    flaps: [
      { deg: 0, dCL: 0, dCD: 0, dCm: 0 },
      { deg: 10, dCL: 0.25, dCD: 0.008, dCm: -0.01 },
      { deg: 20, dCL: 0.45, dCD: 0.025, dCm: -0.02 },
      { deg: 30, dCL: 0.6, dCD: 0.05, dCm: -0.03 },
    ],
    flapRate: 0.4, // stages per second
    controls: {
      elevatorMax: 25 * DEG, aileronMax: 15 * DEG, rudderMax: 16 * DEG,
      surfaceRate: 3.0, // command units per second the surfaces can move
      trimRange: 0.35, // fraction of elevator authority the trim can offset
    },
    engine: {
      type: 'piston', maxPower: 119000, propEfficiency: 0.8, staticThrust: 2400,
      idleRpm: 700, maxRpm: 2700, rpmTimeConstant: 0.6, idleThrottle: 0.04,
      propRadius: 0.95, propPosition: [0, 0, -2.55],
    },
    gear: {
      retractable: false,
      wheels: [
        { name: 'nose', position: [0, -1.25, -1.7], steerable: true, brakes: false, radius: 0.2 },
        { name: 'left main', position: [-1.25, -1.25, 0.5], steerable: false, brakes: true, radius: 0.25 },
        { name: 'right main', position: [1.25, -1.25, 0.5], steerable: false, brakes: true, radius: 0.25 },
      ],
      stiffness: 42000, damping: 5000, steerMax: 25 * DEG,
      rollingFriction: 0.02, grassRollingFriction: 0.06, brakeFriction: 0.6, lateralFriction: 0.9,
      maxSinkRate: 4.5, // m/s at touchdown before the gear collapses
    },
    // Points that must never touch the ground. Touching = crash with this reason.
    contacts: [
      { name: 'left wingtip', position: [-5.45, 0.95, 0.1] },
      { name: 'right wingtip', position: [5.45, 0.95, 0.1] },
      { name: 'propeller', position: [0, -0.95, -2.55] },
      { name: 'tail', position: [0, -0.1, 5.6], skid: true },
      { name: 'fuselage', position: [0, -0.75, -0.3] },
    ],
    limits: { vne: 160 * KT_TO_MS, gMax: 7.0, gMin: -3.5 },
    vSpeeds: { stall: 48 * KT_TO_MS, rotate: 55 * KT_TO_MS, climb: 75 * KT_TO_MS, cruise: 110 * KT_TO_MS, approach: 65 * KT_TO_MS, flapsMax: 85 * KT_TO_MS },
    spawnAir: { speed: 95 * KT_TO_MS, agl: 900 },
    cockpit: {
      style: 'yoke', // yoke | stick
      eye: [-0.33, 0.5, -0.35],
      // Interior envelope (body frame) the cockpit model must fit inside.
      cabin: { xMin: -0.6, xMax: 0.6, yMin: -0.65, yMax: 0.88, zMin: -1.3, zMax: 1.0 },
      panelZ: -1.2,
      windshield: { bottom: [0.15, -1.3], top: [0.88, -0.8] }, // [y, z] at the centreline
      instruments: ['airspeed', 'attitude', 'altimeter', 'turn', 'heading', 'vsi', 'rpm', 'flaps', 'trim'],
    },
    model: { type: 'high-wing', colors: { body: 0xf2f2f0, trim: 0xc0392b, glass: 0x334455 } },
  },

  swift: {
    id: 'swift',
    name: 'Swift J-2',
    role: 'Tandem two-seat jet trainer',
    description: 'Fast, agile and much less forgiving. Retractable gear, turbofan with spool lag, glass HUD. For when the Skylark feels slow.',
    mass: 4500,
    inertia: { Ixx: 5200, Iyy: 24000, Izz: 28000, Ixz: 0 },
    wing: { S: 18.8, b: 9.46, c: 2.15, e: 0.8 },
    aero: {
      CL0: 0.12, CLa: 4.6, CLq: 5.0, CLde: -0.45,
      alphaStall: 16 * DEG, stallSharpness: 25,
      CD0: 0.022,
      CYb: -0.6, CYdr: -0.15,
      Clb: -0.08, Clp: -0.35, Clr: 0.08, Clda: 0.08, Cldr: -0.01,
      Cm0: 0.0, Cma: -0.6, Cmq: -14, Cmde: 1.0,
      Cnb: 0.12, Cnp: -0.02, Cnr: -0.2, Cnda: -0.005, Cndr: 0.06,
    },
    gearDrag: 0.02,
    flaps: [
      { deg: 0, dCL: 0, dCD: 0, dCm: 0 },
      { deg: 20, dCL: 0.3, dCD: 0.015, dCm: -0.01 },
      { deg: 40, dCL: 0.55, dCD: 0.05, dCm: -0.02 },
    ],
    flapRate: 0.35,
    controls: {
      elevatorMax: 20 * DEG, aileronMax: 20 * DEG, rudderMax: 20 * DEG,
      surfaceRate: 4.0, trimRange: 0.35,
    },
    engine: {
      type: 'jet', maxThrust: 16900, idleThrust: 0.06, spoolUp: 3.0, spoolDown: 2.0,
      idleN1: 0.55, position: [0, 0, 5.0],
    },
    gear: {
      retractable: true, transitionTime: 5,
      wheels: [
        { name: 'nose', position: [0, -1.5, -3.5], steerable: true, brakes: false, radius: 0.25 },
        { name: 'left main', position: [-1.6, -1.5, 0.4], steerable: false, brakes: true, radius: 0.32 },
        { name: 'right main', position: [1.6, -1.5, 0.4], steerable: false, brakes: true, radius: 0.32 },
      ],
      stiffness: 160000, damping: 18000, steerMax: 20 * DEG,
      rollingFriction: 0.02, grassRollingFriction: 0.07, brakeFriction: 0.6, lateralFriction: 0.9,
      maxSinkRate: 5.0,
    },
    contacts: [
      { name: 'left wingtip', position: [-4.73, -0.35, 0.8] },
      { name: 'right wingtip', position: [4.73, -0.35, 0.8] },
      { name: 'nose', position: [0, -0.45, -6.0] },
      { name: 'tail', position: [0, -0.3, 5.2], skid: true },
      { name: 'belly', position: [0, -0.85, 0.0] },
    ],
    limits: { vne: 480 * KT_TO_MS, gMax: 9.0, gMin: -4.5 },
    vSpeeds: { stall: 105 * KT_TO_MS, rotate: 135 * KT_TO_MS, climb: 250 * KT_TO_MS, cruise: 350 * KT_TO_MS, approach: 140 * KT_TO_MS, flapsMax: 200 * KT_TO_MS, gearMax: 220 * KT_TO_MS },
    spawnAir: { speed: 280 * KT_TO_MS, agl: 1500 },
    cockpit: {
      style: 'stick',
      eye: [0, 0.78, -2.8],
      cabin: { xMin: -0.45, xMax: 0.45, yMin: -0.5, yMax: 1.15, zMin: -3.6, zMax: -1.6 },
      panelZ: -3.45,
      canopy: { sill: 0.35, top: 1.2, front: -3.6, back: -1.0 },
      instruments: ['hud', 'airspeed', 'attitude', 'altimeter', 'heading', 'vsi', 'n1', 'gear', 'flaps', 'gmeter', 'aoa'],
    },
    model: { type: 'jet-trainer', colors: { body: 0x9aa7b0, trim: 0xf1c40f, glass: 0x223344 } },
  },
};

export const AIRCRAFT_IDS = Object.keys(AIRCRAFT);
export function getAircraft(id) {
  const def = AIRCRAFT[id];
  if (!def) throw new Error(`Unknown aircraft "${id}". Known: ${AIRCRAFT_IDS.join(', ')}`);
  return def;
}
