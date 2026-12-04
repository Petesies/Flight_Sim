// Instrument meshes. Each factory returns { group, update(readings, state) }.
// The group sits in the panel plane with its face toward +z (the pilot) and its centre at the origin.
// Faces are static CanvasTextures; only needles, cards and texture matrices move, so update() is
// cheap and never redraws a canvas. Draw calls per instrument: 2-4.
import * as THREE from 'three';
import { MeshBuilder } from './geometry.js';
import { attitudeUvMatrix } from './readings.js';
import {
  makeCanvas, drawLinearDial, drawAltimeter, drawAttitudeBall, drawAttitudeOverlay, drawHeadingCard,
  drawHeadingOverlay, drawTurnFace, drawTrimFace, drawLamp,
} from './faces.js';

// Layer offsets toward the pilot (metres). A logarithmic depth buffer resolves millimetres at 1 m.
const Z_NEEDLE = 0.004, Z_OVER = 0.008, Z_TOP = 0.011;
const FACE_PX = 256;

/** A tapered pointer from the hub to `length` along +y, `width` at the root. */
function needleGeometry(kit, length, width, tail = 0.18, color = 0xf4f4ee) {
  const b = new MeshBuilder();
  const w = width / 2, t = 0.0008, tip = w * 0.35;
  b.hexa([
    [-w, -length * tail, 0], [w, -length * tail, 0], [tip, length, 0], [-tip, length, 0],
    [-w, -length * tail, t], [w, -length * tail, t], [tip, length, t], [-tip, length, t],
  ], color);
  b.cylinder([0, 0, 0], [0, 0, t * 2], width * 0.9, 8, 0x222222);
  return kit.geometry(b);
}

function needle(kit, length, width, color) {
  const m = new THREE.Mesh(needleGeometry(kit, length, width, 0.18, color), kit.needleMaterial);
  m.position.z = Z_NEEDLE;
  return m;
}

/** Circular dial face from a canvas. */
function face(kit, radius, canvas, z = 0, transparent = false) {
  const m = new THREE.Mesh(new THREE.CircleGeometry(radius, 40), kit.faceMaterial(canvas, transparent));
  m.position.z = z;
  return m;
}

/** Linear dial (ASI, VSI, tach, N1, G, AoA, flaps): face + one needle reading readings[key]. */
export function linearDial(kit, name, spec, radius, key, title) {
  const group = new THREE.Group(); group.name = `inst-${name}`;
  const canvas = makeCanvas(FACE_PX); drawLinearDial(canvas, spec, title);
  group.add(face(kit, radius, canvas));
  const n = needle(kit, radius * 0.8, radius * 0.07); n.name = `${name}-needle`;
  group.add(n);
  return { group, update(r) { n.rotation.z = -r[key]; } };
}

/** Three-pointer altimeter: 100 ft (long), 1000 ft (short, wide), 10 000 ft (thin). */
export function altimeter(kit, radius) {
  const group = new THREE.Group(); group.name = 'inst-altimeter';
  const canvas = makeCanvas(FACE_PX); drawAltimeter(canvas);
  group.add(face(kit, radius, canvas));
  const n10k = needle(kit, radius * 0.86, radius * 0.03);
  const n1k = needle(kit, radius * 0.5, radius * 0.11); n1k.position.z += 0.001;
  const n100 = needle(kit, radius * 0.8, radius * 0.07); n100.position.z += 0.002;
  group.add(n10k, n1k, n100);
  return {
    group,
    update(r) { n100.rotation.z = -r.alt100; n1k.rotation.z = -r.alt1000; n10k.rotation.z = -r.alt10000; },
  };
}

/** Attitude indicator: textured ball (UV-transformed for pitch and roll), bank pointer, fixed overlay. */
export function attitude(kit, radius, attSpec) {
  const group = new THREE.Group(); group.name = 'inst-attitude';
  const ballCanvas = makeCanvas(1024); drawAttitudeBall(ballCanvas, attSpec.spanDeg);
  const ball = face(kit, radius * 0.9, ballCanvas);
  const tex = ball.material.map;
  tex.matrixAutoUpdate = false; // we write the UV matrix ourselves
  const m = new Array(9);
  group.add(ball);
  // Bank pointer: a small triangle at the top of the ball that turns with the horizon.
  const pb = new MeshBuilder();
  const r0 = radius * 0.7, r1 = radius * 0.8, hw = radius * 0.06;
  pb.hexa([[-hw, r1, 0], [hw, r1, 0], [0.0001, r0, 0], [-0.0001, r0, 0],
    [-hw, r1, 0.001], [hw, r1, 0.001], [0.0001, r0, 0.001], [-0.0001, r0, 0.001]], 0xffffff);
  const pointer = new THREE.Mesh(kit.geometry(pb), kit.needleMaterial);
  pointer.position.z = Z_NEEDLE;
  group.add(pointer);
  const overCanvas = makeCanvas(FACE_PX); drawAttitudeOverlay(overCanvas);
  group.add(face(kit, radius, overCanvas, Z_OVER, true));
  return {
    group,
    update(r) {
      attitudeUvMatrix(r.pitch, r.roll, attSpec.windowDeg, attSpec.spanDeg, m);
      tex.matrix.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
      pointer.rotation.z = -r.bank;
    },
  };
}

/** Heading indicator: rotating compass card under a fixed lubber line and aircraft symbol. */
export function headingIndicator(kit, radius) {
  const group = new THREE.Group(); group.name = 'inst-heading';
  const cardCanvas = makeCanvas(FACE_PX); drawHeadingCard(cardCanvas);
  const card = face(kit, radius, cardCanvas); card.name = 'heading-card';
  const overCanvas = makeCanvas(FACE_PX); drawHeadingOverlay(overCanvas);
  group.add(card, face(kit, radius, overCanvas, Z_OVER, true));
  return { group, update(r) { card.rotation.z = -r.headingCard; } };
}

/** Turn coordinator: aircraft symbol banks with turn rate; the ball swings along an arc. */
export function turnCoordinator(kit, radius, turnSpec) {
  const group = new THREE.Group(); group.name = 'inst-turn';
  // Tube geometry in face units (radius = 1): ball rests 0.42 below centre on an arc of radius 1.1.
  const tube = { radius: 1.1, restY: 0.42, ball: 0.075, span: turnSpec.ballMax + 0.06 };
  const canvas = makeCanvas(FACE_PX); drawTurnFace(canvas, turnSpec, tube);
  group.add(face(kit, radius, canvas));
  const sb = new MeshBuilder();
  const span = radius * 0.62, t = 0.0012;
  sb.box([0, 0, t / 2], [span * 2, radius * 0.045, t], 0xf4f4ee);
  sb.box([0, radius * 0.03, t / 2], [radius * 0.05, radius * 0.12, t], 0xf4f4ee);
  sb.box([0, -radius * 0.06, t / 2], [radius * 0.28, radius * 0.035, t], 0xf4f4ee);
  sb.cylinder([0, 0, 0], [0, 0, t * 1.5], radius * 0.07, 8, 0xf4f4ee);
  const symbol = new THREE.Mesh(kit.geometry(sb), kit.needleMaterial);
  symbol.position.z = Z_NEEDLE; symbol.name = 'turn-symbol';
  const bb = new MeshBuilder();
  bb.cylinder([0, 0, 0], [0, 0, 0.002], tube.ball * radius, 10, 0x111111);
  const ball = new THREE.Mesh(kit.geometry(bb), kit.staticMaterial);
  ball.position.z = Z_NEEDLE * 0.5; ball.name = 'slip-ball';
  group.add(symbol, ball);
  const R = tube.radius * radius, cy = -tube.restY * radius + R;
  return {
    group,
    update(r) {
      symbol.rotation.z = -r.turnSymbol;
      ball.position.x = R * Math.sin(r.slipBall);
      ball.position.y = cy - R * Math.cos(r.slipBall);
    },
  };
}

/** Vertical elevator-trim indicator: the pointer moves up for nose-up trim. */
export function trimIndicator(kit, width, height) {
  const group = new THREE.Group(); group.name = 'inst-trim';
  const canvas = makeCanvas(64, 256); drawTrimFace(canvas);
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(width, height), kit.faceMaterial(canvas));
  group.add(plate);
  const pb = new MeshBuilder();
  pb.box([0, 0, 0.001], [width * 0.6, height * 0.025, 0.002], 0xff9d1c);
  const pointer = new THREE.Mesh(kit.geometry(pb), kit.needleMaterial);
  pointer.position.z = Z_NEEDLE; pointer.name = 'trim-pointer';
  group.add(pointer);
  const travel = height * 0.35; // matches the scale drawn from 15% to 85% of the height
  return { group, update(r) { pointer.position.y = r.trim * travel; } };
}

/** Annunciator lamp. update(on) switches between lit and dim. MeshBasic: lit lamps glow at night. */
export function lamp(kit, name, width, height, text, color) {
  const canvas = makeCanvas(256, Math.max(32, Math.round((256 * height) / width)));
  drawLamp(canvas, text, color);
  const mat = new THREE.MeshBasicMaterial({ map: kit.texture(canvas), color: 0x333333 });
  kit.track(mat);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
  mesh.name = `lamp-${name}`; mesh.position.z = Z_TOP * 0.3;
  let lit = null;
  return {
    group: mesh,
    set(on) {
      if (on === lit) return;
      lit = on;
      mat.color.setHex(on ? 0xffffff : 0x333333);
    },
    get lit() { return lit; },
  };
}

/** Three gear lamps (nose above, mains below) sharing one material: green / red / off. */
export function gearLights(kit, spacing, radius) {
  const b = new MeshBuilder();
  for (const [x, y] of [[0, spacing * 0.6], [-spacing, -spacing * 0.4], [spacing, -spacing * 0.4]]) {
    b.cylinder([x, y, 0], [x, y, 0.004], radius, 10, 0xffffff);
  }
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, color: 0x222222 });
  kit.track(mat);
  const mesh = new THREE.Mesh(kit.geometry(b), mat);
  mesh.name = 'gear-lights';
  const colors = { green: 0x22ff44, red: 0xff2a1a, off: 0x222222 };
  let state = null;
  return {
    group: mesh,
    update(r) {
      if (r.gearLight === state) return;
      state = r.gearLight;
      mat.color.setHex(colors[state]);
    },
    get state() { return state; },
  };
}
