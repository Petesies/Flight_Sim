// Terrain streaming: a quadtree of tiles around the camera, built in workers (ADR-0006).
// Tiles store vertices relative to their own centre, so float32 precision is never an issue:
// three.js composes object and camera transforms in double precision on the CPU.
import * as THREE from 'three';
import { mergeColored, smoothNormals } from './geometry.js';
import { createTerrainMaterial } from './terrainMaterial.js';

const ROOT = 32768;        // root tile size (m)
const MIN_SIZE = 512;      // finest tile size (m) -> 16 m grid spacing
const SEGMENTS = 32;
const SPLIT = 1.7;         // split a tile while camera distance < size * SPLIT
const TREE_MAX_SIZE = 1024;

export class Terrain {
  constructor(scene, pool, { viewDistance = 45000 } = {}) {
    this.scene = scene;
    this.pool = pool;
    this.viewDistance = viewDistance;
    this.tiles = new Map(); // key -> { key, size, i, j, state, mesh, lastWanted }
    this.group = new THREE.Group();
    this.group.name = 'terrain';
    scene.add(this.group);
    const tm = createTerrainMaterial();
    this.material = tm.material;
    this.detailMap = tm.detailMap;
    this.treeMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
    this.treeGeoms = makeTreeGeometries();
    this.frame = 0;
    this.desired = [];
    this.stats = { tiles: 0, visible: 0, pending: 0, trees: 0 };
  }

  setViewDistance(d) { this.viewDistance = d; }

  _key(size, i, j) { return `${size}:${i}:${j}`; }

  _select(cam, groundY) {
    const leaves = [];
    const vd = this.viewDistance;
    const above = Math.max(0, cam.y - groundY);
    const r0 = Math.ceil(vd / ROOT) + 1;
    const ci = Math.floor(cam.x / ROOT), cj = Math.floor(cam.z / ROOT);
    const visit = (size, i, j) => {
      const x0 = i * size, z0 = j * size;
      const dx = Math.max(x0 - cam.x, 0, cam.x - (x0 + size));
      const dz = Math.max(z0 - cam.z, 0, cam.z - (z0 + size));
      const d = Math.hypot(dx, dz);
      if (d > vd) return;
      const d3 = Math.hypot(d, above);
      if (size > MIN_SIZE && d3 < size * SPLIT) {
        const h = size / 2;
        visit(h, i * 2, j * 2); visit(h, i * 2 + 1, j * 2); visit(h, i * 2, j * 2 + 1); visit(h, i * 2 + 1, j * 2 + 1);
      } else {
        leaves.push({ size, i, j, d: d3 });
      }
    };
    for (let i = ci - r0; i <= ci + r0; i++) for (let j = cj - r0; j <= cj + r0; j++) visit(ROOT, i, j);
    return leaves;
  }

  _ensure(leaf) {
    const key = this._key(leaf.size, leaf.i, leaf.j);
    let t = this.tiles.get(key);
    if (!t) {
      t = { key, size: leaf.size, i: leaf.i, j: leaf.j, state: 'pending', mesh: null, lastWanted: this.frame };
      this.tiles.set(key, t);
      t.cancel = this.pool.request(
        { type: 'tile', x0: leaf.i * leaf.size, z0: leaf.j * leaf.size, size: leaf.size, segments: SEGMENTS, trees: leaf.size <= TREE_MAX_SIZE },
        leaf.d,
        (data) => this._onTile(t, data),
      );
    }
    t.lastWanted = this.frame;
    t.priorityDist = leaf.d;
    return t;
  }

  _onTile(t, data) {
    if (t.state === 'disposed') return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(data.colors, 3, true));
    geo.setAttribute('weights', new THREE.BufferAttribute(data.weights, 4, true));
    geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.receiveShadow = true;
    // Terrain does not cast: the sun's shadow area is only ±140 m, and coarse terrain triangles a
    // few cm above a (polygon-offset) runway would otherwise shadow it. Trees and buildings cast.
    mesh.castShadow = false;
    mesh.position.set(t.i * t.size + t.size / 2, 0, t.j * t.size + t.size / 2);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.visible = false;
    mesh.name = t.key;
    if (data.trees.length) {
      const counts = [0, 0];
      for (let k = 4; k < data.trees.length; k += 5) counts[data.trees[k]]++;
      const inst = [0, 1].map((kind) => counts[kind] ? new THREE.InstancedMesh(this.treeGeoms[kind], this.treeMaterial, counts[kind]) : null);
      const fill = [0, 0];
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), col = new THREE.Color();
      const up = new THREE.Vector3(0, 1, 0);
      for (let k = 0; k < data.trees.length; k += 5) {
        const kind = data.trees[k + 4];
        const sc = data.trees[k + 3];
        p.set(data.trees[k], data.trees[k + 1] - 0.3, data.trees[k + 2]);
        q.setFromAxisAngle(up, (sc * 997) % (Math.PI * 2));
        s.set(sc, sc * (0.9 + ((sc * 31) % 0.3)), sc);
        m.compose(p, q, s);
        const idx = fill[kind]++;
        inst[kind].setMatrixAt(idx, m);
        const tint = 0.82 + ((sc * 7919) % 0.3);
        col.setRGB(tint, tint * (0.95 + ((sc * 13) % 0.1)), tint);
        inst[kind].setColorAt(idx, col);
      }
      for (const im of inst) {
        if (!im) continue;
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
        im.computeBoundingSphere();
        im.castShadow = true;
        im.receiveShadow = true;
        mesh.add(im);
        im.updateMatrix();
      }
      t.trees = data.trees.length / 5;
    }
    t.mesh = mesh;
    t.minH = data.minH; t.maxH = data.maxH;
    t.state = 'ready';
    this.group.add(mesh);
  }

  /** Call every frame with the camera's world position and the ground height under it. */
  update(cam, groundY) {
    this.frame++;
    if (this.frame % 3 !== 1 && this.desired.length) {
      return; // re-select every 3rd frame; visibility persists between
    }
    const leaves = this._select(cam, groundY);
    leaves.sort((a, b) => a.d - b.d);
    this.desired = leaves;
    const show = new Set();
    for (const leaf of leaves) {
      const t = this._ensure(leaf);
      if (t.state === 'ready') { show.add(t); continue; }
      // Fallback: nearest ready ancestor, else ready descendants.
      let size = leaf.size * 2, i = leaf.i >> 1, j = leaf.j >> 1, found = null;
      while (size <= ROOT * 2) {
        const a = this.tiles.get(this._key(size, i, j));
        if (a && a.state === 'ready') { found = a; break; }
        size *= 2; i >>= 1; j >>= 1;
      }
      if (found) { found.lastWanted = this.frame; show.add(found); continue; }
      const kids = [];
      this._readyDescendants(leaf.size, leaf.i, leaf.j, kids, 3);
      for (const k of kids) { k.lastWanted = this.frame; show.add(k); }
    }
    // If a shown tile has a shown ancestor, hide the descendant (avoid overlap).
    for (const t of [...show]) {
      let size = t.size * 2, i = t.i >> 1, j = t.j >> 1;
      while (size <= ROOT) {
        const a = this.tiles.get(this._key(size, i, j));
        if (a && show.has(a)) { show.delete(t); break; }
        size *= 2; i >>= 1; j >>= 1;
      }
    }
    let visible = 0, trees = 0, pending = 0;
    for (const t of this.tiles.values()) {
      if (t.mesh) {
        t.mesh.visible = show.has(t);
        if (t.mesh.visible) { visible++; trees += t.trees || 0; }
      }
      if (t.state === 'pending') pending++;
    }
    // Re-prioritise queued work by current distance, cancel tiles no longer wanted.
    for (const t of this.tiles.values()) {
      if (t.state === 'pending' && this.frame - t.lastWanted > 30) {
        t.cancel?.(); t.state = 'disposed'; this.tiles.delete(t.key);
      }
    }
    this._evict();
    this.stats = { tiles: this.tiles.size, visible, pending, trees };
  }

  _readyDescendants(size, i, j, out, depth) {
    if (depth <= 0 || size <= MIN_SIZE) return;
    const h = size / 2;
    for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const t = this.tiles.get(this._key(h, i * 2 + di, j * 2 + dj));
      if (t && t.state === 'ready') out.push(t);
      else this._readyDescendants(h, i * 2 + di, j * 2 + dj, out, depth - 1);
    }
  }

  _evict() {
    if (this.tiles.size < 700) return;
    const old = [...this.tiles.values()].filter((t) => t.state === 'ready' && !t.mesh.visible && this.frame - t.lastWanted > 120)
      .sort((a, b) => a.lastWanted - b.lastWanted);
    for (const t of old.slice(0, this.tiles.size - 600)) this._disposeTile(t);
  }

  _disposeTile(t) {
    if (t.mesh) {
      this.group.remove(t.mesh);
      t.mesh.geometry.dispose();
      for (const c of t.mesh.children) c.dispose?.();
    }
    t.state = 'disposed';
    this.tiles.delete(t.key);
  }

  /** Fraction (0..1) of currently desired leaves that are ready, for the loading screen. */
  readiness() {
    if (!this.desired.length) return 0;
    let ready = 0;
    for (const leaf of this.desired) {
      const t = this.tiles.get(this._key(leaf.size, leaf.i, leaf.j));
      if (t && t.state === 'ready') ready++;
    }
    return ready / this.desired.length;
  }

  dispose() {
    for (const t of [...this.tiles.values()]) { t.cancel?.(); this._disposeTile(t); }
    this.scene.remove(this.group);
    this.material.dispose();
    this.detailMap.dispose();
    this.treeMaterial.dispose();
  }
}

function makeTreeGeometries() {
  const trunk = (h, r) => {
    const g = new THREE.CylinderGeometry(r * 0.65, r, h, 6, 1, true);
    g.translate(0, h / 2, 0);
    return g;
  };
  // Conifer: three drooping tiers.
  const tier = (r, h, y) => new THREE.ConeGeometry(r, h, 9, 1, true).translate(0, y, 0);
  const conifer = mergeColored([
    [trunk(2.4, 0.4), 0x4a3422],
    [tier(3.3, 5.2, 4.4), 0x1f3d1d],
    [tier(2.6, 4.6, 6.6), 0x234520],
    [tier(1.8, 3.8, 8.8), 0x274b23],
  ]);
  // Broadleaf: a lumpy crown of three overlapping blobs.
  const blob = (r, x, y, z) => new THREE.IcosahedronGeometry(r, 1).scale(1, 0.85, 1).translate(x, y, z);
  const broad = mergeColored([
    [trunk(3.2, 0.45), 0x5a3f28],
    [blob(3.0, 0, 5.6, 0), 0x3b5f25],
    [blob(2.2, 1.4, 6.6, 0.6), 0x41682a],
    [blob(2.1, -1.2, 6.3, -0.8), 0x365a22],
  ]);
  return [conifer, broad].map((g) => {
    const s = smoothNormals(g, THREE.MathUtils.degToRad(70));
    g.dispose();
    return s;
  });
}
