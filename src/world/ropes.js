import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Drawing for ropes (sim/lines.js): mooring lines and towlines.
//
// Each rope is a chain of thin cylinders from end to end. A slack rope hangs
// in a curve deep enough to use up its extra length (a parabola of the same
// length as the line); a taut one runs straight. Its colour warms from
// rope-white through amber to red as the load nears its breaking load, so
// you can see a towline about to go.
// ---------------------------------------------------------------------------

const SEGS = 24;
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _p = new THREE.Vector3();
const _q = new THREE.Vector3();
const _prev = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _rot = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();
const COLD = new THREE.Color(0xe9e3d3);
const WARM = new THREE.Color(0xffa31a);
const HOT = new THREE.Color(0xff2a1a);

export class Ropes {
  constructor(scene) {
    this.scene = scene;
    this.items = new Map(); // line -> mesh
    this.geo = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true);
  }

  add(line, radius = 0.06) {
    if (this.items.has(line)) return;
    const mesh = new THREE.InstancedMesh(this.geo, new THREE.MeshStandardMaterial({ roughness: 0.9 }), SEGS);
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.userData.r = radius;
    this.scene.add(mesh);
    this.items.set(line, mesh);
  }

  remove(line) {
    const mesh = this.items.get(line);
    if (!mesh) return;
    mesh.removeFromParent();
    mesh.material.dispose();
    mesh.dispose();
    this.items.delete(line);
  }

  clear() {
    for (const line of [...this.items.keys()]) this.remove(line);
  }

  /** Every frame, after the boats are posed. */
  update(origin) {
    for (const [line, mesh] of this.items) {
      line.ends(_a, _b);
      _a.x -= origin.x;
      _a.z -= origin.z;
      _b.x -= origin.x;
      _b.z -= origin.z;
      const d = _a.distanceTo(_b);
      // Sag of a parabola whose length is the line's: L ~ d + 8 s^2 / (3 d).
      const extra = Math.max(0, line.length - d);
      const sag = Math.min(Math.sqrt((3 * d * extra) / 8), d * 0.6);
      const r = mesh.userData.r;
      const load = line.parted ? 0 : line.load;
      _c.copy(COLD).lerp(WARM, Math.min(1, load / 0.5));
      if (load > 0.5) _c.lerp(HOT, Math.min(1, (load - 0.5) / 0.4));
      mesh.material.color.copy(_c);
      for (let i = 0; i <= SEGS; i++) {
        const t = i / SEGS;
        _q.lerpVectors(_a, _b, t);
        _q.y -= 4 * sag * t * (1 - t);
        if (i > 0) {
          _s.subVectors(_q, _prev);
          const len = _s.length();
          _rot.setFromUnitVectors(_up, _s.multiplyScalar(1 / Math.max(len, 1e-6)));
          _p.addVectors(_prev, _q).multiplyScalar(0.5);
          _m.compose(_p, _rot, _s.set(r, len, r));
          mesh.setMatrixAt(i - 1, _m);
        }
        _prev.copy(_q);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
