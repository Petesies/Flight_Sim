// Cockpit interiors and instruments (B-0002).
//
// Contract (see Architecture.md, "Plug-in contracts"):
//   createCockpit(def) -> { group, update(state, dt), setNight(on), dispose() }
//
// - `group` is a THREE.Group in the BODY frame (x right, y up, z back, metres, origin at the CG).
//   The renderer parents it to the aircraft root and shows it only in cockpit view.
// - `update(state, dt)` reads the sim state (src/core/state.md; never writes it). Per frame it maps
//   the state to readings and control poses (readings.js, pure and unit-tested), then moves needles,
//   cards, texture matrices and controls. Dial faces are static textures; only the Swift HUD canvas
//   is redrawn, at no more than 30 Hz.
// - `setNight(on)` turns on panel backlighting (dial faces and pointers glow) and dims the HUD.
// - `dispose()` frees every geometry, material and texture and detaches the group.
//
// Parts are named (e.g. 'yoke-left', 'stick-top', 'inst-airspeed') so tools and tests can find
// them with group.getObjectByName().
import * as THREE from 'three';
import { createDialSpecs, createReadings, computeReadings, controlPose } from './readings.js';
import { buildSkylark } from './skylark.js';
import { buildSwift } from './swift.js';

const BACKLIGHT = new THREE.Color(1.0, 0.82, 0.62); // warm panel lighting

/** Shared materials and helpers used by the cabin and instrument builders. */
function createKit() {
  const faceMaterials = []; // dial faces, for night backlighting
  // Every material ends up on a mesh in the group, and dispose() frees them by walking the graph.
  // track() marks the call sites that create one-off materials; it returns its argument unchanged.
  const track = (m) => m;
  const staticMaterial = track(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  const needleMaterial = track(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, emissive: 0x000000 }));
  const kit = {
    staticMaterial,
    needleMaterial,
    track,
    /** MeshBuilder -> BufferGeometry (non-indexed, flat normals). */
    geometry(b) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.positions, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(b.colors, 3));
      g.computeVertexNormals();
      return g;
    },
    /** MeshBuilder -> named Mesh with the shared static material. */
    mesh(b, name, material = staticMaterial) {
      const m = new THREE.Mesh(kit.geometry(b), material);
      m.name = name;
      return m;
    },
    texture(canvas) {
      const t = new THREE.CanvasTexture(canvas);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      return t;
    },
    /**
     * Lit dial face. The same texture is the emissive map, so backlighting at night lights the
     * printed markings. Transparent faces (overlays) use an alpha cut-out, which needs no sorting.
     */
    faceMaterial(canvas, transparent = false) {
      const map = kit.texture(canvas);
      const m = new THREE.MeshLambertMaterial({
        map, emissiveMap: map, emissive: BACKLIGHT, emissiveIntensity: 0,
        alphaTest: transparent ? 0.5 : 0, transparent: false,
      });
      faceMaterials.push(m);
      return track(m);
    },
    setNight(on) {
      for (const m of faceMaterials) m.emissiveIntensity = on ? 0.75 : 0;
      needleMaterial.emissive.setScalar(on ? 0.45 : 0);
    },
  };
  return kit;
}

/**
 * Build the cockpit interior for an aircraft definition.
 * @param {object} def aircraft definition (src/core/aircraft/aircraft.js), with def.cockpit
 * @returns {{group: THREE.Group, update: (state: object, dt: number) => void, setNight: (on: boolean) => void, dispose: () => void}}
 */
export function createCockpit(def) {
  if (!def || !def.cockpit) throw new Error('createCockpit: aircraft definition with a cockpit section required');
  const kit = createKit();
  const specs = createDialSpecs(def);
  const readings = createReadings();
  const pose = {};
  const style = def.cockpit.style;
  const cabin = style === 'yoke' ? buildSkylark(kit, def, specs)
    : style === 'stick' ? buildSwift(kit, def, specs)
      : null;
  if (!cabin) throw new Error(`createCockpit: unknown cockpit style "${style}"`);

  const group = new THREE.Group();
  group.name = `cockpit-${def.id}`;
  group.add(cabin.group);
  let disposed = false;

  return {
    group,
    update(state, dt) {
      if (disposed || !state) return;
      computeReadings(def, specs, state, readings);
      controlPose(def, state.controls, pose);
      cabin.update(readings, pose, state, dt);
    },
    setNight(on) {
      if (disposed) return;
      kit.setNight(!!on);
      if (cabin.setNight) cabin.setNight(!!on);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const textures = new Set();
      const materials = new Set();
      group.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        const ms = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
        for (const m of ms) materials.add(m);
      });
      for (const m of materials) {
        for (const k of ['map', 'emissiveMap']) if (m[k]) textures.add(m[k]);
        m.dispose();
      }
      for (const t of textures) t.dispose();
      group.removeFromParent();
      group.clear();
    },
  };
}
