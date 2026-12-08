import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Drawing for the missions' piers (missions/pier.js holds the data): a
// concrete deck on piles, a run of black rubber fenders along the berth
// face, bollards, and white berth marks painted on the deck edge.
// Each pier is built round its own centre (small numbers for the GPU) and
// placed under the floating origin every frame.
// ---------------------------------------------------------------------------

const MATS = {};
const mat = (hex, o = {}) => (MATS[hex + JSON.stringify(o)] ||= new THREE.MeshStandardMaterial({ color: hex, roughness: 0.85, metalness: 0, ...o }));

export class PierView {
  constructor(scene, pier) {
    const berth = pier.berth;
    this.pier = pier;
    this.group = new THREE.Group();
    this.group.name = 'pier';
    scene.add(this.group);
    const c = pier.centre;
    const { along, out, deck } = pier;
    // Pier frame: local x along the face, local z out over the water.
    const yaw = Math.atan2(along.z, along.x);
    const frame = new THREE.Group();
    frame.rotation.y = -yaw;
    this.group.add(frame);
    this.frame = frame;
    const local = (x, z) => {
      const dx = x - c.x;
      const dz = z - c.z;
      return { a: dx * along.x + dz * along.z, o: dx * out.x + dz * out.z };
    };
    const box = (w, h, d, hex, a, y, o, m) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m ?? mat(hex));
      mesh.position.set(a, y, o);
      mesh.castShadow = mesh.receiveShadow = true;
      frame.add(mesh);
      return mesh;
    };
    const concrete = mat(0xb9b6ad);
    const pile = new THREE.CylinderGeometry(0.35, 0.35, 1, 10);
    const pileMat = mat(0x6f6b62);
    for (const b of pier.boxes) {
      const p = local(b.x, b.z);
      box(b.lenAlong, 0.8, b.lenOut, 0, p.a, deck - 0.4, p.o, concrete);
      // Piles about every 6 m under the deck.
      const na = Math.max(1, Math.round((b.lenAlong - 2) / 6));
      const no = Math.max(1, Math.round((b.lenOut - 2) / 6));
      for (let i = 0; i <= na; i++) {
        for (let k = 0; k <= no; k++) {
          const m = new THREE.Mesh(pile, pileMat);
          m.scale.y = 12;
          m.position.set(p.a + (i / na - 0.5) * (b.lenAlong - 2), deck - 6.8, p.o + (k / no - 0.5) * (b.lenOut - 2));
          frame.add(m);
        }
      }
    }
    // Fenders: black rubber cylinders hung along the face, 4 m apart.
    const face = local(pier.fenderRun.a.x, pier.fenderRun.a.z).o;
    const fA = local(pier.fenderRun.a.x, pier.fenderRun.a.z).a;
    const fB = local(pier.fenderRun.b.x, pier.fenderRun.b.z).a;
    const rubber = mat(0x151515, { roughness: 0.95 });
    const fenderGeo = new THREE.CylinderGeometry(0.45, 0.45, 2.2, 14);
    for (let a = Math.min(fA, fB); a <= Math.max(fA, fB) + 1e-6; a += 4) {
      const f = new THREE.Mesh(fenderGeo, rubber);
      f.position.set(a, deck - 1.3, face + 0.45);
      f.castShadow = true;
      frame.add(f);
    }
    // Timber rubbing strip along the deck edge.
    box(Math.abs(fB - fA), 0.3, 0.25, 0x5b4632, (fA + fB) / 2, deck - 0.25, face + 0.12);
    // Bollards.
    const bollard = new THREE.CylinderGeometry(0.22, 0.28, 0.55, 12);
    const iron = mat(0x2a2a2a, { roughness: 0.6, metalness: 0.4 });
    for (const b of pier.bollards) {
      const p = local(b.x, b.z);
      const m = new THREE.Mesh(bollard, iron);
      m.position.set(p.a, deck + 0.28, p.o);
      m.castShadow = true;
      frame.add(m);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.08, 12), iron);
      cap.position.set(p.a, deck + 0.58, p.o);
      frame.add(cap);
    }
    // Berth marks: white bars on the deck edge at each end of the berth,
    // and a yellow one at its middle.
    if (berth) {
      const mid = local(berth.x, berth.z).a;
      const white = mat(0xf4f4f0, { emissive: 0x222222 });
      for (const s of [-berth.length / 2, berth.length / 2]) box(0.4, 0.05, 1.6, 0, mid + s, deck + 0.03, face - 0.9, white);
      box(0.4, 0.05, 1.6, 0, mid, deck + 0.03, face - 0.9, mat(0xf2c21a, { emissive: 0x332200 }));
    }
    this.c = c;
  }

  update(origin) {
    this.group.position.set(this.c.x - origin.x, 0, this.c.z - origin.z);
  }

  dispose() {
    this.group.removeFromParent();
    this.group.traverse((o) => o.geometry?.dispose());
  }
}
