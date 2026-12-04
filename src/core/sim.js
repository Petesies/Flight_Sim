// Simulation: owns the world, the aircraft and the fixed-step clock.
// Headless and deterministic (ADR-0001). The browser app and the Node tests drive it the same way.
import { createWorld } from './world/world.js';
import { getAircraft } from './aircraft/aircraft.js';
import { FlightModel, PHYSICS_DT, neutralInput, solveTrim } from './aircraft/flightModel.js';
import { Vec3, Quat } from './math.js';
import { seedFrom } from './rng.js';

export const START_MODES = {
  runway: 'On the runway, ready for take-off',
  approach: 'On final approach, 6 km out',
  air: 'In the air above the airport',
};

export class Simulation {
  /**
   * @param {object} o
   * @param {number|string} [o.seed=1] world seed
   * @param {string} [o.aircraft='skylark']
   * @param {'runway'|'approach'|'air'} [o.start='runway']
   * @param {string} [o.airportId] airport cell id "i,j"; default is the home airport
   * @param {{from:number, speed:number, turbulence:number}} [o.wind]
   */
  constructor(o = {}) {
    this.options = { seed: 1, aircraft: 'skylark', start: 'runway', wind: { from: 270, speed: 0, turbulence: 0 }, ...o };
    this.seed = seedFrom(this.options.seed);
    this.world = createWorld(this.seed);
    this.def = getAircraft(this.options.aircraft);
    this.fm = new FlightModel(this.def, this.world, { seed: this.seed });
    this.input = neutralInput();
    this.accumulator = 0;
    this.steps = 0;
    this.prevPosition = new Vec3();
    this.prevQuaternion = new Quat();
    this.reset();
  }

  get state() { return this.fm.state; }
  get dt() { return PHYSICS_DT; }

  startAirport() {
    const id = this.options.airportId;
    if (id) {
      const [i, j] = id.split(',').map(Number);
      const ap = this.world.airportInCell(i, j);
      if (ap) return ap;
    }
    return this.world.homeAirport();
  }

  /** Put the aircraft back at the start position. */
  reset(start = this.options.start) {
    this.options.start = start;
    const ap = this.startAirport();
    const def = this.def;
    const w = this.options.wind ?? {};
    this.fm.setWind(w.from ?? 270, w.speed ?? 0, w.turbulence ?? 0);
    this.input = neutralInput();
    this.input.gearDown = true;
    const rwy = this.world.runwayStart(ap, 0);
    if (start === 'runway') {
      // Take-off trim, as a real pilot sets it: trimmed for 1.25 x Vr, so after a short pull at
      // rotation speed the aircraft climbs out hands-off rather than settling back onto the runway.
      const takeoffTrim = solveTrim(def, def.vSpeeds.rotate * 1.25, ap.elevation, 0, true).trim;
      this.fm.reset({ x: rwy.x, z: rwy.z, heading: rwy.heading, onGround: true, throttle: 0, trim: takeoffTrim });
      this.input.trim = takeoffTrim;
    } else {
      const approach = start === 'approach';
      const speed = approach ? def.vSpeeds.approach : def.spawnAir.speed;
      const flaps = approach ? Math.min(def.flaps.length - 1, def.engine.type === 'piston' ? 2 : 1) : 0;
      const dist = approach ? 6000 : 0;
      const alt = approach ? ap.elevation + 15 + Math.tan(3 * Math.PI / 180) * dist : ap.elevation + def.spawnAir.agl;
      // Approach: 6 km before the threshold of runway end 0, lined up.
      const tx = rwy.x - ap.dir[0] * dist, tz = rwy.z - ap.dir[1] * dist;
      const gearDown = approach || !def.gear.retractable;
      const trim = solveTrim(def, speed, alt, flaps, gearDown);
      const descent = approach ? -3 : 0;
      this.fm.reset({
        x: tx, y: alt, z: tz, heading: rwy.heading, pitch: trim.alphaDeg + descent, speed,
        throttle: approach ? Math.max(0, trim.throttle - 0.12) : trim.throttle, trim: trim.trim, flaps, gearDown,
      });
      this.input.gearDown = gearDown;
      // Point the velocity down the glide path rather than along the nose.
      const s = this.fm.state;
      const gamma = descent * Math.PI / 180;
      s.velocity.set(ap.dir[0] * speed * Math.cos(gamma), speed * Math.sin(gamma), ap.dir[1] * speed * Math.cos(gamma));
      this.input.throttle = s.controls.throttle;
      this.input.trim = trim.trim;
      this.input.flaps = flaps;
    }
    this.accumulator = 0;
    this.steps = 0;
    this.prevPosition.copy(this.state.position);
    this.prevQuaternion.copy(this.state.quaternion);
    return this.state;
  }

  setInput(partial) { Object.assign(this.input, partial); }

  /** One fixed physics step. */
  step() {
    this.prevPosition.copy(this.state.position);
    this.prevQuaternion.copy(this.state.quaternion);
    this.fm.step(this.input, PHYSICS_DT);
    this.steps++;
    return this.state;
  }

  /**
   * Advance by real elapsed time using fixed steps. Returns the interpolation fraction in
   * [0, 1) between the previous and current physics state, for smooth rendering.
   */
  advance(elapsed, timeScale = 1) {
    this.accumulator += Math.min(elapsed, 0.25) * timeScale;
    let n = 0;
    while (this.accumulator >= PHYSICS_DT && n < 120) {
      this.step();
      this.accumulator -= PHYSICS_DT;
      n++;
    }
    return this.accumulator / PHYSICS_DT;
  }

  /** Run n fixed steps with a constant input (or an input function of the step index). Used by tests. */
  run(n, input) {
    for (let i = 0; i < n; i++) {
      if (typeof input === 'function') this.setInput(input(i, this.state));
      else if (input) this.setInput(input);
      this.step();
      if (this.state.crashed) break;
    }
    return this.state;
  }
}
