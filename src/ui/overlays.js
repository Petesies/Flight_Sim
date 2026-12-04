// Modal overlays: help, crash, pause, loading.
import { KEY_HELP } from '../input/input.js';
import { MS_TO_KT } from '../core/units.js';

const make = (parent, cls, html) => {
  const d = document.createElement('div');
  d.className = `overlay hidden ${cls}`;
  d.innerHTML = html;
  parent.appendChild(d);
  return d;
};

export class Overlays {
  constructor(parent) {
    this.help = make(parent, 'help', `<div class="card"><h2>Controls</h2>
      <table>${KEY_HELP.map(([a, k, n]) => `<tr><td>${a}</td><td>${k}</td><td>${n}</td></tr>`).join('')}</table>
      <p>Gamepad: left stick pitch/roll · right stick rudder · triggers throttle · A brakes · B/X flaps · Y gear · bumpers trim · Back view · Start pause.<br>
      Joysticks work too (X/Y stick, throttle slider, twist rudder).</p>
      <h2>First flight (Skylark)</h2>
      <p>1. Hold <span class="kbd">Shift</span>+<span class="kbd">R</span> for full power. Keep straight with <span class="kbd">Q</span>/<span class="kbd">E</span>.<br>
      2. At 55 kt, gently hold <span class="kbd">S</span> to lift the nose. Climb at 75 kt.<br>
      3. Level off, reduce power with <span class="kbd">F</span>, and trim with <span class="kbd">[</span>/<span class="kbd">]</span> so it flies hands-off.<br>
      4. To land: press <span class="kbd">M</span> to find an airport, line up from far out, extend flaps (<span class="kbd">X</span>), descend at 65 kt, and flare just above the runway.</p>
      <p style="text-align:right"><button class="btn" data-close>Close (F1)</button></p></div>`);
    this.crash = make(parent, 'crash', `<div class="card banner crash"><h1>CRASHED</h1>
      <div class="reason" data-f="reason"></div><p data-f="stats"></p>
      <p><button class="btn primary" data-restart>Try again (Backspace)</button> &nbsp; <button class="btn" data-menu>Menu (Esc)</button></p></div>`);
    this.pause = make(parent, 'pause', `<div class="card banner"><h1>PAUSED</h1><p>Press <span class="kbd">P</span> to resume · <span class="kbd">Esc</span> for the menu</p></div>`);
    this.loading = make(parent, 'loading', `<div class="card banner"><h2 data-f="title">Building the world…</h2>
      <p data-f="detail">Generating terrain around the airport</p><div class="bar"><div data-f="bar"></div></div></div>`);
    this.loading.style.background = 'rgba(4,8,14,0.8)';
    this.help.querySelector('[data-close]').onclick = () => this.toggleHelp(false);
  }

  toggleHelp(force) {
    const show = force ?? this.help.classList.contains('hidden');
    this.help.classList.toggle('hidden', !show);
    return show;
  }

  showCrash(state, onRestart, onMenu) {
    this.crash.querySelector('[data-f=reason]').textContent = state.crashReason;
    this.crash.querySelector('[data-f=stats]').textContent =
      `Impact speed ${Math.round((state.crashSpeed ?? 0) * MS_TO_KT)} kt · flight time ${formatTime(state.time)}`;
    this.crash.querySelector('[data-restart]').onclick = onRestart;
    this.crash.querySelector('[data-menu]').onclick = onMenu;
    this.crash.classList.remove('hidden');
  }
  hideCrash() { this.crash.classList.add('hidden'); }

  setPaused(p) { this.pause.classList.toggle('hidden', !p); }

  setLoading(show, fraction = 0, detail) {
    this.loading.classList.toggle('hidden', !show);
    this.loading.querySelector('[data-f=bar]').style.width = `${Math.round(fraction * 100)}%`;
    if (detail) this.loading.querySelector('[data-f=detail]').textContent = detail;
  }
}

export function formatTime(s) {
  const m = Math.floor(s / 60), sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}
