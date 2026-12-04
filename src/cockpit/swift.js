// Swift J-2 front cockpit (stick style): tandem jet trainer with a HUD and a steam-gauge panel.
// Body frame: x right, y up, z back, metres, origin at the CG. The tub fits def.cockpit.cabin; the
// canopy frame follows def.cockpit.canopy.
import * as THREE from 'three';
import { MeshBuilder } from './geometry.js';
import { linearDial, altimeter, attitude, headingIndicator, lamp, gearLights } from './instruments.js';
import { createHud } from './hud.js';
import { drawPlacard, makeCanvas } from './faces.js';

const C = {
  tub: 0x4b5157, tubDark: 0x3a3f44, floor: 0x2e3236, panel: 0x2a2d31, coaming: 0x151618,
  frame: 0x6d757c, seat: 0x2f3338, cushion: 0x3d4a3a, headbox: 0x24272a, metal: 0x777b80,
  black: 0x141414, yellow: 0xe0b020, hud: 0x1c1e20, white: 0xe8e8e0,
};

/** Elliptical arch at z from sill height up to `top`, as beam segments (canopy bows). */
function arch(b, z, halfWidth, sill, top, segs, color, w = 0.04, d = 0.03) {
  let prev = null;
  for (let i = 0; i <= segs; i++) {
    const t = (i / segs) * Math.PI;
    const p = [halfWidth * Math.cos(t), sill + (top - sill) * Math.sin(t), z];
    if (prev) b.beam(prev, p, w, d, color);
    prev = p;
  }
}

/** Build the Swift cockpit. Returns { group, update(readings, pose, state, dt), setNight(on) }. */
export function buildSwift(kit, def, specs) {
  const ck = def.cockpit, pz = ck.panelZ, cv = ck.canopy, eye = ck.eye;
  const group = new THREE.Group(); group.name = 'cockpit-swift';
  const b = new MeshBuilder();

  // ---- Tub: floor, sides, consoles, front and rear bulkheads ------------------------------------
  b.boxMinMax([-0.45, -0.5, -3.6], [0.45, -0.47, -1.6], C.floor);
  for (const s of [-1, 1]) {
    const lo = Math.min(0.42 * s, 0.45 * s), hi = Math.max(0.42 * s, 0.45 * s);
    b.boxMinMax([lo, -0.47, -3.6], [hi, cv.sill, -1.6], C.tub);
    const clo = Math.min(0.27 * s, 0.42 * s), chi = Math.max(0.27 * s, 0.42 * s);
    b.boxMinMax([clo, -0.47, -3.3], [chi, 0.1, -2.1], C.tubDark); // console body
    b.boxMinMax([clo, 0.1, -3.3], [chi, 0.115, -2.1], C.panel); // console top
    for (let i = 0; i < 3; i++) { // switch panels on the console tops
      const z0 = -3.2 + i * 0.3;
      b.boxMinMax([clo + 0.02, 0.115, z0], [chi - 0.02, 0.12, z0 + 0.2], C.black);
    }
  }
  b.boxMinMax([-0.42, -0.47, -3.6], [0.42, 0.0, -3.55], C.tubDark); // footwell front wall
  b.boxMinMax([-0.42, -0.47, -1.63], [0.42, 0.55, -1.6], C.tubDark); // rear bulkhead / rear coaming
  // Canopy rails along the sills.
  for (const s of [-1, 1]) b.beam([0.45 * s, cv.sill, cv.front], [0.45 * s, cv.sill, cv.back], 0.045, 0.04, C.frame);

  // ---- Panel, coaming and HUD unit -------------------------------------------------------------
  b.boxMinMax([-0.42, 0.0, pz - 0.04], [0.42, 0.5, pz], C.panel);
  b.hexa([
    [-0.42, 0.5, -3.6], [0.42, 0.5, -3.6], [0.42, 0.5, pz + 0.02], [-0.42, 0.5, pz + 0.02],
    [-0.42, 0.56, -3.6], [0.42, 0.56, -3.6], [0.42, 0.53, pz + 0.02], [-0.42, 0.53, pz + 0.02],
  ], C.coaming);
  b.boxMinMax([-0.09, 0.53, -3.55], [0.09, 0.62, -3.36], C.hud);
  const hudPlace = { center: [0, eye[1] - 0.03, -3.32], size: 0.17 };
  const hb = hudPlace.center[1] - hudPlace.size / 2, ht = hudPlace.center[1] + hudPlace.size / 2;
  for (const s of [-1, 1]) b.beam([0.088 * s, 0.6, -3.37], [0.088 * s, ht, hudPlace.center[2] - 0.005], 0.008, 0.008, C.black);
  b.beam([-0.09, hb - 0.004, hudPlace.center[2] - 0.004], [0.09, hb - 0.004, hudPlace.center[2] - 0.004], 0.008, 0.01, C.black);

  // ---- Canopy frame: windscreen edges, windscreen bow, canopy bow, aft bow ---------------------
  const wsZ = -3.05;
  arch(b, wsZ, 0.45, cv.sill, cv.top - 0.06, 10, C.frame, 0.045, 0.035);
  for (const s of [-1, 1]) b.beam([0.42 * s, 0.56, cv.front], [0.3 * s, 0.95, wsZ], 0.035, 0.03, C.frame);
  arch(b, -2.0, 0.45, cv.sill, cv.top, 10, C.frame, 0.035, 0.03);
  arch(b, cv.back + 0.05, 0.45, cv.sill, cv.top - 0.05, 10, C.frame, 0.04, 0.03);

  // ---- Ejection seat (behind the eye) ----------------------------------------------------------
  b.boxMinMax([-0.22, -0.47, -2.9], [0.22, -0.22, -2.45], C.seat);
  b.boxMinMax([-0.2, -0.22, -2.95], [0.2, -0.13, -2.55], C.cushion);
  b.hexa([
    [-0.21, -0.13, -2.62], [0.21, -0.13, -2.62], [0.21, -0.13, -2.52], [-0.21, -0.13, -2.52],
    [-0.19, 0.62, -2.5], [0.19, 0.62, -2.5], [0.19, 0.62, -2.4], [-0.19, 0.62, -2.4],
  ], C.cushion);
  b.boxMinMax([-0.2, 0.62, -2.52], [0.2, 1.02, -2.3], C.headbox); // headbox silhouette
  for (const s of [-1, 1]) b.beam([0.23 * s, -0.47, -2.5], [0.23 * s, 0.95, -2.32], 0.03, 0.05, C.seat); // seat rails
  b.beam([-0.08, -0.15, -2.98], [0.08, -0.15, -2.98], 0.02, 0.02, C.yellow); // firing handle
  group.add(kit.mesh(b, 'cabin-static'));

  // ---- Animated controls -----------------------------------------------------------------------
  const sb = new MeshBuilder();
  sb.cylinder([0, 0, 0], [0, 0.05, 0], 0.045, 8, C.black); // boot
  sb.cylinder([0, 0.05, 0], [0, 0.4, 0.02], 0.012, 8, C.metal);
  sb.hexa([
    [-0.02, 0.4, 0.0], [0.02, 0.4, 0.0], [0.02, 0.4, 0.05], [-0.02, 0.4, 0.05],
    [-0.022, 0.52, 0.01], [0.022, 0.52, 0.01], [0.022, 0.52, 0.06], [-0.022, 0.52, 0.06],
  ], C.black);
  const stick = kit.mesh(sb, 'stick');
  stick.position.set(0, -0.47, -3.05);
  stick.rotation.order = 'ZXY';
  const stickTop = new THREE.Object3D(); stickTop.name = 'stick-top'; stickTop.position.set(0, 0.52, 0.035);
  stick.add(stickTop);
  group.add(stick);

  const qb = new MeshBuilder();
  qb.boxMinMax([-0.388, 0.115, -3.05], [-0.322, 0.13, -2.75], C.black); // quadrant slot plate (static)
  group.add(kit.mesh(qb, 'throttle-quadrant'));
  const tb = new MeshBuilder();
  tb.beam([0, 0, 0], [0, 0.13, 0], 0.012, 0.012, C.metal);
  tb.box([0, 0.15, 0], [0.04, 0.05, 0.06], C.black);
  const throttle = kit.mesh(tb, 'throttle');
  throttle.position.set(-0.355, 0.12, -2.9);
  const throttleTop = new THREE.Object3D(); throttleTop.name = 'throttle-top'; throttleTop.position.set(0, 0.17, 0);
  throttle.add(throttleTop);
  group.add(throttle);

  const pedals = [-1, 1].map((side) => {
    const pb = new MeshBuilder();
    const x = 0.13 * side, w = 0.04;
    pb.hexa([
      [x - w, -0.45, -3.38], [x + w, -0.45, -3.38], [x + w, -0.45, -3.365], [x - w, -0.45, -3.365],
      [x - w, -0.28, -3.44], [x + w, -0.28, -3.44], [x + w, -0.28, -3.425], [x - w, -0.28, -3.425],
    ], C.metal);
    const m = kit.mesh(pb, side < 0 ? 'pedal-left' : 'pedal-right');
    group.add(m);
    return m;
  });

  // Gear handle (wheel-shaped knob), follows the gear lever (controls.gearDown).
  const gb = new MeshBuilder();
  gb.beam([0, 0, 0], [0, 0, 0.05], 0.008, 0.008, C.metal);
  gb.cylinder([-0.012, 0, 0.055], [0.012, 0, 0.055], 0.018, 10, C.white);
  const gearHandle = kit.mesh(gb, 'gear-handle');
  gearHandle.position.set(-0.375, 0.3, pz);
  group.add(gearHandle);

  // ---- Instruments -----------------------------------------------------------------------------
  const zf = pz + 0.002;
  const inst = [];
  const put = (it, x, y) => { it.group.position.set(x, y, zf); group.add(it.group); inst.push(it); return it; };
  put(attitude(kit, 0.055, specs.attitude), 0, 0.37);
  put(linearDial(kit, 'airspeed', specs.airspeed, 0.045, 'airspeed', 'KNOTS'), -0.13, 0.38);
  put(altimeter(kit, 0.045), 0.13, 0.38);
  put(linearDial(kit, 'aoa', specs.aoa, 0.04, 'aoa', 'AOA deg'), -0.13, 0.25);
  put(headingIndicator(kit, 0.05), 0, 0.24);
  put(linearDial(kit, 'vsi', specs.vsi, 0.04, 'vsi', specs.vsi.unit), 0.13, 0.25);
  put(linearDial(kit, 'n1', specs.n1, 0.04, 'n1', 'N1 %'), 0.27, 0.38);
  put(linearDial(kit, 'g', specs.g, 0.04, 'g', 'G'), 0.27, 0.25);
  put(linearDial(kit, 'flaps', specs.flaps, 0.032, 'flapAngle', 'FLAPS'), -0.29, 0.25);
  const gear = gearLights(kit, 0.025, 0.011);
  gear.group.position.set(-0.29, 0.4, zf); group.add(gear.group);
  const placard = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.014), kit.faceMaterial(drawnPlacard('GEAR')));
  placard.position.set(-0.29, 0.355, zf); group.add(placard);
  const caution = lamp(kit, 'master-caution', 0.075, 0.026, 'MASTER\nCAUTION', '#ffb020');
  caution.group.position.set(-0.21, 0.458, zf); group.add(caution.group);

  const hud = createHud(kit, eye, hudPlace);
  group.add(hud.group);

  return {
    group,
    hud,
    update(r, pose, state, dt) {
      for (const it of inst) it.update(r);
      gear.update(r);
      // Master caution flashes at 2 Hz, timed from sim time so it is deterministic.
      caution.set(r.masterCaution && Math.floor(state.time * 4) % 2 === 0);
      stick.rotation.x = pose.stickPitch;
      stick.rotation.z = pose.stickRoll;
      throttle.rotation.x = pose.throttleLever;
      pedals[0].position.z = pose.pedalLeft;
      pedals[1].position.z = pose.pedalRight;
      gearHandle.position.y = state.controls.gearDown ? 0.27 : 0.33;
      hud.update(r, dt);
    },
    setNight(on) { hud.setNight(on); },
  };
}

function drawnPlacard(text) {
  const c = makeCanvas(128, 36);
  drawPlacard(c, text);
  return c;
}
