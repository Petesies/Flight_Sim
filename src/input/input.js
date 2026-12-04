// Keyboard, mouse and gamepad/joystick -> sim input. Keyboard axes are smoothed so tapping
// keys gives gentle, flyable inputs. Discrete actions (views, pause, ...) are emitted as events.
import { clamp, approach } from '../core/math.js';

export const KEY_HELP = [
  ['Pitch', 'W / S  or  ↑ / ↓', 'S / ↓ pulls the nose up'],
  ['Roll', 'A / D  or  ← / →', ''],
  ['Rudder', 'Q / E', 'Also steers the nose wheel on the ground'],
  ['Throttle', 'R / F (hold)', 'Shift+R full power · Shift+F idle'],
  ['Flaps', 'X extend · Z retract', 'One notch per press'],
  ['Elevator trim', '] nose up · [ nose down', 'Hold to trim'],
  ['Gear', 'G', 'Swift only (retractable)'],
  ['Wheel brakes', 'Space (hold)', ''],
  ['Parking brake', 'B', ''],
  ['Engine on/off', 'I', ''],
  ['Views', '1 Cockpit · 2 Chase · 3 Orbit · 4 Fly-by · 5 Tower', 'C cycles views'],
  ['Look / orbit', 'Drag with the mouse', 'Wheel zooms · double-click re-centres'],
  ['Mouse yoke', 'U', 'Fly with the mouse: offset from screen centre = stick'],
  ['Time of day', 'N later · Shift+N earlier', ''],
  ['HUD · Map · Help', 'H · M · F1 (or ?)', ''],
  ['Pause · Restart · Menu', 'P · Backspace · Esc', ''],
];

const AXIS_RATE = 2.2;    // how fast a held key moves an axis (per second)
const RETURN_RATE = 3.5;  // how fast an axis re-centres when released
const THROTTLE_RATE = 0.45;
const TRIM_RATE = 0.35;

export class Input {
  constructor(target) {
    this.target = target;
    this.keys = new Set();
    this.axes = { pitch: 0, roll: 0, yaw: 0 };
    this.throttle = 0;
    this.trim = 0;
    this.flaps = 0;
    this.gearDown = true;
    this.parkingBrake = false;
    this.engineOn = true;
    this.invertPitch = false;
    this.mouseYoke = false;
    this.mouse = { x: 0, y: 0, nx: 0, ny: 0, dragging: false };
    this.listeners = new Map();
    this.enabled = true;
    this.gamepadName = null;
    this._bind();
  }

  on(action, fn) { this.listeners.set(action, fn); }
  _emit(action, arg) { const fn = this.listeners.get(action); if (fn) fn(arg); }

  /** Load the flight controls from the sim's current state (after reset). */
  syncFrom(simInput) {
    this.throttle = simInput.throttle;
    this.trim = simInput.trim;
    this.flaps = simInput.flaps;
    this.gearDown = simInput.gearDown;
    this.parkingBrake = simInput.parkingBrake;
    this.engineOn = simInput.engineOn;
    this.axes = { pitch: 0, roll: 0, yaw: 0 };
  }

  _bind() {
    const t = this.target;
    this._onKeyDown = (e) => {
      if (!this.enabled) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA')) return;
      const code = e.code;
      const handled = this._keyAction(code, e);
      if (handled || ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'F1', 'Tab'].includes(code)) e.preventDefault();
      this.keys.add(code);
    };
    this._onKeyUp = (e) => { this.keys.delete(e.code); };
    this._onBlur = () => this.keys.clear();
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);

    let lastX = 0, lastY = 0;
    t.addEventListener('pointerdown', (e) => {
      this.mouse.dragging = true; lastX = e.clientX; lastY = e.clientY;
      t.setPointerCapture?.(e.pointerId);
    });
    t.addEventListener('pointermove', (e) => {
      const r = t.getBoundingClientRect();
      this.mouse.nx = clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1);
      this.mouse.ny = clamp(((e.clientY - r.top) / r.height) * 2 - 1, -1, 1);
      if (this.mouse.dragging && !this.mouseYoke) {
        this._emit('drag', { dx: e.clientX - lastX, dy: e.clientY - lastY });
        lastX = e.clientX; lastY = e.clientY;
      }
    });
    const up = (e) => { this.mouse.dragging = false; t.releasePointerCapture?.(e.pointerId); };
    t.addEventListener('pointerup', up);
    t.addEventListener('pointercancel', up);
    t.addEventListener('wheel', (e) => { e.preventDefault(); this._emit('wheel', e.deltaY); }, { passive: false });
    t.addEventListener('dblclick', () => this._emit('centre'));
    t.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _keyAction(code, e) {
    const shift = e.shiftKey;
    switch (code) {
      case 'KeyX': this.flaps += 1; this._emit('flaps', +1); return true;
      case 'KeyZ': this.flaps = Math.max(0, this.flaps - 1); this._emit('flaps', -1); return true;
      case 'KeyG': if (!e.repeat) { this.gearDown = !this.gearDown; this._emit('gear', this.gearDown); } return true;
      case 'KeyB': if (!e.repeat) { this.parkingBrake = !this.parkingBrake; this._emit('parkingBrake', this.parkingBrake); } return true;
      case 'KeyI': if (!e.repeat) { this.engineOn = !this.engineOn; this._emit('engine', this.engineOn); } return true;
      case 'KeyR': if (shift) { this.throttle = 1; return true; } return false;
      case 'KeyF': if (shift) { this.throttle = 0; return true; } return false;
      case 'Digit1': this._emit('view', 'cockpit'); return true;
      case 'Digit2': this._emit('view', 'chase'); return true;
      case 'Digit3': this._emit('view', 'orbit'); return true;
      case 'Digit4': this._emit('view', 'flyby'); return true;
      case 'Digit5': this._emit('view', 'tower'); return true;
      case 'KeyC': this._emit('cycleView', shift ? -1 : 1); return true;
      case 'KeyU': this.mouseYoke = !this.mouseYoke; this._emit('mouseYoke', this.mouseYoke); return true;
      case 'KeyN': this._emit('time', shift ? -1 : 1); return true;
      case 'KeyH': this._emit('hud'); return true;
      case 'KeyM': this._emit('map'); return true;
      case 'F1': this._emit('help'); return true;
      case 'Slash': this._emit('help'); return true;
      case 'KeyP': if (!e.repeat) this._emit('pause'); return true;
      case 'Backspace': if (!e.repeat) this._emit('restart'); return true;
      case 'Escape': if (!e.repeat) this._emit('menu'); return true;
      default: return false;
    }
  }

  /** Advance smoothing and return a sim input object. */
  update(dt, maxFlaps, retractable) {
    const k = this.keys;
    const down = (...codes) => codes.some((c) => k.has(c));
    // Keyboard axes (smoothed).
    const pitchKey = (down('KeyS', 'ArrowDown') ? 1 : 0) - (down('KeyW', 'ArrowUp') ? 1 : 0);
    const rollKey = (down('KeyD', 'ArrowRight') ? 1 : 0) - (down('KeyA', 'ArrowLeft') ? 1 : 0);
    const yawKey = (down('KeyE') ? 1 : 0) - (down('KeyQ') ? 1 : 0);
    const smooth = (cur, key) => key !== 0
      ? approach(cur, key, AXIS_RATE * dt * (Math.sign(cur) !== Math.sign(key) ? 2 : 1))
      : approach(cur, 0, RETURN_RATE * dt);
    this.axes.pitch = smooth(this.axes.pitch, pitchKey);
    this.axes.roll = smooth(this.axes.roll, rollKey);
    this.axes.yaw = smooth(this.axes.yaw, yawKey);
    if (!k.has('ShiftLeft') && !k.has('ShiftRight')) {
      if (down('KeyR')) this.throttle = Math.min(1, this.throttle + THROTTLE_RATE * dt);
      if (down('KeyF')) this.throttle = Math.max(0, this.throttle - THROTTLE_RATE * dt);
    }
    if (down('BracketRight')) this.trim = Math.min(1, this.trim + TRIM_RATE * dt);
    if (down('BracketLeft')) this.trim = Math.max(-1, this.trim - TRIM_RATE * dt);
    this.flaps = clamp(this.flaps, 0, maxFlaps);
    let pitch = this.axes.pitch, roll = this.axes.roll, yaw = this.axes.yaw, brake = down('Space') ? 1 : 0;

    // Mouse yoke: offset from the screen centre, with a small dead zone.
    if (this.mouseYoke) {
      const dz = (v) => (Math.abs(v) < 0.04 ? 0 : (v - Math.sign(v) * 0.04) / 0.96);
      roll += dz(this.mouse.nx) * 1.4;
      pitch += dz(this.mouse.ny) * 1.6;
    }

    // Gamepad / joystick.
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const gp of pads) {
      if (!gp || !gp.connected) continue;
      this.gamepadName = gp.id;
      const ax = (i) => shape(gp.axes[i] ?? 0);
      const btn = (i) => gp.buttons[i]?.value ?? 0;
      if (gp.mapping === 'standard') {
        roll += ax(0);
        pitch += ax(1);
        yaw += ax(2);
        this.throttle = clamp(this.throttle + (btn(7) - btn(6)) * THROTTLE_RATE * dt, 0, 1);
        brake = Math.max(brake, btn(0));
        this._edge(gp, 1, () => { this.flaps = clamp(this.flaps + 1, 0, maxFlaps); });
        this._edge(gp, 2, () => { this.flaps = Math.max(0, this.flaps - 1); });
        this._edge(gp, 3, () => { this.gearDown = !this.gearDown; });
        if (btn(5)) this.trim = Math.min(1, this.trim + TRIM_RATE * dt);
        if (btn(4)) this.trim = Math.max(-1, this.trim - TRIM_RATE * dt);
        this._edge(gp, 8, () => this._emit('cycleView', 1));
        this._edge(gp, 9, () => this._emit('pause'));
      } else {
        // Generic joystick: X roll, Y pitch, throttle slider, twist rudder (common HOTAS layout).
        roll += ax(0);
        pitch += ax(1);
        if (gp.axes.length > 5) yaw += ax(5);
        else if (gp.axes.length > 3) yaw += ax(3);
        if (gp.axes.length > 2 && Math.abs(gp.axes[2]) > 0.02) this.throttle = clamp((1 - gp.axes[2]) / 2, 0, 1);
        brake = Math.max(brake, btn(0));
        this._edge(gp, 1, () => { this.flaps = clamp(this.flaps + 1, 0, maxFlaps); });
        this._edge(gp, 2, () => { this.flaps = Math.max(0, this.flaps - 1); });
        this._edge(gp, 3, () => { this.gearDown = !this.gearDown; });
      }
    }
    if (this.invertPitch) pitch = -pitch;
    return {
      pitch: clamp(pitch, -1, 1), roll: clamp(roll, -1, 1), yaw: clamp(yaw, -1, 1),
      throttle: this.throttle, flaps: this.flaps, gearDown: retractable ? this.gearDown : true,
      brake, parkingBrake: this.parkingBrake, trim: this.trim, engineOn: this.engineOn,
    };
  }

  _edge(gp, i, fn) {
    this._prevButtons ??= new Map();
    const key = `${gp.index}:${i}`;
    const pressed = !!gp.buttons[i]?.pressed;
    if (pressed && !this._prevButtons.get(key)) fn();
    this._prevButtons.set(key, pressed);
  }

  dispose() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onBlur);
  }
}

function shape(v) {
  const dz = 0.08;
  if (Math.abs(v) < dz) return 0;
  const s = (Math.abs(v) - dz) / (1 - dz);
  return Math.sign(v) * Math.pow(s, 1.5);
}
