// ---------------------------------------------------------------------------
// Stability of a boat in calm water, from the sim's own buoyancy pillars.
//
//   npm run stability -- yacht
//
// Prints the righting lever (GZ) curve, found by letting the boat settle
// in heave and trim at each angle of heel, then GM, the area under the
// curve against the IMO intact-stability minimums, and the range. Then a
// free roll decay: heeled 10 deg and let go, stopped and at half ahead, giving
// the roll period and the damping (fraction of critical).
//
// The GZ curve counts the hull and its watertight houses; water shipped on
// deck is left out (it depends on how the deck got wet).
// ---------------------------------------------------------------------------

const ctx2d = new Proxy(function () {}, {
  get: (t, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => ctx2d),
  set: () => true,
  apply: () => ctx2d,
});
const fakeCanvas = () => ({ width: 0, height: 0, style: {}, getContext: () => ctx2d, addEventListener() {} });
globalThis.document ??= { createElement: fakeCanvas, createElementNS: fakeCanvas };

const { FLEET } = await import('../src/vessels/fleet.js');
const { buildModel } = await import('../src/vessels/vessel.js');
const { VesselSim, TICK } = await import('../src/sim/vessel-sim.js');
const { TestSea } = await import('../src/sim/test-sea.js');
const { Vector3, Quaternion, Euler } = await import('../src/sim/math.js');

const G = 9.81;
const RHO = 1025;
const D2R = Math.PI / 180;

const boatId = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'yacht';
const def = FLEET.find((d) => d.id === boatId);
if (!def) {
  console.error(`No boat called ${boatId}. Boats: ${FLEET.map((d) => d.id).join(', ')}`);
  process.exit(2);
}
const { profile } = buildModel(def);

// --- GZ curve ------------------------------------------------------------------
const v = new VesselSim(def, new TestSea({}), profile);
v.place(0, 0, 0);
const W = v.mass * G;
const r = new Vector3();
const q = new Quaternion();
const e = new Euler();

/** Net vertical force, pitch moment and roll moment at heave y, pitch, heel. */
function loads(y, pitch, heel) {
  q.setFromEuler(e.set(pitch, 0, -heel, 'YXZ'));
  let F = -W;
  let Mx = 0;
  let Mz = 0;
  for (const pl of v.pillars) {
    r.copy(pl.r).applyQuaternion(q);
    const depth = -(y + r.y);
    if (depth <= 0) continue;
    const d = Math.min(depth, pl.len);
    const fy = RHO * G * pl.area * d;
    r.copy(pl.r);
    r.y += d * 0.5;
    r.applyQuaternion(q);
    F += fy;
    Mx += -r.z * fy;
    Mz += r.x * fy;
  }
  return { F, Mx, Mz };
}

const h = def.hull;
const p = def.physics;
console.log(`${def.name}: ${(v.mass / 1000).toFixed(0)} t, L ${h.L} m, B ${h.B} m, draft ${h.T} m, KG ${p.KG} m`);
console.log('heel   GZ (m)');
const curve = [];
let y = v.pos.y;
let pitch = 0;
for (let deg = 0; deg <= 90; deg += 5) {
  const heel = deg * D2R;
  for (let it = 0; it < 60; it++) {
    const a = loads(y, pitch, heel);
    const s = 1e-4;
    const b = loads(y + s, pitch, heel);
    const c = loads(y, pitch + s, heel);
    const j00 = (b.F - a.F) / s;
    const j01 = (c.F - a.F) / s;
    const j10 = (b.Mx - a.Mx) / s;
    const j11 = (c.Mx - a.Mx) / s;
    const det = j00 * j11 - j01 * j10;
    y += Math.max(-0.5, Math.min(0.5, (-a.F * j11 + a.Mx * j01) / det));
    pitch += Math.max(-0.05, Math.min(0.05, (-a.Mx * j00 + a.F * j10) / det));
  }
  const gz = loads(y, pitch, heel).Mz / W;
  curve.push([deg, gz]);
  console.log(`${String(deg).padStart(3)}°   ${gz.toFixed(3).padStart(6)}  ${'#'.repeat(Math.max(0, Math.round(gz * 20)))}`);
}
const gm = curve[1][1] / Math.sin(5 * D2R);
const area = (to) => {
  let s = 0;
  for (let i = 1; i < curve.length && curve[i][0] <= to; i++) s += 0.5 * (curve[i][1] + curve[i - 1][1]) * 5 * D2R;
  return s;
};
const max = curve.reduce((a, b) => (b[1] > a[1] ? b : a));
const vanish = curve.find((c, i) => i > 0 && c[1] < 0);
console.log(`GM ${gm.toFixed(2)} m; max GZ ${max[1].toFixed(2)} m at ${max[0]}°; range ${vanish ? `to ${vanish[0]}°` : 'past 90°'}`);
console.log(`area to 30° ${area(30).toFixed(3)} m rad (IMO min 0.055), to 40° ${area(40).toFixed(3)} (min 0.09), 30-40° ${(area(40) - area(30)).toFixed(3)} (min 0.03); GZ at 30° ${curve[6][1].toFixed(2)} m (min 0.20)`);

// --- Free roll decay -----------------------------------------------------------
function decay(throttle) {
  const sea = new TestSea({});
  const b = new VesselSim(def, sea, profile);
  b.place(0, 0, 0);
  const ctx = { ocean: sea, waypoint: null };
  // Settle, and come up to speed.
  for (let i = 0; i < 90 / TICK; i++) {
    sea.time += TICK;
    b.throttleCmd = throttle;
    b.tick(TICK, ctx);
  }
  b.q.multiply(q.setFromAxisAngle(new Vector3(0, 0, 1), -10 * D2R));
  b.omega.set(0, 0, 0);
  const peaks = [];
  let last = b.attitude.roll;
  let dir = 0;
  for (let i = 1; i < 60 / TICK && peaks.length < 3; i++) {
    sea.time += TICK;
    b.throttleCmd = throttle;
    b.tick(TICK, ctx);
    const roll = b.attitude.roll;
    const d = Math.sign(roll - last);
    if (dir && d && d !== dir) peaks.push([i * TICK, last]);
    if (d) dir = d;
    last = roll;
  }
  const at = `${(b.speed / 0.514444).toFixed(1).padStart(4)} kt`;
  if (peaks.length < 3) return `${at}: dies out within half a roll (heavily damped)`;
  const T = peaks[2][0] - peaks[0][0];
  const dl = Math.log(Math.abs(peaks[0][1] / peaks[2][1]));
  const zeta = dl / Math.sqrt(4 * Math.PI ** 2 + dl * dl);
  return `${at}: period ${T.toFixed(1)} s, damping ${zeta.toFixed(2)} of critical`;
}
console.log('roll decay from 10°:');
console.log('  ' + decay(0));
console.log('  ' + decay(0.5));
