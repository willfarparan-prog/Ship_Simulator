// ---------------------------------------------------------------------------
// Shallow water and close quarters (src/sim/shallow.js), checked headless.
//
//   npm run shallow
//
// Each run sets the sea bed up as a formula (flat shallows, a dredged
// channel, a shelving bank) on the test sea and drives a boat through it,
// against the same run in deep water:
//   squat        sinkage at bow and stern against Barrass's formula
//   turning      tactical diameter, deep against 1.2 drafts of water
//   bank effect  off the channel's centreline: she sheers away from the near
//                bank and needs helm toward it to hold her line
//   interaction  a tanker overtaking a container ship 40 m off
//   grounding    driven onto a shelving bank: stops, trims, sits; a light
//                touch backs off, a hard grounding does not
// It fails if a result falls outside what ships are known to do.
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
const { Vector3 } = await import('../src/sim/math.js');

const KT = 0.514444;
const defs = Object.fromEntries(FLEET.map((d) => [d.id, d]));
const profiles = {};
const make = (id, sea) => new VesselSim(defs[id], sea, (profiles[id] ??= buildModel(defs[id]).profile));
const run = (vs, sec, helm) => {
  const n = Math.round(sec / TICK);
  for (let i = 0; i < n; i++) {
    const t = i * TICK;
    for (const v of vs) helm?.(t, v);
    for (const v of vs) v.ocean.time = t;
    for (const v of vs) v.step(TICK);
  }
};
/** P-control of the throttle for a speed through the water (knots). */
const holdSpeed = (v, kts) => {
  v.throttleCmd = Math.max(-1, Math.min(1, v.throttleCmd + ((kts * KT - v.speed) / (kts * KT)) * 0.02));
};
const bowStern = (v) => {
  const L = v.def.hull.L;
  const b = new Vector3(0, 0, -L / 2 - v.cg.z).applyQuaternion(v.q).add(v.pos);
  const s = new Vector3(0, 0, L / 2 - v.cg.z).applyQuaternion(v.q).add(v.pos);
  return { bow: b.y, stern: s.y };
};

let bad = 0;
const check = (ok, text) => {
  console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${text}`);
  if (!ok) bad++;
};

// --- Squat ------------------------------------------------------------------
console.log('== Squat: container ship (T 11 m) in 13.2 m of water (1.2 drafts), open shallows');
for (const kts of [6, 10]) {
  const res = {};
  for (const depth of [1000, 13.2]) {
    const v = make('container', new TestSea({ depth }));
    v.place(0, 0, 0);
    run([v], 240, (t, b) => holdSpeed(b, kts));
    // Average the last 30 s.
    let bow = 0;
    let stern = 0;
    let n = 0;
    run([v], 30, (t, b) => {
      holdSpeed(b, kts);
      const p = bowStern(b);
      bow += p.bow;
      stern += p.stern;
      n++;
    });
    res[depth] = { bow: bow / n, stern: stern / n, kts: v.speed / KT, cb: v.shallow.cb };
  }
  const sb = res[1000].bow - res[13.2].bow;
  const ss = res[1000].stern - res[13.2].stern;
  const vk = res[13.2].kts;
  const barrass = (res[13.2].cb * Math.pow(0.1, 2 / 3) * Math.pow(vk, 2.08)) / 30;
  console.log(`   ${vk.toFixed(1)} kt: bow down ${sb.toFixed(2)} m, stern down ${ss.toFixed(2)} m (Cb ${res[13.2].cb.toFixed(2)}; Barrass, open water: ${barrass.toFixed(2)} m)`);
  const most = Math.max(sb, ss);
  check(most > barrass * 0.6 && most < barrass * 1.5, `most squat ${most.toFixed(2)} m within 60-150% of Barrass`);
}

// --- Turning circle -----------------------------------------------------------
console.log('== Turning: container ship, 10 kt, hard over to starboard');
const diam = {};
for (const depth of [1000, 13.2]) {
  const v = make('container', new TestSea({ depth }));
  v.place(0, 0, 0);
  run([v], 200, (t, b) => holdSpeed(b, 10));
  const x0 = v.pos.x;
  let maxX = 0;
  let turned = 0;
  let last = v.heading;
  run([v], 900, (t, b) => {
    b.steerCmd = 1;
    if (turned < 180) {
      turned += (((b.heading - last + 540) % 360) - 180);
      last = b.heading;
      maxX = Math.max(maxX, b.pos.x - x0);
    }
  });
  diam[depth] = maxX;
}
const ratio = diam[13.2] / diam[1000];
console.log(`   tactical diameter: deep ${diam[1000].toFixed(0)} m (${(diam[1000] / 220).toFixed(1)} L), 1.2 drafts ${diam[13.2].toFixed(0)} m (${(diam[13.2] / 220).toFixed(1)} L), x${ratio.toFixed(2)}`);
check(ratio > 1.3 && ratio < 2.6, 'shallow-water turning circle 1.3-2.6 times the deep one');

// --- Bank effect --------------------------------------------------------------
// A channel running north along x = 0: 160 m wide and 15.5 m deep, side
// slopes of 1 in 5 up to a 6 m bank.
const channel = (x) => Math.max(6, 15.5 - Math.max(0, Math.abs(x) - 80) / 5);
console.log('== Bank effect: container ship, 8 kt up a 160 m channel, 15.5 m deep, 6 m outside');
const bank = {};
for (const off of [0, 40]) {
  // Rudder amidships: where does she go?
  const v = make('container', new TestSea({ depth: channel }));
  v.place(off, 0, 0);
  v.vel.set(0, 0, -8 * KT);
  run([v], 60, (t, b) => {
    holdSpeed(b, 8);
    b.steerCmd = 0;
  });
  // Holding the line with the helm: which way, how much?
  const w = make('container', new TestSea({ depth: channel }));
  w.place(off, 0, 0);
  w.vel.set(0, 0, -8 * KT);
  let steer = 0;
  let n = 0;
  run([w], 240, (t, b) => {
    holdSpeed(b, 8);
    const hdgErr = ((b.heading + 540) % 360) - 180;
    b.steerCmd = Math.max(-1, Math.min(1, -(b.pos.x - off) * 0.02 - hdgErr * 0.15 - b.omega.y * -40));
    if (t > 120) {
      steer += b.steer;
      n++;
    }
  });
  bank[off] = { hdg: ((v.heading + 540) % 360) - 180, dx: v.pos.x - off, helm: ((steer / n) * 180) / Math.PI, drift: w.pos.x - off };
  console.log(`   ${off} m to starboard of the line: rudder amidships, after 60 s heading ${bank[off].hdg.toFixed(1)}°, moved ${bank[off].dx.toFixed(1)} m across · holding the line takes ${bank[off].helm.toFixed(1)}° of helm`);
}
check(Math.abs(bank[0].hdg) < 0.5, 'on the centreline she runs straight');
check(bank[40].hdg < -2, 'near the starboard bank she sheers to port, away from it');
check(bank[40].helm > 1, 'and needs starboard helm, toward the bank, to hold her line');

// --- Interaction --------------------------------------------------------------
const inter = {};
console.log('== Interaction: tanker (11 kt) overtaking a container ship (8 kt), 40 m between the hulls, each helmsman holding his course');
for (const depth of [1000, 18]) {
  const sea = new TestSea({ depth });
  const c = make('container', sea);
  const t = make('tanker', sea);
  const sep = (32.2 + 44) / 2 + 40;
  c.place(0, 0, 0);
  t.place(sep, 280, 0); // a little more than a ship's length astern, on her starboard side
  c.vel.set(0, 0, -8 * KT);
  t.vel.set(0, 0, -11 * KT);
  c.neighbours = t.neighbours = [c, t];
  const most = { dev: 0, helm: 0, tdev: 0, thelm: 0 };
  let minGap = Infinity;
  run([c, t], 240, (tt, b) => {
    holdSpeed(b, b === c ? 8 : 11);
    // A helmsman steering for 000 (a little helm for a little error).
    const err = ((b.heading + 540) % 360) - 180;
    b.steerCmd = Math.max(-1, Math.min(1, -err * 0.12 + b.omega.y * 40));
    const k = b === c ? '' : 't';
    most[k + 'dev'] = Math.max(most[k + 'dev'], Math.abs(err));
    most[k + 'helm'] = Math.max(most[k + 'helm'], Math.abs((b.steer * 180) / Math.PI));
    if (b === c) minGap = Math.min(minGap, t.pos.x - c.pos.x - (32.2 + 44) / 2);
  });
  console.log(
    `   depth ${depth} m: container ship sheered ${most.dev.toFixed(1)}° with up to ${most.helm.toFixed(0)}° of helm, tanker ${most.tdev.toFixed(1)}° with ${most.thelm.toFixed(0)}°; the hulls came within ${minGap.toFixed(0)} m`,
  );
  inter[depth] = most;
}
check(inter[1000].dev < 3 && inter[1000].helm < 12, 'deep water: a few degrees, held with moderate helm');
check(inter[18].dev > inter[1000].dev * 1.5 && inter[18].helm > inter[1000].helm * 1.5, 'shallow water: a bigger sheer, more helm to hold her');
check(inter[18].dev < 25, 'shallow water: still held by a helmsman');

// --- Grounding ----------------------------------------------------------------
// A bank shelving from 20 m up to 1 m over a kilometre, east of x = 400.
const shelf = (x) => Math.max(1, 20 - Math.max(0, x - 400) * 0.019);
console.log('== Grounding: onto a bank shelving from 20 m to 1 m over 1 km');
for (const [id, kts, label, backs] of [
  ['container', 10, 'container ship at 10 kt', false],
  ['container', 3, 'container ship at 3 kt', null],
  ['yacht', 3, 'superyacht at 3 kt', true],
]) {
  const v = make(id, new TestSea({ depth: shelf }));
  const T = v.def.hull.T;
  // Start 300 m short of where the bottom comes up to her draft.
  v.place(400 + (20 - T) / 0.019 - 300 - v.def.hull.L / 2, 0, 90);
  v.vel.set(kts * KT, 0, 0);
  run([v], 600, (t, b) => {
    if (!b.shallow.ground.touching) holdSpeed(b, kts);
    else b.throttleCmd = 0; // she has touched: stop engines
  });
  const g = v.shallow.ground;
  const att = v.attitude;
  const where = v.pos.x;
  const depthThere = shelf(where);
  console.log(
    `   ${label}: touched at ${(g.contactSpeed / KT).toFixed(1)} kt${g.holed ? ' (holed)' : ''}, stopped ${(where - 400 - (20 - T) / 0.019).toFixed(0)} m past the ${T} m contour in ${depthThere.toFixed(1)} m, ` +
      `${g.aground ? `aground with ${((g.force / (v.mass * 9.81)) * 100).toFixed(0)}% of her weight on the bottom` : 'afloat'} · trim ${att.pitch.toFixed(2)}° heel ${att.roll.toFixed(2)}° · ${v.sog.toFixed(2)} m/s`,
  );
  check(g.touching && v.sog < 0.3, `${label}: she touches and stops`);
  // Full astern for five minutes.
  run([v], 300, (t, b) => (b.throttleCmd = -1));
  const off = !v.shallow.ground.touching;
  console.log(`     full astern 5 min: ${off ? `off the bank, ${(v.sog / KT).toFixed(1)} kt astern` : `still aground (${((v.shallow.ground.force / (v.mass * 9.81)) * 100).toFixed(0)}% of her weight on the bottom)`}`);
  if (backs === true) check(off, `${label}: a light grounding backs off`);
  if (backs === false) check(!off, `${label}: a hard grounding does not back off on her own engines`);
}

// --- Cost ---------------------------------------------------------------------
{
  const deep = make('container', new TestSea({ depth: 1000 }));
  const sh = make('container', new TestSea({ depth: shelf }));
  deep.place(0, 0, 90);
  sh.place(1000, 0, 90); // aground on the bank
  run([sh], 20);
  const time = (v) => {
    const t0 = performance.now();
    run([v], 20);
    return ((performance.now() - t0) / (20 / TICK)) * 1000;
  };
  console.log(`== Cost per tick, container ship: deep water ${time(deep).toFixed(0)} µs, aground ${time(sh).toFixed(0)} µs`);
}

process.exit(bad ? 1 : 0);
