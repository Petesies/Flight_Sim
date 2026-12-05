// Aerie: application bootstrap and frame loop. See Architecture.md in the vault for the flow.
import * as THREE from 'three';
import { Simulation } from './core/sim.js';
import { createWorld } from './core/world/world.js';
import { seedFrom } from './core/rng.js';
import { getAircraft } from './core/aircraft/aircraft.js';
import { WorkerPool } from './render/workerPool.js';
import { Terrain } from './render/terrain.js';
import { Sky } from './render/sky.js';
import { Water } from './render/water.js';
import { Clouds } from './render/clouds.js';
import { Places } from './render/places.js';
import { createAircraftModel } from './render/aircraftModel.js';
import { CameraRig, VIEW_LABELS } from './render/cameras.js';
import { Input } from './input/input.js';
import { Hud, Toast } from './ui/hud.js';
import { Overlays } from './ui/overlays.js';
import { Menu, TIMES, CLOUDS, WINDS, VIEW_DISTANCES } from './ui/menu.js';
import { MapView } from './ui/map.js';
import { createAudio } from './audio/audio.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// Safety net in front of bloom: one NaN or Inf pixel anywhere would otherwise be blurred across
// the whole screen (black frame). Replaces non-finite values and caps extreme highlights.
const BLOOM_THRESHOLD = 2.4;

/**
 * OutputPass (ACES + sRGB) plus a triangular dither of ±1 LSB after the sRGB transfer, so the
 * sky's smooth gradients do not band in the 8-bit framebuffer. Display only; no extra pass.
 */
function ditheredOutputPass() {
  const pass = new OutputPass();
  const fs = pass.material.fragmentShader;
  const end = fs.lastIndexOf('}');
  pass.material.fragmentShader = fs.slice(0, end) + `
      // Aerie: TPDF dither from two interleaved-gradient-noise samples.
      float aerieA = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
      float aerieB = fract( 52.9829189 * fract( dot( gl_FragCoord.xy + vec2( 37.0, 17.0 ), vec2( 0.06711056, 0.00583715 ) ) ) );
      gl_FragColor.rgb += ( aerieA - aerieB ) / 255.0;
    ` + fs.slice(end);
  return pass;
}

const SanitizeShader = {
  name: 'SanitizeShader',
  uniforms: { tDiffuse: { value: null } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      bvec4 bad = bvec4(isnan(c.r) || isinf(c.r), isnan(c.g) || isinf(c.g), isnan(c.b) || isinf(c.b), isnan(c.a) || isinf(c.a));
      if (any(bad)) c = vec4(0.0, 0.0, 0.0, 1.0);
      gl_FragColor = min(c, vec4(64.0));
    }`,
};

// Cockpit panel backlighting comes on when the sun is lower than this (degrees), i.e. from dusk.
const PANEL_LIGHTS_BELOW_DEG = 6;
const TIME_LABEL = (h) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;

class App {
  constructor(container) {
    this.container = container;
    this.errors = [];
    this.renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    // ADR-0007: linear HDR scene, ACES tone mapping + sRGB applied once in the output pass.
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap; // r187: PCFSoft was removed
    container.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 160000);
    this.scene.add(this.camera);
    this.sky = new Sky(this.scene, this.renderer);
    this.water = new Water(this.scene);
    this._setupPost();

    this.hud = new Hud(container);
    this.hud.root.classList.add('hidden');
    this.toast = new Toast(container);
    this.overlays = new Overlays(container);
    this.map = null;
    this.menu = new Menu(container, (s) => this.startFlight(s), (seed) => this.loadWorld(seed));
    this.menu.onPreviewChange = (s) => { this.sky.setTime(TIMES[s.time]); this._setCloudCover(CLOUDS[s.clouds]); };
    this.input = new Input(this.renderer.domElement);
    this._bindInput();

    this.mode = 'menu';
    this.paused = false;
    this.fpsSmooth = 60;
    this.clock = performance.now();
    this.t = 0;
    this.nearest = null;
    this.nearestTimer = 0;
    this.interpPos = new THREE.Vector3();
    this.interpQuat = new THREE.Quaternion();

    const s = this.menu.settings;
    this.sky.setTime(TIMES[s.time]);
    this.loadWorld(s.seed);
    this._setCloudCover(CLOUDS[s.clouds]);

    window.addEventListener('resize', () => this._resize());
    window.addEventListener('error', (e) => this.errors.push(String(e.message)));
    window.addEventListener('unhandledrejection', (e) => this.errors.push(String(e.reason)));
    this.renderer.setAnimationLoop(() => this._frame());
  }

  // ---- World ----------------------------------------------------------------------------
  loadWorld(seedValue) {
    const seed = seedFrom(seedValue);
    if (this.world && this.world.seed === seed) return;
    this.terrain?.dispose(); this.places?.dispose(); this.pool?.dispose();
    if (this.clouds) {
      if (this.clouds.dispose) this.clouds.dispose(); // frees GPU resources (B-0004 clouds)
      else this.scene.remove(this.clouds.mesh);
    }
    this.world = createWorld(seed);
    this.pool = new WorkerPool(seed);
    const vd = VIEW_DISTANCES[this.menu.settings.viewDistance];
    this.terrain = new Terrain(this.scene, this.pool, { viewDistance: vd });
    this.places = new Places(this.scene, this.world, this.pool);
    this.clouds = new Clouds(this.scene, this.world, { cover: CLOUDS[this.menu.settings.clouds] });
    this.cameraRig = new CameraRig(this.camera, this.world);
    if (this.map) this.map.setWorld(this.world); else this.map = new MapView(this.container, this.world);
    this.places.setNight(this.sky.isNight);
  }

  // ---- Flight lifecycle --------------------------------------------------------------------
  async startFlight(settings) {
    this.menu.flyBtn.disabled = true;
    // Audio must be created inside the click (user gesture).
    this.audio?.dispose();
    const def = getAircraft(settings.aircraft);
    this.audio = createAudio(def);
    this.audio.start();
    this.audio.setVolume(settings.volume);

    this.loadWorld(settings.seed);
    this.terrain.setViewDistance(VIEW_DISTANCES[settings.viewDistance]);
    this.sky.setTime(TIMES[settings.time]);
    this._setCloudCover(CLOUDS[settings.clouds]);
    const wind = WINDS[settings.wind];
    this.places.setWind(wind);
    this.places.setNight(this.sky.isNight);

    this.sim = new Simulation({ seed: settings.seed, aircraft: settings.aircraft, start: settings.start, wind });
    this.def = def;
    this.input.invertPitch = settings.invertPitch;
    this.input.syncFrom(this.sim.input);

    // Aircraft model and cockpit.
    if (this.model) { this.scene.remove(this.model.root, this.model.shadow); this.model.dispose(); }
    this.cockpit?.dispose?.();
    this.cockpit = null;
    this.model = createAircraftModel(def);
    this.scene.add(this.model.root, this.model.shadow);
    try {
      const mod = await import('./cockpit/cockpit.js');
      this.cockpit = mod.createCockpit(def);
      this.model.root.add(this.cockpit.group);
      this.cockpit.setNight?.(this.sky.elevation < PANEL_LIGHTS_BELOW_DEG);
      this.cockpit.setExposure?.(this.sky.exposure);
    } catch (err) {
      console.warn('Cockpit module unavailable; flying without a cockpit interior.', err);
    }
    this.cameraRig.setView('cockpit');

    this.menu.hide();
    this.overlays.hideCrash();
    this.overlays.toggleHelp(false);
    this.map.toggle(false);
    this.paused = false;
    this.overlays.setPaused(false);
    this.mode = 'loading';
    this.loadingStart = performance.now();
    this.overlays.setLoading(true, 0, `${this.sim.startAirport().name} · ${this.sim.startAirport().code}`);
    this.hud.root.classList.remove('hidden');
    this.menu.flyBtn.disabled = false;
  }

  restart() {
    if (!this.sim) return;
    this.sim.reset();
    this.input.syncFrom(this.sim.input);
    this.overlays.hideCrash();
    this.paused = false;
    this.overlays.setPaused(false);
    this.audio?.setPaused(false);
    this.cameraRig.flybyPoint = null;
    this.toast.show('Restarted');
  }

  openMenu() {
    if (this.mode === 'menu') {
      if (this.sim) { this.menu.hide(); this.mode = 'flying'; this.paused = false; this.audio?.setPaused(false); this.hud.root.classList.remove('hidden'); }
      return;
    }
    this.mode = 'menu';
    this.audio?.setPaused(true);
    this.overlays.toggleHelp(false);
    this.overlays.hideCrash();
    this.overlays.setPaused(false);
    this.map.toggle(false);
    this.hud.root.classList.add('hidden');
    this.menu.show();
  }

  togglePause(force) {
    if (this.mode !== 'flying') return;
    this.paused = force ?? !this.paused;
    this.overlays.setPaused(this.paused);
    this.audio?.setPaused(this.paused);
  }

  _bindInput() {
    const i = this.input;
    i.on('drag', ({ dx, dy }) => this.cameraRig?.drag(dx, dy));
    i.on('wheel', (d) => this.cameraRig?.wheel(d));
    i.on('centre', () => this.cameraRig?.centre());
    i.on('view', (v) => { if (this.mode === 'flying') { this.cameraRig.setView(v); this.toast.show(`${VIEW_LABELS[v]} view`); } });
    i.on('cycleView', (d) => { if (this.mode === 'flying') this.toast.show(`${VIEW_LABELS[this.cameraRig.cycle(d)]} view`); });
    i.on('pause', () => this.togglePause());
    i.on('restart', () => { if (this.mode === 'flying') this.restart(); });
    i.on('menu', () => {
      if (!this.overlays.help.classList.contains('hidden')) return this.overlays.toggleHelp(false);
      if (this.map?.visible) return this.map.toggle(false);
      this.openMenu();
    });
    i.on('help', () => this.overlays.toggleHelp());
    i.on('map', () => { if (this.mode === 'flying') this.map.toggle(); });
    i.on('hud', () => { this.hud.setVisible(!this.hud.visible); });
    i.on('mouseYoke', (on) => { document.body.classList.toggle('mouse-yoke', on); this.toast.show(on ? 'Mouse yoke ON: steer with the mouse (U to turn off)' : 'Mouse yoke OFF', 2200); });
    i.on('time', (d) => {
      this.sky.setTime(this.sky.hours + d);
      this.places.setNight(this.sky.isNight);
      this.cockpit?.setNight?.(this.sky.elevation < PANEL_LIGHTS_BELOW_DEG);
      this.cockpit?.setExposure?.(this.sky.exposure);
      this.toast.show(`Time ${TIME_LABEL(this.sky.hours)}`);
    });
    i.on('flaps', () => {
      if (!this.def) return;
      const n = Math.min(i.flaps, this.def.flaps.length - 1);
      this.toast.show(`Flaps ${this.def.flaps[n].deg === 0 ? 'UP' : this.def.flaps[n].deg + '°'}`);
    });
    i.on('gear', (down) => { if (this.def?.gear.retractable) this.toast.show(down ? 'Gear DOWN' : 'Gear UP'); });
    i.on('parkingBrake', (on) => this.toast.show(on ? 'Parking brake SET' : 'Parking brake released'));
    i.on('engine', (on) => this.toast.show(on ? 'Engine ON' : 'Engine OFF'));
  }

  /** HDR post-processing: scene -> bloom -> tone mapping + sRGB (OutputPass). */
  _setupPost() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.composer.addPass(new ShaderPass(SanitizeShader));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.45, 0.5, 6.0);
    this.composer.addPass(this.bloom);
    this.composer.addPass(ditheredOutputPass());
  }

  _setCloudCover(cover) {
    this.clouds?.setCover(cover);
    this.sky.setCloudCover(cover);
  }

  _resize() {
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.composer.setSize(window.innerWidth, window.innerHeight);
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
  }

  // ---- Frame loop ---------------------------------------------------------------------------
  _frame() {
    const now = performance.now();
    const raw = (now - this.clock) / 1000;
    const dt = Math.min(0.1, raw);
    this.clock = now;
    this.t += dt;
    if (raw > 0) this.fpsSmooth += (1 / raw - this.fpsSmooth) * 0.05;
    try {
      if (this.mode === 'menu' && !this.sim) this._attract(dt);
      else if (this.mode === 'menu') this._attract(dt);
      else this._fly(dt);
      const cam = this.camera.position;
      const groundY = Math.max(this.world.heightAt(cam.x, cam.z), 0);
      this.terrain.update(cam, groundY);
      this.places.update(cam, dt);
      this.clouds.update(cam, this.sky, dt);
      const focus = this.mode === 'menu' || !this.model ? cam : this.interpPos;
      this.sky.update(cam, this.terrain.viewDistance * 0.95, focus, dt);
      this.water.update(cam, this.sky, dt);
      // Bloom threshold is display-referred: scene radiance above ~2.4 after exposure.
    this.bloom.threshold = BLOOM_THRESHOLD / this.renderer.toneMappingExposure;
    this.composer.render(dt);
    } catch (err) {
      this.errors.push(String(err && err.stack || err));
      console.error(err);
    }
  }

  _attract(dt) {
    const ap = this.world.homeAirport();
    const a = this.t * 0.035;
    this.camera.position.set(ap.x + Math.cos(a) * 2600, ap.elevation + 420, ap.z + Math.sin(a) * 2600);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(ap.x, ap.elevation + 60, ap.z);
    if (this.camera.fov !== 60 || this.camera.near !== 0.5) { this.camera.fov = 60; this.camera.near = 0.5; this.camera.updateProjectionMatrix(); }
    if (this.model) this.model.root.visible = false;
    if (this.model) this.model.shadow.visible = false;
  }

  _fly(dt) {
    const sim = this.sim, state = sim.state, def = this.def;
    this.model.root.visible = true;
    let alpha = 1;
    if (this.mode === 'loading') {
      const ready = this.terrain.readiness();
      this.overlays.setLoading(true, ready);
      const waited = (performance.now() - this.loadingStart) / 1000;
      if ((ready > 0.97 && waited > 0.4) || waited > 25) {
        this.mode = 'flying';
        this.overlays.setLoading(false);
        this.toast.show(`${sim.startAirport().name} · RWY ${sim.startAirport().runways[0]} · F1 for controls`, 3500);
      }
    } else if (!this.paused && !state.crashed && !this.menu.visible) {
      const input = this.input.update(dt, def.flaps.length - 1, def.gear.retractable);
      sim.setInput(input);
      alpha = sim.advance(dt);
    }
    // Events -> audio, toasts, crash overlay.
    if (state.events.length) {
      for (const e of state.events.splice(0)) {
        this.audio?.onEvent(e);
        if (e.type === 'touchdown' && e.sinkRate > 0.3 && e.wheel !== 'nose') {
          const fpm = Math.round(e.sinkRate * 196.85 / 10) * 10;
          this.toast.show(`Touchdown ${fpm} ft/min ${fpm < 200 ? '· butter!' : fpm < 400 ? '· nice' : fpm < 600 ? '· firm' : '· ouch'}`, 2200);
        }
        if (e.type === 'scrape') this.toast.show(`${e.part === 'tail' ? 'Tail strike' : 'Scraped the ' + e.part}! Ease the back pressure`, 2200);
        if (e.type === 'crash') this.overlays.showCrash(state, () => this.restart(), () => this.openMenu());
      }
    }
    // Interpolated transform for smooth motion.
    const p0 = sim.prevPosition, p1 = state.position, q0 = sim.prevQuaternion, q1 = state.quaternion;
    this.interpPos.set(p0.x + (p1.x - p0.x) * alpha, p0.y + (p1.y - p0.y) * alpha, p0.z + (p1.z - p0.z) * alpha);
    this.interpQuat.set(q0.x, q0.y, q0.z, q0.w).slerp(new THREE.Quaternion(q1.x, q1.y, q1.z, q1.w), alpha);
    const root = this.model.root;
    root.position.copy(this.interpPos);
    root.quaternion.copy(this.interpQuat);
    this.model.update(state, dt);
    const gy = Math.max(this.world.heightAt(p1.x, p1.z), 0);
    const n = this.world.normalAt(p1.x, p1.z, 3);
    this.model.updateShadow(this.interpPos, gy, new THREE.Vector3(n[0], gy <= 0 ? 1 : n[1], n[2]).normalize(), state.heading);
    if (this.sky.sunLight.castShadow) this.model.shadow.visible = false; // real sun shadows take over

    const view = this.cameraRig.view;
    const inCockpit = view === 'cockpit';
    this.model.setCockpitView(inCockpit);
    if (this.cockpit) {
      this.cockpit.group.visible = inCockpit;
      if (inCockpit) this.cockpit.update(state, dt);
    }
    this.cameraRig.update(this.interpPos, this.interpQuat, state, def, dt);
    this.audio?.update(state, dt, inCockpit ? 'cockpit' : 'external');

    this.nearestTimer -= dt;
    if (this.nearestTimer <= 0) {
      this.nearestTimer = 1;
      const nr = this.world.nearestAirport(p1.x, p1.z, 55560);
      this.nearest = nr ? { ...nr, bearing: ((Math.atan2(nr.airport.x - p1.x, -(nr.airport.z - p1.z)) * 180) / Math.PI + 360) % 360 } : null;
    }
    const st = this.terrain.stats;
    this.hud.update(state, def, {
      nearest: this.nearest, view, fps: this.fpsSmooth, paused: this.paused,
      stats: `${st.visible} tiles · ${st.trees} trees`, mouseYoke: this.input.mouseYoke, mouse: this.input.mouse,
      timeLabel: TIME_LABEL(this.sky.hours),
    }, dt);
    this.map.update(state);
  }
}

function fatal(title, detail) {
  const el = document.createElement('div');
  el.className = 'fatal';
  el.innerHTML = `<h1>${title}</h1><p>${detail}</p>`;
  document.body.appendChild(el);
}

function webglAvailable() {
  try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; }
}

if (!webglAvailable()) {
  fatal('WebGL not available', 'Aerie needs WebGL 2. Use a current Chrome, Edge or Firefox with hardware acceleration '
    + 'turned on (Chrome/Edge: Settings → System). On laptops, let the browser use the high-performance GPU '
    + '(Windows Settings → Display → Graphics). Check chrome://gpu for details.');
} else {
  try {
    const app = new App(document.getElementById('app'));
    window.__aerie = app; // for the smoke test and debugging in the console
  } catch (err) {
    console.error(err);
    fatal('Aerie could not start', String(err && err.message || err));
  }
}
