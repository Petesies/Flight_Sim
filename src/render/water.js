// Sea surface: a large translucent plane at sea level that follows the camera.
import * as THREE from 'three';

export class Water {
  constructor(scene) {
    const g = new THREE.PlaneGeometry(240000, 240000, 1, 1).rotateX(-Math.PI / 2);
    this.material = new THREE.MeshLambertMaterial({ color: 0x2f6f96, transparent: true, opacity: 0.86, depthWrite: true });
    this.material.polygonOffset = true;
    this.material.polygonOffsetFactor = 1;
    this.material.polygonOffsetUnits = 1;
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.name = 'water';
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }

  update(camPos, sky) {
    // Snap to a coarse grid so the plane never visibly slides.
    this.mesh.position.set(Math.round(camPos.x / 1000) * 1000, 0, Math.round(camPos.z / 1000) * 1000);
    const day = THREE.MathUtils.clamp((sky.elevation + 6) / 20, 0, 1);
    this.material.color.setRGB(0.07 + 0.12 * day, 0.13 + 0.28 * day, 0.2 + 0.4 * day);
  }
}
