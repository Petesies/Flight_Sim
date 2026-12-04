// Skylark T-1 cabin (yoke style): high-wing four-seater with a steam-gauge "six pack".
// Body frame: x right, y up, z back, metres, origin at the CG. Everything fits def.cockpit.cabin,
// except the windshield frame, which follows def.cockpit.windshield.
import * as THREE from 'three';
import { MeshBuilder } from './geometry.js';
import {
  linearDial, altimeter, attitude, headingIndicator, turnCoordinator, trimIndicator, lamp,
} from './instruments.js';

const C = {
  carpet: 0x47413c, panel: 0x34373b, panelLight: 0x44484d, glare: 0x1b1c1e, frame: 0x8f8a82,
  headliner: 0xd6d1c4, headlinerDark: 0xb9b3a5, wall: 0xa59d8f, trim: 0x7d766b, seat: 0x4f6582,
  seatDark: 0x3d4f66, metal: 0x6e7175, black: 0x161616, radio: 0x1d1f22, display: 0x2f8f4e,
  knobRed: 0xc0392b, white: 0xe8e8e0,
};

/** Build the Skylark cabin. Returns { group, update(readings, pose, state) }. */
export function buildSkylark(kit, def, specs) {
  const ck = def.cockpit, pz = ck.panelZ;
  const group = new THREE.Group(); group.name = 'cockpit-skylark';
  const [wy0, wz0] = ck.windshield.bottom, [wy1, wz1] = ck.windshield.top;
  const b = new MeshBuilder();

  // ---- Shell: floor, firewall, ceiling, walls, rear bulkhead -----------------------------------
  b.boxMinMax([-0.6, -0.65, -1.3], [0.6, -0.62, 1.0], C.carpet);
  b.boxMinMax([-0.6, -0.62, -1.3], [0.6, -0.38, -1.27], C.trim); // firewall below the panel
  b.boxMinMax([-0.6, 0.86, wz1], [0.6, 0.9, 1.0], C.headliner);
  b.boxMinMax([-0.6, -0.62, 0.97], [0.6, 0.86, 1.0], C.trim);
  for (const s of [-1, 1]) {
    const xo = 0.6 * s, xi = 0.57 * s, lo = Math.min(xo, xi), hi = Math.max(xo, xi);
    b.boxMinMax([lo, -0.62, -1.3], [hi, 0.1, 0.97], C.wall); // door and rear side panel below the windows
    b.boxMinMax([Math.min(0.55 * s, xo), 0.08, -1.25], [Math.max(0.55 * s, xo), 0.11, 0.97], C.trim); // window sill
    b.boxMinMax([Math.min(0.565 * s, xo), 0.1, 0.2], [Math.max(0.565 * s, xo), 0.86, 0.28], C.frame); // B-pillar
    // High-wing carry-through: the wing root runs across the cabin roof above the door windows.
    b.boxMinMax([Math.min(0.46 * s, xo), 0.76, wz1], [Math.max(0.46 * s, xo), 0.86, 0.97], C.headlinerDark);
    b.boxMinMax([Math.min(0.5 * s, 0.57 * s), -0.08, -0.75], [Math.max(0.5 * s, 0.57 * s), -0.02, -0.1], C.trim); // armrest
    b.boxMinMax([Math.min(0.54 * s, 0.57 * s), -0.06, -0.98], [Math.max(0.54 * s, 0.57 * s), -0.04, -0.9], C.metal); // door handle
    // A-pillar along the windshield edge.
    b.beam([0.575 * s, wy0, wz0], [0.575 * s, wy1, wz1], 0.05, 0.04, C.frame);
  }
  b.beam([0, wy0 + 0.01, wz0], [0, wy1, wz1], 0.022, 0.02, C.frame); // windshield centre strip
  b.beam([-0.6, wy1, wz1], [0.6, wy1, wz1], 0.06, 0.05, C.frame); // windshield header
  b.box([0, wy1 - 0.06, wz1 + 0.02], [0.06, 0.05, 0.05], C.black); // magnetic compass on the centre strip

  // ---- Panel and glareshield -------------------------------------------------------------------
  b.boxMinMax([-0.6, -0.4, pz - 0.04], [0.6, 0.12, pz], C.panel);
  b.hexa([
    [-0.6, 0.12, wz0], [0.6, 0.12, wz0], [0.6, 0.12, pz + 0.018], [-0.6, 0.12, pz + 0.018],
    [-0.6, wy0 + 0.015, wz0], [0.6, wy0 + 0.015, wz0], [0.6, 0.135, pz + 0.018], [-0.6, 0.135, pz + 0.018],
  ], C.glare);
  // Radio stack (centre), glovebox (right), flap slot.
  for (let i = 0; i < 3; i++) {
    const top = 0.075 - i * 0.075;
    b.boxMinMax([-0.06, top - 0.068, pz], [0.12, top, pz + 0.012], C.radio);
    b.boxMinMax([-0.045, top - 0.03, pz + 0.012], [0.05, top - 0.014, pz + 0.014], C.display);
    b.cylinder([0.09, top - 0.034, pz + 0.012], [0.09, top - 0.034, pz + 0.026], 0.009, 8, C.metal);
  }
  b.boxMinMax([0.24, -0.32, pz], [0.5, -0.2, pz + 0.006], C.panelLight);
  b.boxMinMax([0.16, -0.36, pz], [0.18, -0.17, pz + 0.003], C.black);
  // Mixture (red) knob next to the throttle: static.
  b.cylinder([0.045, -0.25, pz], [0.045, -0.25, pz + 0.03], 0.005, 6, C.metal);
  b.cylinder([0.045, -0.25, pz + 0.03], [0.045, -0.25, pz + 0.05], 0.015, 8, C.knobRed);

  // ---- Centre pedestal and seats ---------------------------------------------------------------
  b.boxMinMax([-0.06, -0.62, pz], [0.06, -0.4, -0.88], C.panel);
  for (const x of [-0.33, 0.33]) {
    b.boxMinMax([x - 0.15, -0.62, -0.42], [x + 0.15, -0.44, -0.1], C.metal);
    b.boxMinMax([x - 0.22, -0.44, -0.5], [x + 0.22, -0.33, -0.05], C.seat);
    b.hexa([
      [x - 0.22, -0.33, -0.08], [x + 0.22, -0.33, -0.08], [x + 0.22, -0.33, 0.0], [x - 0.22, -0.33, 0.0],
      [x - 0.2, 0.33, 0.04], [x + 0.2, 0.33, 0.04], [x + 0.2, 0.33, 0.12], [x - 0.2, 0.33, 0.12],
    ], C.seat);
    b.boxMinMax([x - 0.12, 0.33, 0.06], [x + 0.12, 0.48, 0.13], C.seatDark);
  }
  b.boxMinMax([-0.55, -0.62, 0.5], [0.55, -0.44, 0.85], C.metal);
  b.boxMinMax([-0.55, -0.44, 0.45], [0.55, -0.33, 0.85], C.seat);
  b.hexa([
    [-0.55, -0.33, 0.85], [0.55, -0.33, 0.85], [0.55, -0.33, 0.93], [-0.55, -0.33, 0.93],
    [-0.55, 0.3, 0.9], [0.55, 0.3, 0.9], [0.55, 0.3, 0.97], [-0.55, 0.3, 0.97],
  ], C.seat);
  group.add(kit.mesh(b, 'cabin-static'));

  // ---- Animated controls -----------------------------------------------------------------------
  const HUB = 0.22; // yoke hub distance aft of the panel at neutral, m
  const yokes = [-0.33, 0.33].map((x, i) => {
    const yb = new MeshBuilder();
    yb.cylinder([0, 0, 0], [0, 0, HUB], 0.012, 8, C.metal);
    yb.box([0, 0, HUB], [0.06, 0.06, 0.035], C.black);
    yb.beam([-0.13, 0, HUB], [0.13, 0, HUB], 0.025, 0.025, C.black);
    for (const s of [-1, 1]) yb.beam([0.13 * s, -0.01, HUB], [0.13 * s, 0.1, HUB - 0.01], 0.03, 0.035, C.black);
    const m = kit.mesh(yb, i === 0 ? 'yoke-left' : 'yoke-right');
    m.position.set(x, -0.12, pz);
    const grip = new THREE.Object3D(); grip.name = `${m.name}-grip-right`; grip.position.set(0.13, 0.1, HUB - 0.01);
    m.add(grip);
    group.add(m);
    return m;
  });

  const pedals = [-1, 1].map((side) => {
    const pb = new MeshBuilder();
    for (const cx of [-0.33, 0.33]) {
      const x = cx + 0.09 * side, w = 0.035;
      pb.hexa([
        [x - w, -0.6, -1.08], [x + w, -0.6, -1.08], [x + w, -0.6, -1.065], [x - w, -0.6, -1.065],
        [x - w, -0.45, -1.14], [x + w, -0.45, -1.14], [x + w, -0.45, -1.125], [x - w, -0.45, -1.125],
      ], C.metal);
      pb.beam([x, -0.47, -1.14], [x, -0.47, -1.25], 0.012, 0.012, C.metal);
    }
    const m = kit.mesh(pb, side < 0 ? 'pedal-left' : 'pedal-right');
    group.add(m);
    return m;
  });

  const tb = new MeshBuilder();
  tb.cylinder([0, 0, -0.08], [0, 0, 0], 0.005, 6, C.metal);
  tb.cylinder([0, 0, 0], [0, 0, 0.025], 0.017, 10, C.black);
  const throttle = kit.mesh(tb, 'throttle');
  throttle.position.set(0, -0.25, pz);
  group.add(throttle);

  const fb = new MeshBuilder();
  fb.beam([0, 0, 0], [0, 0, 0.025], 0.008, 0.008, C.metal);
  fb.box([0, 0, 0.03], [0.045, 0.014, 0.025], C.white);
  const flapLever = kit.mesh(fb, 'flap-lever');
  flapLever.position.set(0.17, -0.18, pz);
  group.add(flapLever);

  const wb = new MeshBuilder();
  wb.cylinder([-0.012, 0, 0], [0.012, 0, 0], 0.075, 12, C.black);
  wb.box([0, 0.072, 0], [0.026, 0.01, 0.012], C.white);
  const trimWheel = kit.mesh(wb, 'trim-wheel');
  trimWheel.position.set(0, -0.43, -1.0);
  group.add(trimWheel);

  // ---- Instruments -----------------------------------------------------------------------------
  const zf = pz + 0.002, R = 0.043;
  const inst = [];
  const put = (it, x, y) => { it.group.position.set(x, y, zf); group.add(it.group); inst.push(it); return it; };
  put(linearDial(kit, 'airspeed', specs.airspeed, R, 'airspeed', 'KNOTS'), -0.43, 0.035);
  put(attitude(kit, R, specs.attitude), -0.33, 0.035);
  put(altimeter(kit, R), -0.23, 0.035);
  put(turnCoordinator(kit, R, specs.turn), -0.43, -0.065);
  put(headingIndicator(kit, R), -0.33, -0.065);
  put(linearDial(kit, 'vsi', specs.vsi, R, 'vsi', specs.vsi.unit), -0.23, -0.065);
  put(linearDial(kit, 'rpm', specs.rpm, 0.036, 'rpm', 'RPM x100'), -0.13, -0.065);
  put(linearDial(kit, 'flaps', specs.flaps, 0.028, 'flapAngle', 'FLAPS'), 0.17, 0.02);
  put(trimIndicator(kit, 0.025, 0.07), -0.1, -0.27);
  const stall = lamp(kit, 'stall', 0.05, 0.016, 'STALL', '#ff3b30');
  stall.group.position.set(-0.39, 0.092, zf); group.add(stall.group);
  const brake = lamp(kit, 'brake', 0.05, 0.016, 'BRAKE', '#ffb020');
  brake.group.position.set(-0.27, 0.092, zf); group.add(brake.group);

  return {
    group,
    update(r, pose) {
      for (const it of inst) it.update(r);
      stall.set(r.stallLight);
      brake.set(r.brakeLight);
      for (const y of yokes) { y.position.z = pz + pose.yokeAft; y.rotation.z = pose.yokeRoll; }
      pedals[0].position.z = pose.pedalLeft;
      pedals[1].position.z = pose.pedalRight;
      throttle.position.z = pz + pose.throttleKnob;
      flapLever.position.y = -0.18 - pose.flapLever * 0.16;
      trimWheel.rotation.x = r.trim * 2.0; // nose-up trim rolls the top of the wheel aft
    },
  };
}
