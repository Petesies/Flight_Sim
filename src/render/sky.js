// Sky dome, sun, lights, fog and stars, all driven by time of day.
import * as THREE from 'three';

const lerpColor = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), t);

// Palette keyed by sun elevation (degrees).
const KEYS = [
  { el: -18, zenith: 0x02040c, horizon: 0x070b18, sun: 0x000000, sunI: 0, amb: 0.12, ground: 0x05060a, fog: 0x060a14 },
  { el: -6, zenith: 0x0b1430, horizon: 0x2a2c48, sun: 0x3a3050, sunI: 0.0, amb: 0.2, ground: 0x15131a, fog: 0x232540 },
  { el: 0, zenith: 0x2a4a80, horizon: 0xf08a50, sun: 0xff8c4a, sunI: 0.6, amb: 0.45, ground: 0x3a3020, fog: 0xc8886a },
  { el: 8, zenith: 0x3a6fb8, horizon: 0xf0c49a, sun: 0xffd2a0, sunI: 1.3, amb: 0.7, ground: 0x4a4430, fog: 0xd8c8b8 },
  { el: 25, zenith: 0x3d79d0, horizon: 0xb8d4ec, sun: 0xfff4e0, sunI: 2.2, amb: 0.95, ground: 0x5a5440, fog: 0xbcd3e8 },
  { el: 90, zenith: 0x2d6ad0, horizon: 0xa9cbea, sun: 0xffffff, sunI: 2.6, amb: 1.05, ground: 0x5d5844, fog: 0xadc9e6 },
];

function palette(el) {
  let k = 0;
  while (k < KEYS.length - 2 && el > KEYS[k + 1].el) k++;
  const a = KEYS[k], b = KEYS[k + 1];
  const t = THREE.MathUtils.clamp((el - a.el) / (b.el - a.el), 0, 1);
  return {
    zenith: lerpColor(a.zenith, b.zenith, t), horizon: lerpColor(a.horizon, b.horizon, t),
    sun: lerpColor(a.sun, b.sun, t), sunI: THREE.MathUtils.lerp(a.sunI, b.sunI, t),
    amb: THREE.MathUtils.lerp(a.amb, b.amb, t), ground: lerpColor(a.ground, b.ground, t),
    fog: lerpColor(a.fog, b.fog, t),
  };
}

export class Sky {
  constructor(scene, { radius = 95000 } = {}) {
    this.scene = scene;
    this.uniforms = {
      zenith: { value: new THREE.Color() }, horizon: { value: new THREE.Color() },
      sunDir: { value: new THREE.Vector3(0, 1, 0) }, sunColor: { value: new THREE.Color() },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 zenith; uniform vec3 horizon; uniform vec3 sunDir; uniform vec3 sunColor; varying vec3 vDir;
        void main(){ vec3 d = normalize(vDir); float h = max(d.y, 0.0);
          vec3 col = mix(horizon, zenith, pow(h, 0.55));
          if (d.y < 0.0) col = mix(horizon, horizon * 0.75, min(1.0, -d.y * 4.0));
          float s = max(dot(d, sunDir), 0.0);
          col += sunColor * (pow(s, 900.0) * 3.0 + pow(s, 12.0) * 0.25);
          gl_FragColor = vec4(col, 1.0); }`,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(radius, 24, 12), mat);
    this.dome.renderOrder = -1000;
    this.dome.frustumCulled = false;
    this.dome.name = 'sky';
    scene.add(this.dome);

    this.sunLight = new THREE.DirectionalLight(0xffffff, 2);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
    scene.add(this.sunLight, this.sunLight.target, this.hemi);
    scene.fog = new THREE.Fog(0xbcd3e8, 2000, 60000);

    // Stars: random points on the upper hemisphere (decorative; Math.random is fine outside the core).
    const starPos = [];
    for (let k = 0; k < 1500; k++) {
      const u = Math.random(), v = Math.random() * 0.95 + 0.05;
      const th = u * Math.PI * 2, y = v;
      const r = Math.sqrt(1 - y * y);
      starPos.push(Math.cos(th) * r * radius * 0.9, y * radius * 0.9, Math.sin(th) * r * radius * 0.9);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    this.starMat = new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, fog: false, transparent: true, depthWrite: false });
    this.stars = new THREE.Points(sg, this.starMat);
    this.stars.renderOrder = -999;
    this.stars.frustumCulled = false;
    scene.add(this.stars);
    this.state = palette(30);
    this.setTime(10);
  }

  /** Hours 0..24 local solar time. */
  setTime(hours) {
    this.hours = ((hours % 24) + 24) % 24;
    const dayAngle = ((this.hours - 6) / 12) * Math.PI; // sunrise 06:00, sunset 18:00
    const el = Math.sin(dayAngle) * 62; // max elevation 62 deg
    const az = (this.hours / 24) * Math.PI * 2 + Math.PI; // east in the morning, west in the evening
    const elR = THREE.MathUtils.degToRad(el);
    this.sunDir = new THREE.Vector3(Math.sin(az) * Math.cos(elR), Math.sin(elR), -Math.cos(az) * Math.cos(elR) * 0.4 + 0.3).normalize();
    // Morning sun from the east (+x), evening from the west (-x).
    this.sunDir.x = -Math.cos(dayAngle) * Math.cos(elR);
    this.sunDir.y = Math.sin(elR);
    this.sunDir.z = 0.35 * Math.cos(elR);
    this.sunDir.normalize();
    this.elevation = el;
    const p = palette(el);
    this.state = p;
    this.uniforms.zenith.value.copy(p.zenith);
    this.uniforms.horizon.value.copy(p.horizon);
    this.uniforms.sunDir.value.copy(this.sunDir);
    this.uniforms.sunColor.value.copy(p.sun).multiplyScalar(el > -3 ? 1 : 0);
    this.sunLight.color.copy(p.sun);
    this.sunLight.intensity = Math.max(0, p.sunI);
    this.hemi.color.copy(p.horizon).lerp(new THREE.Color(0xffffff), 0.35);
    this.hemi.groundColor.copy(p.ground);
    this.hemi.intensity = p.amb;
    this.scene.fog.color.copy(p.fog);
    this.starMat.opacity = THREE.MathUtils.clamp((-el - 2) / 10, 0, 1);
    this.stars.visible = this.starMat.opacity > 0.01;
    this.isNight = el < -4;
  }

  /** Keep the dome and sun light centred on the camera. */
  update(camPos, visibility) {
    this.dome.position.copy(camPos);
    this.stars.position.copy(camPos);
    this.sunLight.position.copy(camPos).addScaledVector(this.sunDir, 5000);
    this.sunLight.target.position.copy(camPos);
    this.sunLight.target.updateMatrixWorld();
    const f = this.scene.fog;
    f.far = visibility;
    f.near = Math.min(visibility * 0.08, 4000);
  }
}
