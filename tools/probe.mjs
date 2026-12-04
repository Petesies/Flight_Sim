import { Simulation } from '../src/core/sim.js';
const f = (n, d = 1) => Number(n).toFixed(d);
const rep = (tag, s) => console.log(`${tag} t=${f(s.time)} alt=${f(s.altitude,0)} agl=${f(s.agl,0)} ias=${f(s.ias)} pit=${f(s.pitch)} rol=${f(s.roll)} a=${f(s.alpha)} vs=${f(s.verticalSpeed)} g=${f(s.gLoad,2)} gear=${f(s.controls.gear,2)} crash=${s.crashed} ${s.crashReason}`);
for (const ac of ['skylark', 'swift']) {
  console.log('==== ' + ac);
  let sim = new Simulation({ aircraft: ac, start: 'air' });
  for (let k = 1; k <= 3; k++) { sim.run(120 * 20); rep(`air${k*20}s`, sim.state); }
  // climb at Vy full throttle with a speed-hold pitch controller (PI-ish on pitch target)
  sim = new Simulation({ aircraft: ac, start: 'air' });
  const vy = sim.def.vSpeeds.climb; let tgtPitch = 5;
  sim.run(120 * 60, (i, s) => { tgtPitch += (s.ias - vy) * 0.002; return { throttle: 1, pitch: Math.max(-1, Math.min(1, (tgtPitch - s.pitch) * 0.08 - s.omega.y * 0.5)), roll: -s.roll * 0.02 }; });
  rep('climbVy', sim.state);
  // stall then release
  sim = new Simulation({ aircraft: ac, start: 'air' });
  sim.run(120 * 15, (i) => ({ throttle: 0, pitch: Math.min(1, i / 600) }));
  rep('heldStall15s', sim.state);
  sim.run(120 * 2, { pitch: 1, throttle: 0 }); rep('heldStall17s', sim.state);
  sim.run(120 * 2, { pitch: 1, throttle: 0 }); rep('heldStall19s', sim.state);
  sim.run(120 * 6, { pitch: 0, throttle: 1 });
  rep('released6s', sim.state);
  // steady 30deg bank turn rate
  sim = new Simulation({ aircraft: ac, start: 'air' });
  sim.run(120 * 30, (i, s) => ({ roll: Math.max(-1, Math.min(1, (30 - s.roll) * 0.05 - s.omega.x*0.2)), pitch: Math.max(-1, Math.min(1, (-s.verticalSpeed) * 0.05 + (s.input?0:0))) + 0.1, throttle: 0.9 }));
  rep('turn30', sim.state); console.log('turnRate', f(sim.state.turnRate, 2));
}
