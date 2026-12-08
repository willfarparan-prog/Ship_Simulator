import { Vector3 } from './math.js';
import { waterlinePoints } from './hull-shape.js';

// ---------------------------------------------------------------------------
// Fenders: the rubber along a quay or pier face that a boat comes alongside.
//
// A fender line is a straight run of fenders from (ax, az) to (bx, bz) in
// the water plane. Their faces stand `reach` metres out from that line; a
// hull pressing in squeezes them, and they push back:
//
//   per metre of hull in contact   R = load * (squeeze / travel)
//
// up to `travel` (the rated deflection, where they give `load` N per metre).
// Squeezed further they bottom out and stiffen twentyfold, and behind them
// is the pier itself (a hard obstacle for world/collision.js).
//
// Rubber gives back less than it takes: unloading, a fender pushes with
// `rebound` (about half) of the force it took going in, so the energy of a
// berthing goes into the rubber and the boat lies against the pier instead
// of bouncing off it.
//
// The hull is felt at points round its waterline about a metre apart. Each
// boat keeps a record (boat.fender) of the berthing: how fast it was
// closing when it first touched (the berthing speed every pilot is judged
// on), the most force and squeeze, and whether it is touching now.
//
// Simulation only, no drawing.
// ---------------------------------------------------------------------------

/** A run of fenders along a pier face. */
export function fenderLine(ax, az, bx, bz, o = {}) {
  const reach = o.reach ?? 0.8;
  return {
    ax,
    az,
    bx,
    bz,
    reach,
    travel: o.travel ?? reach * 0.55,
    load: o.load ?? 60e3, // N per metre of face at rated deflection
    rebound: o.rebound ?? 0.5,
    minX: Math.min(ax, bx) - reach,
    maxX: Math.max(ax, bx) + reach,
    minZ: Math.min(az, bz) - reach,
    maxZ: Math.max(az, bz) + reach,
  };
}

const _r = new Vector3();
const _w = new Vector3();
const _v = new Vector3();

/** Fresh berthing record. */
export function berthingRecord() {
  return { touching: false, hitSpeed: 0, maxHit: 0, force: 0, peakForce: 0, squeeze: 0, peakSqueeze: 0 };
}

/**
 * Push of the fenders on boat v: added to its world force F and torque Tq
 * (about the CG). Called from the boat's substep.
 */
export function fenderForce(v, fenders, F, Tq) {
  if (!fenders?.length) return;
  const h = v.def.hull;
  if (!v._fenderPts) {
    const n = Math.max(12, Math.round(h.L / 1.0));
    v._fenderPts = waterlinePoints(h, n).map((p) => new Vector3(p.x, p.y + 0.4, p.z).sub(v.cg));
    v._fenderDs = h.L / n;
  }
  const rec = (v.fender ??= berthingRecord());
  const R = h.L / 2 + h.B;
  let total = 0;
  let squeeze = 0;
  let closing = 0;
  let touching = false;
  _w.copy(v.omega).applyQuaternion(v.q);
  for (const fl of fenders) {
    if (v.pos.x < fl.minX - R || v.pos.x > fl.maxX + R || v.pos.z < fl.minZ - R || v.pos.z > fl.maxZ + R) continue;
    const dx = fl.bx - fl.ax;
    const dz = fl.bz - fl.az;
    const len2 = dx * dx + dz * dz;
    for (const p of v._fenderPts) {
      _r.copy(p).applyQuaternion(v.q);
      const px = v.pos.x + _r.x;
      const pz = v.pos.z + _r.z;
      let t = len2 > 0 ? ((px - fl.ax) * dx + (pz - fl.az) * dz) / len2 : 0;
      if (t < 0 || t > 1) continue; // fenders only along the face itself
      const cx = fl.ax + dx * t;
      const cz = fl.az + dz * t;
      const ex = px - cx;
      const ez = pz - cz;
      const d = Math.hypot(ex, ez);
      if (d >= fl.reach || d < 1e-6) continue;
      const nx = ex / d;
      const nz = ez / d;
      const s = fl.reach - d;
      touching = true;
      squeeze = Math.max(squeeze, s);
      // Speed of this point of the hull toward the pier (+ = closing).
      _v.crossVectors(_w, _r).add(v.vel);
      const vn = -(_v.x * nx + _v.z * nz);
      closing = Math.max(closing, vn);
      const x = s / fl.travel;
      let f = fl.load * (x <= 1 ? x : 1 + 20 * (x - 1)) * v._fenderDs;
      if (vn < 0) f *= fl.rebound;
      const fx = nx * f;
      const fz = nz * f;
      F.x += fx;
      F.z += fz;
      Tq.x += _r.y * fz;
      Tq.y += _r.z * fx - _r.x * fz;
      Tq.z += -_r.y * fx;
      total += f;
    }
  }
  if (touching && !rec.touching) {
    rec.hitSpeed = closing;
    rec.maxHit = Math.max(rec.maxHit, closing);
  }
  rec.touching = touching;
  rec.force = total;
  rec.squeeze = squeeze;
  rec.peakForce = Math.max(rec.peakForce, total);
  rec.peakSqueeze = Math.max(rec.peakSqueeze, squeeze);
}
