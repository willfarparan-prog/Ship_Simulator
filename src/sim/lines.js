import { Vector3 } from './math.js';

// ---------------------------------------------------------------------------
// Ropes: mooring lines and towlines.
//
// A line runs between two ends. Each end is on a boat (a point fixed to its
// hull, body coordinates from the centre of gravity) or on the world (a
// bollard: x, y, z in world metres). It is slack until the ends are further
// apart than its length; past that it stretches like a spring and pulls
// both ends toward each other:
//
//   tension = k (d - length) + c (rate the ends part)     never below zero
//   k = breakingLoad / (stretchAtBreak * length)
//
// so a long line is softer than a short one, as with real rope. stretch is
// the line's elongation at its breaking load: nylon ~0.25 (soft, used for
// towing because it soaks up the snatch), polyester ~0.12, HMPE (Dyneema)
// and steel wire ~0.03. c is a share of critical damping for the lighter
// boat, the energy the rope loses each time it loads up.
//
// Pulled past its breaking load (MBL) a line parts: from then on it does
// nothing, and `parted` says so. `peak` keeps the most it has carried.
//
// A winch can heave the line in or pay it out (`haul`): it shortens the line
// at `rate` m/s until the tension reaches `hold` N, and then holds it there.
// That is how lines are tended once they are ashore.
//
// Each boat the line is made fast to lists it in boat.lines; the boat calls
// force() for each on every substep, so the pull is felt as the boats move.
// Two boats tied together are stepped one after the other within a tick, so
// each sees the other where it was at that moment; the line is soft enough
// (periods of seconds) for that to make no difference.
//
// Simulation only, no drawing.
// ---------------------------------------------------------------------------

const _pa = new Vector3();
const _pb = new Vector3();
const _va = new Vector3();
const _vb = new Vector3();
const _w = new Vector3();
const _r = new Vector3();
const _dir = new Vector3();

/** World position (and velocity, if vel is given) of a line end. */
function endState(end, pos, vel) {
  const b = end.body;
  if (!b) {
    pos.set(end.x, end.y, end.z);
    vel?.set(0, 0, 0);
    return null;
  }
  _r.copy(end.r).applyQuaternion(b.q);
  pos.copy(_r).add(b.pos);
  if (vel) vel.crossVectors(_w.copy(b.omega).applyQuaternion(b.q), _r).add(b.vel);
  return _r;
}

export class Line {
  /**
   * @param o { a, b: ends ({ body, r } or { x, y, z }), length (m),
   *            breakingLoad (N), stretch (at break, fraction), damping
   *            (share of critical), name }
   */
  constructor(o) {
    this.name = o.name ?? 'line';
    this.a = o.a;
    this.b = o.b;
    this.length = o.length ?? this.span();
    this.breakingLoad = o.breakingLoad;
    this.stretch = o.stretch ?? 0.2;
    this.damping = o.damping ?? 0.3;
    this.tension = 0; // N, last worked out
    this.peak = 0;
    this.parted = false;
    this.winch = null; // { rate, hold, min } while heaving in
    const masses = [o.a.body?.mass, o.b.body?.mass].filter(Boolean);
    this.mass = masses.length ? Math.min(...masses) : 1e5;
    this._t = -1; // time stamp, so the line is worked out once per substep
  }

  /** Distance between the ends now. */
  span() {
    endState(this.a, _pa);
    endState(this.b, _pb);
    return _pa.distanceTo(_pb);
  }

  /** Ends' world positions, for drawing. */
  ends(outA, outB) {
    endState(this.a, outA);
    endState(this.b, outB);
  }

  get load() {
    return this.breakingLoad > 0 ? this.tension / this.breakingLoad : 0;
  }

  /**
   * Heave in (rate > 0, m/s) until the tension is `hold` N or the line is
   * down to `min` m; or pay out (rate < 0) until it is `max` m long.
   */
  haul(rate, { hold = Infinity, min = 1, max = Infinity } = {}) {
    this.winch = { rate, hold, min, max };
  }

  /** Once per tick: the winch. */
  update(dt) {
    const w = this.winch;
    if (!w || this.parted) return;
    if (w.rate > 0) {
      if (this.tension >= w.hold || this.length <= w.min) this.winch = null; // made fast
      else this.length = Math.max(w.min, this.length - w.rate * dt);
    } else {
      this.length = Math.min(w.max, this.length - w.rate * dt);
      if (this.length >= w.max) this.winch = null;
    }
  }

  /** Tension now (N) and the unit vector from end a toward end b in `dir`. */
  solve(dir) {
    if (this.parted) return (this.tension = 0);
    endState(this.a, _pa, _va);
    endState(this.b, _pb, _vb);
    dir.subVectors(_pb, _pa);
    const d = dir.length();
    if (d < 1e-6) return (this.tension = 0);
    dir.multiplyScalar(1 / d);
    const stretch = d - this.length;
    if (stretch <= 0) return (this.tension = 0);
    const k = this.breakingLoad / (this.stretch * Math.max(this.length, 1));
    const rate = _vb.sub(_va).dot(dir);
    const t = Math.max(0, k * stretch + 2 * this.damping * Math.sqrt(k * this.mass) * rate);
    this.tension = t;
    this.peak = Math.max(this.peak, t);
    if (t > this.breakingLoad) {
      this.parted = true;
      this.tension = 0;
      this.winch = null;
    }
    return this.tension;
  }

  /**
   * Add this line's pull on `body` to its world force F and torque Tq (about
   * the CG, world frame). Called from the boat's substep.
   */
  force(body, F, Tq, dir = _dir) {
    const t = this.solve(dir);
    if (t <= 0) return;
    const end = this.a.body === body ? this.a : this.b.body === body ? this.b : null;
    if (!end) return;
    const s = end === this.a ? t : -t; // end a is pulled toward b
    const r = _r.copy(end.r).applyQuaternion(body.q);
    const fx = dir.x * s;
    const fy = dir.y * s;
    const fz = dir.z * s;
    F.x += fx;
    F.y += fy;
    F.z += fz;
    Tq.x += r.y * fz - r.z * fy;
    Tq.y += r.z * fx - r.x * fz;
    Tq.z += r.x * fy - r.y * fx;
  }

  /** Make the line fast on its boats (adds it to each boat's lines). */
  attach() {
    for (const e of [this.a, this.b]) if (e.body && !e.body.lines.includes(this)) e.body.lines.push(this);
    return this;
  }

  /** Let go: take it off its boats. */
  release() {
    for (const e of [this.a, this.b]) {
      if (!e.body) continue;
      const i = e.body.lines.indexOf(this);
      if (i >= 0) e.body.lines.splice(i, 1);
    }
    this.tension = 0;
  }
}

/**
 * Where lines are made fast on a boat, in body coordinates (from the CG).
 * From the hull spec: fairleads at the stem and the stern on the
 * centreline, and chocks at deck edge each side forward, amidships and
 * aft (for breast lines and springs). `fittings` in the boat's physics can
 * add or move any of them (model coordinates, like the hull).
 */
export function fittings(vessel) {
  const h = vessel.def.hull;
  const cg = vessel.cg;
  const at = (s, side = 0) => {
    const z = -h.L / 2 + s * h.L;
    const x = side * h.halfWidth(s) * 0.92;
    return new Vector3(x, h.deck(s), z).sub(cg);
  };
  const f = {
    bow: at(0.015),
    stern: at(0.985),
    fwdPort: at(0.12, -1),
    fwdStbd: at(0.12, 1),
    midPort: at(0.5, -1),
    midStbd: at(0.5, 1),
    aftPort: at(0.88, -1),
    aftStbd: at(0.88, 1),
  };
  const extra = vessel.def.physics.fittings ?? {};
  for (const [k, p] of Object.entries(extra)) f[k] = new Vector3(p[0], p[1], p[2]).sub(cg);
  return f;
}
