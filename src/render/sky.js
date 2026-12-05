// Sky v2 (ADR-0007): physically based sky (Preetham, three.js Sky add-on), sun and ambient
// lights, sun shadows, an image-based-lighting environment map, stars, and fog colour that
// matches the sky's horizon exactly.
//
// Contract (read-only for other modules; see B-0004):
//   sunDir (unit Vector3 toward the sun), elevation (deg), hours, isNight,
//   sunLight (DirectionalLight, casts shadows; it is the SUN by day and the MOON by night),
//   keyDir (unit Vector3 toward whichever body sunLight currently is), moonDir,
//   hemi (HemisphereLight), envMap (PMREM texture, also scene.environment),
//   horizonColor (linear HDR; = fog colour), exposure (= renderer.toneMappingExposure),
//   version (changes on every setTime).
//
// Light levels are physical, not a palette: the sun follows the Preetham model's own solar
// energy, ambient follows the measured sky radiance, and the night sky and twilight are an
// analytic term added to the sky shader (Preetham is a daylight model and goes black once the
// sun sets). Exposure is then set like a camera's auto-exposure with partial adaptation, from
// the horizon luminance: noon ~0.39, sunset ~8, night ~20. Self-lit surfaces (instrument
// backlights, displays) that should look equally bright at any time divide by `exposure`.
//
// The scene renders linear HDR into a float target, and tone mapping (ACES) plus sRGB happen
// once, in the post-processing output pass (main.js). So fog must be linear HDR too. Its
// colour is the sky shader's own horizon radiance, read back from a small float cube map, so
// fogged terrain meets the sky without a seam.
import * as THREE from 'three';
import { Sky as SkyMesh } from 'three/addons/objects/Sky.js';

const lerpColor = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), t);

// Light colours keyed by sun elevation (degrees; sRGB hex). Intensities are not in this table:
// they follow the sky's own radiance (see setTime), so ground and sky always agree.
const KEYS = [
  { el: -18, sun: 0x000000, hemiSky: 0x30407a, hemiGround: 0x0a0c12, fog: 0x05070d },
  { el: -6, sun: 0x3a3050, hemiSky: 0x3a4a80, hemiGround: 0x141418, fog: 0x1c2036 },
  { el: 0, sun: 0xff8a48, hemiSky: 0x8a90b8, hemiGround: 0x3a3022, fog: 0xc8886a },
  { el: 8, sun: 0xffc890, hemiSky: 0x9fb6dc, hemiGround: 0x4a4430, fog: 0xd8c8b8 },
  { el: 25, sun: 0xfff1dc, hemiSky: 0xa9c4ea, hemiGround: 0x55503c, fog: 0xbcd3e8 },
  { el: 90, sun: 0xffffff, hemiSky: 0xb0cbee, hemiGround: 0x5d5844, fog: 0xadc9e6 },
];

function palette(el) {
  let k = 0;
  while (k < KEYS.length - 2 && el > KEYS[k + 1].el) k++;
  const a = KEYS[k], b = KEYS[k + 1];
  const t = THREE.MathUtils.clamp((el - a.el) / (b.el - a.el), 0, 1);
  return {
    sun: lerpColor(a.sun, b.sun, t),
    hemiSky: lerpColor(a.hemiSky, b.hemiSky, t), hemiGround: lerpColor(a.hemiGround, b.hemiGround, t),
    fog: lerpColor(a.fog, b.fog, t),
  };
}

// Twilight and night sky, in the same linear radiance units as the scaled Preetham sky (noon
// horizon luminance ~2.5). zenith/horizon form a gradient; glow is the afterglow band on the
// horizon toward the sun. Added on top of Preetham, so it only matters once that fades.
const TWILIGHT = [
  { el: -90, zenith: [0.0010, 0.0015, 0.0034], horizon: [0.0018, 0.0022, 0.0032], glow: [0, 0, 0] },
  { el: -18, zenith: [0.0010, 0.0015, 0.0034], horizon: [0.0018, 0.0022, 0.0032], glow: [0, 0, 0] },
  { el: -12, zenith: [0.0012, 0.0018, 0.0042], horizon: [0.0022, 0.0026, 0.0040], glow: [0.0008, 0.0005, 0.0006] },
  { el: -6, zenith: [0.0025, 0.0040, 0.0110], horizon: [0.0050, 0.0055, 0.0090], glow: [0.0080, 0.0040, 0.0030] },
  { el: -2, zenith: [0.0050, 0.0080, 0.0200], horizon: [0.0120, 0.0120, 0.0160], glow: [0.0400, 0.0140, 0.0040] },
  { el: 0, zenith: [0.0040, 0.0070, 0.0160], horizon: [0.0120, 0.0100, 0.0100], glow: [0.0500, 0.0220, 0.0060] },
  { el: 4, zenith: [0, 0, 0], horizon: [0, 0, 0], glow: [0, 0, 0] },
  { el: 90, zenith: [0, 0, 0], horizon: [0, 0, 0], glow: [0, 0, 0] },
];

function twilight(el, zenith, horizon, glow) {
  let k = 0;
  while (k < TWILIGHT.length - 2 && el > TWILIGHT[k + 1].el) k++;
  const a = TWILIGHT[k], b = TWILIGHT[k + 1];
  const t = THREE.MathUtils.clamp((el - a.el) / (b.el - a.el), 0, 1);
  const mix = (u, v) => [0, 1, 2].map((i) => u[i] + (v[i] - u[i]) * t);
  zenith.fromArray(mix(a.zenith, b.zenith));
  horizon.fromArray(mix(a.horizon, b.horizon));
  glow.fromArray(mix(a.glow, b.glow));
}

// Fallback horizon luminance by sun elevation, measured from the sky above (used only when the
// GPU cannot read back a float render target).
const LUM_TABLE = [[-90, 0.0022], [-18, 0.0022], [-12, 0.003], [-6, 0.008], [-2, 0.03], [0, 0.07], [6.5, 0.5], [44, 1.85], [62, 2.53], [90, 2.8]];
function tableLum(el) {
  let k = 0;
  while (k < LUM_TABLE.length - 2 && el > LUM_TABLE[k + 1][0]) k++;
  const [e0, l0] = LUM_TABLE[k], [e1, l1] = LUM_TABLE[k + 1];
  const t = THREE.MathUtils.clamp((el - e0) / (e1 - e0), 0, 1);
  return Math.exp(Math.log(l0) + (Math.log(l1) - Math.log(l0)) * t);
}

const luminance = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

// Preetham's solar energy (vSunE in the Sky shader) relative to the sun at the zenith.
const CUTOFF = 1.6110731556870734, STEEPNESS = 1.5;
const solarEnergy = (elDeg) => Math.max(0, 1 - Math.exp(-(CUTOFF - (Math.PI / 2 - THREE.MathUtils.degToRad(elDeg))) / STEEPNESS));
const SOLAR_ZENITH = solarEnergy(90);

// Calibration (noon look matches the tuned daylight scene).
const LUM_NOON = 2.53;      // horizon luminance at noon
const EXPOSURE_NOON = 0.39;
const ADAPT = 0.75;         // 1 = full auto-exposure (always the same brightness), 0 = fixed exposure
const EXPOSURE_MIN = 0.25, EXPOSURE_MAX = 20;
const SUN_I = 4.5;          // sunLight intensity for the sun at the zenith
const HEMI_I = 1.35;        // hemisphere intensity at noon; scales with sky luminance
const ENV_I = 0.55;         // scene.environmentIntensity (the env map already scales with the sky)
const MOON_I = 0.016;
const MOON_COLOR = new THREE.Color(0.62, 0.72, 1.0);
const MOON_DIR = new THREE.Vector3(0.4, 0.42, -0.82).normalize(); // north-east, 25° up
const STAR_RADIANCE = 0.05;
// Sun shadows are OFF until the receiver bug is fixed (ADR-0007, known issue 1): the shadow map
// renders correctly, but terrain and runway receive nothing and the aircraft self-shadows wrongly.
const SUN_SHADOWS = false;

// The Preetham model's absolute scale is arbitrary: rescale it so the sky/ground radiance ratio
// is realistic (~5:1 at noon with our light levels), and cap it. The sun disc otherwise reaches
// ~1e6, overflowing the half-float HDR target to Inf, and bloom then spreads NaN everywhere.
const SKY_SCALE = 0.32, SKY_MAX = 40.0;

function makeSkyMesh(ground = 1) {
  const sky = new SkyMesh();
  const out = 'gl_FragColor = vec4( texColor, 1.0 );', main = 'void main() {';
  const fs = sky.material.fragmentShader;
  if (!fs.includes(out) || fs.split(main).length !== 2) throw new Error('Sky shader changed: update the patch in sky.js');
  sky.material.fragmentShader = fs
    .replace(main, `uniform vec3 uTwZenith;
    uniform vec3 uTwHorizon;
    uniform vec3 uTwGlow;
    uniform float uGround;
    ${main}`)
    .replace(out, `vec3 aerieSky = min( texColor * ${SKY_SCALE.toFixed(3)}, vec3( ${SKY_MAX.toFixed(1)} ) );
      {
        // Twilight and night (Aerie): gradient, plus an afterglow band toward the sun.
        float hy = max( direction.y, 0.0 );
        vec3 tw = mix( uTwHorizon, uTwZenith, pow( hy, 0.5 ) );
        vec2 sxz = vSunDirection.xz, dxz = direction.xz;
        float az = dot( sxz, dxz ) * inversesqrt( max( dot( sxz, sxz ) * dot( dxz, dxz ), 1e-8 ) );
        tw += uTwGlow * pow( max( az, 0.0 ) * 0.85 + 0.15, 3.0 ) * exp( -hy * 7.0 );
        aerieSky += tw;
        // Below the horizon the environment map stands in for the ground: darker (albedo).
        aerieSky *= mix( 1.0, uGround, smoothstep( 0.25, 0.6, -direction.y ) );
      }
      gl_FragColor = vec4( aerieSky, 1.0 );`);
  const u = sky.material.uniforms;
  u.uTwZenith = { value: new THREE.Vector3() };
  u.uTwHorizon = { value: new THREE.Vector3() };
  u.uTwGlow = { value: new THREE.Vector3() };
  u.uGround = { value: ground };
  u.turbidity.value = 2.6;
  u.rayleigh.value = 1.6;
  u.mieCoefficient.value = 0.0035;
  u.mieDirectionalG.value = 0.82;
  u.cloudCoverage.value = 0.18; // thin high cirrus; the 3D cumulus are separate
  u.cloudDensity.value = 0.35;
  u.cloudElevation.value = 0.55;
  return sky;
}

export class Sky {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.version = 0;
    this.time = 0;

    this.mesh = makeSkyMesh();
    this.mesh.scale.setScalar(5000); // depth is forced to the far plane by the shader
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;
    this.mesh.name = 'sky';
    scene.add(this.mesh);

    // Environment for image-based lighting: a sky-only scene rendered into a PMREM.
    this.envScene = new THREE.Scene();
    this.envSky = makeSkyMesh(0.3);
    this.envSky.scale.setScalar(50);
    this.envScene.add(this.envSky);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envMap = null;
    // Horizon read-back target: a small float cube map of the sky.
    try {
      this.probeTarget = new THREE.WebGLCubeRenderTarget(16, { type: THREE.FloatType });
      this.probeCam = new THREE.CubeCamera(0.1, 100, this.probeTarget);
      this.probePixels = new Float32Array(16 * 16 * 4);
    } catch { this.probeTarget = null; }

    this.sunLight = new THREE.DirectionalLight(0xffffff, 3);
    this.sunLight.castShadow = true;
    const sh = this.sunLight.shadow;
    sh.mapSize.set(2048, 2048);
    // Tight depth range: bias is in normalised depth, so a 6 km range turned -0.0004 into ~2.4 m
    // and erased every shadow from a caster closer than that to the ground (the parked aircraft).
    this.shadowDistance = 800;
    sh.camera.near = 1; sh.camera.far = this.shadowDistance * 2;
    this.shadowRadius = 140; // metres of shadow-casting area around the focus point
    sh.camera.left = -this.shadowRadius; sh.camera.right = this.shadowRadius;
    sh.camera.top = this.shadowRadius; sh.camera.bottom = -this.shadowRadius;
    sh.camera.updateProjectionMatrix(); // three does not do this for directional shadows
    sh.bias = -0.00004; sh.normalBias = 0.15; // ~6 cm depth bias; normal offset ~1 shadow texel (0.14 m)
    sh.radius = 2;
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
    scene.add(this.sunLight, this.sunLight.target, this.hemi);
    scene.fog = new THREE.Fog(0xbcd3e8, 2000, 60000);
    this.horizonColor = scene.fog.color;

    // Stars on the upper hemisphere (decorative; Math.random is fine outside the core).
    const radius = 90000, starPos = [];
    for (let k = 0; k < 2200; k++) {
      const th = Math.random() * Math.PI * 2, y = Math.random() * 0.95 + 0.05, r = Math.sqrt(1 - y * y);
      starPos.push(Math.cos(th) * r * radius, y * radius, Math.sin(th) * r * radius);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    this.starMat = new THREE.PointsMaterial({ color: new THREE.Color().setScalar(STAR_RADIANCE), size: 1.5, sizeAttenuation: false, fog: false, transparent: true, depthWrite: false, toneMapped: false });
    this.stars = new THREE.Points(sg, this.starMat);
    this.stars.renderOrder = -999;
    this.stars.frustumCulled = false;
    scene.add(this.stars);

    // The moon: a disc (about twice its true size, for presence) and the night key light.
    this.moonDir = MOON_DIR.clone();
    this.moon = new THREE.Mesh(new THREE.CircleGeometry(700, 32),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.55, 0.58, 0.62), fog: false, transparent: true, depthWrite: false }));
    this.moon.renderOrder = -998;
    this.moon.frustumCulled = false;
    scene.add(this.moon);
    this.keyDir = new THREE.Vector3(0, 1, 0);
    this.exposure = EXPOSURE_NOON;
    this.skyLuminance = LUM_NOON;

    this.sunDir = new THREE.Vector3(0, 1, 0);
    this._focus = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this.setTime(10);
  }

  /** Cirrus in the sky shader follows the cloud setting (0..1). */
  setCloudCover(cover) {
    const c = 0.05 + cover * 0.45;
    this.mesh.material.uniforms.cloudCoverage.value = c;
    this.envSky.material.uniforms.cloudCoverage.value = c;
  }

  /** Hours 0..24 local solar time. */
  setTime(hours) {
    this.hours = ((hours % 24) + 24) % 24;
    const dayAngle = ((this.hours - 6) / 12) * Math.PI; // sunrise 06:00, sunset 18:00
    const el = Math.sin(dayAngle) * 62; // max elevation 62°
    const elR = THREE.MathUtils.degToRad(el);
    // Morning sun from the east (+x), evening from the west (-x), slightly to the south.
    this.sunDir.set(Math.cos(dayAngle) * Math.cos(elR), Math.sin(elR), 0.35 * Math.cos(elR)).normalize();
    this.elevation = el;
    this.isNight = el < -4;
    const p = palette(el);

    for (const s of [this.mesh, this.envSky]) {
      const u = s.material.uniforms;
      u.sunPosition.value.copy(this.sunDir);
      u.showSunDisc.value = el > -2 ? 1 : 0;
      twilight(el, u.uTwZenith.value, u.uTwHorizon.value, u.uTwGlow.value);
    }
    this._updateEnvironment(p);

    // Camera auto-exposure with partial adaptation: darker scenes look darker, but stay readable.
    const L = this.skyLuminance;
    this.exposure = THREE.MathUtils.clamp(EXPOSURE_NOON * Math.pow(L / LUM_NOON, -ADAPT), EXPOSURE_MIN, EXPOSURE_MAX);
    this.renderer.toneMappingExposure = this.exposure;

    // Key light: the sun while it is up (Preetham's own energy curve), else the moon. The sun's
    // energy is zero by -2.3°, so switching at -3° is invisible.
    const key = this.sunLight;
    if (el > -3) {
      this.keyDir.copy(this.sunDir);
      key.color.copy(p.sun);
      key.intensity = (SUN_I * solarEnergy(el)) / SOLAR_ZENITH;
    } else {
      this.keyDir.copy(this.moonDir);
      key.color.copy(MOON_COLOR);
      key.intensity = MOON_I * THREE.MathUtils.smoothstep(-el, 3, 10);
    }
    key.castShadow = SUN_SHADOWS && key.intensity * this.exposure > 0.02;
    // Ambient follows the sky radiance.
    this.hemi.color.copy(p.hemiSky);
    this.hemi.groundColor.copy(p.hemiGround);
    this.hemi.intensity = HEMI_I * (L / LUM_NOON);

    const night = THREE.MathUtils.clamp((-el - 2) / 10, 0, 1);
    this.starMat.opacity = night;
    this.stars.visible = night > 0.01;
    this.moon.material.opacity = THREE.MathUtils.clamp((-el - 1) / 6, 0, 1);
    this.moon.visible = this.moon.material.opacity > 0.01;
    this.version++;
  }

  _updateEnvironment(p) {
    // Image-based lighting from the sky (also used for reflections on aircraft, glass and water).
    const old = this.envMap;
    this.envMap = this.pmrem.fromScene(this.envScene, 0, 0.1, 100).texture;
    this.scene.environment = this.envMap;
    this.scene.environmentIntensity = ENV_I;
    old?.dispose();

    // Fog = the sky's own horizon radiance (linear HDR; see the header comment).
    const fog = this.scene.fog.color;
    const h = this._readHorizon();
    if (h) fog.setRGB(h[0], h[1], h[2], THREE.LinearSRGBColorSpace);
    else fog.copy(p.fog).multiplyScalar(tableLum(this.elevation) / Math.max(luminance(p.fog), 1e-6));
    this.skyLuminance = Math.max(luminance(fog), 1e-4);
  }

  /** Average linear sky radiance just above the horizon, read from a small float cube map. */
  _readHorizon() {
    if (!this.probeTarget) return null;
    try {
      this.probeCam.update(this.renderer, this.envScene);
      const acc = [0, 0, 0];
      let n = 0;
      for (const face of [0, 1, 4, 5]) { // +x, -x, +z, -z: the four horizontal directions
        this.renderer.readRenderTargetPixels(this.probeTarget, 0, 6, 16, 4, this.probePixels, face);
        for (let i = 0; i < 16 * 4; i++) {
          const o = i * 4;
          if (!Number.isFinite(this.probePixels[o])) continue;
          acc[0] += this.probePixels[o]; acc[1] += this.probePixels[o + 1]; acc[2] += this.probePixels[o + 2];
          n++;
        }
      }
      return n ? acc.map((v) => v / n) : null;
    } catch {
      this.probeTarget = null; // float targets unsupported: use the palette from now on
      return null;
    }
  }

  /**
   * Per frame: keep the dome and stars on the camera, and fit the sun's shadow camera around
   * the focus point (the aircraft), snapped to shadow-map texels so shadows do not shimmer.
   */
  update(camPos, visibility, focus = camPos, dt = 0) {
    this.time += dt;
    this.mesh.material.uniforms.time.value = this.time;
    this.mesh.position.copy(camPos);
    this.stars.position.copy(camPos);
    if (this.moon.visible) {
      this.moon.position.copy(camPos).addScaledVector(this.moonDir, 85000);
      this.moon.lookAt(camPos);
    }
    const L = this.sunLight;
    const texel = (this.shadowRadius * 2) / L.shadow.mapSize.x;
    // Snap the focus in the light's view plane.
    const f = this._focus.copy(focus);
    const q = this._q.copy(L.shadow.camera.quaternion);
    f.applyQuaternion(q.invert());
    f.x = Math.round(f.x / texel) * texel;
    f.y = Math.round(f.y / texel) * texel;
    f.applyQuaternion(q.invert());
    L.target.position.copy(f);
    L.position.copy(f).addScaledVector(this.keyDir, this.shadowDistance);
    L.target.updateMatrixWorld();
    const fog = this.scene.fog;
    fog.far = visibility;
    fog.near = Math.min(visibility * 0.06, 3000);
  }
}
