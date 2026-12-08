import * as THREE from 'three';

// Cameras that ride with the selected boat.
//   chase  - orbits behind the boat; drag to swing around, scroll to zoom
//   bridge - from the helm / bridge, moving with the boat; drag to look around

const _v = new THREE.Vector3();
const _f = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');

export class CameraRig {
  constructor(camera, dom) {
    this.camera = camera;
    this.mode = 'chase';
    this.enabled = true;
    this.orbitYaw = 0; // around the boat, 0 = straight behind
    this.orbitPitch = 0.25;
    this.zoom = 1;
    this.lookYaw = 0; // bridge view
    this.lookPitch = -0.05;
    this.pitchFromHelm = true;
    this.dragging = false;
    this.snap = true;

    dom.addEventListener('mousedown', (e) => {
      if (e.button === 0) this.dragging = true;
    });
    window.addEventListener('mouseup', () => (this.dragging = false));
    window.addEventListener('mousemove', (e) => {
      if (!this.enabled || !this.dragging) return;
      if (this.mode === 'chase') {
        this.orbitYaw -= e.movementX * 0.004;
        this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + e.movementY * 0.003, -0.05, 1.4);
      } else {
        this.lookYaw -= e.movementX * 0.003;
        this.lookPitch = THREE.MathUtils.clamp(this.lookPitch - e.movementY * 0.003, -1.2, 1.2);
      }
    });
    dom.addEventListener(
      'wheel',
      (e) => {
        if (!this.enabled || this.mode !== 'chase') return;
        e.preventDefault();
        this.zoom = THREE.MathUtils.clamp(this.zoom * (e.deltaY > 0 ? 1.12 : 0.89), 0.15, 6);
      },
      { passive: false },
    );
  }

  /** Jump straight to the new view next frame (no smoothing). */
  reset() {
    this.snap = true;
    this.orbitYaw = 0;
    this.lookYaw = 0;
    this.lookPitch = -0.05;
    this.pitchFromHelm = true;
  }

  update(dt, vessel, ocean, origin) {
    const cam = this.camera;
    const def = vessel.def;
    vessel.body.updateMatrixWorld();

    if (this.mode === 'bridge') {
      // Each helm looks down a little at its instruments (cockpit/layouts.js).
      if (this.pitchFromHelm) {
        this.lookPitch = vessel.cockpit?.pitch ?? -0.05;
        this.pitchFromHelm = false;
      }
      cam.position.copy(vessel.eye).applyMatrix4(vessel.model.matrixWorld);
      _e.set(this.lookPitch, this.lookYaw, 0);
      cam.quaternion.copy(vessel.body.quaternion).multiply(_q.setFromEuler(_e));
      cam.near = 0.1;
      cam.updateProjectionMatrix();
      this.snap = false;
      return;
    }

    // Chase: follow the boat's heading (not its roll and pitch).
    _f.set(0, 0, -1).applyQuaternion(vessel.body.quaternion);
    _f.y = 0;
    _f.normalize();
    const yaw = Math.atan2(-_f.x, -_f.z) + this.orbitYaw;
    const dist = def.chase.dist * this.zoom;
    const pitch = this.orbitPitch + def.chase.height * 0.3;
    const target = _v.copy(vessel.body.position);
    target.y += def.chase.target;
    const desired = new THREE.Vector3(
      Math.sin(yaw) * Math.cos(pitch) * dist,
      Math.sin(pitch) * dist,
      Math.cos(yaw) * Math.cos(pitch) * dist,
    ).add(target);

    // Stay above the waves.
    const wh = ocean.sampleHeight(desired.x + origin.x, desired.z + origin.z);
    desired.y = Math.max(desired.y, wh + 1.5);

    if (this.snap) cam.position.copy(desired);
    else cam.position.lerp(desired, 1 - Math.exp(-dt * 5));
    cam.lookAt(target);
    this.snap = false;
  }
}
