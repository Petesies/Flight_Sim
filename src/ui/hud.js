// HTML heads-up display: flight data, systems, nearest airport, warnings. Updated ~15 Hz.
import { MS_TO_KT, M_TO_FT, MS_TO_FPM, M_TO_NM } from '../core/units.js';
import { VIEW_LABELS } from '../render/cameras.js';

const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

export class Hud {
  constructor(parent) {
    this.root = el('div', 'hud');
    this.root.innerHTML = `
      <div class="block tl">
        <div class="row big"><span class="k">IAS</span><span class="v" data-f="ias">0 kt</span></div>
        <div class="row big"><span class="k">ALT</span><span class="v" data-f="alt">0 ft</span></div>
        <div class="row"><span class="k">V/S</span><span class="v" data-f="vs">0 fpm</span></div>
        <div class="row"><span class="k">HDG</span><span class="v" data-f="hdg">000°</span></div>
        <div class="row"><span class="k">AGL</span><span class="v" data-f="agl">0 ft</span></div>
        <div class="row"><span class="k">G · AoA</span><span class="v" data-f="g">1.0 · 0°</span></div>
      </div>
      <div class="block tr">
        <div class="row"><span class="k">Throttle</span><span class="v" data-f="thr">0%</span></div>
        <div class="bar"><div data-f="thrbar"></div></div>
        <div class="row"><span class="k" data-f="engk">RPM</span><span class="v" data-f="eng">0</span></div>
        <div class="row"><span class="k">Flaps</span><span class="v" data-f="flaps">UP</span></div>
        <div class="row" data-f="gearrow"><span class="k">Gear</span><span class="v" data-f="gear">DOWN</span></div>
        <div class="row"><span class="k">Trim</span><span class="v" data-f="trim">0</span></div>
        <div class="row"><span class="k">Brakes</span><span class="v" data-f="brk">OFF</span></div>
      </div>
      <div class="block tc">
        <div class="row"><span class="k">Nearest</span><span class="v" data-f="apt">-</span></div>
        <div class="row"><span class="k">Bearing · Dist</span><span class="v" data-f="aptd">-</span></div>
      </div>
      <div class="warnings" data-f="warnings"></div>
      <div class="footer" data-f="footer"></div>
      <div class="fps" data-f="fps"></div>
      <div class="crosshair hidden" data-f="cross"></div>
      <div class="yokedot hidden" data-f="yoke"></div>`;
    parent.appendChild(this.root);
    this.f = {};
    this.root.querySelectorAll('[data-f]').forEach((n) => { this.f[n.dataset.f] = n; });
    this.accum = 0;
    this.visible = true;
    this.lastWarn = '';
  }

  setVisible(v) { this.visible = v; this.root.querySelectorAll('.block').forEach((b) => b.classList.toggle('hidden', !v)); }

  /**
   * @param state sim state  @param def aircraft def
   * @param info { nearest: {airport, distance, bearing}, view, fps, stats, mouseYoke, mouse, paused, timeLabel }
   */
  update(state, def, info, dt) {
    // Warnings and mouse-yoke indicator every frame; numbers ~15 Hz.
    this.f.cross.classList.toggle('hidden', !info.mouseYoke);
    this.f.yoke.classList.toggle('hidden', !info.mouseYoke);
    if (info.mouseYoke) {
      this.f.yoke.style.left = `${(info.mouse.nx * 0.5 + 0.5) * 100}%`;
      this.f.yoke.style.top = `${(info.mouse.ny * 0.5 + 0.5) * 100}%`;
    }
    this.accum += dt;
    if (this.accum < 1 / 15) return;
    this.accum = 0;
    const f = this.f, c = state.controls;
    const warnings = [];
    if (state.stallWarning) warnings.push(['STALL', '']);
    if (state.overspeed) warnings.push(['OVERSPEED', '']);
    if (state.overstress) warnings.push(['OVER-G', '']);
    if (!state.onGround && state.agl < 150 && def.gear.retractable && c.gear < 1 && state.verticalSpeed < -1) warnings.push(['GEAR UP', '']);
    if (state.agl > 3 && state.agl < 60 && state.verticalSpeed < -7) warnings.push(['SINK RATE', '']);
    if (!state.engine.running) warnings.push(['ENGINE OFF', 'amber']);
    if (c.parkingBrake) warnings.push(['PARKING BRAKE', 'amber']);
    if (info.paused) warnings.push(['PAUSED', 'amber']);
    const wkey = warnings.map((w) => w[0]).join('|');
    if (wkey !== this.lastWarn) {
      this.lastWarn = wkey;
      f.warnings.innerHTML = warnings.map(([t, cls]) => `<div class="warn ${cls}">${t}</div>`).join('');
    }
    if (!this.visible) {
      f.fps.textContent = `${info.fps.toFixed(0)} fps`;
      f.footer.textContent = `${VIEW_LABELS[info.view]} view · ${info.timeLabel} · H shows the HUD`;
      return;
    }
    f.ias.textContent = `${Math.round(state.ias * MS_TO_KT)} kt`;
    f.alt.textContent = `${Math.round(state.altitude * M_TO_FT).toLocaleString()} ft`;
    const vs = Math.round((state.verticalSpeed * MS_TO_FPM) / 10) * 10;
    f.vs.textContent = `${vs > 0 ? '+' : ''}${vs} fpm`;
    f.hdg.textContent = `${String(Math.round(state.heading) % 360).padStart(3, '0')}°`;
    f.agl.textContent = `${Math.max(0, Math.round(state.agl * M_TO_FT)).toLocaleString()} ft`;
    f.g.textContent = `${state.gLoad.toFixed(1)} · ${state.ias > 10 ? state.alpha.toFixed(0) + '°' : '-'}`;
    f.thr.textContent = `${Math.round(c.throttle * 100)}%`;
    f.thrbar.style.width = `${c.throttle * 100}%`;
    if (state.engine.type === 'piston') { f.engk.textContent = 'RPM'; f.eng.textContent = Math.round(state.engine.rpm / 10) * 10; }
    else { f.engk.textContent = 'N1'; f.eng.textContent = `${Math.round(state.engine.n1 * 100)}%`; }
    const flapDeg = def.flaps[Math.round(c.flaps)]?.deg ?? 0;
    const moving = Math.abs(c.flaps - c.flapsTarget) > 0.01;
    f.flaps.textContent = flapDeg === 0 && !moving ? 'UP' : `${moving ? '→' : ''}${def.flaps[c.flapsTarget].deg}°`;
    f.gearrow.classList.toggle('hidden', !def.gear.retractable);
    f.gear.textContent = c.gear >= 1 ? 'DOWN ●●●' : c.gear <= 0 ? 'UP' : 'TRANSIT';
    f.gear.style.color = c.gear >= 1 ? 'var(--good)' : c.gear <= 0 ? '' : 'var(--warn)';
    f.trim.textContent = `${c.trim > 0 ? '▲' : c.trim < 0 ? '▼' : ''}${Math.abs(Math.round(c.trim * 100))}`;
    f.brk.textContent = c.parkingBrake ? 'PARK' : c.brake > 0 ? 'ON' : 'OFF';
    if (info.nearest) {
      const a = info.nearest.airport;
      f.apt.textContent = `${a.code} ${a.name}`;
      f.aptd.textContent = `${String(Math.round(info.nearest.bearing)).padStart(3, '0')}° · ${(info.nearest.distance * M_TO_NM).toFixed(1)} nm · RWY ${a.runways.join('/')}`;
    } else { f.apt.textContent = 'none within 30 nm'; f.aptd.textContent = '-'; }
    f.footer.textContent = `${VIEW_LABELS[info.view]} view · ${info.timeLabel} · F1 help · M map`;
    f.fps.textContent = `${info.fps.toFixed(0)} fps · ${info.stats}`;
  }
}

export class Toast {
  constructor(parent) {
    this.el = el('div', 'toast hidden');
    parent.appendChild(this.el);
    this.timer = 0;
  }
  show(text, ms = 1400) {
    this.el.textContent = text;
    this.el.classList.remove('hidden');
    this.el.style.opacity = '1';
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.el.style.opacity = '0'; setTimeout(() => this.el.classList.add('hidden'), 300); }, ms);
  }
}
