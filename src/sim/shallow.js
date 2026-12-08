import { Vector3, MathUtils } from './math.js';

// ---------------------------------------------------------------------------
// Shallow water and close quarters: what changes when there is little water
// under the keel, a bank alongside, or another hull close by. The simulation
// only, nothing drawn. Each tick update() reads the depths round the hull
// and the ships nearby; every substep apply() adds the forces.
//
//   Squat       Water rushing under a moving hull drops the pressure there,
//               so she sinks and trims. Barrass's formula gives the most
//               squat (bow or stern, metres): Cb x S^(2/3) x V^2.08 / 30, V
//               in knots, S the share of the channel's cross-section the hull
//               blocks (about 0.1 in open shallows, up to 0.25 in a dredged
//               channel). It is applied as a downward pull, so the pillars
//               find the sinkage and trim themselves: full-bodied ships (Cb
//               above 0.7) squat by the bow, fine ones by the stern. It only
//               matters where the depth is under about 3 drafts.
//   Steering    In shallow water the hull's sway and yaw damping grow (the
//               water has to go round, not under) and so does her resistance:
//               about doubled at a depth of 1.2 drafts. She answers the helm
//               slower, turns a wider circle and loses speed.
//   Bank effect Running close to the edge of a channel, the water squeezed
//               between hull and bank speeds up: her stern is sucked toward
//               the bank and her bow pushed off it ("bank cushion"), so she
//               sheers away from the bank and needs helm toward it to hold
//               her line. It grows with speed squared.
//   Interaction Two hulls passing close pull together while they are abeam
//               and push apart bow to bow; each one's bow is drawn toward
//               the other when the other's middle is level with it, so an
//               overtaken ship sheers across the overtaker's bow. Strongest
//               in shallow water, gone at about two beams apart.
//   Grounding   Points along the keel and bilges meet the sea bed: it holds
//               them up with a stiff spring and drags them with sliding
//               friction (sand and coral, about 0.35). She rides up, trims,
//               heels and stops on the bank, sitting with part of her
//               weight on the ground; she comes off only if the engines can
//               beat the friction of the weight she has put on it.
//
// Depths come from the sea's depthAt(x, z) if it has one (the game's
// charted depth: the sea bed with the dredged channels, world/channels.js),
// else seabedAt(x, z).depth. Neighbours are other hulls, in v.neighbours:
// anything with pos, vel, heading, speed and def.hull { L, B, T }.
// Body frame as vessel-sim.js: x starboard, y up, z aft.
// ---------------------------------------------------------------------------

const RHO = 1025;
const G = 9.81;
const KT = 0.514444;

// Bank effect, non-dimensional on 0.5 rho u^2 L T (and x L for the moment),
// for a hull with the bank right at one side.
const BANK_Y = 0.04;
const BANK_N = 0.008;
// Ship-to-ship interaction, the same way, for two hulls a beam apart.
const PASS_Y = 0.02;
const PASS_N = 0.005;
const FRICTION = 0.35;

const _r = new Vector3();
const _w = new Vector3();
const _sb = {};

const clamp01 = (x) => Math.min(Math.max(x, 0), 1);

export function groundRecord() {
  return { aground: false, touching: false, contactSpeed: 0, worst: 0, force: 0, time: 0, holed: false };
}

export class Shallow {
  constructor(v) {
    this.v = v;
    const hull = v.def.hull;
    // Block coefficient: how full the hull is.
    this.cb = MathUtils.clamp(v.mass / (RHO * hull.L * hull.B * hull.T), 0.3, 0.9);
    this.planing = !!v.def.physics.planing;
    // Contact points for the sea bed: the bottom of the deepest pillar at
    // each station along the hull, and the outermost ones (the bilges).
    const st = new Map();
    for (const pl of v.pillars) {
      if (pl.house) continue;
      const k = Math.round(pl.r.z * 100);
      const s = st.get(k) ?? { keel: pl, port: pl, stbd: pl };
      if (pl.r.y < s.keel.r.y) s.keel = pl;
      if (pl.r.x < s.port.r.x) s.port = pl;
      if (pl.r.x > s.stbd.r.x) s.stbd = pl;
      st.set(k, s);
    }
    const pts = new Set();
    for (const s of st.values()) for (const pl of [s.keel, s.port, s.stbd]) pts.add(pl.r);
    this.points = [...pts].map((r) => ({ r: r.clone(), bed: -Infinity }));
    const n = this.points.length;
    // The ground is about 20 times as stiff as the water under her.
    this.kGround = (20 * RHO * G * v.totalArea) / n;
    this.cGround = 2 * 0.6 * Math.sqrt((this.kGround * v.mass) / n);
    this.reset();
  }

  reset() {
    this.depth = 1000; // under her middle (m)
    this.ukc = 1000; // under the keel, before squat
    this.squat = 0; // most squat, at bow or stern (m)
    this.squatF = 0; // the downward pull that makes it (N)
    this.drag = 1; // resistance, x
    this.sway = 1; // sway and yaw damping, x
    this.bank = 0; // -1..1: bank to port .. to starboard
    this.fy = 0; // sideways force from banks and other hulls (N, body x)
    this.ny = 0; // their turning moment (N m, body y)
    this.nearGround = false;
    this.groundN = 0;
    this.ground = groundRecord();
    if (this.points) for (const p of this.points) p.bed = -Infinity;
  }

  depthAt(x, z) {
    const sea = this.v.ocean;
    return sea.depthAt ? sea.depthAt(x, z) : sea.seabedAt(x, z, _sb).depth;
  }

  /** Once a tick: depths round the hull, banks, neighbours. */
  update(dt) {
    const v = this.v;
    const { L, B, T } = v.def.hull;
    const px = v.pos.x;
    const pz = v.pos.z;
    // Bow and starboard directions on the water.
    _r.set(0, 0, -1).applyQuaternion(v.q);
    let fx = _r.x;
    let fz = _r.z;
    const fl = Math.hypot(fx, fz) || 1;
    fx /= fl;
    fz /= fl;
    const sx = -fz;
    const sz = fx;

    // --- Depth under her, and either side --------------------------------
    const dC = this.depthAt(px, pz);
    const dBow = this.depthAt(px + fx * 0.4 * L, pz + fz * 0.4 * L);
    const dStern = this.depthAt(px - fx * 0.4 * L, pz - fz * 0.4 * L);
    const h = (2 * dC + dBow + dStern) / 4;
    this.depth = dC;
    this.ukc = Math.min(dC, dBow, dStern) - T;
    // How shallow: 0 at three drafts of water or more, 1 with the keel on the bottom.
    const sh = clamp01((3 - h / T) / 2);
    const near = B / 2 + B;
    const far = B / 2 + 3 * B;
    // A bank: the bottom at her side rising above the bottom under her
    // (1 when it comes up to half her draft). Even shallows are no bank.
    const rise = Math.max(dC - 0.5 * T, 1);
    const shoal = (d) => clamp01((dC - d) / rise);
    const side = (k) =>
      0.65 * shoal(this.depthAt(px + sx * near * k, pz + sz * near * k)) + 0.35 * shoal(this.depthAt(px + sx * far * k, pz + sz * far * k));
    const wS = side(1);
    const wP = side(-1);
    this.bank = wS - wP;
    const confined = (wS + wP) / 2;

    // Speed through the water, ahead.
    const u = (v.vel.x - v.waterVel.x) * fx + (v.vel.z - v.waterVel.z) * fz;
    const q2 = 0.5 * RHO * u * u;

    // --- Hull factors -------------------------------------------------------
    this.sway = 1 + 1.1 * sh * sh; // about doubled at 1.2 drafts
    this.drag = 1 + 0.4 * sh * sh;

    // --- Squat (Barrass) ----------------------------------------------------
    let squat = 0;
    if (!this.planing) {
      const S = 0.1 + 0.15 * confined; // blockage
      const vk = Math.abs(u) / KT;
      squat = ((this.cb * Math.pow(S, 2 / 3) * Math.pow(vk, 2.08)) / 30) * clamp01((3 - h / T) / 1.6);
    }

    // --- Bank effect ----------------------------------------------------------
    const deep = 1 + 2 * sh * sh; // banks and other hulls bite harder in shallow water
    let Y = this.bank * BANK_Y * q2 * L * T * deep;
    let N = this.bank * BANK_N * q2 * L * L * T * deep; // + turns the bow to port, off a starboard bank

    // --- Other hulls -----------------------------------------------------------
    for (const o of v.neighbours ?? []) {
      if (o === v) continue;
      const oh = o.def.hull;
      const dx = o.pos.x - px;
      const dz = o.pos.z - pz;
      const d0 = 0.5 * (B + oh.B);
      const reach = (L + oh.L) / 2 + 8 * d0;
      if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
      const ahead = dx * fx + dz * fz;
      const abeam = dx * sx + dz * sz; // + to starboard
      const gap = Math.abs(abeam) - d0;
      const xi = ahead / ((L + oh.L) / 2); // where her middle is along ours: +1 at our bow
      if (Math.abs(xi) > 2) continue;
      const par = Math.cos(MathUtils.degToRad(o.heading - v.heading)) ** 2; // parallel or opposite courses
      const uo = o.speed ?? Math.hypot(o.vel.x, o.vel.z);
      const U2 = uo * uo + u * u * Math.min(1, oh.L / L);
      // Shallow water multiplies it several times over (the flow is pinched
      // under the hulls as well as between them).
      const g = (1 / (1 + (Math.max(gap, 0) / d0) ** 2)) * par * (1 + 4 * sh * sh);
      const k = 0.5 * RHO * U2 * L * T * g;
      const sgn = Math.sign(abeam) || 1;
      // Drawn together abeam, pushed apart bow to bow.
      Y += sgn * PASS_Y * k * Math.exp(-2 * xi * xi) * (1 - 1.5 * xi * xi);
      // Bow drawn toward her when her middle is up by our bow.
      N += -sgn * PASS_N * k * L * 2.3 * xi * Math.exp(-2 * xi * xi);
    }

    // Ease them in over a second or two: the depths come from a grid.
    const a = 1 - Math.exp(-dt / 1.5);
    this.fy += (Y - this.fy) * a;
    this.ny += (N - this.ny) * a;
    this.squat += (squat - this.squat) * a;
    // The pull that sinks her by the mean squat (two thirds of the most),
    // across her waterplane.
    this.squatF = RHO * G * v.totalArea * (this.squat / 1.5);

    // --- Sea bed under the contact points ------------------------------------
    this.nearGround = Math.min(dC, dBow, dStern) < T + 3 + B * 0.15 || this.groundN > 0;
    if (this.nearGround) {
      for (const p of this.points) {
        _r.copy(p.r).applyQuaternion(v.q);
        p.bed = -this.depthAt(px + _r.x, pz + _r.z);
      }
    }

    // --- The grounding record ----------------------------------------------------
    const gr = this.ground;
    const was = gr.touching;
    gr.force = this.groundN;
    gr.touching = this.groundN > 0;
    gr.aground = this.groundN > 0.02 * v.mass * G;
    if (gr.touching && !was) {
      // Touched bottom: how fast she was going over it.
      gr.contactSpeed = Math.hypot(v.vel.x, v.vel.z);
      gr.worst = Math.max(gr.worst, gr.contactSpeed);
      if (gr.contactSpeed > 2.5) gr.holed = true;
    }
    gr.time = gr.aground ? gr.time + dt : 0;
  }

  /** Every substep: add the forces (F, Tq world at G; FB, TB body frame). */
  apply(F, Tq, FB, TB) {
    const v = this.v;
    FB.x += this.fy;
    TB.y += this.ny;
    // Squat: a downward pull ahead of or behind the middle.
    if (this.squatF > 0) {
      const zs = -0.058 * v.def.hull.L * Math.tanh((this.cb - 0.7) * 10); // - is forward
      _r.set(0, 0, zs).applyQuaternion(v.q);
      const fy = -this.squatF;
      F.y += fy;
      Tq.x += -_r.z * fy;
      Tq.z += _r.x * fy;
    }
    this.groundN = 0;
    if (!this.nearGround) return;
    const q = v.q;
    _w.copy(v.omega).applyQuaternion(q);
    for (const p of this.points) {
      _r.copy(p.r).applyQuaternion(q);
      const pen = p.bed - (v.pos.y + _r.y);
      if (pen <= 0) continue;
      // Velocity of the point: v + w x r.
      const vx = v.vel.x + _w.y * _r.z - _w.z * _r.y;
      const vy = v.vel.y + _w.z * _r.x - _w.x * _r.z;
      const vz = v.vel.z + _w.x * _r.y - _w.y * _r.x;
      const n = this.kGround * pen - this.cGround * vy;
      if (n <= 0) continue;
      this.groundN += n;
      // Sliding friction against the way the point is moving.
      const f = (FRICTION * n) / Math.sqrt(vx * vx + vz * vz + 0.0004);
      const Fx = -f * vx;
      const Fz = -f * vz;
      F.x += Fx;
      F.y += n;
      F.z += Fz;
      Tq.x += _r.y * Fz - _r.z * n;
      Tq.y += _r.z * Fx - _r.x * Fz;
      Tq.z += _r.x * n - _r.y * Fx;
    }
  }
}
