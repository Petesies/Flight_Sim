// Swift head-up display: a combiner glass with a CanvasTexture redrawn at no more than 30 Hz.
//
// The symbology is conformal. Each symbol is placed where its direction, seen from the design eye
// point, crosses the combiner plane (tangent projection), so the horizon line and the flight-path
// marker overlay the real world. The pitch ladder uses the small-angle form: the HUD field of view
// is about +-10 deg, where tan(x) ~ x to within 1%.
import * as THREE from 'three';
import { DEG } from '../core/math.js';
import { makeCanvas } from './faces.js';

const GREEN = '#3dff7a';
const SIZE = 512;
const REDRAW_INTERVAL = 1 / 30; // s

/**
 * @param {object} kit cockpit build kit (cockpit.js)
 * @param {number[]} eye design eye point [x, y, z] (body frame)
 * @param {{center: number[], size: number}} place combiner centre (body frame) and its square size, m
 */
export function createHud(kit, eye, place) {
  const group = new THREE.Group(); group.name = 'hud';
  const [cx, cy, cz] = place.center, size = place.size;
  const d = eye[2] - cz; // distance from the eye to the combiner plane, m (eye is aft, so > 0)
  if (!(d > 0)) throw new Error('HUD combiner must be in front of the eye');
  const pxPerM = SIZE / size;
  const pxPerDeg = d * Math.tan(DEG) * pxPerM;
  const toX = (az) => SIZE / 2 + (eye[0] + d * Math.tan(az) - cx) * pxPerM;
  const toY = (el) => SIZE / 2 - (eye[1] + d * Math.tan(el) - cy) * pxPerM;
  const boreX = toX(0), boreY = toY(0);

  const canvas = makeCanvas(SIZE);
  const ctx = canvas.getContext('2d');
  const tex = kit.texture(canvas);
  // Additive on black: black adds nothing, so only the green symbology shows, with no alpha fringes.
  const mat = new THREE.MeshBasicMaterial({
    map: tex, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false,
  });
  kit.track(mat);
  const symbology = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
  symbology.position.set(cx, cy, cz + 0.001); symbology.name = 'hud-symbology';
  symbology.renderOrder = 2;
  const glassMat = new THREE.MeshBasicMaterial({ color: 0x9fffc0, transparent: true, opacity: 0.06, depthWrite: false });
  kit.track(glassMat);
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(size, size), glassMat);
  glass.position.set(cx, cy, cz); glass.name = 'hud-glass';
  glass.renderOrder = 1;
  group.add(glass, symbology);

  let since = Infinity; // draw on the first update

  function text(str, x, y, align = 'center', px = 20) {
    ctx.font = `bold ${px}px monospace`; ctx.textAlign = align; ctx.textBaseline = 'middle';
    ctx.fillText(str, x, y);
  }

  function box(x, y, w, h) { ctx.strokeRect(x - w / 2, y - h / 2, w, h); }

  function draw(r) {
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.strokeStyle = GREEN; ctx.fillStyle = GREEN; ctx.lineWidth = 2.5; ctx.lineCap = 'round';

    // Pitch ladder and horizon, rotated with roll about the boresight, clipped to the centre region.
    ctx.save();
    ctx.beginPath(); ctx.rect(SIZE * 0.2, SIZE * 0.16, SIZE * 0.6, SIZE * 0.68); ctx.clip();
    ctx.translate(boreX, boreY);
    ctx.rotate(-r.roll * DEG); // right roll turns the horizon anticlockwise
    const first = Math.ceil((r.pitch - 25) / 5) * 5;
    for (let p = first; p <= r.pitch + 25; p += 5) {
      if (p < -90 || p > 90) continue;
      const y = (r.pitch - p) * pxPerDeg;
      if (p === 0) {
        ctx.setLineDash([]);
        ctx.beginPath(); ctx.moveTo(-SIZE * 0.45, y); ctx.lineTo(-30, y); ctx.moveTo(30, y); ctx.lineTo(SIZE * 0.45, y); ctx.stroke();
        continue;
      }
      const half = 70, gap = 26, tickDir = p > 0 ? 10 : -10;
      ctx.setLineDash(p < 0 ? [10, 7] : []);
      ctx.beginPath();
      ctx.moveTo(-half, y + tickDir); ctx.lineTo(-half, y); ctx.lineTo(-gap, y);
      ctx.moveTo(gap, y); ctx.lineTo(half, y); ctx.lineTo(half, y + tickDir);
      ctx.stroke();
      ctx.setLineDash([]);
      text(String(Math.abs(p)), -half - 8, y, 'right', 16);
      text(String(Math.abs(p)), half + 8, y, 'left', 16);
    }
    ctx.restore();

    // Boresight (waterline) symbol: fixed, marks where the nose points.
    ctx.beginPath();
    ctx.moveTo(boreX - 22, boreY); ctx.lineTo(boreX - 11, boreY); ctx.lineTo(boreX - 5, boreY + 8);
    ctx.lineTo(boreX, boreY); ctx.lineTo(boreX + 5, boreY + 8); ctx.lineTo(boreX + 11, boreY); ctx.lineTo(boreX + 22, boreY);
    ctx.stroke();

    // Flight-path marker: where the aircraft is actually going.
    if (r.fpmValid) {
      const fx = toX(r.fpmAz), fy = toY(r.fpmElev);
      if (fx > 20 && fx < SIZE - 20 && fy > 20 && fy < SIZE - 20) {
        ctx.beginPath(); ctx.arc(fx, fy, 8, 0, Math.PI * 2);
        ctx.moveTo(fx - 8, fy); ctx.lineTo(fx - 22, fy); ctx.moveTo(fx + 8, fy); ctx.lineTo(fx + 22, fy);
        ctx.moveTo(fx, fy - 8); ctx.lineTo(fx, fy - 16);
        ctx.stroke();
      }
    }

    // Heading tape (top).
    const tapeY = 34, ppd = 7, hdg = r.headingDeg;
    ctx.lineWidth = 2;
    for (let h = Math.ceil((hdg - 22) / 5) * 5; h <= hdg + 22; h += 5) {
      const x = SIZE / 2 + (h - hdg) * ppd, major = h % 10 === 0;
      ctx.beginPath(); ctx.moveTo(x, tapeY + 22); ctx.lineTo(x, tapeY + (major ? 10 : 15)); ctx.stroke();
      if (major) text(String(((h % 360) + 360) % 360 / 10).padStart(2, '0'), x, tapeY, 'center', 15);
    }
    ctx.beginPath(); ctx.moveTo(SIZE / 2, tapeY + 24); ctx.lineTo(SIZE / 2 - 6, tapeY + 32); ctx.lineTo(SIZE / 2 + 6, tapeY + 32); ctx.closePath(); ctx.fill();
    text(String(Math.round(hdg) % 360).padStart(3, '0'), SIZE / 2, tapeY + 50, 'center', 18);

    // Airspeed (left) and altitude (right) boxes.
    ctx.lineWidth = 2.5;
    box(58, SIZE / 2, 84, 34); text(String(Math.round(r.airspeedKt)), 58, SIZE / 2, 'center', 22);
    text('KT', 58, SIZE / 2 + 30, 'center', 14);
    box(SIZE - 66, SIZE / 2, 100, 34); text(String(Math.round(r.altitudeFt / 10) * 10), SIZE - 66, SIZE / 2, 'center', 22);
    text('FT', SIZE - 66, SIZE / 2 + 30, 'center', 14);
    const vs = Math.round(r.vsiFpm / 10) * 10;
    text(`${vs > 0 ? '+' : ''}${vs}`, SIZE - 66, SIZE / 2 + 52, 'center', 15);

    // G, AoA (bottom left), Mach (bottom right).
    text(`G ${r.gLoad.toFixed(1)}`, 24, SIZE - 70, 'left', 18);
    text(`α ${r.alphaDeg.toFixed(1)}`, 24, SIZE - 44, 'left', 18);
    text(`M ${r.mach.toFixed(2)}`, SIZE - 24, SIZE - 70, 'right', 18);
    if (r.masterCaution) text('CAUTION', SIZE / 2, SIZE - 40, 'center', 20);
  }

  return {
    group,
    /** Redraws the canvas at no more than 30 Hz (the first call always draws). */
    update(r, dt) {
      since += dt > 0 ? dt : 0;
      if (since < REDRAW_INTERVAL) return false;
      since = 0;
      draw(r);
      tex.needsUpdate = true;
      return true;
    },
    setNight(on) { mat.color.setScalar(on ? 0.55 : 1); },
    /** Exposed for tests: pixels per degree at the boresight, and the boresight pixel. */
    geometry: { pxPerDeg, boreX, boreY, distance: d },
  };
}
