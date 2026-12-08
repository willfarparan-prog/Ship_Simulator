import * as THREE from 'three';
import { DISTRICTS } from './places.js';
import { LAND_H } from './land.js';

// ---------------------------------------------------------------------------
// Plain buildings: boxes scattered over the land round each district centre,
// set back from the shore, on a street grid, not overlapping. Heights skew
// low with a few towers, as real skylines do. One instanced mesh per
// district, placed at its centre for float precision, hidden past the draw
// distance.
// ---------------------------------------------------------------------------

const PALETTE = [0xe9e6df, 0xd8d3c8, 0xf2efe8, 0xc9cfd3, 0xb8c4cc, 0xe8dcc8, 0xd9e2e4, 0xf0e4d4, 0xa9b6bf];
const SETBACK = 30; // m from the shore

function mulberry(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Buildings {
  constructor(scene, land) {
    this.group = new THREE.Group();
    this.group.name = 'buildings';
    scene.add(this.group);
    this.districts = [];
    this.footprints = []; // for the minimap: [x, z, halfW, halfD, angle]

    const box = new THREE.BoxGeometry(1, 1, 1);
    box.translate(0, 0.5, 0);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0.05 });
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const color = new THREE.Color();

    DISTRICTS.forEach((d, di) => {
      const rand = mulberry(1000 + di * 77);
      const placed = [];
      const taken = new Set();
      const grid = 40; // occupancy cells
      const angle = (rand() - 0.5) * 0.12; // streets run roughly north-south
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      for (let tries = 0; tries < d.n * 12 && placed.length < d.n; tries++) {
        // Denser toward the centre.
        const r = d.r * Math.sqrt(rand()) * (0.35 + 0.65 * rand());
        const a = rand() * Math.PI * 2;
        let lx = Math.cos(a) * r;
        let lz = Math.sin(a) * r;
        // Snap to blocks in the street-grid frame.
        const gx = Math.round((lx * ca + lz * sa) / 60) * 60 + (rand() - 0.5) * 14;
        const gz = Math.round((-lx * sa + lz * ca) / 60) * 60 + (rand() - 0.5) * 14;
        lx = gx * ca - gz * sa;
        lz = gx * sa + gz * ca;
        const cell = `${Math.round(lx / grid)},${Math.round(lz / grid)}`;
        if (taken.has(cell)) continue;
        const x = d.x + lx;
        const z = d.z + lz;
        if (!land.isLand(x, z) || land.distanceToCoast(x, z, SETBACK + 60) < SETBACK + 25) continue;
        taken.add(cell);
        const w = d.w[0] + (d.w[1] - d.w[0]) * rand();
        const depth = w * (0.6 + rand() * 0.8);
        // Height: skewed low, taller toward the centre.
        const centre = 1 - r / d.r;
        const t = Math.pow(rand(), 2.6 - 1.2 * centre);
        const h = d.h[0] + (d.h[1] - d.h[0]) * t;
        placed.push({ lx, lz, w, depth, h, c: PALETTE[Math.floor(rand() * PALETTE.length)] });
      }
      if (!placed.length) return;
      const mesh = new THREE.InstancedMesh(box, mat, placed.length);
      q.setFromAxisAngle(up, -angle);
      placed.forEach((b, i) => {
        m4.compose(new THREE.Vector3(b.lx, LAND_H - 0.5, b.lz), q, new THREE.Vector3(b.w, b.h + 0.5, b.depth));
        mesh.setMatrixAt(i, m4);
        mesh.setColorAt(i, color.setHex(b.c).multiplyScalar(0.9 + rand() * 0.1));
        this.footprints.push([d.x + b.lx, d.z + b.lz, b.w / 2, b.depth / 2, angle]);
      });
      mesh.computeBoundingSphere();
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.districts.push({ mesh, x: d.x, z: d.z, r: d.r + 100, count: placed.length });
    });
  }

  update(origin, camera, drawDistance, on = true) {
    const cx = origin.x + camera.position.x;
    const cz = origin.z + camera.position.z;
    for (const d of this.districts) {
      const vis = on && Math.hypot(d.x - cx, d.z - cz) - d.r < drawDistance;
      d.mesh.visible = vis;
      if (vis) d.mesh.position.set(d.x - origin.x, 0, d.z - origin.z);
    }
  }
}
