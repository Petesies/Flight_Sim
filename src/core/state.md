# Sim state contract

`sim.state` (a `FlightModel.state` object) is the single read-only contract between the headless
core and everything that presents it: renderer, cockpit, HUD and audio. Consumers **read** it every
frame. They never write to it. It is updated in place, so copy any values you need to keep.

Units are SI. Convert to aviation units at the display edge with `src/core/units.js`
(`MS_TO_KT`, `M_TO_FT`, `MS_TO_FPM`).

| Field | Type / unit | Meaning |
|---|---|---|
| `aircraftId` | string | `'skylark'` or `'swift'` (see `src/core/aircraft/aircraft.js`) |
| `time` | s | Simulation time since reset |
| `position` | Vec3, m | World position of the CG (x east, y up, z south) |
| `velocity` | Vec3, m/s | World velocity |
| `quaternion` | Quat | Body to world rotation (body: x right, y up, z back) |
| `omega` | Vec3, rad/s | Body rates in the aero frame: `x` = roll rate p (+ right wing down), `y` = pitch rate q (+ nose up), `z` = yaw rate r (+ nose right) |
| `heading` | deg 0..360 | True heading, 0 = north (-z), clockwise |
| `pitch` | deg | + nose up |
| `roll` | deg -180..180 | + right wing down |
| `alpha`, `beta` | deg | Angle of attack, sideslip |
| `tas`, `ias` | m/s | True and indicated airspeed |
| `groundSpeed` | m/s | Horizontal ground speed |
| `verticalSpeed` | m/s | + climbing |
| `mach` | - | Mach number |
| `altitude` | m | Altitude MSL (CG) |
| `agl`, `groundHeight` | m | Height above ground or water, and ground elevation below |
| `gLoad` | g | Normal load factor (1 in level flight) |
| `lateralG` | g | Side force; drives the slip ball (+ ball to the right) |
| `turnRate` | deg/s | Heading rate (+ right) |
| `controls.elevator/aileron/rudder` | -1..1 | Actual surface positions (rate-limited), + = nose up / roll right / yaw right |
| `controls.throttle` | 0..1 | Throttle lever |
| `controls.flaps` | 0..N-1 (float) | Actual flap position in stages; `flapsTarget` = selected stage |
| `controls.trim` | -1..1 | Elevator trim (+ nose up) |
| `controls.brake`, `controls.parkingBrake` | 0..1, bool | Wheel brakes |
| `controls.gear` | 0..1 | Gear position (1 = down and locked). `gearDown` = lever position |
| `controls.steer` | rad | Nose-wheel steering angle |
| `engine.type` | `'piston'` or `'jet'` | |
| `engine.running` | bool | |
| `engine.rpm` | rpm | Piston only |
| `engine.n1` | 0..1+ | Jet only (fan speed fraction) |
| `engine.thrust` | N | |
| `engine.power` | 0..1 | Fraction of rated power or thrust |
| `onGround` | bool | Any wheel touching |
| `wheelsOnGround` | bool[] | Per wheel, same order as `def.gear.wheels` |
| `surface` | `'runway'`, `'grass'`, `'water'` or `null` | Under the wheels |
| `stallWarning`, `stalled` | bool | Stall horn / actually stalled |
| `overspeed`, `overstress` | bool | Limits exceeded (warnings) |
| `crashed`, `crashReason` | bool, string | Sim is frozen after a crash until reset |
| `wind` | Vec3, m/s | Wind at the aircraft |
| `forces` | object | `{ lift, drag, side, thrust }` in N, and `{ CL, CD }` coefficients, from the last step |
| `crashSpeed` | m/s | Speed at the moment of the crash |
| `events` | array | Transient events (`{type:'touchdown', wheel, sinkRate}`, `{type:'crash', reason, speed}` with speed in m/s, `{type:'scrape', part, speed}` when a skid point such as the tail touches the ground without crashing). **The app drains this once per frame and forwards each event to subscribers.** Consumers get events via their `onEvent(e)` hook, never by reading this array. |
