// Low-poly exterior models for the aircraft, built from primitives in the BODY frame
// (x right, y up, z back, metres, origin at CG). Control surfaces, flaps, gear, propeller,
// wheels and lights are animated from sim state.
//
// The fuselage uses FrontSide materials facing outward, so from the cockpit eye it is culled
// and the cockpit interior (src/cockpit) shows instead (ADR-0006). Meshes tagged
// userData.hideInCockpit are hidden in cockpit view (e.g. the Swift's canopy-rail section).
import * as THREE from 'three';
import { loft, wingPanel, smoothNormals } from './geometry.js';

const DEG = Math.PI / 180;

// ADR-0007: physically based materials. Painted skin is a semi-gloss dielectric; reflections
// come from the sky environment map (scene.environment).
function mat(color, opts = {}) {
  const { metal = false, ...rest } = opts;
  return new THREE.MeshStandardMaterial({
    color, roughness: metal ? 0.35 : 0.45, metalness: metal ? 0.85 : 0.0, ...rest,
  });
}

function cylinderBetween(a, b, r, material, segs = 6) {
  const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
  const len = va.distanceTo(vb);
  const g = new THREE.CylinderGeometry(r, r, len, segs);
  const m = new THREE.Mesh(g, material);
  m.position.copy(va).add(vb).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize());
  return m;
}

/** A hinged control surface: returns { pivot, mesh }. The pivot sits on the hinge line. */
function hinged(parent, hinge, geometry, material, offset) {
  const pivot = new THREE.Group();
  pivot.position.set(...hinge);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(...offset);
  pivot.add(mesh);
  parent.add(pivot);
  return pivot;
}

/** Vertical fin from a polygon given as [z, y] points; extruded symmetric about x = 0. */
function fin(points, thickness, material) {
  const shape = new THREE.Shape(points.map(([z, y]) => new THREE.Vector2(z, y)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  g.translate(0, 0, -thickness / 2);
  g.rotateY(-Math.PI / 2); // shape x -> body z, shape y -> body y, extrusion -> body x
  return new THREE.Mesh(g, material);
}

function glassPanel(corners, material) {
  // corners: 4 points in order, counter-clockwise when seen from outside.
  const [a, b, c, d] = corners.map((p) => new THREE.Vector3(...p));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([a, c, b, a, d, c].flatMap((v) => [v.x, v.y, v.z]), 3));
  g.computeVertexNormals();
  return new THREE.Mesh(g, material);
}

function navLights(root, left, right, tail) {
  // Emitted radiance for the HDR pipeline: faint by day (exposure ~0.4), a soft bloom at night (~20).
  const mk = (color, pos, size = 0.09, radiance = 0.25) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(size, 6, 4),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(radiance), fog: false }));
    m.position.set(...pos);
    root.add(m);
    return m;
  };
  return {
    red: mk(0xff2020, left), green: mk(0x20ff40, right), white: mk(0xffffff, tail),
    beacon: mk(0xff3010, [0, 0, 0], 0.11, 0.45),
  };
}

export function createAircraftModel(def) {
  return def.model.type === 'jet-trainer' ? buildSwift(def) : buildSkylark(def);
}

function buildSkylark(def) {
  const root = new THREE.Group();
  root.name = `aircraft ${def.id}`;
  const C = def.model.colors;
  const body = mat(C.body), trim = mat(C.trim), dark = mat(0x2b2b2b), metal = mat(0x9a9a9a, { metal: true });
  const glass = mat(C.glass, { transparent: true, opacity: 0.55, roughness: 0.05, envMapIntensity: 1.6 });
  const surf = mat(C.body, { side: THREE.DoubleSide });

  const fus = new THREE.Mesh(loft([
    // The cowling top stays below the pilot's eye line and meets the windshield at y 0.2,
    // matching def.cockpit.windshield, so the nose is visible from the cockpit.
    { z: -2.45, w: 0.55, h: 0.5, y: -0.1 },
    { z: -1.9, w: 0.95, h: 0.78, y: -0.2 },
    { z: -1.3, w: 1.12, h: 0.84, y: -0.27 }, // top at y 0.15 = def.cockpit.windshield.bottom
    { z: -0.8, w: 1.2, h: 1.5, y: 0.12 },
    { z: 0.9, w: 1.18, h: 1.48, y: 0.12 },
    { z: 1.6, w: 0.92, h: 1.08, y: 0.16 },
    { z: 4.0, w: 0.46, h: 0.56, y: 0.25 },
    { z: 5.8, w: 0.18, h: 0.34, y: 0.36 },
  ], 10, 0.6), body);
  root.add(fus);

  // Windows (outward-facing glass, invisible from inside).
  // Windshield from the definition, so the cockpit frame (src/cockpit) and this glass agree.
  const ws = def.cockpit.windshield;
  root.add(glassPanel([[-0.5, ws.bottom[0], ws.bottom[1] - 0.01], [0.5, ws.bottom[0], ws.bottom[1] - 0.01],
    [0.53, ws.top[0], ws.top[1] - 0.01], [-0.53, ws.top[0], ws.top[1] - 0.01]], glass));
  for (const sx of [-1, 1]) {
    const x = sx * 0.615;
    const pts = [[x, 0.25, -0.7], [x, 0.25, 0.75], [x, 0.78, 0.75], [x, 0.8, -0.7]];
    if (sx < 0) pts.reverse();
    root.add(glassPanel(pts, glass));
  }

  // Wing (high), centre section, struts.
  const span = def.wing.b / 2;
  root.add(new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.16, 1.6), body).translateY(0.95).translateZ(0.2));
  const wingParts = { ailerons: [], flaps: [] };
  for (const sx of [-1, 1]) {
    const w = new THREE.Mesh(wingPanel({ root: { x: sx * 0.6, zLE: -0.6, chord: 1.6 }, tip: { x: sx * (span - 0.05), zLE: -0.45, chord: 1.15 }, y: 0.95, tipY: 1.0, thickness: 0.18 }), surf);
    root.add(w);
    // wingtip trim
    root.add(new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.14, 1.15), trim).translateX(sx * (span - 0.02)).translateY(1.0).translateZ(0.13));
    // aileron (outer) and flap (inner) hinged at the trailing edge
    const ail = hinged(root, [sx * 4.2, 0.97, 0.62], new THREE.BoxGeometry(2.4, 0.06, 0.32), surf, [0, 0, 0.16]);
    ail.userData.side = sx;
    wingParts.ailerons.push(ail);
    const flap = hinged(root, [sx * 1.9, 0.92, 0.82], new THREE.BoxGeometry(2.5, 0.06, 0.36), surf, [0, 0, 0.18]);
    wingParts.flaps.push(flap);
    root.add(cylinderBetween([sx * 2.5, 0.88, 0.05], [sx * 0.58, -0.38, 0.15], 0.035, metal));
  }

  // Tail
  const hstab = [];
  for (const sx of [-1, 1]) {
    root.add(new THREE.Mesh(wingPanel({ root: { x: sx * 0.12, zLE: 4.75, chord: 0.85 }, tip: { x: sx * 1.75, zLE: 4.95, chord: 0.6 }, y: 0.33, thickness: 0.08 }), surf));
    hstab.push(hinged(root, [sx * 0.95, 0.33, 5.58], new THREE.BoxGeometry(1.6, 0.05, 0.42), surf, [0, 0, 0.21]));
  }
  root.add(fin([[4.2, 0.45], [5.3, 1.62], [5.66, 1.62], [5.66, 0.45]], 0.08, trim));
  const rudder = hinged(root, [0, 0, 5.66], new THREE.BoxGeometry(0.06, 1.15, 0.36), trim, [0, 1.02, 0.18]);

  // Engine: spinner + propeller
  const spinner = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.38, 8).rotateX(-Math.PI / 2), mat(0xeeeeee));
  spinner.position.set(0, -0.05, -2.62);
  root.add(spinner);
  const prop = new THREE.Group();
  prop.position.set(0, -0.05, -2.52);
  for (const a of [0, Math.PI]) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.92, 0.035), dark);
    blade.position.y = 0.48;
    const holder = new THREE.Group();
    holder.rotation.z = a;
    blade.rotation.y = 0.35;
    holder.add(blade);
    prop.add(holder);
  }
  root.add(prop);
  const disc = new THREE.Mesh(new THREE.CircleGeometry(0.95, 24), new THREE.MeshBasicMaterial({ color: 0x222222, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false }));
  disc.position.copy(prop.position).add(new THREE.Vector3(0, 0, -0.02));
  root.add(disc);

  // Fixed gear with wheel pants
  const wheels = [];
  for (const w of def.gear.wheels) {
    const [x, y, z] = w.position;
    const g = new THREE.Group();
    g.position.set(x, y + w.radius, z);
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(w.radius, w.radius, 0.13, 10).rotateZ(Math.PI / 2), dark);
    g.add(wheel);
    const pant = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), body);
    pant.scale.set(0.16, w.radius * 1.15, w.radius * 2.6);
    g.add(pant);
    root.add(g);
    if (x === 0) root.add(cylinderBetween([0, -0.4, z + 0.1], [0, y + w.radius, z], 0.045, metal));
    else root.add(cylinderBetween([Math.sign(x) * 0.45, -0.55, z - 0.05], [x, y + w.radius + 0.08, z], 0.05, metal));
    wheels.push({ group: g, wheel, def: w });
  }

  const lights = navLights(root, [-span + 0.05, 1.0, -0.4], [span - 0.05, 1.0, -0.4], [0, 0.4, 5.85]);
  lights.beacon.position.set(0, 1.68, 5.45);
  return finish(root, def, { wingParts, hstab, rudder, prop, disc, wheels, lights, gearPivots: [] });
}

function buildSwift(def) {
  const root = new THREE.Group();
  root.name = `aircraft ${def.id}`;
  const C = def.model.colors;
  const body = mat(C.body), trim = mat(C.trim), dark = mat(0x2a2a2a), metal = mat(0x8c8c8c, { metal: true });
  const surf = mat(C.body, { side: THREE.DoubleSide });
  const glass = mat(C.glass, { transparent: true, opacity: 0.45, roughness: 0.05, envMapIntensity: 1.6 });

  const nose = new THREE.Mesh(loft([
    { z: -6.05, w: 0.08, h: 0.08, y: -0.1 },
    { z: -5.4, w: 0.55, h: 0.55, y: -0.08 },
    { z: -4.4, w: 0.9, h: 0.92, y: -0.08 },
    { z: -3.6, w: 1.0, h: 1.02, y: -0.1 },
  ], 10, 0.35), body);
  const tub = new THREE.Mesh(loft([
    { z: -3.6, w: 1.0, h: 1.02, y: -0.1 },
    { z: -0.95, w: 1.1, h: 1.1, y: -0.15 },
  ], 10, 0.45), body);
  tub.userData.hideInCockpit = true;
  const aft = new THREE.Mesh(loft([
    { z: -0.95, w: 1.1, h: 1.1, y: -0.15 },
    { z: 0.2, w: 1.55, h: 1.32, y: -0.05 },
    { z: 1.8, w: 1.42, h: 1.3, y: 0.0 },
    { z: 3.6, w: 1.05, h: 1.02, y: 0.06 },
    { z: 5.2, w: 0.82, h: 0.82, y: 0.1 },
    { z: 5.6, w: 0.8, h: 0.8, y: 0.1 },
  ], 10, 0.45), body);
  root.add(nose, tub, aft);
  // Nose cone colour band
  root.add(new THREE.Mesh(loft([{ z: -6.08, w: 0.07, h: 0.07, y: -0.1 }, { z: -5.75, w: 0.33, h: 0.33, y: -0.09 }], 10, 0.35), trim));

  // Canopy bubble (outward faces only; invisible from inside).
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), glass);
  canopy.scale.set(0.52, 0.85, 1.65);
  canopy.position.set(0, 0.36, -2.35);
  root.add(canopy);

  // Intakes
  for (const sx of [-1, 1]) {
    const intake = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.55, 1.2), body);
    intake.position.set(sx * 0.78, 0.05, 0.1);
    root.add(intake);
    const mouth = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.5), dark);
    mouth.position.set(sx * 0.78, 0.05, -0.51);
    mouth.rotation.y = Math.PI;
    root.add(mouth);
  }

  // Wings with tip tanks
  const wingParts = { ailerons: [], flaps: [] };
  for (const sx of [-1, 1]) {
    root.add(new THREE.Mesh(wingPanel({ root: { x: sx * 0.5, zLE: -1.3, chord: 2.9 }, tip: { x: sx * 4.45, zLE: 0.55, chord: 1.35 }, y: -0.45, tipY: -0.32, thickness: 0.26 }), surf));
    const tank = new THREE.Mesh(new THREE.CapsuleGeometry(0.27, 2.6, 4, 8).rotateX(Math.PI / 2), trim);
    tank.position.set(sx * 4.72, -0.32, 0.9);
    root.add(tank);
    const ail = hinged(root, [sx * 3.4, -0.35, 1.78], new THREE.BoxGeometry(1.6, 0.07, 0.35), surf, [0, 0, 0.17]);
    ail.userData.side = sx;
    wingParts.ailerons.push(ail);
    const flap = hinged(root, [sx * 1.6, -0.42, 1.55], new THREE.BoxGeometry(1.8, 0.07, 0.5), surf, [0, 0, 0.25]);
    wingParts.flaps.push(flap);
  }

  // Tail
  const hstab = [];
  for (const sx of [-1, 1]) {
    root.add(new THREE.Mesh(wingPanel({ root: { x: sx * 0.35, zLE: 3.85, chord: 1.4 }, tip: { x: sx * 2.35, zLE: 4.55, chord: 0.75 }, y: 0.38, thickness: 0.1 }), surf));
    hstab.push(hinged(root, [sx * 1.3, 0.38, 5.28], new THREE.BoxGeometry(1.9, 0.06, 0.4), surf, [0, 0, 0.2]));
  }
  root.add(fin([[3.4, 0.5], [4.95, 2.15], [5.45, 2.15], [5.45, 0.5]], 0.12, body));
  root.add(fin([[4.85, 1.95], [4.95, 2.15], [5.45, 2.15], [5.45, 1.95]], 0.14, trim));
  const rudder = hinged(root, [0, 0, 5.45], new THREE.BoxGeometry(0.08, 1.4, 0.4), surf, [0, 1.25, 0.2]);

  // Nozzle with afterburner-free exhaust glow
  const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.38, 0.5, 12, 1, true).rotateX(Math.PI / 2), dark);
  nozzle.position.set(0, 0.1, 5.8);
  root.add(nozzle);
  // Exhaust glow radiance: invisible in daylight, a dull orange at night (HDR, auto-exposure).
  const glowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff7a30).multiplyScalar(0.12), transparent: true, opacity: 0, fog: false });
  const glow = new THREE.Mesh(new THREE.CircleGeometry(0.3, 12), glowMat);
  glow.position.set(0, 0.1, 5.98);
  root.add(glow);

  // Retractable gear: legs pivot at the top and fold into the fuselage/wings.
  const wheels = [], gearPivots = [];
  for (const w of def.gear.wheels) {
    const [x, y, z] = w.position;
    const pivot = new THREE.Group();
    const topY = x === 0 ? -0.62 : -0.52;
    pivot.position.set(x, topY, z);
    const legLen = topY - (y + w.radius);
    pivot.add(cylinderBetween([0, 0, 0], [0, -legLen, 0], 0.06, metal));
    const g = new THREE.Group();
    g.position.set(0, -legLen, 0);
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(w.radius, w.radius, 0.16, 12).rotateZ(Math.PI / 2), dark);
    g.add(wheel);
    pivot.add(g);
    pivot.userData.fold = x === 0 ? { axis: 'x', angle: -95 * DEG } : { axis: 'z', angle: Math.sign(x) * 92 * DEG };
    root.add(pivot);
    gearPivots.push(pivot);
    wheels.push({ group: g, wheel, def: w, pivot });
  }

  const lights = navLights(root, [-4.72, -0.32, -0.45], [4.72, -0.32, -0.45], [0, 2.1, 5.5]);
  lights.beacon.position.set(0, 0.68, 0.8);
  return finish(root, def, { wingParts, hstab, rudder, glow, glowMat, wheels, lights, gearPivots });
}

function finish(root, def, parts) {
  // Smooth the curved skin while keeping hard edges (wing edges, fins, fuselage corners), and let
  // every opaque part cast and receive sun shadows.
  root.traverse((o) => {
    if (!o.isMesh) return;
    if (o.geometry.attributes.position.count > 12 && !o.userData.keepFlat) {
      const smooth = smoothNormals(o.geometry, THREE.MathUtils.degToRad(38));
      o.geometry.dispose();
      o.geometry = smooth;
    }
    const transparent = o.material.transparent;
    o.castShadow = !transparent;
    o.receiveShadow = !transparent;
  });
  const blob = new THREE.Mesh(new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }));
  blob.name = 'shadow';
  blob.renderOrder = 2;
  const span = def.wing.b;
  let wheelSpin = 0, t = 0;
  let cockpitView = false;

  return {
    root, shadow: blob, def,
    setCockpitView(on) {
      if (on === cockpitView) return; // called every frame; only walk the model on a change
      cockpitView = on;
      root.traverse((o) => { if (o.userData.hideInCockpit) o.visible = !on; });
    },
    /** Update animated parts. */
    update(state, dt) {
      t += dt;
      const c = state.controls, ctl = def.controls;
      for (const a of parts.wingParts.ailerons) a.rotation.x = -a.userData.side * c.aileron * ctl.aileronMax;
      const flapDeg = flapAngle(def, c.flaps);
      for (const f of parts.wingParts.flaps) f.rotation.x = flapDeg * DEG;
      for (const e of parts.hstab) e.rotation.x = -c.elevator * ctl.elevatorMax;
      parts.rudder.rotation.y = c.rudder * ctl.rudderMax;
      if (parts.prop) {
        const rpm = state.engine.rpm;
        parts.prop.rotation.z += (rpm / 60) * Math.PI * 2 * dt * (rpm > 1400 ? 0.13 : 1);
        parts.disc.visible = rpm > 900;
        // From the cockpit the disc is right in front of the eye: only a faint shimmer.
        parts.disc.material.opacity = Math.min(0.22, rpm / 12000) * (cockpitView ? 0.3 : 1);
      }
      if (parts.glow) parts.glowMat.opacity = Math.max(0, (state.engine.n1 - 0.5) * 1.6);
      // Gear
      for (const p of parts.gearPivots) {
        const f = p.userData.fold;
        p.rotation[f.axis] = (1 - c.gear) * f.angle;
        p.visible = c.gear > 0.02;
      }
      wheelSpin += (state.groundSpeed / 0.27) * dt;
      for (const w of parts.wheels) {
        if (state.onGround) w.wheel.rotation.x = -wheelSpin;
        if (w.def.steerable) w.group.rotation.y = -c.steer;
      }
      // Lights: steady nav lights, flashing beacon.
      parts.lights.beacon.visible = state.engine.running && (t % 1.2) < 0.15;
    },
    /** Place the blob shadow on the ground under the aircraft (world coordinates). */
    updateShadow(pos, groundY, normal, heading) {
      const h = Math.max(0, pos.y - groundY);
      blob.visible = h < 300;
      blob.position.set(pos.x, groundY + 0.05, pos.z);
      const s = span * 0.55 * (1 + h / 150);
      blob.scale.set(s, 1, s * 0.75);
      blob.material.opacity = 0.35 * Math.max(0, 1 - h / 300);
      blob.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
      blob.rotateY(-heading * DEG);
    },
    dispose() {
      root.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      blob.geometry.dispose(); blob.material.dispose();
    },
  };
}

function flapAngle(def, stagePos) {
  const i = Math.floor(stagePos), f = stagePos - i;
  const a = def.flaps[i]?.deg ?? 0, b = def.flaps[Math.min(i + 1, def.flaps.length - 1)].deg;
  return a + (b - a) * f;
}
