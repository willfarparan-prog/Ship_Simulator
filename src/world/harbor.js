import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { segment, polyline } from './collision.js';
import { buildHull, edgePath } from '../vessels/hull.js';
import { wallMat, mat, GLOSS, CHROME, SEAT, roundedRect, offsetLoop, at, wallStrip, slab, add, rbox, tube, railing, mergeByMaterial } from '../vessels/parts.js';

// ---------------------------------------------------------------------------
// The harbour, in world metres. North is -Z, east is +X. Sea level is y = 0.
//
//            land / city / tank farm
//   ===========================================  quay line z = -1150
//   | marina |   container terminal   | tug | oil jetty |
//   |                                                   |
//   |                 harbour basin                     |
//   |                                                   |
//   ======================      ========================  breakwaters z = -300
//                          entrance
//                    G  ·  channel  ·  R    (red right returning)
//                    G               R
//                         open sea
// ---------------------------------------------------------------------------

export const LAYOUT = {
  quayZ: -1150,
  portHalfX: 1300,
  bwZ: -300, // breakwater outer arm
  bwX: 1200, // breakwater side arms
  gap: 180, // entrance half width
};

// --- Terrain ---------------------------------------------------------------

function hash(ix, iz) {
  let h = (ix * 374761393 + iz * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz);
  const b = hash(ix + 1, iz);
  const c = hash(ix, iz + 1);
  const d = hash(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}
function fbm(x, z) {
  return vnoise(x, z) * 0.55 + vnoise(x * 2.1, z * 2.1) * 0.3 + vnoise(x * 4.3, z * 4.3) * 0.15;
}
const smooth = (e0, e1, x) => {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
};

/** Shoreline: straight quay inside the port, a wandering beach outside. */
export function coastZ(x) {
  const t = smooth(LAYOUT.portHalfX, LAYOUT.portHalfX + 700, Math.abs(x));
  return LAYOUT.quayZ + t * (-80 + 140 * Math.sin(x / 1100) + 60 * Math.sin(x / 430 + 1.3));
}

/** Ground height at world (x, z). Below zero is sea floor. */
export function groundHeight(x, z) {
  const d = coastZ(x) - z; // metres inland
  const port = 1 - smooth(LAYOUT.portHalfX, LAYOUT.portHalfX + 200, Math.abs(x));
  const hills = Math.pow(fbm(x / 1400, z / 1400), 1.6) * 140 * smooth(300, 2500, d);
  if (port > 0.5 && d < 900) {
    // Flat paved port. The terrain steps down behind the quay wall mesh.
    return d > 30 ? 3 + hills * smooth(700, 900, d) : -18;
  }
  if (d < 0) return Math.max(-25, -1 + d * 0.06);
  const beach = Math.min(d * 0.05, 3.5);
  return beach + hills + fbm(x / 120, z / 120) * 2 * smooth(60, 300, d);
}

function buildTerrain() {
  const x0 = -7000;
  const x1 = 7000;
  const z0 = -7000;
  const z1 = -700;
  const cell = 25;
  const nx = Math.round((x1 - x0) / cell) + 1;
  const nz = Math.round((z1 - z0) / cell) + 1;
  const pos = new Float32Array(nx * nz * 3);
  const col = new Float32Array(nx * nz * 3);
  const c = new THREE.Color();
  const sand = new THREE.Color(0xdccb9c);
  const wet = new THREE.Color(0xa8946a);
  const grass = new THREE.Color(0x5d7a3a);
  const dry = new THREE.Color(0x8a8c55);
  const rock = new THREE.Color(0x7d766b);
  const pave = new THREE.Color(0x77787a);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = x0 + i * cell;
      const z = z0 + j * cell;
      const h = groundHeight(x, z);
      const k = j * nx + i;
      pos[k * 3] = x;
      pos[k * 3 + 1] = h;
      pos[k * 3 + 2] = z;
      const d = coastZ(x) - z;
      const inPort = Math.abs(x) < LAYOUT.portHalfX + 60 && d < 800;
      if (inPort && h > 1) c.copy(pave);
      else if (h < 0.4) c.copy(wet);
      else if (d < 160) c.copy(sand);
      else c.copy(grass).lerp(dry, fbm(x / 300, z / 300)).lerp(rock, smooth(60, 140, h));
      col[k * 3] = c.r;
      col[k * 3 + 1] = c.g;
      col[k * 3 + 2] = c.b;
    }
  }
  const idx = [];
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      idx.push(a, a + nx, a + 1, a + 1, a + nx, a + nx + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }));
  mesh.receiveShadow = false;
  return mesh;
}

// --- Static geometry batching -----------------------------------------------

/** Collects simple shapes and merges them into one mesh per material. */
class Builder {
  constructor() {
    this.buckets = new Map();
    this.m = new THREE.Matrix4();
    this.q = new THREE.Quaternion();
    this.e = new THREE.Euler();
  }
  add(geo, color, opts = {}) {
    const key = color + JSON.stringify(opts);
    if (!this.buckets.has(key)) this.buckets.set(key, { color, opts, geos: [] });
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array((g.attributes.position.count) * 2), 2));
    if (!g.attributes.normal) g.computeVertexNormals();
    this.buckets.get(key).geos.push(g);
  }
  place(geo, x, y, z, rx = 0, ry = 0, rz = 0) {
    this.m.compose(new THREE.Vector3(x, y, z), this.q.setFromEuler(this.e.set(rx, ry, rz)), new THREE.Vector3(1, 1, 1));
    return geo.applyMatrix4(this.m);
  }
  /** Box with its bottom at y. */
  box(w, h, l, color, x, y, z, ry = 0, opts) {
    this.add(this.place(new THREE.BoxGeometry(w, h, l), x, y + h / 2, z, 0, ry), color, opts);
  }
  /** Vertical cylinder (or cone) with its bottom at y. */
  cyl(rTop, rBot, h, color, x, y, z, seg = 16, opts) {
    this.add(this.place(new THREE.CylinderGeometry(rTop, rBot, h, seg), x, y + h / 2, z), color, opts);
  }
  /** Beam between two points. */
  beam(a, b, size, color, opts) {
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    const geo = new THREE.BoxGeometry(size, size, len);
    const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
    const look = new THREE.Matrix4().lookAt(a, b, new THREE.Vector3(0, 1, 0));
    if (Math.abs(dir.clone().normalize().y) > 0.999) look.lookAt(a, b, new THREE.Vector3(1, 0, 0));
    geo.applyMatrix4(look);
    geo.translate(mid.x, mid.y, mid.z);
    this.add(geo, color, opts);
  }
  build(parent) {
    for (const { color, opts, geos } of this.buckets.values()) {
      const merged = mergeGeometries(geos);
      const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.1, ...opts });
      parent.add(new THREE.Mesh(merged, mat));
    }
  }
}

// --- Breakwaters ---------------------------------------------------------------

const WEST_BW = [
  [-LAYOUT.bwX, LAYOUT.quayZ],
  [-LAYOUT.bwX, LAYOUT.bwZ],
  [-LAYOUT.gap, LAYOUT.bwZ],
];
const EAST_BW = [
  [LAYOUT.bwX, LAYOUT.quayZ],
  [LAYOUT.bwX, LAYOUT.bwZ],
  [LAYOUT.gap, LAYOUT.bwZ],
];
const BW_R = 14;

/** Rubble-mound prism along a segment: trapezoid, crest +4.5 m. */
function moundSegment(b, a, c) {
  const dx = c[0] - a[0];
  const dz = c[1] - a[1];
  const len = Math.hypot(dx, dz);
  const ux = dx / len;
  const uz = dz / len;
  const nx = -uz;
  const nz = ux;
  const ext = 16; // overlap the corners
  const sx = a[0] - ux * ext;
  const sz = a[1] - uz * ext;
  const ex = c[0] + ux * ext;
  const ez = c[1] + uz * ext;
  const prof = [
    [-30, -14],
    [-7, 4.5],
    [7, 4.5],
    [30, -14],
  ];
  const pos = [];
  for (let k = 0; k < 3; k++) {
    const [o0, y0] = prof[k];
    const [o1, y1] = prof[k + 1];
    const p = (px, pz, o, y) => [px + nx * o, y, pz + nz * o];
    const A = p(sx, sz, o0, y0);
    const B = p(sx, sz, o1, y1);
    const C = p(ex, ez, o0, y0);
    const D = p(ex, ez, o1, y1);
    pos.push(...A, ...C, ...B, ...B, ...C, ...D);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  b.add(geo, 0x8a857c, { roughness: 1, side: THREE.DoubleSide });
  // Concrete cap along the crest.
  b.add(
    (() => {
      const g = new THREE.BoxGeometry(10, 1.2, len + 2 * ext);
      g.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.atan2(ux, uz)));
      g.translate((sx + ex) / 2, 4.5 + 0.6, (sz + ez) / 2);
      return g;
    })(),
    0xb4b0a6,
  );
}

function rockField(lines) {
  const rand = mulberry(11);
  const tf = [];
  for (const pts of lines) {
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      const ux = (bx - ax) / len;
      const uz = (bz - az) / len;
      for (let t = 0; t < len; t += 3.2) {
        for (const side of [-1, 1]) {
          for (const off of [8.5, 12.5, 16]) {
            const o = side * (off + rand() * 2);
            const y = 4.5 - (off - 7) * (18.5 / 23) + rand() * 0.8;
            tf.push([ax + ux * t + -uz * o, y, az + uz * t + ux * o, 1.3 + rand() * 1.6, rand()]);
          }
        }
      }
    }
  }
  const im = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(1, 0),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true }),
    tf.length,
  );
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const c = new THREE.Color();
  tf.forEach(([x, y, z, s, r], i) => {
    q.setFromEuler(e.set(r * 6, r * 9, r * 4));
    m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(s * 1.3, s, s * 1.1));
    im.setMatrixAt(i, m);
    im.setColorAt(i, c.setHSL(0.08, 0.05 + r * 0.06, 0.38 + r * 0.18));
  });
  return im;
}

function mulberry(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Port structures ----------------------------------------------------------------

function quay(b) {
  const { quayZ, portHalfX } = LAYOUT;
  // Quay wall and apron.
  b.box(portHalfX * 2, 21, 50, 0x9c9a93, 0, -18, quayZ - 25);
  b.box(portHalfX * 2, 0.08, 0.6, 0xe8c21a, 0, 3.0, quayZ - 2); // safety line
  for (let x = -portHalfX + 15; x < portHalfX; x += 30) {
    b.cyl(0.35, 0.45, 0.9, 0x2b2b2b, x, 3, quayZ - 1.2, 10); // bollards
    b.box(2.2, 2.4, 0.6, 0x141414, x + 15, 0.4, quayZ + 0.3); // fenders
  }
}

function stsCrane(b, x) {
  const z0 = LAYOUT.quayZ - 6; // waterside rail
  const z1 = z0 - 30; // landside rail
  const blue = 0x2d68b0;
  const white = 0xeeeeea;
  for (const lz of [z0, z1]) {
    for (const lx of [-9, 9]) {
      b.box(1.8, 44, 1.8, blue, x + lx, 3, lz);
      b.box(3, 2, 6, 0x333333, x + lx, 3, lz);
    }
    b.box(20, 2.5, 2, blue, x, 30, lz);
  }
  for (const lx of [-9, 9]) b.box(2, 2.5, 32, blue, x + lx, 44, (z0 + z1) / 2);
  // Boom out over the water, back-reach over the yard.
  b.box(4, 4, 125, white, x, 47, z0 + 24.5); // ~80 m outreach over the water
  // A-frame and stays.
  for (const lx of [-7, 7]) {
    b.beam(new THREE.Vector3(x + lx, 48, z1), new THREE.Vector3(x, 75, z0 - 15), 1.2, white);
    b.beam(new THREE.Vector3(x + lx, 48, z0), new THREE.Vector3(x, 75, z0 - 15), 1.2, white);
  }
  b.beam(new THREE.Vector3(x, 75, z0 - 15), new THREE.Vector3(x, 50, z0 + 62), 0.5, 0x444444);
  b.beam(new THREE.Vector3(x, 75, z0 - 15), new THREE.Vector3(x, 50, z0 + 25), 0.5, 0x444444);
  b.box(8, 5, 12, white, x, 51, z1 - 2); // machinery house
  b.box(5, 3, 7, 0x333333, x, 43, z0 + 20); // trolley + cab
  b.box(3.4, 1.6, 2.6, 0x1b2a38, x, 42, z0 + 20, 0, { metalness: 0.6, roughness: 0.2 });
}

function containerYard(group) {
  const rand = mulberry(21);
  // Shipping-line colours, roughly in proportion to how often you see them.
  const palette = [
    0x1d4f91, 0x1d4f91, 0x2b6cb0, 0x0f3b6e, 0xb03a2e, 0xb03a2e, 0xd35400, 0x7f8c8d, 0x7f8c8d, 0xd6d2c4, 0xd6d2c4,
    0x2e7d4f, 0x6d3b2a, 0xc9a227, 0x135e6b, 0x4a4f55, 0x4a4f55, 0x8e2c48,
  ];
  const slots = [];
  for (let bx = -930; bx <= 120; bx += 70) {
    for (let bz = LAYOUT.quayZ - 70; bz >= LAYOUT.quayZ - 420; bz -= 36) {
      for (let cx = 0; cx < 5; cx++) {
        for (let r = 0; r < 6; r++) {
          const tiers = Math.floor(rand() * 4.6);
          for (let t = 0; t < tiers; t++) slots.push([bx + cx * 12.5, 3 + t * 2.6, bz - r * 2.55]);
        }
      }
    }
  }
  const im = new THREE.InstancedMesh(
    new THREE.BoxGeometry(12.19, 2.59, 2.44),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7 }),
    slots.length,
  );
  const m = new THREE.Matrix4();
  const c = new THREE.Color();
  slots.forEach(([x, y, z], i) => {
    im.setMatrixAt(i, m.makeTranslation(x, y + 1.3, z));
    im.setColorAt(i, c.setHex(palette[Math.floor(rand() * palette.length)]).multiplyScalar(0.85 + rand() * 0.2));
  });
  group.add(im);
}

function terminalBuildings(b) {
  // Warehouses, gate, light towers.
  for (const [x, z, w, l] of [
    [-700, -1640, 160, 60],
    [-450, -1650, 120, 70],
    [-150, -1640, 180, 60],
  ]) {
    b.box(w, 14, l, 0xd9d6cc, x, 3, z);
    b.box(w + 2, 1, l + 2, 0x4f6f8f, x, 17, z);
  }
  b.box(30, 18, 20, 0xf0efe8, 150, 3, -1240); // port office
  b.box(30.4, 1.4, 20.4, 0x1c2a36, 150, 15, -1240, 0, { metalness: 0.6, roughness: 0.2 });
  for (let x = -900; x <= 150; x += 150) {
    for (const z of [-1290, -1500]) {
      b.cyl(0.4, 0.6, 35, 0x9a9a9a, x, 3, z, 8);
      b.box(4, 1.2, 2, 0xdddddd, x, 38, z);
    }
  }
}

function oilTerminal(b) {
  const x = 750;
  const top = 5.5;
  // Trestle on piles out to the loading platform.
  b.box(10, 1.2, 270, 0xa7a49c, x, top - 1.2, -1015);
  for (const px of [-2.5, 0, 2.5]) b.add(b.place(new THREE.CylinderGeometry(0.4, 0.4, 268, 10), x + px, top + 0.6, -1015, Math.PI / 2), 0xc9c7bd);
  for (let z = -1140; z >= -890; z -= 25) for (const px of [-4, 4]) b.cyl(0.7, 0.7, 20, 0x6d6a63, x + px, -15, z, 10);
  // Loading platform with arms.
  b.box(100, 2, 28, 0xa7a49c, x, top - 2, -876);
  for (let px = -45; px <= 45; px += 15) for (const pz of [-888, -864]) b.cyl(0.9, 0.9, 20, 0x6d6a63, x + px, -16, pz, 10);
  for (const ax of [-20, 0, 20]) {
    b.box(1.2, 14, 1.2, 0xf2c200, x + ax, top, -870);
    b.beam(new THREE.Vector3(x + ax, top + 14, -870), new THREE.Vector3(x + ax, top + 6, -861), 0.8, 0xf2c200);
  }
  b.box(14, 4, 8, 0xe9e9e4, x + 38, top, -882); // control house
  // Breasting and mooring dolphins with catwalks and fenders.
  for (const dx of [-120, 120, -190, 190]) {
    const dz = Math.abs(dx) > 150 ? -880 : -870;
    b.box(12, 4, 12, 0xa7a49c, x + dx, top - 4, dz);
    for (const ox of [-4, 4]) for (const oz of [-4, 4]) b.cyl(0.6, 0.6, 18, 0x6d6a63, x + dx + ox, -16, dz + oz, 8);
    if (Math.abs(dx) < 150) b.box(10, 5, 1.2, 0x141414, x + dx, 0, dz + 6.6);
    b.box(Math.abs(dx) - 50, 0.4, 1.5, 0xd0cec4, x + Math.sign(dx) * (Math.abs(dx) + 50) / 2, top, dz);
  }
  // Tank farm ashore.
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const tx = 860 + i * 62;
      const tz = -1300 - j * 62;
      b.cyl(22, 22, 16, 0xecebe5, tx, 3, tz, 40);
      b.cyl(4, 22.2, 2.5, 0xc9c8c0, tx, 19, tz, 40);
    }
  }
  b.box(200, 1.5, 3, 0xb0ada4, 922, 3, -1262);
  b.box(200, 1.5, 3, 0xb0ada4, 922, 3, -1462);
  // Pipeline from the jetty root to the tanks.
  b.box(2, 1.2, 120, 0xc9c7bd, x, 3, -1210);
}

function tugPier(b) {
  b.box(10, 1.2, 92, 0xa7a49c, 400, 2.6, -1104);
  for (let z = -1150; z <= -1060; z += 15) for (const px of [-4, 4]) b.cyl(0.5, 0.5, 18, 0x6d6a63, 400 + px, -15, z, 8);
  for (let z = -1140; z <= -1065; z += 12) b.cyl(0.9, 0.9, 0.6, 0x111111, 405.4, 1.2, z, 12); // tyre fenders
  b.box(16, 6, 10, 0xd8d3c4, 380, 3, -1185); // tug company office
}

function lighthouse(b, lights, x, z, color, hex) {
  b.cyl(9, 12, 3, 0xb4b0a6, x, 4.5, z, 24);
  b.cyl(2.2, 2.8, 14, color, x, 7.5, z, 20);
  b.cyl(3.2, 3.2, 0.4, 0x333333, x, 21.5, z, 20); // gallery
  b.cyl(1.4, 1.4, 2.4, 0x223344, x, 21.9, z, 16, { metalness: 0.6, roughness: 0.1 });
  b.cyl(0.1, 1.8, 1.2, 0x333333, x, 24.3, z, 16);
  const lamp = new THREE.Mesh(
    new THREE.SphereGeometry(0.9, 12, 8),
    new THREE.MeshStandardMaterial({ color: 0x111111, emissive: hex, emissiveIntensity: 0 }),
  );
  lamp.position.set(x, 23.1, z);
  lights.push(lamp);
  return lamp;
}

// --- Marina --------------------------------------------------------------------

const MARINA = {
  rowA: -1100, // main pontoon, fingers to the south
  rowB: -1040, // main pontoon, fingers both sides
  x0: -1182,
  x1: -1000,
  pitch: 7,
};

function marina(b, obstacles) {
  const { rowA, rowB, x0, x1, pitch } = MARINA;
  const deck = 0x9b8563;
  for (const z of [rowA, rowB]) {
    b.box(x1 - x0, 0.6, 3, deck, (x0 + x1) / 2, 0.2, z);
    obstacles.push(segment(x0, z, x1, z, 1.6, 'pontoon'));
  }
  const fingers = [];
  for (let x = x0 + 2; x <= x1; x += pitch) {
    for (const [z, dir] of [
      [rowA, 1],
      [rowB, -1],
      [rowB, 1],
    ]) {
      const z1 = z + dir * 16;
      b.box(1, 0.5, 16, deck, x, 0.2, (z + z1) / 2);
      obstacles.push(segment(x, z + dir * 1.5, x, z1, 0.6, 'pontoon'));
      fingers.push({ x, z, dir });
      b.cyl(0.2, 0.2, 1, 0xdddddd, x, 0.7, z1, 6); // pile cap
    }
  }
  // Gangways to the quay.
  for (const gx of [-1120, -1060]) b.box(2, 0.4, 50, deck, gx, 1.2, (rowA + LAYOUT.quayZ) / 2 - 0, 0);
  b.box(2, 0.4, Math.abs(rowA - rowB) - 3, deck, -1080, 0.25, (rowA + rowB) / 2);
  obstacles.push(segment(-1080, rowA, -1080, rowB, 1.2, 'pontoon'));
  b.box(40, 7, 18, 0xf4efe4, -1150, 3, -1175); // marina office
  b.box(40.4, 0.8, 18.4, 0x3aa0a8, -1150, 10, -1175);
  return fingers;
}

const YACHT_COLORS = [0xffffff, 0xf4f4f0, 0xffffff, 0x1d2b44, 0xffffff];

function cruiserSpec(L) {
  const B = L * 0.31;
  return {
    L,
    B,
    T: 0.9,
    stations: 28,
    profilePoints: 10,
    halfWidth: (s) => (s < 0.4 ? (B / 2) * Math.pow(1 - (1 - s / 0.4) ** 2, 0.6) : (B / 2) * (1 - 0.08 * ((s - 0.4) / 0.6))),
    keel: (s) => (s < 0.3 ? 0.9 * (1 - s / 0.3) ** 1.5 : 0),
    deck: (s) => 1.9 + 0.35 * (1 - s),
    section: () => ({ type: 'chine', deadrise: 0.33, chine: 0.82 }),
    colorAt: null,
  };
}

const yachtMats = new Map();
function yachtMat(key, make) {
  if (!yachtMats.has(key)) yachtMats.set(key, make());
  return yachtMats.get(key);
}

/**
 * A moored motor yacht: smooth hull, a raked cabin with wraparound glazing,
 * a hardtop over the cockpit, stainless bow rail, swim platform, and a
 * flybridge on the bigger ones.
 */
function makeYacht(L, hullHex, rand) {
  const spec = cruiserSpec(L);
  const dark = hullHex !== 0xffffff && hullHex !== 0xf4f4f0;
  spec.colorAt = (c, y, s, deck) => {
    if (y < 0.75) c.setHex(0x1e2a3a);
    else if (y > deck - 0.35 && y < deck - 0.2) c.setHex(dark ? 0xffffff : 0x1d3a6b);
    else c.setHex(hullHex);
  };
  const g = new THREE.Group();
  const { shell, deck } = buildHull(spec);
  const hullM = new THREE.Mesh(
    shell,
    yachtMat('hull', () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25, metalness: 0.05, side: THREE.DoubleSide })),
  );
  const deckM = new THREE.Mesh(deck, yachtMat('deck', () => new THREE.MeshStandardMaterial({ color: 0xb48c5c, roughness: 0.8, side: THREE.DoubleSide })));
  hullM.userData.noMerge = deckM.userData.noMerge = true;
  g.add(hullM, deckM);

  const B = spec.B;
  const deckAt = (z) => spec.deck((z + L / 2) / L);
  const WHITE_Y = 0xf6f6f4;

  // Cabin: tapered, raked-back sides with a continuous band of tinted glass.
  const cl = L * 0.44;
  const cz = -L * 0.04;
  const cabin = roundedRect(B * 0.76, cl, 0.6, { cz, taper: 0.32, bulge: B * 0.12, segs: 6 });
  const y0 = deckAt(cz) - 0.05;
  const ch = 1.15 + L * 0.02;
  add(g, wallStrip(at(cabin, y0), ch, { flare: -0.2, pitch: 3 }), wallMat('band', WHITE_Y, { glassHex: 0x0d151c }));
  const roofLine = offsetLoop(cabin, -0.2);
  slab(g, offsetLoop(roofLine, 0.1), y0 + ch, 0.12, WHITE_Y, GLOSS);
  // Hardtop over the cockpit, on two posts.
  const back = cz + cl / 2;
  const ht = L * 0.14;
  const hw = B * 0.36;
  slab(g, [[-hw, back - 0.4], [hw, back - 0.4], [hw * 0.95, back + ht], [-hw * 0.95, back + ht]], y0 + ch, 0.12, WHITE_Y, GLOSS);
  for (const sx of [-1, 1]) tube(g, [[sx * hw * 0.9, deckAt(back + ht) , back + ht - 0.2], [sx * hw * 0.9, y0 + ch, back + ht - 0.25]], 0.05, 0xdedede, CHROME);
  // Cockpit seating.
  rbox(g, B * 0.62, 0.42, 0.55, 0.08, 0xf2efe6, 0, deckAt(L / 2 - 1), L / 2 - 1.05, SEAT);

  // Flybridge on the bigger boats.
  if (L > 12 && rand() > 0.3) {
    const fz = cz + cl * 0.12;
    const fly = roundedRect(B * 0.6, cl * 0.62, 0.5, { cz: fz, taper: 0.2 });
    const fy = y0 + ch + 0.12;
    add(g, wallStrip(at(fly, fy), 0.55, { flare: 0.05, pitch: 3 }), wallMat('plain', WHITE_Y));
    slab(g, fly, fy + 0.15, 0.06, 0xd8d4c8, SEAT);
    railing(g, at(offsetLoop(fly, -0.05), fy + 0.55), { closed: true, h: 0.35, spacing: 1.2, r: 0.02, color: 0xdedede, mid: false, opts: CHROME });
    rbox(g, B * 0.42, 0.38, 0.5, 0.08, 0xf2efe6, 0, fy + 0.15, fz + cl * 0.18, SEAT);
    // Radar arch.
    const az = fz + cl * 0.31 - 0.3;
    tube(g, [[-B * 0.28, fy + 0.5, az], [-B * 0.22, fy + 1.4, az + 0.25], [B * 0.22, fy + 1.4, az + 0.25], [B * 0.28, fy + 0.5, az]], 0.09, WHITE_Y, GLOSS, { smooth: true });
    rbox(g, 0.9, 0.12, 0.3, 0.05, 0x222222, 0, fy + 1.5, az + 0.25, GLOSS);
  }

  // Stainless bow rail and a teak swim platform.
  for (const side of [-1, 1]) {
    railing(g, edgePath(spec, 0.04, 0.42, side, 0.1, 0, 10), { h: 0.6, spacing: 1.1, r: 0.018, color: 0xdedede, mid: false, opts: CHROME });
  }
  slab(g, [[-B * 0.42, L / 2 - 0.05], [B * 0.42, L / 2 - 0.05], [B * 0.42, L / 2 + 0.9], [-B * 0.42, L / 2 + 0.9]], 1.05, 0.09, 0xb48c5c, { roughness: 0.8 });

  mergeByMaterial(g);
  g.userData.T = spec.T;
  return g;
}

// --- City skyline -------------------------------------------------------------------

function windowTexture() {
  const cv = document.createElement('canvas');
  cv.width = 64;
  cv.height = 64;
  const g = cv.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#3c5266';
  g.fillRect(10, 14, 44, 34);
  g.fillStyle = 'rgba(255,255,255,0.25)';
  g.fillRect(10, 14, 44, 6);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function skyline() {
  const rand = mulberry(5);
  const pastel = [0xffffff, 0xf7d4dc, 0xbfe9e4, 0xfbe0bf, 0xf3efe4, 0xcfe0f4, 0xffffff, 0xe9e2f5];
  const glassy = [0x9fb7c9, 0x7e98ad, 0xb9c6cf];
  const geos = [];
  const add = (x, z, w, d, h, hex) => {
    const base = groundHeight(x, z) - 1;
    const geo = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    // Scale UVs so windows are ~4 m wide and 3.5 m per floor; roofs plain.
    const uv = geo.attributes.uv;
    const nrm = geo.attributes.normal;
    for (let i = 0; i < uv.count; i++) {
      if (Math.abs(nrm.getY(i)) > 0.5) uv.setXY(i, 0.02, 0.02);
      else uv.setXY(i, uv.getX(i) * ((Math.abs(nrm.getX(i)) > 0.5 ? d : w) / 4), uv.getY(i) * (h / 3.5));
    }
    geo.translate(x, base + h / 2, z);
    const c = new THREE.Color(hex);
    const col = new Float32Array(uv.count * 3);
    for (let i = 0; i < uv.count; i++) col.set([c.r, c.g, c.b], i * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geos.push(geo);
  };
  // Downtown west of the port: tallest in the middle.
  for (let x = -5200; x < -1650; x += 70) {
    for (let z = -1500; z > -3600; z -= 70) {
      if (coastZ(x) - z < 180 || rand() < 0.35) continue;
      const centre = Math.exp(-(((x + 3000) / 1300) ** 2) - (((z + 2000) / 900) ** 2));
      const h = 12 + rand() * 30 + centre * (60 + rand() * 140);
      const w = 22 + rand() * 30;
      const d = 22 + rand() * 30;
      const hex = h > 90 && rand() < 0.6 ? glassy[Math.floor(rand() * 3)] : pastel[Math.floor(rand() * pastel.length)];
      add(x + (rand() - 0.5) * 20, z + (rand() - 0.5) * 20, w, d, h, hex);
    }
  }
  // Beachfront hotels east of the port.
  for (let x = 1750; x < 5600; x += 95) {
    if (rand() < 0.2) continue;
    const z = coastZ(x) - 170 - rand() * 60;
    add(x, z, 30 + rand() * 25, 18 + rand() * 10, 25 + rand() * 70, pastel[Math.floor(rand() * pastel.length)]);
  }
  const mat = new THREE.MeshStandardMaterial({ map: windowTexture(), vertexColors: true, roughness: 0.6, metalness: 0.05 });
  return new THREE.Mesh(mergeGeometries(geos), mat);
}

// --- Shelter map -----------------------------------------------------------------------

/**
 * How much swell reaches each spot. Open sea = 1. Inside the basin, solve
 * Laplace's equation with the entrance held at 1 and the walls at 0, which
 * gives a smooth fall-off from the mouth to the quiet back corners.
 */
function buildShelter(obstacles) {
  const minX = -2000;
  const minZ = -1500;
  const sizeX = 4000;
  const sizeZ = 2400;
  const W = 320;
  const H = 192;
  const cx = sizeX / W;
  const cz = sizeZ / H;
  const solid = new Uint8Array(W * H);
  const basin = new Uint8Array(W * H);
  const walls = obstacles.filter((o) => o.kind === 'wall');
  const inBox = (x, z) => Math.abs(x) < LAYOUT.bwX + 20 && z > LAYOUT.quayZ - 20 && z < LAYOUT.bwZ + 20;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const x = minX + (i + 0.5) * cx;
      const z = minZ + (j + 0.5) * cz;
      let s = groundHeight(x, z) > -0.5;
      if (!s) {
        for (const o of walls) {
          const dx = o.bx - o.ax;
          const dz = o.bz - o.az;
          const t = Math.min(Math.max(((x - o.ax) * dx + (z - o.az) * dz) / (dx * dx + dz * dz), 0), 1);
          if (Math.hypot(x - (o.ax + dx * t), z - (o.az + dz * t)) < o.r + 6) {
            s = true;
            break;
          }
        }
      }
      solid[j * W + i] = s ? 1 : 0;
      basin[j * W + i] = !s && Math.abs(x) < LAYOUT.bwX && z > LAYOUT.quayZ && z < LAYOUT.bwZ ? 1 : 0;
    }
  }
  const v = new Float32Array(W * H).fill(1);
  for (let k = 0; k < W * H; k++) if (solid[k]) v[k] = 0;
  // Successive over-relaxation, basin cells only.
  for (let it = 0; it < 400; it++) {
    for (let j = 1; j < H - 1; j++) {
      for (let i = 1; i < W - 1; i++) {
        const k = j * W + i;
        if (!basin[k]) continue;
        const avg = (v[k - 1] + v[k + 1] + v[k - W] + v[k + W]) * 0.25;
        v[k] += 1.85 * (avg - v[k]);
      }
    }
  }
  const data = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const k = j * W + i;
      const x = minX + (i + 0.5) * cx;
      const z = minZ + (j + 0.5) * cz;
      let s;
      if (basin[k]) s = Math.max(0.03, Math.pow(Math.min(Math.max(v[k], 0), 1), 1.4));
      else if (solid[k] && inBox(x, z)) s = 0;
      else s = 1;
      data[k] = Math.round(s * 255);
    }
  }
  return { data, w: W, h: H, minX, minZ, sizeX, sizeZ };
}

// --- Harbour ---------------------------------------------------------------------------

export const BERTHS = {
  tug: { x: 411.8, z: -1100, heading: 180 },
  tanker: { x: 750, z: -838.5, heading: 270 },
  container: { x: -500, z: LAYOUT.quayZ + 16.1 + 1.6, heading: 90 },
  speedboat: { x: -1092.5, z: -1030.5, heading: 180 }, // slip between two fingers
};

export class Harbor {
  constructor(scene, ocean) {
    this.ocean = ocean;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.lights = [];
    this.obstacles = [];
    const obs = this.obstacles;

    // Collision shapes.
    polyline(obs, WEST_BW, BW_R, 'wall');
    polyline(obs, EAST_BW, BW_R, 'wall');
    obs.push(segment(-LAYOUT.gap, LAYOUT.bwZ, -LAYOUT.gap, LAYOUT.bwZ, 16, 'wall'));
    obs.push(segment(LAYOUT.gap, LAYOUT.bwZ, LAYOUT.gap, LAYOUT.bwZ, 16, 'wall'));
    obs.push(segment(-LAYOUT.portHalfX, LAYOUT.quayZ - 6, LAYOUT.portHalfX, LAYOUT.quayZ - 6, 6, 'wall'));
    const west = [];
    const east = [];
    for (let x = -7000; x <= -LAYOUT.portHalfX; x += 100) west.push([x, coastZ(x) - 8]);
    for (let x = LAYOUT.portHalfX; x <= 7000; x += 100) east.push([x, coastZ(x) - 8]);
    polyline(obs, west, 10, 'shore');
    polyline(obs, east, 10, 'shore');
    obs.push(segment(750, LAYOUT.quayZ, 750, -892, 6)); // oil jetty trestle
    obs.push(segment(700, -876, 800, -876, 14)); // loading platform
    for (const dx of [-120, 120]) obs.push(segment(750 + dx, -870, 750 + dx, -870, 7.5));
    for (const dx of [-190, 190]) obs.push(segment(750 + dx, -880, 750 + dx, -880, 7));
    obs.push(segment(400, LAYOUT.quayZ, 400, -1059, 5)); // tug pier

    // Ground and structures.
    this.group.add(buildTerrain());
    const b = new Builder();
    for (const pts of [WEST_BW, EAST_BW]) for (let i = 0; i < pts.length - 1; i++) moundSegment(b, pts[i], pts[i + 1]);
    this.group.add(rockField([WEST_BW, EAST_BW]));
    quay(b);
    for (const x of [-800, -600, -400, -200]) stsCrane(b, x);
    terminalBuildings(b);
    oilTerminal(b);
    tugPier(b);
    this.greenLamp = lighthouse(b, this.lights, -LAYOUT.gap, LAYOUT.bwZ, 0x2e8b3a, 0x22ff55);
    this.redLamp = lighthouse(b, this.lights, LAYOUT.gap, LAYOUT.bwZ, 0xc62828, 0xff2a2a);
    const fingers = marina(b, obs);
    b.build(this.group);
    for (const l of this.lights) this.group.add(l);
    containerYard(this.group);
    this.group.add(skyline());

    // Moored yachts in the marina (they bob on the water).
    this.yachts = [];
    const rand = mulberry(3);
    for (const f of fingers) {
      if (rand() < 0.3) continue;
      const sx = f.x + MARINA.pitch / 2;
      if (sx > MARINA.x1 - 2) continue;
      const L = 10 + rand() * 6.5;
      const zc = f.z + f.dir * (1.5 + L / 2 + 0.3);
      if (Math.abs(sx - BERTHS.speedboat.x) < 5 && Math.abs(zc - BERTHS.speedboat.z) < 10) continue;
      const y = makeYacht(L, YACHT_COLORS[Math.floor(rand() * YACHT_COLORS.length)], rand);
      y.rotation.y = f.dir > 0 ? 0 : Math.PI; // bow toward the pontoon
      this.group.add(y);
      this.yachts.push({ mesh: y, x: sx, z: zc, phase: rand() * 6.28, T: y.userData.T });
      obs.push(segment(sx, zc - L / 2 + 1.5, sx, zc + L / 2 - 1.5, 1.6, 'yacht'));
    }

    this.shelterMap = buildShelter(obs);
    ocean.setShelter(this.shelterMap);
    this.time = 0;
  }

  update(dt, origin) {
    this.time += dt;
    this.group.position.set(-origin.x, 0, -origin.z);
    for (const y of this.yachts) {
      const h = this.ocean.sampleHeight(y.x, y.z);
      y.mesh.position.set(y.x, h - y.T, y.z);
      y.mesh.rotation.z = Math.sin(this.time * 0.9 + y.phase) * 0.015;
      y.mesh.rotation.x = Math.sin(this.time * 0.7 + y.phase * 2) * 0.008;
    }
    // Harbour lights: green flash every 4 s, red every 5 s; brighter at dusk.
    this.greenLamp.material.emissiveIntensity = this.time % 4 < 0.6 ? 4 : 0;
    this.redLamp.material.emissiveIntensity = (this.time + 1.7) % 5 < 0.6 ? 4 : 0;
  }
}

// Channel buoys outside the entrance: red to starboard when heading in.
export const CHANNEL_BUOYS = [
  ...[-120, 180, 480, 780].flatMap((z, i) => [
    { x: 150, z, type: 'red', label: String(2 + i * 2) },
    { x: -150, z, type: 'green', label: String(1 + i * 2) },
  ]),
  { x: 0, z: 1150, type: 'safe' },
];
