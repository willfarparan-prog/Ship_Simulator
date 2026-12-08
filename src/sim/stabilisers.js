// ---------------------------------------------------------------------------
// Roll stabilisation: bilge keels and active fin stabilisers.
//
//   bilge keels   (physics.bilgeKeels: { area, r, cd }) long flat plates on
//                 both bilges. As the hull rolls they swing through the water
//                 at r times the roll rate and shed eddies, a drag
//                 0.5 rho cd area (r p)^2 on each: roll damping that grows
//                 with the square of the roll rate, so it does little in a
//                 gentle roll and most in a violent one. cd ~ 3-8 for a plate
//                 oscillating at the small amplitudes it sees.
//
//   fins          (physics.fins: { area, arm, maxAngle, rate, zeroSpeed,
//                 damping }) a pair of active fins, one each side, turned in
//                 opposite senses so their lift makes a pure roll moment
//                 2 * 0.5 rho (u^2 + u0^2) area CLa angle * arm. The
//                 controller works against the roll rate, asking for
//                 `damping` of critical at the roll's own frequency, and
//                 against the heel, adding `hold` times the hull's own
//                 righting moment (so it trims the heel in a turn or in a
//                 beam wind), within the fins' angle and rate limits.
//                 Underway the lift grows with the square of the speed; at
//                 rest zero-speed fins flap, and u0 (m/s, `zeroSpeed`) is the
//                 flow that gives the same force, so at anchor they still
//                 help in a swell but saturate in a gale.
//
// Simulation only, no drawing. `on` switches the fins (the keels are
// always there).
// ---------------------------------------------------------------------------

const RHO = 1025;
const G = 9.81;
const D2R = Math.PI / 180;
const CLA = 2.7; // lift per radian of a low aspect-ratio fin (AR ~1.5)

export class Stabilisers {
  constructor(vessel) {
    const p = vessel.def.physics;
    this.v = vessel;
    const bk = p.bilgeKeels;
    // 2 keels x 0.5 rho cd area r^3
    this.kBilge = bk ? RHO * (bk.cd ?? 5) * bk.area * bk.r ** 3 : 0;
    this.fins = p.fins ?? null;
    this.on = !!this.fins;
    this.angle = 0; // fin angle, rad (+ = makes +z body moment)
    this.moment = 0; // N m, last substep
    // The roll's natural frequency, for the controller's gain.
    // GM from the hull pillars: waterplane inertia over volume, plus KB - KG.
    if (this.fins) {
      const T = vessel.def.hull.T;
      let vol = 0;
      let mom = 0;
      let iwp = 0;
      for (const pl of vessel.pillars) {
        if (pl.house) continue;
        const y = pl.r.y + p.KG; // pillar bottom above the keel
        const d = Math.max(0, Math.min(T - y, pl.len));
        if (d <= 0) continue;
        vol += pl.area * d;
        mom += pl.area * d * (y + d / 2);
        iwp += pl.area * pl.r.x ** 2;
      }
      const gm = Math.max(iwp / vol + mom / vol - p.KG, 0.1);
      this.wn = Math.sqrt((vessel.mass * G * gm) / vessel.I.z);
    }
  }

  /** Once per tick: set the fins for the roll rate now. */
  update(dt) {
    const f = this.fins;
    if (!f) return;
    const v = this.v;
    let target = 0;
    if (this.on) {
      const u = v.speed;
      const q = 0.5 * RHO * (u * u + (f.zeroSpeed ?? 0) ** 2);
      const perRad = 2 * q * f.area * CLA * f.arm; // N m per radian of fin
      const roll = v.attitude.roll * D2R; // + = starboard down = -z body
      const want = -v.I.z * (2 * (f.damping ?? 0.3) * this.wn * v.omega.z - (f.hold ?? 0) * this.wn ** 2 * roll);
      const max = (f.maxAngle ?? 25) * D2R;
      target = perRad > 0 ? Math.max(-max, Math.min(max, want / perRad)) : 0;
    }
    const r = (f.rate ?? 40) * D2R * dt;
    this.angle += Math.max(-r, Math.min(r, target - this.angle));
  }

  /** Roll moment (body z, N m) at forward speed u through the water. */
  rollMoment(u, wz) {
    let m = -this.kBilge * wz * Math.abs(wz);
    const f = this.fins;
    if (f && this.angle !== 0) m += 2 * 0.5 * RHO * (u * u + (f.zeroSpeed ?? 0) ** 2) * f.area * CLA * this.angle * f.arm;
    this.moment = m;
    return m;
  }
}
