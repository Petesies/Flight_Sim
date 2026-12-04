// Start menu: aircraft, start position, world seed, time, weather, graphics, controls.
import { AIRCRAFT, AIRCRAFT_IDS } from '../core/aircraft/aircraft.js';
import { START_MODES } from '../core/sim.js';

export const TIMES = { dawn: 6.4, morning: 9, noon: 12.5, afternoon: 15.5, dusk: 18.1, night: 22 };
export const CLOUDS = { clear: 0, few: 0.15, scattered: 0.35, broken: 0.6 };
export const WINDS = {
  calm: { from: 270, speed: 0, turbulence: 0 },
  light: { from: 250, speed: 4, turbulence: 0.25 },
  moderate: { from: 240, speed: 8, turbulence: 0.55 },
  strong: { from: 230, speed: 13, turbulence: 1.0 },
};
export const VIEW_DISTANCES = { near: 25000, medium: 40000, far: 60000 };

const DEFAULTS = {
  aircraft: 'skylark', start: 'runway', seed: 'aerie', time: 'morning', clouds: 'scattered',
  wind: 'light', viewDistance: 'medium', invertPitch: false, volume: 0.8,
};

export function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem('aerie.settings') || '{}');
    return { ...DEFAULTS, ...s };
  } catch { return { ...DEFAULTS }; }
}
export function saveSettings(s) {
  try { localStorage.setItem('aerie.settings', JSON.stringify(s)); } catch { /* private mode */ }
}

const seg = (name, options, value) => `<div class="seg" data-seg="${name}">${Object.entries(options)
  .map(([k, label]) => `<button type="button" data-v="${k}" class="${k === value ? 'sel' : ''}">${label}</button>`).join('')}</div>`;

export class Menu {
  constructor(parent, onFly, onSeedChange) {
    this.settings = loadSettings();
    this.onFly = onFly;
    this.onSeedChange = onSeedChange;
    const s = this.settings;
    const d = document.createElement('div');
    d.className = 'overlay menu';
    d.innerHTML = `<div class="card">
      <div class="title"><h1>AERIE</h1><span>a procedural flight simulator</span></div>
      <div class="grid">
        <div class="field" style="grid-column: 1 / -1"><span class="label">Aircraft</span>
          <div class="aircraft-cards">${AIRCRAFT_IDS.map((id) => {
            const a = AIRCRAFT[id];
            return `<div class="ac-card ${id === s.aircraft ? 'sel' : ''}" data-ac="${id}"><b>${a.name}</b><small>${a.role}</small><p>${a.description}</p></div>`;
          }).join('')}</div></div>
        <div class="field"><span class="label">Start</span>${seg('start', { runway: 'Runway', approach: 'Final approach', air: 'In the air' }, s.start)}
          <p style="margin:6px 0 0;font-size:13px" data-f="startdesc">${START_MODES[s.start]}</p></div>
        <div class="field"><label for="seed">World seed</label><div class="inline">
          <input id="seed" type="text" value="${String(s.seed).replace(/"/g, '&quot;')}" maxlength="40" spellcheck="false">
          <button class="btn" type="button" data-random title="Random world">🎲</button></div>
          <p style="margin:6px 0 0;font-size:13px">Any word or number. The same seed always makes the same world.</p></div>
        <div class="field"><span class="label">Time of day</span>${seg('time', { dawn: 'Dawn', morning: 'Morning', noon: 'Noon', afternoon: 'Afternoon', dusk: 'Dusk', night: 'Night' }, s.time)}</div>
        <div class="field"><span class="label">Clouds</span>${seg('clouds', { clear: 'Clear', few: 'Few', scattered: 'Scattered', broken: 'Broken' }, s.clouds)}</div>
        <div class="field"><span class="label">Wind</span>${seg('wind', { calm: 'Calm', light: 'Light', moderate: 'Moderate', strong: 'Strong' }, s.wind)}</div>
        <div class="field"><span class="label">View distance</span>${seg('viewDistance', { near: 'Near', medium: 'Medium', far: 'Far' }, s.viewDistance)}</div>
        <div class="field"><span class="label">Options</span>
          <label class="checkbox"><input type="checkbox" data-invert ${s.invertPitch ? 'checked' : ''}> Invert pitch (W pulls up)</label>
          <label class="checkbox" style="margin-top:6px">Volume <input type="range" min="0" max="1" step="0.05" value="${s.volume}" data-volume style="flex:1"></label></div>
      </div>
      <div class="menu-actions"><span class="hint">Press <span class="kbd">F1</span> in flight for all controls · <span class="kbd">Esc</span> returns here</span>
        <button class="btn primary" data-fly>Fly ▶</button></div></div>`;
    parent.appendChild(d);
    this.el = d;

    d.querySelectorAll('[data-ac]').forEach((card) => card.addEventListener('click', () => {
      d.querySelectorAll('[data-ac]').forEach((c) => c.classList.toggle('sel', c === card));
      s.aircraft = card.dataset.ac;
      saveSettings(s);
    }));
    d.querySelectorAll('[data-seg]').forEach((group) => {
      group.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        group.querySelectorAll('button').forEach((x) => x.classList.toggle('sel', x === b));
        s[group.dataset.seg] = b.dataset.v;
        if (group.dataset.seg === 'start') d.querySelector('[data-f=startdesc]').textContent = START_MODES[b.dataset.v];
        saveSettings(s);
        this.onPreviewChange?.(s);
      });
    });
    const seed = d.querySelector('#seed');
    seed.addEventListener('change', () => { s.seed = seed.value.trim() || 'aerie'; saveSettings(s); this.onSeedChange?.(s.seed); });
    d.querySelector('[data-random]').addEventListener('click', () => {
      const words = ['harbour', 'summit', 'meadow', 'fjord', 'atlas', 'ember', 'tundra', 'lagoon', 'canyon', 'zephyr', 'orchid', 'granite'];
      s.seed = `${words[Math.floor(Math.random() * words.length)]}-${Math.floor(Math.random() * 900 + 100)}`;
      seed.value = s.seed;
      saveSettings(s);
      this.onSeedChange?.(s.seed);
    });
    d.querySelector('[data-invert]').addEventListener('change', (e) => { s.invertPitch = e.target.checked; saveSettings(s); });
    d.querySelector('[data-volume]').addEventListener('input', (e) => { s.volume = Number(e.target.value); saveSettings(s); });
    this.flyBtn = d.querySelector('[data-fly]');
    this.flyBtn.addEventListener('click', () => { s.seed = seed.value.trim() || 'aerie'; saveSettings(s); this.onFly(s); });
  }

  show() { this.el.classList.remove('hidden'); }
  hide() { this.el.classList.add('hidden'); }
  get visible() { return !this.el.classList.contains('hidden'); }
}
