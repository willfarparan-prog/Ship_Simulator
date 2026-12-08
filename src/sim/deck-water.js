import { Vector3, Matrix4 } from './math.js';
import { deckHeight, gunwaleHeight, inHouse } from './hull-shape.js';

// ---------------------------------------------------------------------------
// Water shipped on deck ("green water").
//
// Along both sides and across the transom, at points on the gunwale, the
// sea outside is compared with the water on deck, both ways:
//   over the gunwale  a weir: q = 0.45 * sqrt(2g) * H^1.5 per metre of
//                     edge, H being how far the higher side stands over the
//                     gunwale top. When the lower side is above the top too,
//                     the weir is drowned and passes less (Villemonte:
//                     x (1 - r^1.5)^0.385, r = low head / high head), so
//                     water only runs in while the sea stands higher than
//                     the water already on deck, and runs back out when the
//                     sea falls away below it.
//   freeing ports     openings at deck level in a bulwark (hull.ports m^2
//                     per metre of bulwark, 0.07 by default, the Load Line
//                     minimum): Q = 0.6 * A * sqrt(2g * dh), in or out,
//                     dh = difference of the two water levels above the sill.
// Scuppers drain the deck as well (an exponential with the hull's `drain`
// time), but only on the sides where the sea outside is lower than the
// water on deck.
//
// The water on deck lies level in the world, so it runs to the low side as
// the boat rolls and pitches: its level is found each frame so the volume
// over the (tilted, cambered) deck adds up. Its weight presses down where
// it lies, which trims and heels the boat and robs it of stability (the
// free-surface effect), as shipped water does.
//
// Simulation only: the drawn water is vessels/deckwater.js, which lays flat
// cells at `level` over the wet part of the deck using `cells` from here.
// ---------------------------------------------------------------------------

const G = 9.81;
const RHO = 1025;
const NX = 8;

const _p = new Vector3();
const _m = new Matrix4();
const _parts = { wake: 0 };

export class DeckWaterSim {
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
    this.centroid = new Vector3(); // body frame, where the weight acts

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
        if (inHouse(h, xc, zc)) continue; // the deckhouse stands here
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
        const z = -h.L / 2 + s * h.L;
        if (inHouse(h, side * hw * 0.97, z)) continue; // the house side, not a gunwale
        edges.push(this.edge(side * hw, s, z, seg));
      }
    }
    const hwT = h.halfWidth(1);
    if (hwT > 0.3) {
      const n = 6;
      for (let k = 0; k < n; k++) {
        const x = -hwT + ((k + 0.5) * 2 * hwT) / n;
        edges.push(this.edge(x, 1, h.L / 2, (2 * hwT) / n));
      }
    }
    this.edges = edges;
  }

  /** A point on the gunwale: its top, the deck at its foot, and its ports. */
  edge(x, s, z, len) {
    const h = this.h;
    const top = gunwaleHeight(h, s);
    const sill = this.floorAt(s, x * 0.97, z);
    const bulwark = h.bulwark ? h.bulwark(s) : 0;
    const ports = bulwark > 0 ? (typeof h.ports === 'function' ? h.ports(s) : (h.ports ?? 0.07)) * len : 0;
    return { x, y: top, z, len, sillY: sill, ports, sea: 0 };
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

    // Exchange with the sea at each gunwale point (+ = onto the deck).
    const hi = this.level; // -Infinity when dry
    const weirK = 0.45 * Math.sqrt(2 * G);
    let qnet = 0;
    let qin = 0;
    let lower = 0; // gunwale points where the sea is below the water on deck
    for (const ed of this.edges) {
      const w = this.toWorld(ed.x, ed.y, ed.z);
      const top = w.y;
      const hs = ocean.sampleHeight(w.x, w.z, _parts);
      ed.sea = hs;
      if (hs < hi) lower++;
      let q = 0;
      // Over the gunwale top.
      const up = Math.max(hs, hi);
      if (up > top) {
        const H = up - top;
        const dn = Math.min(hs, hi);
        const r = dn > top ? (dn - top) / H : 0;
        q += (hs >= hi ? 1 : -1) * weirK * H ** 1.5 * ed.len * (1 - r ** 1.5) ** 0.385;
      }
      // Through the freeing ports at the foot of a bulwark.
      if (ed.ports > 0) {
        const sill = this.toWorld(ed.x, ed.sillY, ed.z).y;
        const a = Math.max(hs, sill);
        const b = Math.max(hi, sill);
        if (a !== b) q += Math.sign(a - b) * 0.6 * ed.ports * Math.sqrt(2 * G * Math.abs(a - b));
      }
      qnet += q;
      if (q > 0) qin += q;
    }
    this.inflow = qin;
    // Scuppers, where the sea outside is lower than the water on deck.
    let qdrain = 0;
    if (Number.isFinite(hi) && lower > 0) {
      for (const c of this.cells) if (hi > c.wy) qdrain += (c.area * (hi - c.wy)) / c.tau;
      qdrain *= lower / this.edges.length;
    }
    this.volume += (qnet - qdrain) * dt;
    this.volume = Math.min(Math.max(this.volume, 0), this.capacity);
    if (this.volume < 0.005) {
      this.volume = 0;
      this.level = -Infinity;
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
  }

  /** Weight of the water on deck, in tonnes. */
  get tonnes() {
    return (this.volume * RHO) / 1000;
  }
}
