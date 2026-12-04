// Canvas drawing for instrument faces, drawn once at build time (only the HUD redraws per frame).
// Every face is drawn from the same dial spec that drives its needle (readings.js), so the markings
// and needle angles always agree. Dial angles are clockwise from 12 o'clock (see readings.js).

const INK = '#f2f2ea';
const FACE = '#141518';
const BEZEL = '#2b2d31';
const ARC_COLORS = { white: '#f4f4f4', green: '#2fbf4a', yellow: '#f2c418', red: '#e0312b' };

/** Create a square canvas (DOM). */
export function makeCanvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

const polar = (cx, cy, r, a) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];

function bezelAndFace(ctx, s) {
  const c = s / 2;
  ctx.clearRect(0, 0, s, s);
  ctx.fillStyle = BEZEL;
  ctx.beginPath(); ctx.arc(c, c, c, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = FACE;
  ctx.beginPath(); ctx.arc(c, c, c * 0.9, 0, Math.PI * 2); ctx.fill();
}

function tick(ctx, s, a, r0, r1, width, color = INK) {
  const c = s / 2;
  const [x0, y0] = polar(c, c, r0 * c, a), [x1, y1] = polar(c, c, r1 * c, a);
  ctx.strokeStyle = color; ctx.lineWidth = width;
  ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
}

function label(ctx, s, text, a, r, px) {
  const c = s / 2;
  const [x, y] = polar(c, c, r * c, a);
  ctx.fillStyle = INK; ctx.font = `bold ${px}px sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
}

function caption(ctx, s, text, y = 0.68, px = s * 0.07) {
  ctx.fillStyle = '#b9b9b0'; ctx.font = `${px}px sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, s / 2, s * y);
}

const angleOf = (spec, v) => spec.a0 + (spec.a1 - spec.a0) * Math.min(1, Math.max(0, (v - spec.min) / (spec.max - spec.min)));

/** A generic linear dial (ASI, tach, N1, VSI, G, AoA, flaps) drawn from its spec. */
export function drawLinearDial(canvas, spec, title = spec.unit) {
  const ctx = canvas.getContext('2d'), s = canvas.width, c = s / 2;
  bezelAndFace(ctx, s);
  // Coloured arcs (inner = the white flap arc on the ASI, drawn inside the green one).
  for (const arc of spec.arcs ?? []) {
    const r = (arc.inner ? 0.74 : 0.8) * c;
    ctx.strokeStyle = ARC_COLORS[arc.color]; ctx.lineWidth = s * 0.035;
    ctx.beginPath();
    ctx.arc(c, c, r, angleOf(spec, arc.from) - Math.PI / 2, angleOf(spec, arc.to) - Math.PI / 2);
    ctx.stroke();
  }
  const eps = 1e-9;
  if (spec.minor) for (let v = spec.min; v <= spec.max + eps; v += spec.minor) tick(ctx, s, angleOf(spec, v), 0.8, 0.88, s * 0.008);
  for (let v = spec.min; v <= spec.max + eps; v += spec.major) tick(ctx, s, angleOf(spec, v), 0.74, 0.88, s * 0.016);
  const step = spec.label ?? spec.major;
  for (let v = spec.min; v <= spec.max + eps; v += step) {
    let n = v * (spec.labelScale ?? 1);
    if (spec.labelAbs) n = Math.abs(n);
    label(ctx, s, String(Math.round(n * 10) / 10), angleOf(spec, v), 0.58, s * 0.085);
  }
  if (spec.redline != null) tick(ctx, s, angleOf(spec, spec.redline), 0.7, 0.9, s * 0.03, ARC_COLORS.red);
  if (spec.limitHigh != null) tick(ctx, s, angleOf(spec, spec.limitHigh), 0.7, 0.9, s * 0.03, ARC_COLORS.red);
  if (spec.limitLow != null) tick(ctx, s, angleOf(spec, spec.limitLow), 0.7, 0.9, s * 0.03, ARC_COLORS.red);
  if (spec.stall != null) tick(ctx, s, angleOf(spec, spec.stall), 0.66, 0.9, s * 0.03, ARC_COLORS.red);
  if (spec.stages) for (const d of spec.stages) label(ctx, s, String(d), angleOf(spec, d), 0.58, s * 0.08);
  caption(ctx, s, title);
  if (spec.min < 0 && spec.max > 0 && spec.labelAbs) { // VSI: UP / DN hints
    caption(ctx, s, 'UP', 0.36, s * 0.06);
    caption(ctx, s, 'DN', 0.8, s * 0.06);
  }
}

/** Altimeter: 0-9 numerals, 50 ft minor ticks. */
export function drawAltimeter(canvas) {
  const ctx = canvas.getContext('2d'), s = canvas.width;
  bezelAndFace(ctx, s);
  for (let i = 0; i < 50; i++) tick(ctx, s, (i / 50) * Math.PI * 2, i % 5 ? 0.82 : 0.74, 0.88, s * (i % 5 ? 0.008 : 0.016));
  for (let i = 0; i < 10; i++) label(ctx, s, String(i), (i / 10) * Math.PI * 2, 0.6, s * 0.1);
  caption(ctx, s, 'ALT x1000 FT', 0.7, s * 0.055);
}

/** Attitude ball texture: sky above v = 0.5, ground below, pitch ladder every 5 deg; spans +-spanDeg. */
export function drawAttitudeBall(canvas, spanDeg) {
  const ctx = canvas.getContext('2d'), s = canvas.width, pxPerDeg = s / (2 * spanDeg);
  ctx.fillStyle = '#3d86d6'; ctx.fillRect(0, 0, s, s / 2);
  ctx.fillStyle = '#8a5a2e'; ctx.fillRect(0, s / 2, s, s / 2);
  ctx.strokeStyle = '#ffffff'; ctx.fillStyle = '#ffffff';
  ctx.lineWidth = s * 0.006;
  ctx.beginPath(); ctx.moveTo(0, s / 2); ctx.lineTo(s, s / 2); ctx.stroke();
  ctx.font = `bold ${Math.round(s * 0.03)}px sans-serif`; ctx.textBaseline = 'middle';
  for (let p = -60; p <= 60; p += 5) {
    if (p === 0) continue;
    const y = s / 2 - p * pxPerDeg, half = (p % 10 ? 0.025 : 0.06) * s;
    ctx.lineWidth = s * 0.004;
    ctx.beginPath(); ctx.moveTo(s / 2 - half, y); ctx.lineTo(s / 2 + half, y); ctx.stroke();
    if (p % 10 === 0) {
      ctx.textAlign = 'right'; ctx.fillText(String(Math.abs(p)), s / 2 - half - s * 0.01, y);
      ctx.textAlign = 'left'; ctx.fillText(String(Math.abs(p)), s / 2 + half + s * 0.01, y);
    }
  }
}

/** Attitude overlay (transparent centre): bezel, fixed bank scale and the orange aircraft symbol. */
export function drawAttitudeOverlay(canvas) {
  const ctx = canvas.getContext('2d'), s = canvas.width, c = s / 2;
  ctx.clearRect(0, 0, s, s);
  ctx.fillStyle = BEZEL;
  ctx.beginPath(); ctx.arc(c, c, c, 0, Math.PI * 2); ctx.arc(c, c, c * 0.9, 0, Math.PI * 2, true); ctx.fill();
  for (const d of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    const big = d % 30 === 0;
    tick(ctx, s, (d * Math.PI) / 180, big ? 0.74 : 0.8, 0.9, s * (big ? 0.018 : 0.01), '#ffffff');
  }
  ctx.strokeStyle = '#ff9d1c'; ctx.fillStyle = '#ff9d1c'; ctx.lineWidth = s * 0.025; ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(c - s * 0.3, c); ctx.lineTo(c - s * 0.1, c); ctx.lineTo(c - s * 0.05, c + s * 0.05);
  ctx.moveTo(c + s * 0.3, c); ctx.lineTo(c + s * 0.1, c); ctx.lineTo(c + s * 0.05, c + s * 0.05);
  ctx.stroke();
  ctx.beginPath(); ctx.arc(c, c, s * 0.018, 0, Math.PI * 2); ctx.fill();
}

/** Heading card: N at the top; rotates under a fixed lubber line. */
export function drawHeadingCard(canvas) {
  const ctx = canvas.getContext('2d'), s = canvas.width;
  bezelAndFace(ctx, s);
  for (let d = 0; d < 360; d += 5) tick(ctx, s, (d * Math.PI) / 180, d % 10 ? 0.8 : 0.74, 0.88, s * (d % 10 ? 0.008 : 0.014));
  const names = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
  for (let d = 0; d < 360; d += 30) label(ctx, s, names[d] ?? String(d / 10), (d * Math.PI) / 180, 0.6, s * (names[d] ? 0.11 : 0.08));
}

/** Heading overlay: fixed lubber line, 45 deg marks and an aircraft silhouette. Transparent centre. */
export function drawHeadingOverlay(canvas) {
  const ctx = canvas.getContext('2d'), s = canvas.width, c = s / 2;
  ctx.clearRect(0, 0, s, s);
  for (let d = 0; d < 360; d += 45) tick(ctx, s, (d * Math.PI) / 180, 0.9, 0.98, s * 0.02, d === 0 ? '#ff9d1c' : '#ffffff');
  ctx.strokeStyle = '#ff9d1c'; ctx.lineWidth = s * 0.022; ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(c, c - s * 0.16); ctx.lineTo(c, c + s * 0.14);
  ctx.moveTo(c - s * 0.12, c - s * 0.02); ctx.lineTo(c + s * 0.12, c - s * 0.02);
  ctx.moveTo(c - s * 0.05, c + s * 0.12); ctx.lineTo(c + s * 0.05, c + s * 0.12);
  ctx.stroke();
}

/** Turn coordinator face: L / R standard-rate marks and the inclinometer tube. */
export function drawTurnFace(canvas, turnSpec, tube) {
  const ctx = canvas.getContext('2d'), s = canvas.width, c = s / 2;
  bezelAndFace(ctx, s);
  const a = turnSpec.standardRateAngle;
  for (const ang of [-Math.PI / 2, Math.PI / 2, -Math.PI / 2 - a, Math.PI / 2 + a]) tick(ctx, s, ang, 0.7, 0.86, s * 0.025);
  label(ctx, s, 'L', -Math.PI / 2 - a - 0.25, 0.62, s * 0.09);
  label(ctx, s, 'R', Math.PI / 2 + a + 0.25, 0.62, s * 0.09);
  caption(ctx, s, 'TURN COORDINATOR', 0.3, s * 0.05);
  caption(ctx, s, '2 MIN', 0.86, s * 0.05);
  // Tube: an arc of radius tube.radius whose lowest point is the ball's rest point, tube.restY below
  // the centre (face units, r = 1). Canvas y points down, so the arc centre is R above the rest point.
  const R = tube.radius * c, cy = c + tube.restY * c - R;
  ctx.strokeStyle = '#d8d8cf'; ctx.lineWidth = tube.ball * c * 2.6;
  ctx.beginPath(); ctx.arc(c, cy, R, Math.PI / 2 - tube.span, Math.PI / 2 + tube.span); ctx.stroke();
  ctx.strokeStyle = FACE; ctx.lineWidth = tube.ball * c * 2.1;
  ctx.beginPath(); ctx.arc(c, cy, R, Math.PI / 2 - tube.span, Math.PI / 2 + tube.span); ctx.stroke();
  ctx.strokeStyle = '#e8e8e0'; ctx.lineWidth = s * 0.008;
  for (const dx of [-1.15, 1.15]) {
    const x = c + dx * tube.ball * c;
    ctx.beginPath(); ctx.moveTo(x, c + tube.restY * c - tube.ball * c * 1.3); ctx.lineTo(x, c + tube.restY * c + tube.ball * c * 1.3); ctx.stroke();
  }
}

/** Vertical trim indicator: UP (nose up) at the top. */
export function drawTrimFace(canvas) {
  const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
  ctx.fillStyle = BEZEL; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = FACE; ctx.fillRect(w * 0.08, h * 0.04, w * 0.84, h * 0.92);
  ctx.strokeStyle = INK; ctx.lineWidth = 2;
  for (let i = 0; i <= 8; i++) {
    const y = h * (0.15 + (0.7 * i) / 8), half = i % 4 === 0 ? 0.3 : 0.15;
    ctx.beginPath(); ctx.moveTo(w * (0.5 - half), y); ctx.lineTo(w * (0.5 + half), y); ctx.stroke();
  }
  ctx.fillStyle = INK; ctx.font = `bold ${Math.round(w * 0.22)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('UP', w / 2, h * 0.08); ctx.fillText('DN', w / 2, h * 0.92);
  ctx.save(); ctx.translate(w * 0.86, h / 2); ctx.rotate(-Math.PI / 2);
  ctx.font = `${Math.round(w * 0.13)}px sans-serif`; ctx.fillText('TRIM', 0, 0); ctx.restore();
}

/** Annunciator lamp: coloured lens with a legend. Unlit/lit is done with the material colour. */
export function drawLamp(canvas, text, color) {
  const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
  ctx.fillStyle = '#111111'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = color; ctx.fillRect(w * 0.05, h * 0.1, w * 0.9, h * 0.8);
  ctx.fillStyle = '#111111'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const lines = text.split('\n');
  const px = Math.round((h * 0.62) / lines.length);
  ctx.font = `bold ${px}px sans-serif`;
  lines.forEach((t, i) => ctx.fillText(t, w / 2, h / 2 + (i - (lines.length - 1) / 2) * px * 1.05));
}

/** Small panel placard (text on dark grey), e.g. GEAR. */
export function drawPlacard(canvas, text) {
  const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
  ctx.fillStyle = '#3a3d40'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = INK; ctx.font = `bold ${Math.round(h * 0.6)}px sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2);
}
