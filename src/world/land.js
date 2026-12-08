import * as THREE from 'three';
import { COAST } from './coast-data.js';
import { segment } from './collision.js';

// ---------------------------------------------------------------------------
// Land: South Florida, the Bahamas and the edge of Cuba at true scale.
//
// Flat for now: every island is a slab LAND_H above sea level with a sloping
// beach round its edge. Each island is one mesh, placed at its own centre so
// its vertices stay small numbers (float precision) under the floating
// origin, and skipped beyond the draw distance.
//
// Queries (all in world metres, doubles):
//   isLand(x, z)              inside any coastline
//   distanceToCoast(x, z, r)  to the nearest shore, up to r
//   groundHeight(x, z)        land top, or a guessed sea floor
//   obstaclesNear(x, z, r)    shoreline capsules for collision.js
// ---------------------------------------------------------------------------

export const LAND_H = 2.5; // m above mean sea level
const BEACH_W = 6; // m from the land's edge to the waterline
const SHELF_W = 24; // m out to where the beach face meets the sea floor
const SHORE_R = 5; // collision radius of the coastline (the beach face)

const REGION_COLOR = {
  florida: 0x6c7559,
  bahamas: 0x7b8656,
  cuba: 0x6a7a50,
};
const MADE_COLOR = 0x8e8c84; // port fill, jetties
const SAND = new THREE.Color(0xd9c9a3);
const WET_SAND = new THREE.Color(0xa99a78);
const SEABED = new THREE.Color(0x7d8a7a);

const SEG_CELL = 1000;
const POLY_CELL = 5000;

export class Land {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'land';
    scene.add(this.group);

    this.polys = COAST.map((c) => {
      const pts = Float64Array.from(c.pts);
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < pts.length; i += 2) {
        minX = Math.min(minX, pts[i]);
        maxX = Math.max(maxX, pts[i]);
        minZ = Math.min(minZ, pts[i + 1]);
        maxZ = Math.max(maxZ, pts[i + 1]);
      }
      // cut: edges where the land runs on off the map (no shore there).
      return { ...c, cut: new Set(c.cut), pts, minX, maxX, minZ, maxZ, cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2 };
    });

    // Spatial indexes: shoreline segments by 1 km cell, islands by 5 km cell.
    this.segGrid = new Map();
    this.polyGrid = new Map();
    for (const p of this.polys) {
      const n = p.pts.length / 2;
      for (let i = 0; i < n; i++) {
        if (p.cut.has(i)) continue;
        const j = (i + 1) % n;
        const s = segment(p.pts[2 * i], p.pts[2 * i + 1], p.pts[2 * j], p.pts[2 * j + 1], SHORE_R, 'shore');
        s.stamp = 0;
        forCells(s.minX, s.minZ, s.maxX, s.maxZ, SEG_CELL, (k) => push(this.segGrid, k, s));
      }
      forCells(p.minX, p.minZ, p.maxX, p.maxZ, POLY_CELL, (k) => push(this.polyGrid, k, p));
    }
    this._stamp = 0;
    this._near = [];

    const made = new Set(['PortMiami', 'Government Cut south jetty']);
    const mats = {};
    const matFor = (hex) =>
      (mats[hex] ||= new THREE.MeshStandardMaterial({ color: hex, roughness: 0.95, metalness: 0 }));
    const beachMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
    for (const p of this.polys) {
      const top = new THREE.Mesh(topGeometry(p), matFor(made.has(p.name) ? MADE_COLOR : REGION_COLOR[p.region]));
      top.receiveShadow = true;
      const beach = new THREE.Mesh(beachGeometry(p), beachMat);
      beach.receiveShadow = true;
      const g = new THREE.Group();
      g.add(top, beach);
      g.userData.poly = p;
      p.mesh = g;
      this.group.add(g);
    }
  }

  /** Call each frame: follow the floating origin and drop far islands. */
  update(origin, camera, drawDistance) {
    const cx = origin.x + camera.position.x;
    const cz = origin.z + camera.position.z;
    for (const p of this.polys) {
      const dx = Math.max(p.minX - cx, 0, cx - p.maxX);
      const dz = Math.max(p.minZ - cz, 0, cz - p.maxZ);
      const vis = Math.hypot(dx, dz) < drawDistance;
      p.mesh.visible = vis;
      if (vis) p.mesh.position.set(p.cx - origin.x, 0, p.cz - origin.z);
    }
  }

  isLand(x, z) {
    const cell = this.polyGrid.get(key(Math.floor(x / POLY_CELL), Math.floor(z / POLY_CELL)));
    if (!cell) return false;
    for (const p of cell) {
      if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) continue;
      if (inside(p.pts, x, z)) return p;
    }
    return false;
  }

  /** Shoreline capsules within r of (x, z), for collideStatic. */
  obstaclesNear(x, z, r) {
    const out = this._near;
    out.length = 0;
    const stamp = ++this._stamp;
    forCells(x - r, z - r, x + r, z + r, SEG_CELL, (k) => {
      const list = this.segGrid.get(k);
      if (!list) return;
      for (const s of list) {
        if (s.stamp === stamp) continue;
        s.stamp = stamp;
        out.push(s);
      }
    });
    return out;
  }

  /** Distance to the nearest shoreline, capped at maxR. */
  distanceToCoast(x, z, maxR = 2000) {
    let best = maxR;
    const stamp = ++this._stamp;
    forCells(x - maxR, z - maxR, x + maxR, z + maxR, SEG_CELL, (k) => {
      const list = this.segGrid.get(k);
      if (!list) return;
      for (const s of list) {
        if (s.stamp === stamp) continue;
        s.stamp = stamp;
        best = Math.min(best, segDist(s, x, z));
      }
    });
    return best;
  }

  /**
   * Land top, or the sea floor. There is no depth survey yet, so the bottom
   * just shelves away from the beach at about 1 in 30, down to 40 m.
   */
  groundHeight(x, z) {
    if (this.isLand(x, z)) return LAND_H;
    const d = this.distanceToCoast(x, z, 1300);
    return -Math.min(40, 1.5 + d / 30);
  }
}

// --- Geometry --------------------------------------------------------------------

function topGeometry(p) {
  const n = p.pts.length / 2;
  const contour = [];
  for (let i = 0; i < n; i++) contour.push(new THREE.Vector2(p.pts[2 * i] - p.cx, -(p.pts[2 * i + 1] - p.cz)));
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    pos[3 * i] = contour[i].x;
    pos[3 * i + 1] = LAND_H;
    pos[3 * i + 2] = -contour[i].y;
  }
  const idx = [];
  // Wind every triangle to face up (counter-clockwise seen from above).
  for (const [a, b, c] of tris) {
    const ux = pos[3 * b] - pos[3 * a];
    const uz = pos[3 * b + 2] - pos[3 * a + 2];
    const vx = pos[3 * c] - pos[3 * a];
    const vz = pos[3 * c + 2] - pos[3 * a + 2];
    if (uz * vx - ux * vz > 0) idx.push(a, b, c);
    else idx.push(a, c, b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/** Beach face round the island: land edge, waterline, then down to the sea floor. */
function beachGeometry(p) {
  const n = p.pts.length / 2;
  const X = (i) => p.pts[2 * ((i + n) % n)] - p.cx;
  const Z = (i) => p.pts[2 * ((i + n) % n) + 1] - p.cz;
  const rows = [
    { off: 0, y: LAND_H, c: SAND },
    { off: BEACH_W, y: 0.3, c: WET_SAND },
    { off: SHELF_W, y: -5, c: SEABED },
  ];
  const pos = new Float32Array(n * rows.length * 3);
  const col = new Float32Array(n * rows.length * 3);
  for (let i = 0; i < n; i++) {
    // Outward normal of a counter-clockwise ring in x/z (z south) is (-dz, dx).
    let ax = X(i) - X(i - 1);
    let az = Z(i) - Z(i - 1);
    let bx = X(i + 1) - X(i);
    let bz = Z(i + 1) - Z(i);
    const la = Math.hypot(ax, az) || 1;
    const lb = Math.hypot(bx, bz) || 1;
    ax /= la;
    az /= la;
    bx /= lb;
    bz /= lb;
    let nx = -az - bz;
    let nz = ax + bx;
    const ln = Math.hypot(nx, nz);
    if (ln < 1e-6) {
      nx = -bz;
      nz = bx;
    } else {
      nx /= ln;
      nz /= ln;
    }
    // Lengthen the offset on corners (miter), but not without limit.
    const miter = Math.min(2, 1 / Math.max(0.5, nx * -bz + nz * bx));
    rows.forEach((r, k) => {
      const v = (k * n + i) * 3;
      pos[v] = X(i) + nx * r.off * miter;
      pos[v + 1] = r.y;
      pos[v + 2] = Z(i) + nz * r.off * miter;
      col[v] = r.c.r;
      col[v + 1] = r.c.g;
      col[v + 2] = r.c.b;
    });
  }
  const idx = [];
  for (let k = 0; k < rows.length - 1; k++) {
    for (let i = 0; i < n; i++) {
      if (p.cut.has(i)) continue;
      const a = k * n + i;
      const b = k * n + ((i + 1) % n);
      const c = a + n;
      const d = b + n;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

// --- Helpers ---------------------------------------------------------------------

function key(i, j) {
  return i * 1000003 + j;
}
function push(map, k, v) {
  const list = map.get(k);
  if (list) list.push(v);
  else map.set(k, [v]);
}
function forCells(x0, z0, x1, z1, size, fn) {
  const i0 = Math.floor(x0 / size);
  const i1 = Math.floor(x1 / size);
  const j0 = Math.floor(z0 / size);
  const j1 = Math.floor(z1 / size);
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) fn(key(i, j));
}
function inside(pts, x, z) {
  let c = false;
  const n = pts.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[2 * i];
    const zi = pts[2 * i + 1];
    const xj = pts[2 * j];
    const zj = pts[2 * j + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
function segDist(s, x, z) {
  const dx = s.bx - s.ax;
  const dz = s.bz - s.az;
  const l2 = dx * dx + dz * dz;
  const t = l2 > 0 ? Math.min(Math.max(((x - s.ax) * dx + (z - s.az) * dz) / l2, 0), 1) : 0;
  return Math.hypot(x - s.ax - dx * t, z - s.az - dz * t);
}
