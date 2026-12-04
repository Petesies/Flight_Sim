// Minimal vector / quaternion maths for the headless core.
// The core deliberately does not import three.js (ADR-0001): it must run in Node and in workers.
//
// Frames (ADR-0003):
//   World:      x = east, y = up, z = south   (north = -z). Metres.
//   Body:       x = right, y = up, z = back   (forward = -z). Same handedness as three.js objects.
//   Aero body:  x = forward, y = right, z = down. Used only inside the flight model.

export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
/** Move `current` toward `target` by at most `maxDelta`. */
export const approach = (current, target, maxDelta) =>
  current < target ? Math.min(current + maxDelta, target) : Math.max(current - maxDelta, target);
export const wrap360 = (deg) => ((deg % 360) + 360) % 360;
/** Signed smallest difference a - b in degrees, in (-180, 180]. */
export const angleDiff = (a, b) => {
  let d = wrap360(a - b);
  if (d > 180) d -= 360;
  return d;
};

export class Vec3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  clone() { return new Vec3(this.x, this.y, this.z); }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  scale(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  addScaled(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
  length() { return Math.hypot(this.x, this.y, this.z); }
  lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  normalize() { const l = this.length(); return l > 0 ? this.scale(1 / l) : this; }
  /** this = a x b */
  crossVectors(a, b) {
    const x = a.y * b.z - a.z * b.y;
    const y = a.z * b.x - a.x * b.z;
    const z = a.x * b.y - a.y * b.x;
    return this.set(x, y, z);
  }
  toArray() { return [this.x, this.y, this.z]; }
}

export class Quat {
  constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
  set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
  copy(q) { return this.set(q.x, q.y, q.z, q.w); }
  clone() { return new Quat(this.x, this.y, this.z, this.w); }
  normalize() {
    const l = Math.hypot(this.x, this.y, this.z, this.w) || 1;
    this.x /= l; this.y /= l; this.z /= l; this.w /= l;
    return this;
  }
  /** this = a * b (apply b first, then a). */
  multiplyQuats(a, b) {
    const ax = a.x, ay = a.y, az = a.z, aw = a.w;
    const bx = b.x, by = b.y, bz = b.z, bw = b.w;
    this.x = ax * bw + aw * bx + ay * bz - az * by;
    this.y = ay * bw + aw * by + az * bx - ax * bz;
    this.z = az * bw + aw * bz + ax * by - ay * bx;
    this.w = aw * bw - ax * bx - ay * by - az * bz;
    return this;
  }
  setFromAxisAngle(ax, ay, az, angle) {
    const h = angle / 2, s = Math.sin(h);
    return this.set(ax * s, ay * s, az * s, Math.cos(h));
  }
  /** Rotate v by this quaternion, writing into out (may alias v). */
  rotate(v, out = new Vec3()) {
    const { x: qx, y: qy, z: qz, w: qw } = this;
    const vx = v.x, vy = v.y, vz = v.z;
    // t = 2 * cross(q.xyz, v)
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);
    out.x = vx + qw * tx + (qy * tz - qz * ty);
    out.y = vy + qw * ty + (qz * tx - qx * tz);
    out.z = vz + qw * tz + (qx * ty - qy * tx);
    return out;
  }
  /** Rotate v by the inverse of this quaternion. */
  rotateInverse(v, out = new Vec3()) {
    const inv = new Quat(-this.x, -this.y, -this.z, this.w);
    return inv.rotate(v, out);
  }
  /** Integrate body angular velocity w (body frame, rad/s) over dt. */
  integrateBodyRate(w, dt) {
    // q' = q + 0.5 * q * (0, w) * dt
    const { x, y, z, w: qw } = this;
    const hx = 0.5 * dt * w.x, hy = 0.5 * dt * w.y, hz = 0.5 * dt * w.z;
    this.x = x + (qw * hx + y * hz - z * hy);
    this.y = y + (qw * hy + z * hx - x * hz);
    this.z = z + (qw * hz + x * hy - y * hx);
    this.w = qw - (x * hx + y * hy + z * hz);
    return this.normalize();
  }
  /**
   * Attitude from aviation angles (degrees): heading (0 = north, clockwise),
   * pitch (+ nose up), roll (+ right wing down). Body frame: forward -z, up +y, right +x.
   */
  static fromHeadingPitchRoll(headingDeg, pitchDeg, rollDeg) {
    const qy = new Quat().setFromAxisAngle(0, 1, 0, -headingDeg * DEG);
    const qp = new Quat().setFromAxisAngle(1, 0, 0, pitchDeg * DEG);
    const qr = new Quat().setFromAxisAngle(0, 0, 1, -rollDeg * DEG);
    return new Quat().multiplyQuats(qy, new Quat().multiplyQuats(qp, qr)).normalize();
  }
}

const _f = new Vec3(), _u = new Vec3(), _r = new Vec3();
const FWD = new Vec3(0, 0, -1), UP = new Vec3(0, 1, 0), RIGHT = new Vec3(1, 0, 0);

/** Aviation angles (degrees) from a body->world quaternion. */
export function headingPitchRoll(q, out = {}) {
  q.rotate(FWD, _f);
  q.rotate(UP, _u);
  q.rotate(RIGHT, _r);
  out.heading = wrap360(Math.atan2(_f.x, -_f.z) * RAD);
  out.pitch = Math.asin(clamp(_f.y, -1, 1)) * RAD;
  out.roll = Math.atan2(-_r.y, _u.y) * RAD;
  return out;
}

// Body (three.js style) <-> aero body (x fwd, y right, z down). A proper rotation, so it also maps
// angular velocities and torques.
export const toAero = (v, out = new Vec3()) => out.set(-v.z, v.x, -v.y);
export const fromAero = (a, out = new Vec3()) => out.set(a.y, -a.z, -a.x);
