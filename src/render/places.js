// Airports (runways with markings, aprons, hangars, towers, windsocks, lights) and towns
// (instanced buildings, night lights). Streams in and out around the camera.
import * as THREE from 'three';
import { townsNear } from '../core/world/features.js';
import { rngFor } from '../core/rng.js';

const AIRPORT_RADIUS = 60000;
const TOWN_RADIUS = 16000;

const BUILDING_COLORS = [0xd8cfc0, 0xc9b8a0, 0xe8e2d8, 0xb7a58f, 0xa9b4bd, 0xcfc4b0];
const ROOF_COLORS = [0x8e3b2e, 0x6b4a3a, 0x5c5f66, 0x7a3a30, 0x4d5257, 0x9a5a3a];

function runwayTexture(ap) {
  const W = 128, H = Math.min(4096, Math.round((ap.length / ap.width) * 128 / 4) * 4);
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.fillStyle = '#56575a'; g.fillRect(0, 0, W, H); // weathered asphalt, albedo ~0.1
  // subtle patching
  for (let k = 0; k < 60; k++) {
    g.fillStyle = `rgba(${k % 2 ? 20 : 80},${k % 2 ? 20 : 80},${k % 2 ? 22 : 84},0.12)`;
    g.fillRect(Math.random() * W, Math.random() * H, 10 + Math.random() * 40, 30 + Math.random() * 200);
  }
  const mPerPx = ap.length / H;
  const px = (m) => m / mPerPx;
  g.fillStyle = '#f2f2ee';
  // edge lines
  g.fillRect(4, 0, 3, H); g.fillRect(W - 7, 0, 3, H);
  // centreline dashes: 30 m dash, 20 m gap
  for (let m = 120; m < ap.length - 120; m += 50) g.fillRect(W / 2 - 1.5, px(m), 3, px(30));
  // thresholds (piano keys) and numbers at both ends. Canvas y=0 is runway end 1 (far end).
  const drawEnd = (atTop, label) => {
    g.save();
    if (atTop) { g.translate(W, H); g.rotate(Math.PI); }
    // We draw for the end at the bottom of the canvas (y = H), reading upward.
    const y0 = H - px(6);
    for (let k = 0; k < 8; k++) {
      const x = 12 + k * ((W - 24) / 8);
      g.fillRect(x + 2, y0 - px(30), (W - 24) / 8 - 6, px(30));
    }
    g.font = `bold ${Math.round(px(9) * 1.0)}px sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.save();
    g.translate(W / 2, y0 - px(42));
    g.scale(1, px(18) / px(9));
    g.fillText(label, 0, 0);
    g.restore();
    // aiming point markers
    g.fillRect(18, y0 - px(300), 18, px(45)); g.fillRect(W - 36, y0 - px(300), 18, px(45));
    g.restore();
  };
  drawEnd(false, ap.runways[0]);
  drawEnd(true, ap.runways[1]);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function box(w, h, d, color, x, y, z, ry = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ roughness: 0.85,  color, flatShading: true }));
  m.position.set(x, y + h / 2, z);
  m.rotation.y = ry;
  return m;
}

export class Places {
  constructor(scene, world, pool) {
    this.scene = scene;
    this.world = world;
    this.pool = pool;
    this.airports = new Map();
    this.towns = new Map();
    this.group = new THREE.Group();
    this.group.name = 'places';
    scene.add(this.group);
    this.lastCheck = new THREE.Vector3(1e9, 0, 1e9);
    this.night = false;
    this.wind = { from: 270, speed: 0 };
    this.buildingGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const roof = new THREE.BufferGeometry();
    // Gable roof prism, unit footprint, height 1, ridge along z.
    const v = [-0.5, 0, -0.5, 0.5, 0, -0.5, 0, 1, -0.5, -0.5, 0, 0.5, 0, 1, 0.5, 0.5, 0, 0.5];
    const idx = [0, 2, 1, 3, 5, 4, 0, 3, 4, 0, 4, 2, 1, 2, 4, 1, 4, 5];
    roof.setAttribute('position', new THREE.Float32BufferAttribute(idx.flatMap((i) => [v[i * 3], v[i * 3 + 1], v[i * 3 + 2]]), 3));
    roof.computeVertexNormals();
    this.roofGeo = roof;
    this.buildingMat = new THREE.MeshStandardMaterial({ roughness: 0.85,  flatShading: true });
    this.roofMat = new THREE.MeshStandardMaterial({ roughness: 0.85,  flatShading: true });
    this.lightMat = new THREE.PointsMaterial({ color: new THREE.Color(0xffd890).multiplyScalar(0.2), size: 2.2, sizeAttenuation: false, fog: true, transparent: true });
    this.rwyLightMat = new THREE.PointsMaterial({ color: new THREE.Color(0xffffff).multiplyScalar(0.2), size: 3, sizeAttenuation: false, fog: false });
    this.rwyEndMat = new THREE.PointsMaterial({ color: new THREE.Color(0x40ff60).multiplyScalar(0.25), size: 3.5, sizeAttenuation: false, fog: false });
  }

  setNight(on) {
    this.night = on;
    for (const a of this.airports.values()) a.lights.visible = on;
    for (const t of this.towns.values()) if (t.lights) t.lights.visible = on;
  }

  setWind(wind) { this.wind = wind; }

  update(camPos, dt) {
    for (const a of this.airports.values()) {
      if (a.sock) {
        // Windsock points downwind, droops in calm air.
        const to = THREE.MathUtils.degToRad(this.wind.from + 180);
        a.sock.rotation.y = -to + Math.PI / 2 - a.group.rotation.y;
        a.sock.rotation.z = -THREE.MathUtils.clamp(1.2 - this.wind.speed / 8, 0.05, 1.2);
      }
    }
    if (camPos.distanceTo(this.lastCheck) < 1500) return;
    this.lastCheck.copy(camPos);
    // Airports
    const wanted = new Set();
    for (const ap of this.world.airportsNear(camPos.x, camPos.z, AIRPORT_RADIUS)) {
      wanted.add(ap.id);
      if (!this.airports.has(ap.id)) this.airports.set(ap.id, this._buildAirport(ap));
    }
    for (const [id, a] of this.airports) if (!wanted.has(id)) { this._dispose(a.group); this.airports.delete(id); }
    // Towns
    const wantedTowns = new Set();
    for (const t of townsNear(this.world, camPos.x, camPos.z, TOWN_RADIUS)) {
      wantedTowns.add(t.id);
      if (!this.towns.has(t.id)) this._requestTown(t, camPos);
    }
    for (const [id, t] of this.towns) if (!wantedTowns.has(id)) { t.cancel?.(); if (t.group) this._dispose(t.group); this.towns.delete(id); }
  }

  _buildAirport(ap) {
    const g = new THREE.Group();
    g.name = `airport ${ap.code}`;
    g.position.set(ap.x, ap.elevation, ap.z);
    // Local frame: -z along runway heading.
    g.rotation.y = -THREE.MathUtils.degToRad(ap.heading);
    const rwyMat = new THREE.MeshStandardMaterial({ roughness: 0.85,  map: runwayTexture(ap), polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    const rwy = new THREE.Mesh(new THREE.PlaneGeometry(ap.width, ap.length).rotateX(-Math.PI / 2), rwyMat);
    rwy.position.y = 0.08; // canvas bottom (runway end 0, its number) lands at local +z, the start
    g.add(rwy);
    const rand = rngFor(ap.cell[0], ap.cell[1], this.world.seed, 40);
    // Taxiway and apron on the right side (+x local).
    const side = ap.width / 2;
    const concrete = new THREE.MeshStandardMaterial({ roughness: 0.85,  color: 0x6d6e70, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const taxi = new THREE.Mesh(new THREE.PlaneGeometry(18, ap.length * 0.8).rotateX(-Math.PI / 2), concrete);
    taxi.position.set(side + 70, 0.06, 0);
    g.add(taxi);
    for (const z of [-ap.length * 0.38, 0, ap.length * 0.38]) {
      const link = new THREE.Mesh(new THREE.PlaneGeometry(70, 16).rotateX(-Math.PI / 2), concrete);
      link.position.set(side + 35, 0.05, z);
      g.add(link);
    }
    const apronW = 120, apronL = Math.min(380, ap.length * 0.3);
    const apron = new THREE.Mesh(new THREE.PlaneGeometry(apronW, apronL).rotateX(-Math.PI / 2), concrete);
    apron.position.set(side + 70 + 9 + apronW / 2, 0.06, 0);
    g.add(apron);
    const ax = side + 79;
    // Hangars, tower, terminal.
    const nH = 2 + Math.floor(rand() * 3);
    for (let k = 0; k < nH; k++) {
      const hz = -apronL / 2 + 30 + k * 55;
      g.add(box(36, 11, 40, k % 2 ? 0x9aa3ab : 0xb5a58c, ax + apronW + 22, 0, hz));
      const roof = new THREE.Mesh(new THREE.CylinderGeometry(20, 20, 40, 8, 1, false, 0, Math.PI).rotateZ(Math.PI / 2).rotateY(Math.PI / 2),
        new THREE.MeshStandardMaterial({ roughness: 0.85,  color: 0x7b858c, flatShading: true }));
      roof.scale.set(0.9, 0.35, 1);
      roof.position.set(ax + apronW + 22, 11, hz);
      g.add(roof);
    }
    const tz = apronL / 2 + 40;
    g.add(box(8, 22, 8, 0xd8d4cc, ax + 30, 0, tz));
    g.add(box(12, 5, 12, 0x2d4a5a, ax + 30, 22, tz));
    g.add(box(13, 1, 13, 0x555555, ax + 30, 27, tz));
    if (ap.length >= 1700) g.add(box(70, 12, 28, 0xcfc8bb, ax + apronW / 2, 0, tz + 10));
    // Windsock near the runway start.
    const pole = box(0.3, 6, 0.3, 0xdddddd, -side - 40, 0, ap.length * 0.4);
    g.add(pole);
    const sock = new THREE.Mesh(new THREE.ConeGeometry(0.8, 4, 8, 1, true).rotateZ(-Math.PI / 2).translate(2, 0, 0),
      new THREE.MeshStandardMaterial({ roughness: 0.85,  color: 0xff6a00, side: THREE.DoubleSide }));
    sock.position.set(-side - 40, 6, ap.length * 0.4);
    g.add(sock);
    // Parked aircraft silhouettes on the apron (simple shapes).
    for (let k = 0; k < 3 + Math.floor(rand() * 4); k++) {
      const pz = -apronL / 2 + 20 + k * 30, px = ax + 20 + rand() * 50;
      const body = box(1.2, 1.2, 7, 0xeeeeee, px, 0.8, pz, rand() * 0.6 - 0.3);
      const wing = box(10, 0.15, 1.4, 0xeeeeee, px, 2.1, pz, body.rotation.y);
      g.add(body, wing);
    }
    // Runway edge lights + green threshold lights (shown at night).
    const pts = [], ends = [];
    for (let z = -ap.length / 2; z <= ap.length / 2; z += 60) pts.push(-side - 1, 0.5, z, side + 1, 0.5, z);
    for (let x = -side; x <= side; x += 4) ends.push(x, 0.5, -ap.length / 2 - 2, x, 0.5, ap.length / 2 + 2);
    const lights = new THREE.Group();
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.Float32BufferAttribute(ends, 3));
    lights.add(new THREE.Points(lg, this.rwyLightMat), new THREE.Points(eg, this.rwyEndMat));
    // Approach light bar beyond the start threshold.
    const appr = [];
    for (let d = 60; d <= 600; d += 30) for (let x = -6; x <= 6; x += 3) appr.push(x, 1, ap.length / 2 + d);
    const ag = new THREE.BufferGeometry(); ag.setAttribute('position', new THREE.Float32BufferAttribute(appr, 3));
    lights.add(new THREE.Points(ag, this.rwyLightMat));
    lights.visible = this.night;
    g.add(lights);
    g.traverse((o) => { if (o.isMesh) { o.matrixAutoUpdate = true; } });
    g.traverse((o) => {
      if (!o.isMesh) return;
      o.receiveShadow = true;
      o.castShadow = !(o.geometry.type === 'PlaneGeometry');
    });
    this.group.add(g);
    return { ap, group: g, sock, lights };
  }

  _requestTown(t, camPos) {
    const rec = { town: t, group: null };
    this.towns.set(t.id, rec);
    const dist = Math.hypot(t.x - camPos.x, t.z - camPos.z);
    rec.cancel = this.pool.request({ type: 'town', town: t }, dist, (data) => {
      if (this.towns.get(t.id) !== rec) return;
      rec.group = this._buildTown(t, data.buildings);
      this.group.add(rec.group);
    });
  }

  _buildTown(t, b) {
    const n = b.length / 9;
    const g = new THREE.Group();
    g.name = `town ${t.name}`;
    g.position.set(t.x, 0, t.z);
    if (!n) return g;
    const walls = new THREE.InstancedMesh(this.buildingGeo, this.buildingMat, n);
    const roofs = new THREE.InstancedMesh(this.roofGeo, this.roofMat, n);
    for (const m of [walls, roofs]) { m.castShadow = true; m.receiveShadow = true; }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color();
    const up = new THREE.Vector3(0, 1, 0);
    let nr = 0;
    const lightPts = [];
    for (let k = 0; k < n; k++) {
      const o = k * 9;
      const [x, y, z, w, d, h, rot, roof, color] = b.subarray(o, o + 9);
      q.setFromAxisAngle(up, rot);
      p.set(x, y - 3, z); s.set(w, h + 3, d);
      m.compose(p, q, s);
      walls.setMatrixAt(k, m);
      walls.setColorAt(k, c.set(BUILDING_COLORS[color % 6]));
      if (roof > 0.5) {
        p.set(x, y + h, z); s.set(w * 1.05, Math.min(w, d) * 0.45, d * 1.05);
        m.compose(p, q, s);
        roofs.setMatrixAt(nr, m);
        roofs.setColorAt(nr, c.set(ROOF_COLORS[color % 6]));
        nr++;
      }
      // A couple of lit windows per building at night.
      const lights = h > 15 ? 4 : 1;
      for (let L = 0; L < lights; L++) lightPts.push(x + (L - 1.5) * 2, y + 2 + L * (h / 5), z);
    }
    roofs.count = nr;
    walls.instanceMatrix.needsUpdate = true; roofs.instanceMatrix.needsUpdate = true;
    if (walls.instanceColor) walls.instanceColor.needsUpdate = true;
    if (roofs.instanceColor) roofs.instanceColor.needsUpdate = true;
    walls.computeBoundingSphere(); roofs.computeBoundingSphere();
    g.add(walls, roofs);
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lightPts, 3));
    const lights = new THREE.Points(lg, this.lightMat);
    lights.visible = this.night;
    g.add(lights);
    this.towns.get(t.id).lights = lights;
    return g;
  }

  _dispose(group) {
    this.group.remove(group);
    group.traverse((o) => {
      if (o.geometry && o.geometry !== this.buildingGeo && o.geometry !== this.roofGeo) o.geometry.dispose();
      if (o.material && ![this.buildingMat, this.roofMat, this.lightMat, this.rwyLightMat, this.rwyEndMat].includes(o.material)) {
        o.material.map?.dispose();
        o.material.dispose();
      }
    });
  }

  dispose() {
    for (const a of this.airports.values()) this._dispose(a.group);
    for (const t of this.towns.values()) { t.cancel?.(); if (t.group) this._dispose(t.group); }
    this.scene.remove(this.group);
  }
}
