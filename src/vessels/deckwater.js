import * as THREE from 'three';
import { deckHeight } from './hull.js';
import { gunwaleHeight } from '../water/mask.js';

// ---------------------------------------------------------------------------
// Water shipped on deck ("green water").
//
// The sea only gets in over the gunwale. Along both sides and across the
// transom the sea is checked against the gunwale top; where a wave stands
// higher, water pours in like over a weir: q = 0.45 * sqrt(2g) * h^1.5 per
// metre of edge, h being how far the sea is over the edge. It drains out
// through the freeing ports or scuppers (an exponential with the hull's
// `drain` time) and spills back over the side wherever it stands higher
// than the gunwale itself.
//
// The water on deck lies level in the world, so it runs to the low side as
// the boat rolls and pitches: its level is found each frame so the volume
// over the (tilted, cambered) deck adds up. Its weight presses down where
// it lies, which trims and heels the boat and robs it of stability (the
// free-surface effect), as shipped water does.
//
// It is drawn as small flat cells at that level over the wet part of the
// deck; the deck itself hides the edges where the cells dip below it.
// ---------------------------------------------------------------------------

const G = 9.81;
const RHO = 1025;
const NX = 8;

const _p = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _parts = { wake: 0 };

export class DeckWater {
  constructor(vessel) {
    this.v = vessel;
    const h = vessel.def.hull;
    this.h = h;
    // Drain time (s); a function of s for decks that are partly open.
    const drain = h.drain ?? 6;
    this.tauAt = typeof drain === 'function' ? drain : () => drain;
    this.volume = 0; // m^3
    this.settle = 5; // s after being placed before water can come aboard
    this.level = -Infinity; // world height of the surface
    this.inflow = 0; // m^3/s, last frame
    this.centroid = new THREE.Vector3(); // body frame, where the weight acts

    // Deck cells (model coordinates).
    const NS = Math.max(16, Math.min(48, Math.round(h.L / 1.2)));
    this.NS = NS;
    const cells = [];
    let cap = 0;
    for (let i = 0; i < NS; i++) {
      const s0 = 0.01 + (0.98 * i) / NS;
      const s1 = 0.01 + (0.98 * (i + 1)) / NS;
      const sc = (s0 + s1) / 2;
      const hw = h.halfWidth(sc);
      if (hw < 0.2) continue;
      for (let j = 0; j < NX; j++) {
        const f0 = -1 + (2 * j) / NX;
        const f1 = f0 + 2 / NX;
        const corners = [
          [s0, f0],
          [s1, f0],
          [s1, f1],
          [s0, f1],
        ].map(([s, f]) => {
          const w = h.halfWidth(s) * f;
          const z = -h.L / 2 + s * h.L;
          return { x: w, z, floor: this.floorAt(s, w, z) };
        });
        const xc = ((f0 + f1) / 2) * hw;
        const zc = -h.L / 2 + sc * h.L;
        const floor = this.floorAt(sc, xc, zc);
        const area = ((s1 - s0) * h.L * (2 * hw)) / NX;
        const top = gunwaleHeight(h, sc);
        cells.push({ x: xc, z: zc, floor, area, corners, wy: 0, tau: this.tauAt(sc) });
        cap += area * Math.max(top - floor, 0.05);
      }
    }
    this.cells = cells;
    this.capacity = cap;

    // Gunwale points: down both sides, and across the transom.
    const edges = [];
    const NE = Math.max(12, Math.min(40, Math.round(h.L / 2)));
    for (const side of [-1, 1]) {
      for (let i = 0; i < NE; i++) {
        const s = (i + 0.5) / NE;
        const hw = h.halfWidth(s);
        if (hw < 0.1) continue;
        // Edge length for this point (along the sheer).
        const seg = h.L / NE;
        edges.push({ x: side * hw, y: gunwaleHeight(h, s), z: -h.L / 2 + s * h.L, len: seg });
      }
    }
    const hwT = h.halfWidth(1);
    if (hwT > 0.3) {
      const n = 6;
      for (let k = 0; k < n; k++) {
        const x = -hwT + ((k + 0.5) * 2 * hwT) / n;
        edges.push({ x, y: gunwaleHeight(h, 1), z: h.L / 2, len: (2 * hwT) / n });
      }
    }
    this.edges = edges;

    // The drawn water: one quad per cell, moved every frame.
    const pos = new Float32Array(cells.length * 4 * 3);
    const idx = [];
    for (let c = 0; c < cells.length; c++) {
      const b = c * 4;
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    const nrm = new Float32Array(pos.length);
    for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    this.mesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({ color: 0x4f9aa0, roughness: 0.12, metalness: 0, side: THREE.DoubleSide }),
    );
    this.mesh.renderOrder = 0.45; // before the lid that keeps the sea out (mask.js)
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.userData.noMerge = true;
    this.mesh.userData.noShadow = true;
    vessel.model.add(this.mesh);
  }

  floorAt(s, x, z) {
    const f = this.h.floor ? this.h.floor(s, x, z) : null;
    return f ?? deckHeight(this.h, s, x);
  }

  reset() {
    // Just put in the water: let the boat and the wave shelter map settle
    // before the sea can come aboard.
    this.settle = 5;
    this.volume = 0;
    this.inflow = 0;
    this.mesh.visible = false;
  }

  /** World point of model point (x, y, z) into _p. */
  toWorld(x, y, z) {
    const v = this.v;
    return _p.set(x, y, z).sub(v.cg).applyQuaternion(v.q).add(v.pos);
  }

  update(dt) {
    const v = this.v;
    const ocean = v.ocean;
    if (dt <= 0) return;
    if (this.settle > 0) {
      this.settle -= dt;
      return;
    }

    // World heights of the cell floors.
    _m.makeRotationFromQuaternion(v.q);
    const e = _m.elements;
    const cg = v.cg;
    let lo = Infinity;
    for (const c of this.cells) {
      c.wy = v.pos.y + e[1] * (c.x - cg.x) + e[5] * (c.floor - cg.y) + e[9] * (c.z - cg.z);
      if (c.wy < lo) lo = c.wy;
    }

    // In over the gunwale, back out where the water on deck stands higher.
    let qin = 0;
    let qspill = 0;
    for (const ed of this.edges) {
      const w = this.toWorld(ed.x, ed.y, ed.z);
      const sea = ocean.sampleHeight(w.x, w.z, _parts);
      if (sea > w.y) qin += 0.45 * Math.sqrt(2 * G) * (sea - w.y) ** 1.5 * ed.len;
      else if (this.level > w.y) qspill += 0.45 * Math.sqrt(2 * G) * Math.min(this.level - w.y, 1) ** 1.5 * ed.len;
    }
    this.inflow = qin;
    // Out through the freeing ports, faster where the deck is open.
    let qdrain = 0;
    if (Number.isFinite(this.level)) {
      for (const c of this.cells) if (this.level > c.wy) qdrain += (c.area * (this.level - c.wy)) / c.tau;
    }
    this.volume += (qin - qspill - qdrain) * dt;
    this.volume = Math.min(Math.max(this.volume, 0), this.capacity);
    if (this.volume < 0.005) {
      this.volume = 0;
      this.level = -Infinity;
      this.mesh.visible = false;
      return;
    }

    // Level that holds this volume over the tilted deck (bisection).
    let a = lo;
    let b = lo + 6;
    for (let it = 0; it < 18; it++) {
      const L = (a + b) / 2;
      let vol = 0;
      for (const c of this.cells) if (L > c.wy) vol += c.area * (L - c.wy);
      if (vol > this.volume) b = L;
      else a = L;
    }
    const L = (a + b) / 2;
    this.level = L;

    // Where the weight acts.
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let sw = 0;
    for (const c of this.cells) {
      if (L <= c.wy) continue;
      const d = (L - c.wy) * c.area;
      sx += c.x * d;
      sy += (c.floor + (L - c.wy) / 2) * d;
      sz += c.z * d;
      sw += d;
    }
    if (sw > 0) this.centroid.set(sx / sw, sy / sw, sz / sw).sub(cg);

    // Move the drawn cells to the level (in model coordinates: solve for
    // the model height that lands at world height L).
    const pos = this.mesh.geometry.attributes.position.array;
    const e5 = Math.abs(e[5]) > 0.2 ? e[5] : 0.2;
    let k = 0;
    for (const c of this.cells) {
      const wet = L > c.wy - 0.02;
      for (const q of c.corners) {
        pos[k++] = q.x;
        pos[k++] = wet ? cg.y + (L - v.pos.y - e[1] * (q.x - cg.x) - e[9] * (q.z - cg.z)) / e5 : q.floor - 0.3;
        pos[k++] = q.z;
      }
    }
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.visible = true;
  }

  /** Weight of the water on deck, in tonnes. */
  get tonnes() {
    return (this.volume * RHO) / 1000;
  }
}
