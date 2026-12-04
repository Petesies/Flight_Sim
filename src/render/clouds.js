// Low-poly cumulus: instanced flat-shaded icosahedra placed by the core's deterministic cloudInCell().
import * as THREE from 'three';
import { cloudInCell, CLOUD_CELL } from '../core/world/features.js';

const MAX = 6000;

export class Clouds {
  constructor(scene, world, { cover = 0.35, radius = 30000 } = {}) {
    this.world = world;
    this.cover = cover;
    this.radius = radius;
    this.material = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, emissive: 0x222222 });
    this.mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), this.material, MAX);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.name = 'clouds';
    scene.add(this.mesh);
    this.anchorCell = null;
  }

  setCover(cover) { this.cover = cover; this.anchorCell = null; }

  update(camPos, sky) {
    const ci = Math.round(camPos.x / CLOUD_CELL), cj = Math.round(camPos.z / CLOUD_CELL);
    const key = `${ci},${cj}`;
    const night = THREE.MathUtils.clamp((sky.elevation + 8) / 16, 0.07, 1);
    this.material.color.setScalar(night);
    this.material.emissive.setScalar(0.12 * night);
    if (key === this.anchorCell) return;
    this.anchorCell = key;
    // Anchor the instanced mesh at the cell centre: instance offsets stay small.
    const ax = ci * CLOUD_CELL, az = cj * CLOUD_CELL;
    this.mesh.position.set(ax, 0, az);
    const r = Math.ceil(this.radius / CLOUD_CELL);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    let n = 0;
    if (this.cover > 0.001) {
      for (let i = ci - r; i <= ci + r && n < MAX; i++) {
        for (let j = cj - r; j <= cj + r && n < MAX; j++) {
          const c = cloudInCell(this.world, i, j, this.cover);
          if (!c) continue;
          for (const [dx, dy, dz, rad] of c.puffs) {
            if (n >= MAX) break;
            p.set(c.x + dx - ax, c.base + dy, c.z + dz - az);
            q.setFromEuler(new THREE.Euler(dx * 0.01, dz * 0.013, 0));
            s.set(rad, rad * 0.62, rad * 0.9);
            m.compose(p, q, s);
            this.mesh.setMatrixAt(n++, m);
          }
        }
      }
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
