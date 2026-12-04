// Cockpit preview: renders createCockpit(def) standalone with a time-varying fake sim state.
// Serve with `node server/serve.mjs` and open http://localhost:8080/tools/cockpit-preview.html
//
// The outside world is a horizon (sky + ground) rotated by the fake attitude, so the attitude
// indicator and the HUD can be checked against it by eye.
//
// URL options: aircraft=skylark|swift, t=<seconds> (freeze at that sim time), night=1,
// tilt=<deg> (camera pitch down, default 12), fov=<deg> (vertical, default 70),
// ui=0 (hide the overlay, for screenshots), exterior=1 (also load the app's exterior aircraft model in
// cockpit view, to check how the interior and exterior fit together).
//
// For automated checks, window.__cockpitPreview exposes: ready, setAircraft(id), setTime(t),
// setOverride(partialState), renderOnce(), probe(name) -> world position, stats().
import * as THREE from 'three';
import { AIRCRAFT } from '/src/core/aircraft/aircraft.js';
import { KT_TO_MS, FT_TO_M, G } from '/src/core/units.js';
import { createCockpit } from '/src/cockpit/cockpit.js';
import { createAircraftModel } from '/src/render/aircraftModel.js';

const params = new URLSearchParams(location.search);
const DEG = Math.PI / 180;

// ---- Renderer, scene, camera -------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);
renderer.info.autoReset = false;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8fb8e0);
const hemi = new THREE.HemisphereLight(0xdfeaff, 0x5a4a3a, 1.4);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff2e0, 1.6);
sun.position.set(-0.4, 1, 0.3);
scene.add(sun);

// Outside world: a ground disc and a horizon band, in a group counter-rotated by the attitude.
const world = new THREE.Group();
const ground = new THREE.Mesh(new THREE.CircleGeometry(20000, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x5f7f45 }));
ground.position.y = -400;
const fields = new THREE.Mesh(new THREE.RingGeometry(600, 1400, 48, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x86945a }));
fields.position.y = -399;
world.add(ground, fields);
scene.add(world);

const camera = new THREE.PerspectiveCamera(Number(params.get('fov') ?? 70), innerWidth / innerHeight, 0.05, 80000);
const aircraftRoot = new THREE.Group(); // the cockpit group's parent, like the app's aircraft root
scene.add(aircraftRoot);

// ---- Fake sim state ----------------------------------------------------------------------------
/** A state object shaped like FlightModel.state (src/core/state.md). */
function makeState(def) {
  return {
    aircraftId: def.id, time: 0,
    position: new THREE.Vector3(), velocity: new THREE.Vector3(), quaternion: new THREE.Quaternion(), omega: new THREE.Vector3(),
    heading: 0, pitch: 0, roll: 0, alpha: 0, beta: 0,
    tas: 0, ias: 0, groundSpeed: 0, verticalSpeed: 0, mach: 0,
    altitude: 0, agl: 0, groundHeight: 0, gLoad: 1, lateralG: 0, turnRate: 0,
    controls: { elevator: 0, aileron: 0, rudder: 0, throttle: 0, flaps: 0, flapsTarget: 0, trim: 0, brake: 0, parkingBrake: false, gear: 1, gearDown: true, steer: 0 },
    engine: { type: def.engine.type, running: true, rpm: 0, n1: 0, thrust: 0, power: 0 },
    onGround: false, wheelsOnGround: def.gear.wheels.map(() => false), surface: null,
    stallWarning: false, stalled: false, overspeed: false, overstress: false, crashed: false, crashReason: '',
    wind: new THREE.Vector3(), events: [],
    forces: { lift: 0, drag: 0, side: 0, thrust: 0, CL: 0, CD: 0 },
  };
}

const qYaw = new THREE.Quaternion(), qPitch = new THREE.Quaternion(), qRoll = new THREE.Quaternion();
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);

/** Smooth, deterministic flight-like values at sim time t. Every instrument reads non-zero. */
function animate(def, s, t) {
  const jet = def.engine.type === 'jet';
  const vs = def.vSpeeds, stages = def.flaps.length - 1;
  s.time = t;
  s.ias = (jet ? 260 : 95) * KT_TO_MS + (jet ? 60 : 18) * KT_TO_MS * Math.sin(t * 0.21);
  s.tas = s.ias * 1.05;
  s.altitude = (jet ? 6500 : 3200) * FT_TO_M + 120 * Math.sin(t * 0.13);
  s.verticalSpeed = 120 * 0.13 * Math.cos(t * 0.13) + 2 * Math.sin(t * 0.7);
  s.roll = 28 * Math.sin(t * 0.17);
  s.pitch = 4 + 6 * Math.sin(t * 0.23);
  s.alpha = 4 + 2.5 * Math.sin(t * 0.29);
  s.beta = 2 * Math.sin(t * 0.4);
  s.turnRate = (G * Math.tan(s.roll * DEG) / s.tas) / DEG;
  s.heading = (((40 + 25 * t * 0.3 + 30 * Math.sin(t * 0.05)) % 360) + 360) % 360;
  s.gLoad = 1 / Math.cos(s.roll * DEG) + 0.3 * Math.sin(t * 0.9);
  s.lateralG = 0.08 * Math.sin(t * 0.4);
  s.mach = s.tas / 330;
  s.groundSpeed = s.tas;
  const c = s.controls;
  c.elevator = 0.6 * Math.sin(t * 0.9);
  c.aileron = 0.7 * Math.sin(t * 0.7);
  c.rudder = 0.6 * Math.sin(t * 0.5);
  c.throttle = 0.5 + 0.45 * Math.sin(t * 0.25);
  c.trim = 0.6 * Math.sin(t * 0.11);
  c.flapsTarget = Math.round((0.5 + 0.5 * Math.sin(t * 0.08)) * stages);
  c.flaps = (0.5 + 0.5 * Math.sin(t * 0.08 - 0.4)) * stages;
  c.parkingBrake = Math.sin(t * 0.3) > 0.4;
  const g = 0.5 + 0.6 * Math.sin(t * 0.12);
  c.gear = def.gear.retractable ? Math.min(1, Math.max(0, g)) : 1;
  c.gearDown = def.gear.retractable ? Math.sin(t * 0.12 + 0.3) > 0 : true;
  s.engine.rpm = jet ? 0 : 2350 + 250 * Math.sin(t * 0.25);
  s.engine.n1 = jet ? 0.8 + 0.15 * Math.sin(t * 0.25) : 0;
  s.engine.power = c.throttle;
  s.stallWarning = Math.sin(t * 0.15) > 0.75;
  s.overspeed = jet && s.ias > vs.cruise * 1.4;
  s.overstress = false;
  // Attitude quaternion (body -> world): yaw (heading clockwise from north = -z), pitch, roll.
  qYaw.setFromAxisAngle(Y, -s.heading * DEG);
  qPitch.setFromAxisAngle(X, s.pitch * DEG);
  qRoll.setFromAxisAngle(Z, -s.roll * DEG);
  s.quaternion.copy(qYaw).multiply(qPitch).multiply(qRoll);
  // Velocity: alpha below and beta right of the nose, in body axes, rotated to world.
  s.velocity.set(Math.sin(s.beta * DEG), -Math.sin(s.alpha * DEG), -Math.cos(s.alpha * DEG)).multiplyScalar(s.tas).applyQuaternion(s.quaternion);
}

function applyOverride(target, o) {
  for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') applyOverride(target[k], v);
    else target[k] = v;
  }
}

// ---- App state ---------------------------------------------------------------------------------
let def, state, cockpit, exterior = null;
const showExterior = params.get('exterior') === '1';
let simTime = params.has('t') ? Number(params.get('t')) : 0;
let frozen = params.has('t');
let night = params.get('night') === '1';
let override = null;
const tilt = (params.has('tilt') ? Number(params.get('tilt')) : 12) * DEG;
const look = { yaw: 0, pitch: -tilt };
const timings = [];
const WARMUP_FRAMES = 5; // first updates after a build include one-off canvas/font set-up; not timed
let warmup = WARMUP_FRAMES;

function setAircraft(id) {
  timings.length = 0;
  warmup = WARMUP_FRAMES;
  if (cockpit) cockpit.dispose();
  if (exterior) { aircraftRoot.remove(exterior.root); exterior = null; }
  def = AIRCRAFT[id] ?? AIRCRAFT.skylark;
  state = makeState(def);
  cockpit = createCockpit(def);
  aircraftRoot.add(cockpit.group);
  if (showExterior) {
    exterior = createAircraftModel(def);
    aircraftRoot.add(exterior.root);
    exterior.setCockpitView(true);
  }
  cockpit.setNight(night);
  camera.position.fromArray(def.cockpit.eye);
  for (const b of document.querySelectorAll('[id^="ac-"]')) b.classList.toggle('on', b.id === `ac-${def.id}`);
  const u = new URL(location.href); u.searchParams.set('aircraft', def.id); history.replaceState(null, '', u);
}

function step(dt) {
  if (!frozen) simTime += dt;
  animate(def, state, simTime);
  if (override) applyOverride(state, override);
  const t0 = performance.now();
  cockpit.update(state, dt);
  if (exterior) exterior.update(state, dt);
  const ms = performance.now() - t0;
  if (warmup > 0) warmup--;
  else { timings.push(ms); if (timings.length > 240) timings.shift(); }
  // The cockpit is fixed in the view; the world turns the other way.
  world.quaternion.copy(state.quaternion).invert();
  camera.rotation.set(look.pitch, look.yaw, 0, 'YXZ');
  renderer.info.reset();
  renderer.render(scene, camera);
}

/** Draw calls and triangles of the cockpit alone (the outside world hidden). */
function cockpitRenderInfo() {
  world.visible = false;
  renderer.info.reset();
  renderer.render(scene, camera);
  const r = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
  world.visible = true;
  renderer.render(scene, camera); // leave the full frame in the drawing buffer (screenshots)
  return r;
}

function stats() {
  const sorted = [...timings].sort((a, b) => a - b);
  const mean = timings.reduce((a, b) => a + b, 0) / Math.max(1, timings.length);
  return {
    aircraft: def.id, simTime,
    updateMsMean: mean, updateMsP95: sorted[Math.floor(sorted.length * 0.95)] ?? 0, updateMsMax: sorted[sorted.length - 1] ?? 0,
    frames: timings.length, ...cockpitRenderInfo(),
  };
}

// ---- UI ----------------------------------------------------------------------------------------
const statsEl = document.getElementById('stats');
if (params.get('ui') === '0') document.getElementById('ui').style.display = 'none';
document.getElementById('ac-skylark').onclick = () => setAircraft('skylark');
document.getElementById('ac-swift').onclick = () => setAircraft('swift');
const nightBtn = document.getElementById('night');
/** Night: moonlight-level scene lighting, so the cockpit's panel backlighting can be judged. */
function applyNight(on) {
  night = !!on;
  cockpit.setNight(night);
  nightBtn.classList.toggle('on', night);
  scene.background.setHex(night ? 0x0b1020 : 0x8fb8e0);
  hemi.intensity = night ? 0.06 : 1.4;
  sun.intensity = night ? 0.0 : 1.6;
  ground.material.color.setHex(night ? 0x141a12 : 0x5f7f45);
  fields.material.color.setHex(night ? 0x1a1f14 : 0x86945a);
}
nightBtn.onclick = () => applyNight(!night);
const freezeBtn = document.getElementById('freeze');
freezeBtn.onclick = () => { frozen = !frozen; freezeBtn.classList.toggle('on', frozen); };
freezeBtn.classList.toggle('on', frozen);
document.getElementById('reset-view').onclick = () => { look.yaw = 0; look.pitch = -tilt; };

let dragging = false;
renderer.domElement.addEventListener('pointerdown', (e) => { dragging = true; renderer.domElement.setPointerCapture(e.pointerId); });
renderer.domElement.addEventListener('pointerup', () => { dragging = false; });
renderer.domElement.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  look.yaw -= e.movementX * 0.004;
  look.pitch = Math.max(-1.4, Math.min(1.4, look.pitch - e.movementY * 0.004));
});
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

setAircraft(params.get('aircraft') ?? 'skylark');
applyNight(night);

let last = performance.now(), statsAge = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  step(dt);
  statsAge += dt;
  if (statsAge > 0.5) {
    statsAge = 0;
    const s = stats();
    statsEl.textContent = `${def.name}  t=${s.simTime.toFixed(1)} s\n` +
      `cockpit draw calls ${s.calls}, triangles ${s.triangles}\n` +
      `update ${s.updateMsMean.toFixed(3)} ms mean, ${s.updateMsMax.toFixed(3)} ms max`;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

const probeVec = new THREE.Vector3();
window.__cockpitPreview = {
  ready: true,
  setAircraft,
  setTime(t) { simTime = t; frozen = true; freezeBtn.classList.add('on'); },
  setOverride(o) { override = o; },
  setNight: applyNight,
  renderOnce(dt = 1 / 60) { step(dt); },
  probe(name) {
    const o = cockpit.group.getObjectByName(name);
    if (!o) return null;
    o.updateWorldMatrix(true, false);
    return o.getWorldPosition(probeVec).toArray();
  },
  /** Local rotation (x, y, z radians) of a named part, e.g. a needle. */
  rotation(name) {
    const o = cockpit.group.getObjectByName(name);
    return o ? [o.rotation.x, o.rotation.y, o.rotation.z] : null;
  },
  /** GPU resource counts (for dispose leak checks). */
  memory() { return { ...renderer.info.memory }; },
  stats,
  get state() { return state; },
};
