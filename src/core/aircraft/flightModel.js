// Six-degree-of-freedom rigid-body flight model.
//
// Aerodynamics: classic stability-derivative build-up, with a full-range lift curve that blends
// from the linear region into flat-plate behaviour past the stall (so stalls, spins and
// inverted flight all behave plausibly). Ground handling: spring-damper wheels with rolling,
// braking and side friction plus nose-wheel steering. Engines: piston/propeller or turbofan.
//
// Integration: semi-implicit Euler at a fixed PHYSICS_DT (ADR-0005). No wall-clock time and no
// Math.random(), so the same inputs always give the same trajectory (ADR-0001).
import { Vec3, Quat, clamp, approach, toAero, fromAero, headingPitchRoll, DEG, RAD } from '../math.js';
import { atmosphere, G } from '../units.js';
import { createSimplex2 } from '../noise.js';

// Skid contacts (tail bumpers): impact speed into the ground that counts as a crash (m/s,
// ~1,000 ft/min; a fast rotation alone gives ~3 m/s at the tail), and sliding friction.
const SKID_CRASH_SPEED = 5;
const SKID_FRICTION = 0.45;

export const PHYSICS_HZ = 120;
export const PHYSICS_DT = 1 / PHYSICS_HZ;

const v3 = () => new Vec3();
const fromArr = (a) => new Vec3(a[0], a[1], a[2]);

/** Default control input. All values are commands, not surface positions. */
export function neutralInput() {
  return {
    pitch: 0, roll: 0, yaw: 0, // -1..1, + = nose up / roll right / yaw right
    throttle: 0, // 0..1
    flaps: 0, // target stage index
    gearDown: true,
    brake: 0, // 0..1
    parkingBrake: false,
    trim: 0, // -1..1 elevator trim (+ = nose up)
    engineOn: true,
  };
}

export class FlightModel {
  constructor(def, world, options = {}) {
    this.def = def;
    this.world = world;
    const { Ixx, Iyy, Izz, Ixz } = def.inertia;
    // Inertia tensor in the aero body frame and its inverse.
    this.I = [Ixx, 0, -Ixz, 0, Iyy, 0, -Ixz, 0, Izz];
    this.Iinv = invert3(this.I);
    this.k = 1 / (Math.PI * def.wing.e * (def.wing.b * def.wing.b / def.wing.S));
    this.wheels = def.gear.wheels.map((w) => ({ ...w, p: fromArr(w.position), wasInContact: false }));
    this.contacts = def.contacts.map((c) => ({ ...c, p: fromArr(c.position) }));
    this.wind = new Vec3();
    this.turbulence = 0;
    this.gustNoise = createSimplex2((options.seed ?? 1) ^ 0xabcdef);
    this.state = this._freshState();
  }

  _freshState() {
    const def = this.def;
    return {
      aircraftId: def.id,
      time: 0,
      position: v3(), velocity: v3(), quaternion: new Quat(), omega: v3(), // omega: aero body p,q,r (rad/s)
      heading: 0, pitch: 0, roll: 0, alpha: 0, beta: 0,
      tas: 0, ias: 0, groundSpeed: 0, verticalSpeed: 0, mach: 0,
      altitude: 0, agl: 0, groundHeight: 0,
      gLoad: 1, lateralG: 0, turnRate: 0,
      controls: {
        elevator: 0, aileron: 0, rudder: 0, throttle: 0, flaps: 0, flapsTarget: 0, trim: 0,
        brake: 0, parkingBrake: false, gear: 1, gearDown: true, steer: 0,
      },
      engine: def.engine.type === 'piston'
        ? { type: 'piston', running: true, rpm: 0, n1: 0, thrust: 0, power: 0 }
        : { type: 'jet', running: true, rpm: 0, n1: 0, thrust: 0, power: 0 },
      onGround: false, wheelsOnGround: this.wheels.map(() => false), surface: null,
      stallWarning: false, stalled: false, overspeed: false, overstress: false,
      crashed: false, crashReason: '',
      wind: v3(),
      forces: { lift: 0, drag: 0, side: 0, thrust: 0, CL: 0, CD: 0 }, // aerodynamic forces (N) and coefficients, for instruments/tests
      events: [], // transient events since last read: 'touchdown', 'crash', ... (consumers clear)
    };
  }

  setWind(fromDeg, speed, turbulence = 0) {
    // Wind FROM fromDeg means air moves toward fromDeg + 180.
    const to = (fromDeg + 180) * DEG;
    this.wind.set(Math.sin(to) * speed, 0, -Math.cos(to) * speed);
    this.turbulence = turbulence;
  }

  /**
   * Place the aircraft. heading/pitch/roll in degrees, speed in m/s along the nose.
   * If onGround, the aircraft is lowered onto its wheels at (x, z).
   */
  reset({ x, y, z, heading = 0, pitch = 0, roll = 0, speed = 0, onGround = false, throttle = 0, trim = 0, flaps = 0, gearDown }) {
    const def = this.def;
    const s = this.state = this._freshState();
    s.quaternion = Quat.fromHeadingPitchRoll(heading, pitch, roll);
    if (onGround) {
      // Height so that the wheels rest with their static compression.
      const minWheelY = Math.min(...this.wheels.map((w) => w.p.y));
      const staticComp = (def.mass * G) / (this.wheels.length * def.gear.stiffness);
      const gh = this.world.heightAt(x, z);
      s.position.set(x, gh - minWheelY - staticComp * 0.8, z);
      s.onGround = true;
    } else {
      s.position.set(x, y, z);
    }
    const fwd = s.quaternion.rotate(new Vec3(0, 0, -1));
    s.velocity.copy(fwd).scale(speed);
    s.controls.throttle = throttle;
    s.controls.trim = trim;
    s.controls.flaps = s.controls.flapsTarget = flaps;
    s.controls.gear = onGround || !def.gear.retractable || gearDown ? 1 : 0;
    s.controls.gearDown = s.controls.gear === 1;
    if (def.engine.type === 'piston') {
      s.engine.rpm = def.engine.idleRpm + (def.engine.maxRpm - def.engine.idleRpm) * throttle;
    } else {
      s.engine.n1 = def.engine.idleN1 + (1 - def.engine.idleN1) * throttle;
    }
    for (const w of this.wheels) w.wasInContact = onGround;
    for (const c of this.contacts) c.wasInContact = false;
    this._updateDerived(new Vec3(0, def.mass * G, 0), true);
    return s;
  }

  /** Advance one fixed step. `input` as from neutralInput(). */
  step(input, dt = PHYSICS_DT) {
    const s = this.state;
    if (s.crashed) { s.time += dt; return s; }
    const def = this.def;
    const c = s.controls;

    // ---- Controls and actuators (rate limited) -------------------------------------------
    const rate = def.controls.surfaceRate * dt;
    c.trim = clamp(input.trim, -1, 1);
    const elevCmd = clamp(input.pitch + c.trim * def.controls.trimRange, -1, 1);
    c.elevator = approach(c.elevator, elevCmd, rate);
    c.aileron = approach(c.aileron, clamp(input.roll, -1, 1), rate);
    c.rudder = approach(c.rudder, clamp(input.yaw, -1, 1), rate);
    c.throttle = clamp(input.throttle, 0, 1);
    c.flapsTarget = clamp(Math.round(input.flaps), 0, def.flaps.length - 1);
    c.flaps = approach(c.flaps, c.flapsTarget, def.flapRate * dt);
    c.brake = clamp(input.brake, 0, 1);
    c.parkingBrake = !!input.parkingBrake;
    if (def.gear.retractable) {
      const want = input.gearDown || s.onGround ? 1 : 0; // no retraction with weight on wheels
      c.gearDown = want === 1;
      c.gear = approach(c.gear, want, dt / def.gear.transitionTime);
    }
    s.engine.running = !!input.engineOn;

    // ---- Air data ----------------------------------------------------------------------
    const atm = atmosphere(s.position.y);
    const q = s.quaternion;
    const groundH = this.world.heightAt(s.position.x, s.position.z);
    s.groundHeight = Math.max(groundH, 0);
    const agl = s.position.y - s.groundHeight;
    const windFactor = Math.min(1, 0.45 + Math.max(agl, 0) / 250);
    const wind = s.wind.copy(this.wind).scale(windFactor);
    if (this.turbulence > 0) {
      const t = s.time, n = this.gustNoise, amp = this.turbulence * 3 * windFactor;
      wind.x += amp * n(t * 0.35, 1.7); wind.y += amp * 0.5 * n(t * 0.5, 9.2); wind.z += amp * n(t * 0.3, 4.4);
    }
    const vAirWorld = new Vec3().copy(s.velocity).sub(wind);
    const vAirBody = q.rotateInverse(vAirWorld);
    const va = toAero(vAirBody); // u fwd, v right, w down
    const V = va.length();
    const alpha = Math.atan2(va.z, va.x);
    const beta = V > 0.5 ? Math.asin(clamp(va.y / V, -1, 1)) : 0;
    const qbar = 0.5 * atm.rho * V * V;

    // ---- Aerodynamic coefficients -------------------------------------------------------
    const A = def.aero, W = def.wing;
    const flapI = Math.floor(c.flaps), flapT = c.flaps - flapI;
    const fA = def.flaps[flapI], fB = def.flaps[Math.min(flapI + 1, def.flaps.length - 1)];
    const dCLf = fA.dCL + (fB.dCL - fA.dCL) * flapT;
    const dCDf = fA.dCD + (fB.dCD - fA.dCD) * flapT;
    const dCmf = fA.dCm + (fB.dCm - fA.dCm) * flapT;

    const Vr = Math.max(V, 12); // keep non-dimensional rates sane at low speed
    const p = s.omega.x, qr = s.omega.y, r = s.omega.z;
    const ph = (p * W.b) / (2 * Vr), qh = (qr * W.c) / (2 * Vr), rh = (r * W.b) / (2 * Vr);
    const de = c.elevator * def.controls.elevatorMax;
    const da = c.aileron * def.controls.aileronMax;
    const dr = c.rudder * def.controls.rudderMax;

    // Blend from attached flow to flat plate past the stall angle (flaps lower the stall angle a little).
    const a0 = A.alphaStall - c.flaps * 1.2 * DEG;
    const M = A.stallSharpness;
    const e1 = Math.exp(-M * (alpha - a0)), e2 = Math.exp(M * (alpha + a0));
    const sigma = (1 + e1 + e2) / ((1 + e1) * (1 + e2));
    const CLlin = A.CL0 + A.CLa * alpha + dCLf;
    const CLfp = Math.sin(2 * alpha) * 1.05;
    const CL = (1 - sigma) * CLlin + sigma * CLfp + A.CLq * qh + A.CLde * de;
    // Ground effect reduces induced drag close to the ground.
    const hb = (16 * Math.max(agl, 0.1)) / W.b;
    const geFactor = (hb * hb) / (1 + hb * hb);
    const gearDrag = def.gearDrag ? def.gearDrag * c.gear : 0;
    const CDi = this.k * geFactor * CLlin * CLlin;
    const CD = A.CD0 + dCDf + gearDrag + (1 - sigma) * CDi + sigma * (2 * Math.sin(alpha) ** 2 * 0.9)
      + 0.4 * beta * beta;
    const CY = A.CYb * beta + A.CYdr * dr;
    const Cl = A.Clb * beta + A.Clp * (1 - 0.7 * sigma) * ph + A.Clr * rh + A.Clda * da + A.Cldr * dr;
    // Past the stall the tail loses authority and the wing pitches the nose down, so the
    // aircraft nods out of a held stall instead of settling into a deep stall.
    const Cm = A.Cm0 + dCmf + A.Cma * alpha + A.Cmq * qh + A.Cmde * de * (1 - 0.45 * sigma)
      - 0.35 * sigma * Math.sin(alpha);
    const Cn = A.Cnb * beta + A.Cnp * ph + A.Cnr * rh + A.Cnda * da + A.Cndr * dr;

    // Forces in the aero body frame: drag along -V, lift perpendicular to V in the symmetry plane.
    const Fa = new Vec3();
    if (V > 0.1) {
      const vhat = new Vec3(va.x / V, va.y / V, va.z / V);
      const liftDir = new Vec3().crossVectors(new Vec3(0, 1, 0), vhat);
      if (liftDir.lengthSq() > 1e-9) liftDir.normalize();
      const L = qbar * W.S * CL, D = qbar * W.S * CD, Y = qbar * W.S * CY;
      Fa.addScaled(vhat, -D).addScaled(liftDir, L);
      Fa.y += Y;
      s.forces.lift = L; s.forces.drag = D; s.forces.side = Y;
    } else {
      s.forces.lift = s.forces.drag = s.forces.side = 0;
    }
    s.forces.CL = CL; s.forces.CD = CD;
    const Ma = new Vec3(qbar * W.S * W.b * Cl, qbar * W.S * W.c * Cm, qbar * W.S * W.b * Cn);

    // ---- Engine ------------------------------------------------------------------------
    const thrust = this._engine(s, atm, V, dt);
    Fa.x += thrust;
    s.forces.thrust = thrust;

    // ---- Assemble world-frame forces --------------------------------------------------
    const Fworld = q.rotate(fromAero(Fa));
    const torqueBodyAero = Ma; // aero body
    const nonGravWorld = new Vec3().copy(Fworld);

    // ---- Ground contact ---------------------------------------------------------------
    s.onGround = false;
    s.surface = null;
    const maxExtent = 8;
    if (agl < maxExtent + 4) {
      const crash = this._ground(s, q, input, nonGravWorld, torqueBodyAero, dt);
      if (crash) { this._crash(s, crash); return s; }
    } else {
      for (let i = 0; i < this.wheels.length; i++) { this.wheels[i].wasInContact = false; s.wheelsOnGround[i] = false; }
      for (const c of this.contacts) c.wasInContact = false;
    }

    // ---- Integrate ---------------------------------------------------------------------
    const m = def.mass;
    const acc = new Vec3().copy(nonGravWorld).scale(1 / m);
    acc.y -= G;
    s.velocity.addScaled(acc, dt);
    s.position.addScaled(s.velocity, dt);

    const w = s.omega;
    const Iw = mul3(this.I, w);
    const gyro = new Vec3().crossVectors(w, Iw);
    const wdot = mul3(this.Iinv, new Vec3().copy(torqueBodyAero).sub(gyro));
    w.addScaled(wdot, dt);
    q.integrateBodyRate(fromAero(w), dt);
    s.time += dt;

    // ---- Derived values and limits -----------------------------------------------------
    s.alpha = alpha * RAD;
    s.beta = beta * RAD;
    s.stalled = sigma > 0.5 && !s.onGround && V > 5;
    s.stallWarning = !s.onGround && V > 5 && alpha > a0 - 4 * DEG;
    this._updateDerived(nonGravWorld, false, atm, V);
    const lim = def.limits;
    s.overspeed = s.ias > lim.vne;
    s.overstress = s.gLoad > lim.gMax || s.gLoad < lim.gMin;
    if (s.ias > lim.vne * 1.3) this._crash(s, 'Structural failure: overspeed');
    else if (s.gLoad > lim.gMax * 1.5 || s.gLoad < lim.gMin * 1.5) this._crash(s, 'Structural failure: overstressed the airframe');
    if (!Number.isFinite(s.position.y)) this._crash(s, 'Simulation diverged');
    return s;
  }

  _engine(s, atm, V, dt) {
    const e = this.def.engine, st = s.engine, c = s.controls;
    if (e.type === 'piston') {
      const thr = e.idleThrottle + (1 - e.idleThrottle) * c.throttle;
      const target = st.running
        ? Math.min(e.idleRpm + (e.maxRpm - e.idleRpm) * thr + V * 5, e.maxRpm * 1.05)
        : Math.min(V * 14, e.maxRpm * 0.6);
      st.rpm += (target - st.rpm) * Math.min(1, dt / e.rpmTimeConstant);
      if (!st.running) {
        st.thrust = -0.011 * this.def.mass * G * Math.min(1, V / 40); // windmilling propeller drag
        st.power = 0;
        return st.thrust;
      }
      const P = thr * e.maxPower * atm.sigma;
      st.power = P / e.maxPower;
      st.thrust = Math.min(e.staticThrust * thr * atm.sigma, (e.propEfficiency * P) / Math.max(V, 1));
      return st.thrust;
    }
    // Turbofan: first-order spool with different up/down time constants.
    const target = st.running ? e.idleN1 + (1 - e.idleN1) * c.throttle : 0;
    const tau = target > st.n1 ? e.spoolUp : e.spoolDown;
    st.n1 += (target - st.n1) * Math.min(1, dt / tau);
    if (!st.running && st.n1 < e.idleN1) { st.thrust = 0; st.power = 0; return 0; }
    const frac = clamp((st.n1 - e.idleN1) / (1 - e.idleN1), 0, 1);
    st.power = frac;
    st.thrust = e.maxThrust * Math.pow(atm.sigma, 0.75) * (e.idleThrust + (1 - e.idleThrust) * frac);
    return st.thrust;
  }

  /** Wheel forces and crash detection. Adds into force/torque accumulators. Returns a crash reason or null. */
  _ground(s, q, input, Fworld, torqueAero, dt) {
    const def = this.def, gear = def.gear, world = this.world;
    const pos = s.position;
    const wWorld = q.rotate(fromAero(s.omega));
    const torqueWorld = new Vec3();
    const r = v3(), pW = v3(), vP = v3(), tmp = v3();

    // Non-wheel contact points. Touching the ground is a crash, except for skid points
    // (tail bumpers). A skid point carries load and drags like a skid, and is fatal only on a
    // hard impact. Over-rotating on take-off or landing scrapes the tail and the flight goes on.
    let anyContact = false;
    for (const cp of this.contacts) {
      q.rotate(cp.p, r);
      pW.copy(pos).add(r);
      const h = world.heightAt(pW.x, pW.z);
      if (pW.y >= Math.max(h, 0)) { cp.wasInContact = false; continue; }
      if (h < 0 || world.surfaceAt(pW.x, pW.z).type === 'water') return 'Ditched in the water';
      if (def.gear.retractable && s.controls.gear < 0.95 && cp.name === 'belly') return 'Belly landing: the gear was up';
      if (!cp.skid) return `The ${cp.name} struck the ground`;
      vP.crossVectors(wWorld, r).add(s.velocity);
      const nArr = world.normalAt(pW.x, pW.z);
      const n = new Vec3(nArr[0], nArr[1], nArr[2]);
      const vn = vP.dot(n);
      if (!cp.wasInContact) {
        if (-vn > SKID_CRASH_SPEED) return `The ${cp.name} struck the ground hard`;
        s.events.push({ type: 'scrape', part: cp.name, speed: -vn });
      }
      cp.wasInContact = true;
      anyContact = true;
      const depth = (h - pW.y) * n.y;
      const Fn = Math.max(0, gear.stiffness * depth - gear.damping * vn);
      const F = new Vec3().copy(n).scale(Fn);
      const vt = tmp.copy(vP).addScaled(n, -vn);
      const vtMag = vt.length();
      if (vtMag > 1e-6) F.addScaled(vt, (-Fn * SKID_FRICTION * Math.min(1, vtMag / 0.25)) / vtMag);
      Fworld.add(F);
      torqueWorld.add(new Vec3().crossVectors(r, F));
    }

    const gearActive = !gear.retractable || s.controls.gear > 0.95;
    const brake = Math.max(s.controls.brake, s.controls.parkingBrake ? 1 : 0);
    // Nose-wheel steering fades out with speed.
    const steer = s.controls.rudder * gear.steerMax * clamp(1.2 - s.groundSpeed / 30, 0.25, 1);
    s.controls.steer = steer;
    for (let i = 0; i < this.wheels.length; i++) {
      const wh = this.wheels[i];
      s.wheelsOnGround[i] = false;
      if (!gearActive) { wh.wasInContact = false; continue; }
      q.rotate(wh.p, r);
      pW.copy(pos).add(r);
      const h = world.heightAt(pW.x, pW.z);
      const pen = h - pW.y;
      if (pen <= 0) { wh.wasInContact = false; continue; }
      const surf = world.surfaceAt(pW.x, pW.z);
      if (surf.type === 'water') return 'Ditched in the water';
      const nArr = world.normalAt(pW.x, pW.z);
      const n = new Vec3(nArr[0], nArr[1], nArr[2]);
      // Point velocity = v + w x r
      vP.crossVectors(wWorld, r).add(s.velocity);
      const vn = vP.dot(n);
      if (!wh.wasInContact && -vn > gear.maxSinkRate) {
        return `Hard landing: the gear collapsed at ${Math.round(-vn * 196.85)} ft/min`;
      }
      if (!wh.wasInContact) s.events.push({ type: 'touchdown', wheel: wh.name, sinkRate: -vn });
      wh.wasInContact = true;
      anyContact = true;
      s.wheelsOnGround[i] = true;
      s.surface = surf.type;
      const depth = pen * n.y;
      const Fn = Math.max(0, gear.stiffness * depth - gear.damping * vn);
      const F = new Vec3().copy(n).scale(Fn);
      // Wheel rolling direction projected onto the ground plane.
      const ang = wh.steerable ? steer : 0; // + = wheel turned right
      const f = q.rotate(new Vec3(Math.sin(ang), 0, -Math.cos(ang)));
      f.addScaled(n, -f.dot(n)).normalize();
      const vt = tmp.copy(vP).addScaled(n, -vn);
      const vf = vt.dot(f);
      const vs = new Vec3().copy(vt).addScaled(f, -vf);
      const vsMag = vs.length();
      const muRoll = surf.type === 'runway' ? gear.rollingFriction : gear.grassRollingFriction;
      const mu = muRoll + (wh.brakes ? brake * gear.brakeFriction : 0);
      F.addScaled(f, -Fn * mu * Math.tanh(vf / 0.4));
      if (vsMag > 1e-6) F.addScaled(vs, (-Fn * gear.lateralFriction * Math.min(1, vsMag / 0.25)) / vsMag);
      Fworld.add(F);
      torqueWorld.add(new Vec3().crossVectors(r, F));
    }
    s.onGround = anyContact;
    if (anyContact) {
      const tb = q.rotateInverse(torqueWorld);
      torqueAero.add(toAero(tb));
    }
    return null;
  }

  _crash(s, reason) {
    const impactSpeed = s.velocity.length();
    s.crashed = true;
    s.crashReason = reason;
    s.crashSpeed = impactSpeed;
    s.velocity.set(0, 0, 0);
    s.omega.set(0, 0, 0);
    s.engine.running = false;
    s.engine.thrust = 0;
    s.events.push({ type: 'crash', reason, speed: impactSpeed });
  }

  _updateDerived(nonGravWorld, initial, atm = atmosphere(this.state.position.y), V) {
    const s = this.state, q = s.quaternion, def = this.def;
    headingPitchRoll(q, s);
    s.altitude = s.position.y;
    if (initial) s.groundHeight = Math.max(this.world.heightAt(s.position.x, s.position.z), 0);
    s.agl = s.position.y - s.groundHeight;
    const vAir = new Vec3().copy(s.velocity).sub(s.wind);
    s.tas = V ?? vAir.length();
    s.ias = s.tas * Math.sqrt(atm.sigma);
    s.mach = s.tas / Math.sqrt(1.4 * 287.05 * atm.T);
    s.groundSpeed = Math.hypot(s.velocity.x, s.velocity.z);
    s.verticalSpeed = s.velocity.y;
    // Load factor: non-gravitational specific force along body up, in g.
    const fb = toAero(q.rotateInverse(nonGravWorld));
    s.gLoad = -fb.z / (def.mass * G);
    s.lateralG = fb.y / (def.mass * G);
    const wWorld = q.rotate(fromAero(s.omega));
    s.turnRate = -wWorld.y * RAD;
  }
}

function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
    C / det, -(a * h - b * g) / det, (a * e - b * d) / det,
  ];
}
function mul3(m, v) {
  return new Vec3(
    m[0] * v.x + m[1] * v.y + m[2] * v.z,
    m[3] * v.x + m[4] * v.y + m[5] * v.z,
    m[6] * v.x + m[7] * v.y + m[8] * v.z,
  );
}

/**
 * Solve for steady level flight at `speed` (m/s TAS) and altitude: returns angle of attack (deg),
 * trim setting (-1..1) and throttle (0..1). Used to start "in the air" already trimmed.
 */
export function solveTrim(def, speed, altitude, flaps = 0, gearDown = true) {
  const atm = atmosphere(altitude);
  const A = def.aero, W = def.wing;
  const qbar = 0.5 * atm.rho * speed * speed;
  const f = def.flaps[flaps];
  const CLreq = (def.mass * G) / (qbar * W.S);
  const em = def.controls.elevatorMax;
  // Unknowns: alpha (rad), e (elevator command, -1..1)
  const a11 = A.CLa, a12 = A.CLde * em, b1 = CLreq - A.CL0 - f.dCL;
  const a21 = A.Cma, a22 = A.Cmde * em, b2 = -(A.Cm0 + f.dCm);
  const det = a11 * a22 - a12 * a21;
  const alpha = (b1 * a22 - a12 * b2) / det;
  const elev = (a11 * b2 - a21 * b1) / det;
  const k = 1 / (Math.PI * W.e * (W.b * W.b / W.S));
  const CLw = A.CL0 + A.CLa * alpha + f.dCL;
  const CD = A.CD0 + f.dCD + k * CLw * CLw + (def.gearDrag && gearDown ? def.gearDrag : 0);
  const drag = qbar * W.S * CD;
  let throttle;
  const e = def.engine;
  if (e.type === 'piston') {
    const P = (drag * speed) / e.propEfficiency;
    const thrEff = P / (e.maxPower * atm.sigma);
    throttle = (thrEff - e.idleThrottle) / (1 - e.idleThrottle);
  } else {
    const frac = (drag / (e.maxThrust * Math.pow(atm.sigma, 0.75)) - e.idleThrust) / (1 - e.idleThrust);
    throttle = frac;
  }
  return {
    alphaDeg: alpha * RAD,
    trim: clamp(elev / def.controls.trimRange, -1, 1),
    elevator: elev,
    throttle: clamp(throttle, 0, 1),
  };
}
