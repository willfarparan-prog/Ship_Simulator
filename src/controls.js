import * as THREE from 'three';

// Free-flying camera for exploring the open ocean.
//   Drag (or double-click for mouse-look) to look around
//   WASD move, Space/E up, Q/C down, Shift = fast, scroll = change speed

export class FlyControls {
  constructor(camera, dom) {
    this.camera = camera;
    this.dom = dom;
    this.yaw = 0;
    this.pitch = 0;
    this.speed = 15; // m/s
    this.enabled = true;
    this.keys = new Set();
    this.dragging = false;
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._v = new THREE.Vector3();

    const look = (dx, dy) => {
      this.yaw -= dx * 0.0025;
      this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.0025, -1.5, 1.5);
    };

    dom.addEventListener('mousedown', (e) => {
      if (e.button === 0) this.dragging = true;
    });
    window.addEventListener('mouseup', () => (this.dragging = false));
    window.addEventListener('mousemove', (e) => {
      if (!this.enabled) return;
      if (document.pointerLockElement === dom || this.dragging) look(e.movementX, e.movementY);
    });
    dom.addEventListener('dblclick', () => {
      if (!this.enabled) return;
      if (document.pointerLockElement === dom) document.exitPointerLock();
      else dom.requestPointerLock?.();
    });
    dom.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (!this.enabled) return;
        this.speed = THREE.MathUtils.clamp(this.speed * (e.deltaY > 0 ? 0.85 : 1.18), 1, 2000);
      },
      { passive: false },
    );

    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  /** Compass heading in degrees (0 = north = -Z). */
  setHeading(deg) {
    this.yaw = -THREE.MathUtils.degToRad(deg);
  }

  get heading() {
    return (((-THREE.MathUtils.radToDeg(this.yaw)) % 360) + 360) % 360;
  }

  /** Take over from wherever the camera is pointing now. */
  syncFromCamera() {
    const e = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.yaw = e.y;
    this.pitch = e.x;
  }

  update(dt) {
    if (!this.enabled) return;
    const k = this.keys;
    const fast = k.has('ShiftLeft') || k.has('ShiftRight') ? 6 : 1;
    const v = this._v.set(
      (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0),
      (k.has('Space') || k.has('KeyE') ? 1 : 0) - (k.has('KeyQ') || k.has('KeyC') ? 1 : 0),
      (k.has('KeyS') ? 1 : 0) - (k.has('KeyW') ? 1 : 0),
    );

    this._euler.set(this.pitch, this.yaw, 0);
    this.camera.quaternion.setFromEuler(this._euler);

    if (v.lengthSq() > 0) {
      v.normalize().multiplyScalar(this.speed * fast * dt);
      const up = v.y;
      v.y = 0;
      v.applyQuaternion(this.camera.quaternion);
      this.camera.position.add(v);
      this.camera.position.y += up;
    }
  }
}
