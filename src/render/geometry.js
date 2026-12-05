// Geometry helpers for low-poly, vertex-coloured models.
import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Smooth normals below `creaseAngle`, hard edges above it (three's toCreasedNormals), with
 * NaN-safe output. Zero-area triangles (cone and cylinder apexes) otherwise yield NaN normals,
 * NaN lighting, and in the HDR pipeline the bloom blur spreads that NaN over the whole screen.
 */
export function smoothNormals(geometry, creaseAngle) {
  const out = toCreasedNormals(geometry, creaseAngle);
  const n = out.getAttribute('normal').array;
  for (let k = 0; k < n.length; k += 3) {
    const len = Math.hypot(n[k], n[k + 1], n[k + 2]);
    if (!(len > 1e-6)) { n[k] = 0; n[k + 1] = 1; n[k + 2] = 0; }
  }
  return out;
}

/**
 * Merge [geometry, hexColor] pairs into one non-indexed geometry with a colour attribute.
 * Optional third element: a THREE.Matrix4 to apply first.
 */
export function mergeColored(parts) {
  const positions = [], colors = [];
  const c = new THREE.Color();
  for (const [geom, hex, matrix] of parts) {
    let g = geom.index ? geom.toNonIndexed() : geom.clone();
    if (matrix) g.applyMatrix4(matrix);
    const p = g.getAttribute('position');
    c.set(hex);
    for (let k = 0; k < p.count; k++) {
      positions.push(p.getX(k), p.getY(k), p.getZ(k));
      colors.push(c.r, c.g, c.b);
    }
    g.dispose();
    if (g !== geom) geom.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  out.computeVertexNormals();
  out.computeBoundingSphere();
  return out;
}

/**
 * Loft a closed fuselage-like body through cross-sections.
 * sections: [{ z, w, h, y = 0, sides = 8 }] ordered along z. Each section is an octagon-ish
 * ring (superellipse) of width w and height h centred at (0, y, z). Ends are capped.
 */
export function loft(sections, sides = 8, squareness = 0.55) {
  const rings = sections.map((s) => {
    const pts = [];
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2 + Math.PI / sides;
      const ca = Math.cos(a), sa = Math.sin(a);
      // superellipse: |x|^n + |y|^n = 1, n from squareness
      const n = 2 + squareness * 6;
      const r = Math.pow(Math.pow(Math.abs(ca), n) + Math.pow(Math.abs(sa), n), -1 / n);
      pts.push(new THREE.Vector3((ca * r * s.w) / 2, (s.y ?? 0) + (sa * r * s.h) / 2, s.z));
    }
    return pts;
  });
  const pos = [];
  const tri = (a, b, c) => pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  for (let r = 0; r < rings.length - 1; r++) {
    const A = rings[r], B = rings[r + 1];
    for (let k = 0; k < sides; k++) {
      const k2 = (k + 1) % sides;
      // Outward-facing winding (sections ordered by increasing z).
      tri(A[k], A[k2], B[k]);
      tri(A[k2], B[k2], B[k]);
    }
  }
  const capCenter = (ring) => ring.reduce((acc, p) => acc.add(p), new THREE.Vector3()).multiplyScalar(1 / ring.length);
  const first = rings[0], last = rings[rings.length - 1];
  const c0 = capCenter(first), c1 = capCenter(last);
  for (let k = 0; k < sides; k++) {
    const k2 = (k + 1) % sides;
    tri(c0, first[k2], first[k]);
    tri(c1, last[k], last[k2]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/**
 * A flat wing/tail panel: planform given as root and tip chord lines.
 * root: { x, zLE, chord }, tip: { x, zLE, chord }, y, thickness. Mirrored if `mirror`.
 */
export function wingPanel({ root, tip, y = 0, tipY = y, thickness = 0.15, tipThickness = thickness * 0.6 }) {
  const pts = [
    new THREE.Vector3(root.x, y, root.zLE), new THREE.Vector3(root.x, y, root.zLE + root.chord),
    new THREE.Vector3(tip.x, tipY, tip.zLE + tip.chord), new THREE.Vector3(tip.x, tipY, tip.zLE),
  ];
  const t0 = thickness / 2, t1 = tipThickness / 2;
  const top = pts.map((p, k) => p.clone().setY(p.y + (k < 2 ? t0 : t1)));
  const bot = pts.map((p, k) => p.clone().setY(p.y - (k < 2 ? t0 : t1)));
  const pos = [];
  const tri = (a, b, c) => pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  const quad = (a, b, c, d) => { tri(a, b, c); tri(a, c, d); };
  quad(top[0], top[1], top[2], top[3]);
  quad(bot[3], bot[2], bot[1], bot[0]);
  for (let k = 0; k < 4; k++) {
    const k2 = (k + 1) % 4;
    quad(top[k2], top[k], bot[k], bot[k2]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
