// MeshBuilder: accumulates flat-shaded, per-face-coloured triangles (ADR-0006) into plain arrays.
// Pure maths with no three.js import, so it is unit-tested under node:test. cockpit.js turns the
// arrays into a THREE.BufferGeometry. Many static parts share one builder, which gives one draw call.
//
// All solids built here are convex, and every triangle is wound counter-clockwise when seen from
// outside (three.js front faces). The winding is checked per triangle against the solid's centre,
// so callers never need to worry about corner order.

/** sRGB hex colour -> linear RGB triple (three.js treats vertex colours as linear). */
export function hexToLinear(hex) {
  const f = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return [f(((hex >> 16) & 255) / 255), f(((hex >> 8) & 255) / 255), f((hex & 255) / 255)];
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const centroid = (pts) => {
  const c = [0, 0, 0];
  for (const p of pts) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
  return [c[0] / pts.length, c[1] / pts.length, c[2] / pts.length];
};

// Hexahedron faces as corner indices: bottom 0-3, top 4-7, then the four sides.
const HEXA_FACES = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];

export class MeshBuilder {
  constructor() {
    /** @type {number[]} xyz per vertex, three vertices per triangle (non-indexed). */
    this.positions = [];
    /** @type {number[]} linear rgb per vertex. */
    this.colors = [];
    this.offset = [0, 0, 0];
  }

  get triangleCount() { return this.positions.length / 9; }

  /** Translate everything added from now on by `o` (metres). */
  setOffset(o) { this.offset = [o[0], o[1], o[2]]; return this; }

  /** Add one triangle, flipped if needed so its front face looks away from `inside`. */
  tri(a, b, c, color, inside) {
    if (inside) {
      const n = cross(sub(b, a), sub(c, a));
      const mid = centroid([a, b, c]);
      if (dot(n, sub(mid, inside)) < 0) { const t = b; b = c; c = t; }
    }
    const [r, g, bl] = typeof color === 'number' ? hexToLinear(color) : color;
    const o = this.offset;
    for (const p of [a, b, c]) {
      this.positions.push(p[0] + o[0], p[1] + o[1], p[2] + o[2]);
      this.colors.push(r, g, bl);
    }
    return this;
  }

  /** Quad a-b-c-d (in order around the edge), as two triangles facing away from `inside`. */
  quad(a, b, c, d, color, inside) {
    const rgb = typeof color === 'number' ? hexToLinear(color) : color;
    this.tri(a, b, c, rgb, inside);
    this.tri(a, c, d, rgb, inside);
    return this;
  }

  /**
   * Convex hexahedron from 8 corners: bottom ring 0-3, then top ring 4-7 (corner i+4 above corner i).
   * Use it for slanted blocks such as the glareshield, seat backs and consoles.
   */
  hexa(corners, color) {
    const rgb = typeof color === 'number' ? hexToLinear(color) : color;
    const inside = centroid(corners);
    for (const f of HEXA_FACES) this.quad(corners[f[0]], corners[f[1]], corners[f[2]], corners[f[3]], rgb, inside);
    return this;
  }

  /** Axis-aligned box from centre and size. */
  box(center, size, color) {
    const [cx, cy, cz] = center, hx = size[0] / 2, hy = size[1] / 2, hz = size[2] / 2;
    return this.hexa([
      [cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz + hz], [cx - hx, cy - hy, cz + hz],
      [cx - hx, cy + hy, cz - hz], [cx + hx, cy + hy, cz - hz], [cx + hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz + hz],
    ], color);
  }

  /** Axis-aligned box from min and max corners. */
  boxMinMax(min, max, color) {
    return this.box(
      [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
      [max[0] - min[0], max[1] - min[1], max[2] - min[2]], color);
  }

  /** Rectangular beam from point a to point b, `w` wide and `d` deep (pillars, frames, levers). */
  beam(a, b, w, d, color) {
    const axis = norm(sub(b, a));
    const ref = Math.abs(axis[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0];
    const s = norm(cross(axis, ref)), t = norm(cross(s, axis));
    const hw = w / 2, hd = d / 2;
    const corner = (p, i, j) => [p[0] + s[0] * i * hw + t[0] * j * hd, p[1] + s[1] * i * hw + t[1] * j * hd, p[2] + s[2] * i * hw + t[2] * j * hd];
    return this.hexa([
      corner(a, -1, -1), corner(a, 1, -1), corner(a, 1, 1), corner(a, -1, 1),
      corner(b, -1, -1), corner(b, 1, -1), corner(b, 1, 1), corner(b, -1, 1),
    ], color);
  }

  /** Closed n-sided cylinder (prism) from a to b. Low-poly by design: n = 6..10. */
  cylinder(a, b, radius, n, color) {
    const rgb = typeof color === 'number' ? hexToLinear(color) : color;
    const axis = norm(sub(b, a));
    const ref = Math.abs(axis[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0];
    const s = norm(cross(axis, ref)), t = cross(s, axis);
    const ring = (p) => {
      const out = [];
      for (let i = 0; i < n; i++) {
        const ang = (i / n) * Math.PI * 2, cs = Math.cos(ang) * radius, sn = Math.sin(ang) * radius;
        out.push([p[0] + s[0] * cs + t[0] * sn, p[1] + s[1] * cs + t[1] * sn, p[2] + s[2] * cs + t[2] * sn]);
      }
      return out;
    };
    const ra = ring(a), rb = ring(b), inside = centroid([a, b]);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      this.quad(ra[i], ra[j], rb[j], rb[i], rgb, inside);
      this.tri(a, ra[i], ra[j], rgb, inside);
      this.tri(b, rb[i], rb[j], rgb, inside);
    }
    return this;
  }

  /** Axis-aligned bounds of everything added so far. */
  bounds() {
    const p = this.positions, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (p[i + k] < min[k]) min[k] = p[i + k];
        if (p[i + k] > max[k]) max[k] = p[i + k];
      }
    }
    return { min, max };
  }
}
