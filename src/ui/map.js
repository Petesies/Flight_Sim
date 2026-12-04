// Moving map (M): terrain, airports, towns and the aircraft. The terrain image renders
// progressively over a few frames so opening the map never stalls the sim.
import { BIOME, BIOME_COLORS } from '../core/world/world.js';
import { townsNear } from '../core/world/features.js';
import { M_TO_NM } from '../core/units.js';

const PX = 320;

export class MapView {
  constructor(parent, world) {
    this.world = world;
    this.el = document.createElement('div');
    this.el.className = 'overlay map hidden';
    this.el.innerHTML = `<div class="card"><div style="position:relative">
      <canvas width="${PX}" height="${PX}" data-base></canvas>
      <canvas width="900" height="900" data-over style="position:absolute;left:0;top:0"></canvas></div>
      <div class="legend"><span data-f="scale"></span><span>North up · wheel or +/− to zoom · M to close</span></div></div>`;
    parent.appendChild(this.el);
    this.base = this.el.querySelector('[data-base]');
    this.over = this.el.querySelector('[data-over]');
    this.bctx = this.base.getContext('2d');
    this.octx = this.over.getContext('2d');
    this.img = this.bctx.createImageData(PX, PX);
    this.span = 60000;
    this.center = null;
    this.row = PX;
    this.el.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(e.deltaY > 0 ? 1.4 : 1 / 1.4); }, { passive: false });
    window.addEventListener('keydown', (e) => {
      if (!this.visible) return;
      if (e.key === '+' || e.key === '=') this.zoom(1 / 1.4);
      if (e.key === '-') this.zoom(1.4);
    });
  }

  get visible() { return !this.el.classList.contains('hidden'); }
  setWorld(world) { this.world = world; this.center = null; }
  toggle(force) {
    const show = force ?? !this.visible;
    this.el.classList.toggle('hidden', !show);
    if (show) this.center = null;
    return show;
  }
  zoom(f) { this.span = Math.min(240000, Math.max(12000, this.span * f)); this.center = null; }

  update(state) {
    if (!this.visible) return;
    const p = state.position;
    if (!this.center || Math.hypot(p.x - this.center.x, p.z - this.center.z) > this.span * 0.3) {
      this.center = { x: p.x, z: p.z };
      this.row = 0;
      this.towns = townsNear(this.world, p.x, p.z, this.span * 0.72);
      this.airports = this.world.airportsNear(p.x, p.z, this.span * 0.75);
    }
    // Progressive terrain render: a few rows per frame.
    const step = this.span / PX, x0 = this.center.x - this.span / 2, z0 = this.center.z - this.span / 2;
    const end = Math.min(PX, this.row + 24);
    const d = this.img.data;
    for (let py = this.row; py < end; py++) {
      for (let px = 0; px < PX; px++) {
        const x = x0 + (px + 0.5) * step, z = z0 + (py + 0.5) * step;
        const h = this.world.heightAt(x, z);
        const hx = this.world.heightAt(x + step, z);
        let r, g, b;
        if (h < 0) { const k = Math.min(1, -h / 150); r = 0.16 - k * 0.08; g = 0.36 - k * 0.14; b = 0.56 - k * 0.14; }
        else {
          const bio = this.world.biomeAt(x, z, h, Math.min(1, Math.abs(hx - h) / step));
          [r, g, b] = BIOME_COLORS[bio];
          if (bio === BIOME.RIVER) { r = 0.2; g = 0.45; b = 0.65; }
        }
        const shade = Math.max(0.55, Math.min(1.25, 1 + (h - hx) / step * 1.5));
        const o = (py * PX + px) * 4;
        d[o] = r * shade * 255; d[o + 1] = g * shade * 255; d[o + 2] = b * shade * 255; d[o + 3] = 255;
      }
    }
    if (end > this.row) { this.row = end; this.bctx.putImageData(this.img, 0, 0); }

    // Overlay: towns, airports, aircraft.
    const o = this.octx, W = this.over.width, S = W / this.span;
    const tx = (x) => (x - x0) * S, tz = (z) => (z - z0) * S;
    o.clearRect(0, 0, W, W);
    o.font = '13px Segoe UI, sans-serif';
    for (const t of this.towns) {
      o.fillStyle = 'rgba(255,190,90,0.9)';
      o.beginPath(); o.arc(tx(t.x), tz(t.z), Math.max(2, t.radius * S), 0, Math.PI * 2); o.fill();
      if (this.span < 90000) { o.fillStyle = 'rgba(255,240,220,0.9)'; o.fillText(t.name, tx(t.x) + 6, tz(t.z) - 4); }
    }
    for (const a of this.airports) {
      const ax = tx(a.x), az = tz(a.z), L = Math.max(10, a.length * S) / 2;
      o.strokeStyle = '#ff3df5'; o.lineWidth = 4;
      o.beginPath(); o.moveTo(ax - a.dir[0] * L, az - a.dir[1] * L); o.lineTo(ax + a.dir[0] * L, az + a.dir[1] * L); o.stroke();
      o.lineWidth = 2; o.beginPath(); o.arc(ax, az, 12, 0, Math.PI * 2); o.stroke();
      o.fillStyle = '#ffffff';
      o.fillText(`${a.code} ${a.name}`, ax + 15, az + 4);
      o.fillStyle = '#ffd0fb';
      o.fillText(`RWY ${a.runways.join('/')} · ${Math.round(a.elevation * 3.28)} ft`, ax + 15, az + 19);
    }
    // Aircraft arrow
    const px = tx(p.x), pz = tz(p.z), h = (state.heading * Math.PI) / 180;
    o.save(); o.translate(px, pz); o.rotate(h);
    o.fillStyle = '#ffde00'; o.strokeStyle = '#000'; o.lineWidth = 2;
    o.beginPath(); o.moveTo(0, -14); o.lineTo(9, 10); o.lineTo(0, 5); o.lineTo(-9, 10); o.closePath(); o.fill(); o.stroke();
    o.restore();
    // Range ring 10 nm
    o.strokeStyle = 'rgba(255,255,255,0.35)'; o.lineWidth = 1;
    o.beginPath(); o.arc(px, pz, 18520 * S, 0, Math.PI * 2); o.stroke();
    this.el.querySelector('[data-f=scale]').textContent = `${(this.span * M_TO_NM).toFixed(0)} nm across · ring = 10 nm`;
  }
}
