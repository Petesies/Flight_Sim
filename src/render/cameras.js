// Camera modes: cockpit (mouse-look), chase, orbit, fly-by and tower.
import * as THREE from 'three';

export const VIEWS = ['cockpit', 'chase', 'orbit', 'flyby', 'tower'];
// Default cockpit head pose: about 10° nose-down so both the panel and the horizon are in view.
export const HEAD_PITCH = -0.18;
export const VIEW_LABELS = { cockpit: 'Cockpit', chase: 'Chase', orbit: 'Orbit', flyby: 'Fly-by', tower: 'Tower' };

const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');

export class CameraRig {
  constructor(camera, world) {
    this.camera = camera;
    this.world = world;
    this.view = 'cockpit';
    this.look = { yaw: 0, pitch: HEAD_PITCH }; // cockpit head (radians)
    this.orbit = { yaw: 0.6, pitch: 0.25, dist: 22 };
    this.chase = { yaw: 0, pitch: 0, dist: 1 };
    this.fov = { cockpit: 72, external: 60 };
    this.chasePos = null;
    this.flybyPoint = null;
    this.shake = 0;
  }

  setView(v) {
    this.view = v;
    this.flybyPoint = null;
    this.chasePos = null;
    if (v !== 'cockpit') this.look = { yaw: 0, pitch: HEAD_PITCH };
  }

  cycle(dir = 1) {
    const i = VIEWS.indexOf(this.view);
    this.setView(VIEWS[(i + dir + VIEWS.length) % VIEWS.length]);
    return this.view;
  }

  /** Mouse drag in pixels. */
  drag(dx, dy) {
    if (this.view === 'cockpit') {
      this.look.yaw = THREE.MathUtils.clamp(this.look.yaw - dx * 0.004, -2.6, 2.6);
      this.look.pitch = THREE.MathUtils.clamp(this.look.pitch - dy * 0.004, -1.2, 1.2);
    } else if (this.view === 'orbit' || this.view === 'chase') {
      const o = this.view === 'orbit' ? this.orbit : this.chase;
      o.yaw -= dx * 0.006;
      o.pitch = THREE.MathUtils.clamp(o.pitch + dy * 0.004, -0.6, 1.4);
    }
  }

  wheel(delta) {
    if (this.view === 'cockpit') this.fov.cockpit = THREE.MathUtils.clamp(this.fov.cockpit + delta * 0.03, 30, 100);
    else if (this.view === 'orbit') this.orbit.dist = THREE.MathUtils.clamp(this.orbit.dist * (1 + delta * 0.001), 8, 400);
    else if (this.view === 'chase') this.chase.dist = THREE.MathUtils.clamp(this.chase.dist * (1 + delta * 0.001), 0.5, 4);
    else this.fov.external = THREE.MathUtils.clamp(this.fov.external + delta * 0.03, 10, 90);
  }

  centre() {
    this.look = { yaw: 0, pitch: HEAD_PITCH };
    this.chase.yaw = 0; this.chase.pitch = 0;
  }

  /**
   * @param pos THREE.Vector3 world position of the aircraft (interpolated)
   * @param quat THREE.Quaternion body->world (interpolated)
   * @param state sim state
   * @param def aircraft definition
   */
  update(pos, quat, state, def, dt) {
    const cam = this.camera;
    const view = this.view;
    if (view === 'cockpit') {
      const eye = def.cockpit.eye;
      // Subtle g-load head sag and ground-roll shake.
      const sag = THREE.MathUtils.clamp((state.gLoad - 1) * -0.012, -0.06, 0.05);
      const rough = state.onGround ? Math.min(1, state.groundSpeed / 25) * (state.surface === 'grass' ? 0.012 : 0.004) : 0;
      this.shake = rough;
      _v.set(eye[0] + (Math.random() - 0.5) * rough, eye[1] + sag + (Math.random() - 0.5) * rough, eye[2]);
      cam.position.copy(_v.applyQuaternion(quat)).add(pos);
      _e.set(this.look.pitch, this.look.yaw, 0);
      cam.quaternion.copy(quat).multiply(_q.setFromEuler(_e));
      this._setLens(this.fov.cockpit, 0.05);
      return;
    }
    if (view === 'chase') {
      const h = THREE.MathUtils.degToRad(state.heading);
      const d = 17 * this.chase.dist * (def.id === 'swift' ? 1.3 : 1);
      const yaw = h + this.chase.yaw;
      const pitch = 0.12 + this.chase.pitch + THREE.MathUtils.degToRad(state.pitch) * 0.5;
      const target = _v.set(Math.sin(yaw) * -Math.cos(pitch) * d, Math.sin(pitch) * d + 2, Math.cos(yaw) * Math.cos(pitch) * d).add(pos);
      if (!this.chasePos) this.chasePos = target.clone();
      this.chasePos.lerp(target, 1 - Math.exp(-dt * 6));
      cam.position.copy(this.chasePos);
      this._clampAboveGround(cam.position, 1.5);
      cam.up.set(0, 1, 0);
      cam.lookAt(_v.set(0, 1.2, -6).applyQuaternion(quat).add(pos));
      this._setLens(this.fov.external, 0.3);
      return;
    }
    if (view === 'orbit') {
      const o = this.orbit;
      cam.position.set(Math.sin(o.yaw) * Math.cos(o.pitch) * o.dist, Math.sin(o.pitch) * o.dist, Math.cos(o.yaw) * Math.cos(o.pitch) * o.dist).add(pos);
      this._clampAboveGround(cam.position, 1.5);
      cam.up.set(0, 1, 0);
      cam.lookAt(pos);
      this._setLens(this.fov.external, 0.3);
      return;
    }
    if (view === 'tower') {
      const near = this.world.nearestAirport(pos.x, pos.z, 12000);
      if (near) {
        const ap = near.airport;
        // Tower sits on the apron side (see render/places.js); approximate its cab position.
        const side = ap.width / 2 + 109, along = Math.min(380, ap.length * 0.3) / 2 + 40;
        const hr = THREE.MathUtils.degToRad(ap.heading);
        const rx = Math.cos(hr), rz = Math.sin(hr); // right of runway heading
        const fx = Math.sin(hr), fz = -Math.cos(hr); // along heading
        cam.position.set(ap.x + rx * side - fx * along, ap.elevation + 26, ap.z + rz * side - fz * along);
        cam.up.set(0, 1, 0);
        cam.lookAt(pos);
        const dist = cam.position.distanceTo(pos);
        this._setLens(THREE.MathUtils.clamp(2 * Math.atan(40 / dist) * 57.3, 4, 60), 0.5);
        return;
      }
      // No airport nearby: fall through to fly-by.
    }
    // Fly-by: a fixed point ahead of the aircraft; jump ahead again once it has passed.
    const vel = state.velocity;
    const speed = Math.max(10, Math.hypot(vel.x, vel.y, vel.z));
    if (!this.flybyPoint || this.flybyPoint.distanceTo(pos) > Math.max(600, speed * 8) || this._passed(pos, vel)) {
      const dir = _v.set(vel.x, vel.y, vel.z).normalize();
      if (!Number.isFinite(dir.x) || dir.lengthSq() < 0.5) dir.set(0, 0, -1).applyQuaternion(quat);
      const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
      this.flybyPoint = pos.clone().addScaledVector(dir, speed * 4).addScaledVector(side, 25 + speed * 0.3);
      this.flybyPoint.y += 6;
      this._clampAboveGround(this.flybyPoint, 2);
    }
    cam.position.copy(this.flybyPoint);
    cam.up.set(0, 1, 0);
    cam.lookAt(pos);
    this._setLens(this.fov.external, 0.3);
  }

  _passed(pos, vel) {
    const to = _v.copy(this.flybyPoint).sub(pos);
    return to.dot(new THREE.Vector3(vel.x, vel.y, vel.z)) < -50 * 50;
  }

  _clampAboveGround(p, clearance) {
    const g = Math.max(this.world.heightAt(p.x, p.z), 0);
    if (p.y < g + clearance) p.y = g + clearance;
  }

  _setLens(fov, near) {
    const cam = this.camera;
    if (cam.fov !== fov || cam.near !== near) {
      cam.fov = fov;
      cam.near = near;
      cam.updateProjectionMatrix();
    }
  }
}
