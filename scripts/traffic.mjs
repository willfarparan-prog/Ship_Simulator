// ---------------------------------------------------------------------------
// AI traffic, run headless.
//
//   npm run traffic            lanes, encounters, a busy hour off Miami
//   npm run traffic -- --trace  more detail
//
// 1. Lanes: every lane, both ways and kept to starboard, against the game's
//    coastline and the GEBCO depths: no lane may cross land, and the lanes
//    for ships must stay in water deep enough for them.
// 2. Encounters: two ships set up on a collision course in open water, one
//    for each rule (head-on, crossing, overtaking, a give-way ship that
//    never acts, a sailing yacht, a ship stopped in the water). Checks who
//    altered, which way, and how close they came.
// 3. Traffic: the sea round Government Cut filled to "busy" for an hour of
//    game time: nobody on land, nobody hit, and what it costs per frame.
// Fails (exit 1) if any check fails.
// ---------------------------------------------------------------------------

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Node's fetch has no file: URLs, and the sea-bed loader asks for one.
const netFetch = globalThis.fetch;
globalThis.fetch = async (u, ...rest) => {
  if (!String(u).startsWith('file:')) return netFetch(u, ...rest);
  const b = await readFile(fileURLToPath(String(u)));
  return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
};

const ctx2d = new Proxy(function () {}, {
  get: (t, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => ctx2d),
  set: () => true,
  apply: () => ctx2d,
});
const fakeCanvas = () => ({ width: 0, height: 0, style: {}, getContext: () => ctx2d, addEventListener() {} });
globalThis.document ??= { createElement: fakeCanvas, createElementNS: fakeCanvas };

const THREE = await import('three');
const { Land } = await import('../src/world/land.js');
const { Traffic, TRAFFIC_TYPES, safeDistance } = await import('../src/sim/traffic.js');
const { ROUTES, inChannel } = await import('../src/world/traffic-routes.js');
const { unproject, project } = await import('../src/world/geo.js');
const { STATUS, angleTo, encounter, holdEncounter } = await import('../src/sim/colregs.js');
const { loadBathymetry, seabedDepth } = await import('../src/water/bathy.js');
const { chartedDepth } = await import('../src/world/channels.js');

const trace = process.argv.includes('--trace');
const land = new Land(new THREE.Scene());
let bad = 0;
const check = (ok, text) => {
  console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${text}`);
  if (!ok) bad++;
};

// The game's charted depths: GEBCO with the dredged channels cut in.
const bathy = await loadBathymetry();
const depth = chartedDepth({ seabed: (x, z) => seabedDepth(bathy, x, z), land, extra: () => [] });
/** Gap between two hull capsules (segment to segment, less the radii). */
function segSeg(a, b) {
  const pt = (px, pz, c) => {
    const dx = c.bx - c.ax;
    const dz = c.bz - c.az;
    const l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.min(Math.max(((px - c.ax) * dx + (pz - c.az) * dz) / l2, 0), 1) : 0;
    return Math.hypot(c.ax + dx * t - px, c.az + dz * t - pz);
  };
  // Segments in a plane: the closest pair includes an end point unless they cross.
  const cross = (p, q, r) => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  const A = { x: a.ax, z: a.az }, B = { x: a.bx, z: a.bz }, C = { x: b.ax, z: b.az }, D = { x: b.bx, z: b.bz };
  const hit = cross(A, B, C) * cross(A, B, D) < 0 && cross(C, D, A) * cross(C, D, B) < 0;
  const d = hit ? 0 : Math.min(pt(a.ax, a.az, b), pt(a.bx, a.bz, b), pt(b.ax, b.az, a), pt(b.bx, b.bz, a));
  return d - a.r - b.r;
}
const isClear = (x, z, r) => !land.isLand(x, z) && land.distanceToCoast(x, z, r) >= r;
let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

// --- 1. Lanes ---------------------------------------------------------------------

console.log('== Lanes against the coast and the depths');
{
  const tr = new Traffic({ routes: ROUTES, env: { isClear, depth }, random });
  for (const r of ROUTES) {
    const biggest = Math.max(...Object.keys(r.types).map((k) => TRAFFIC_TYPES[k].draft));
    let worst = { coast: Infinity };
    let shoal = { d: Infinity };
    for (const dir of r.oneWay ? [r.oneWay] : [1, -1]) {
      const lp = tr._lanePath(r, 0, dir);
      for (let i = 1; i < lp.path.length; i++) {
        const a = lp.path[i - 1];
        const b = lp.path[i];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        for (let s = 0; s <= len; s += 50) {
          const x = a.x + ((b.x - a.x) * s) / len;
          const z = a.z + ((b.z - a.z) * s) / len;
          const c = land.isLand(x, z) ? 0 : land.distanceToCoast(x, z, 1000);
          if (c < worst.coast) worst = { coast: c, x, z, leg: i };
          const d = depth(x, z);
          // The last leg into a Bahamas harbour: dredged, but not charted
          // here (GEBCO's 450 m cells smear the harbour).
          const port = !inChannel(x, z, 400) && (i === lp.path.length - 1 || i === 1) && r.name !== 'Bimini run' && r.name !== 'Miami Beach shore run';
          if (!port && d < shoal.d) shoal = { d, x, z, leg: i };
        }
      }
    }
    const ll = (p) => { const q = unproject(p.x, p.z); return `${q.lat.toFixed(3)},${q.lon.toFixed(3)} leg ${p.leg}`; };
    check(worst.coast >= 60, `${r.name}: ${worst.coast.toFixed(0)} m from the coast at worst (${ll(worst)})`);
    check(shoal.d >= biggest + 1, `${r.name}: ${shoal.d.toFixed(1)} m of water at the shoalest (draft ${biggest} m, ${ll(shoal)})`);
  }
}

// --- 2. Encounters ------------------------------------------------------------

const KT = 0.514444;
const NM = 1852;
const DT = 0.5;

/** Two ships on a collision course; run until they are past. */
function duel(name, a, b, expect) {
  const tr = new Traffic({ routes: [], env: { isClear: () => true, depth: () => 1000 }, random });
  tr.count = 0;
  const mk = (o) => {
    const T = TRAFFIC_TYPES[o.type];
    const far = 40000;
    const path = [{ x: o.x, z: o.z }, { x: o.x + Math.sin((o.hdg * Math.PI) / 180) * far, z: o.z - Math.cos((o.hdg * Math.PI) / 180) * far }];
    const s = tr.add({ ...o, path, speed: o.kts * KT });
    if (o.status) s.status = o.status;
    if (o.stopped) {
      s.speed = s.cruise = 0;
      s.path = null;
      s.cmdSpeed = 0;
      s.ignoreRules = true;
    }
    s.T = { ...T };
    return s;
  };
  const A = mk(a);
  const B = mk(b);
  const h0 = { A: A.heading, B: B.heading };
  let minGap = Infinity;
  let maxTurn = { A: 0, B: 0 };
  let firstTurn = { A: null, B: null };
  const signals = [];
  for (let t = 0; t < 50 * 60; t += DT) {
    tr.update(DT, null);
    for (const e of tr.events.splice(0)) signals.push(`${e.ship === A ? 'A' : 'B'} ${e.text.split(':')[0]}`);
    // Gap between the hulls (capsule to capsule, sampled).
    minGap = Math.min(minGap, segSeg(tr.capsule(A, {}), tr.capsule(B, {})));
    for (const [k, s] of [['A', A], ['B', B]]) {
      const turn = angleTo(s.heading, h0[k]);
      if (Math.abs(turn) > Math.abs(maxTurn[k])) maxTurn[k] = turn;
      if (firstTurn[k] === null && Math.abs(turn) > 5) firstTurn[k] = { t, dir: Math.sign(turn), range: Math.hypot(A.pos.x - B.pos.x, A.pos.z - B.pos.z) };
    }
    if (trace && t % 60 === 0) console.log(`     t ${t}s A hdg ${A.heading.toFixed(0)} ${(A.speed / KT).toFixed(1)} kt ${A.avoid ? `[${A.avoid.why}]` : ''} | B hdg ${B.heading.toFixed(0)} ${(B.speed / KT).toFixed(1)} kt ${B.avoid ? `[${B.avoid.why}]` : ''} | range ${(Math.hypot(A.pos.x - B.pos.x, A.pos.z - B.pos.z) / NM).toFixed(2)} nm`);
  }
  console.log(`== ${name}`);
  const ft = (f) => (f ? `${f.dir > 0 ? 'to starboard' : 'to port'} at ${(f.range / NM).toFixed(1)} nm` : 'never');
  console.log(`   A ${A.name} turned ${maxTurn.A.toFixed(0)}° (${ft(firstTurn.A)}), B ${B.name} turned ${maxTurn.B.toFixed(0)}° (${ft(firstTurn.B)}), closest ${minGap.toFixed(0)} m between hulls`);
  if (signals.length) console.log(`   signals: ${[...new Set(signals)].join('; ')}`);
  expect({ A, B, maxTurn, firstTurn, minGap, signals, dSafe: safeDistance(A.T.L, B.T.L) });
}

// Head-on: both alter to starboard.
duel(
  'Head-on (Rule 14)',
  { type: 'container', x: 0, z: 0, hdg: 0, kts: 16 },
  { type: 'bulk', x: 30, z: -8 * NM, hdg: 180, kts: 13 },
  ({ maxTurn, minGap, dSafe, firstTurn }) => {
    check(firstTurn.A?.dir > 0 && firstTurn.B?.dir > 0 && Math.abs(maxTurn.A) > 20 && Math.abs(maxTurn.B) > 20, 'both altered to starboard');
    check(minGap > dSafe * 0.6, `passed at a safe distance (${minGap.toFixed(0)} m, want > ${(dSafe * 0.6).toFixed(0)})`);
  },
);

// Crossing: B comes from A's starboard on a collision course. A gives way.
{
  const vA = 15 * KT;
  const vB = 14 * KT;
  const T = 14 * 60; // meet in 14 minutes at (0, -vA T)
  duel(
    'Crossing (Rules 15-17)',
    { type: 'container', x: 0, z: 0, hdg: 0, kts: 15 },
    { type: 'tanker', x: vB * T, z: -vA * T, hdg: 270, kts: 14 },
    ({ maxTurn, minGap, dSafe, firstTurn }) => {
      check(firstTurn.A?.dir > 0 && Math.abs(maxTurn.A) > 20, `give-way ship altered to starboard (${maxTurn.A.toFixed(0)}°)`);
      check(Math.abs(maxTurn.B) < 3, `stand-on ship held her course (${maxTurn.B.toFixed(1)}°)`);
      check(firstTurn.A && firstTurn.A.range > 2.5 * NM, 'and acted early');
      check(minGap > dSafe * 0.6, `passed at a safe distance (${minGap.toFixed(0)} m)`);
    },
  );
}

// Overtaking: A comes up from astern of B; A keeps clear, B holds on.
duel(
  'Overtaking (Rule 13)',
  { type: 'cruise', x: 0, z: 0, hdg: 10, kts: 19 },
  { type: 'cargo', x: Math.sin(0.1745) * 2 * NM, z: -Math.cos(0.1745) * 2 * NM, hdg: 10, kts: 11 },
  ({ maxTurn, minGap, dSafe }) => {
    check(Math.abs(maxTurn.A) > 20, `overtaking ship altered (${maxTurn.A.toFixed(0)}°)`);
    check(Math.abs(maxTurn.B) < 3, 'ship being overtaken held her course');
    check(minGap > dSafe * 0.5, `passed clear (${minGap.toFixed(0)} m)`);
  },
);

// The give-way ship never acts: the stand-on ship warns, then saves herself.
{
  const vA = 15 * KT;
  const vB = 12 * KT;
  const T = 14 * 60;
  duel(
    'Give-way ship not acting (Rules 17(b), 34(d))',
    { type: 'container', x: 0, z: 0, hdg: 0, kts: 15, ignoreRules: true },
    { type: 'cargo', x: vB * T, z: -vA * T, hdg: 270, kts: 12 },
    ({ maxTurn, minGap, signals }) => {
      check(signals.some((s) => s.startsWith('B five short')), 'stand-on ship sounded five short blasts');
      check(Math.abs(maxTurn.B) > 20, `then took action herself (${maxTurn.B.toFixed(0)}°)`);
      check(minGap > 0, `no collision (${minGap.toFixed(0)} m)`);
    },
  );
}

// A sailing yacht crossing from port: Rule 15 would make the ship stand on,
// but Rule 18 puts a power-driven ship out of the way of a sailing vessel.
{
  const vA = 12 * KT;
  const vB = 6 * KT;
  const T = 8 * 60;
  duel(
    'Sailing yacht crossing from port (Rule 18)',
    { type: 'cargo', x: 0, z: 0, hdg: 0, kts: 12 },
    { type: 'sail', x: -vB * T, z: -vA * T, hdg: 90, kts: 6 },
    ({ maxTurn, minGap, dSafe }) => {
      check(Math.abs(maxTurn.A) > 20, `the ship kept clear (${maxTurn.A.toFixed(0)}°)`);
      check(Math.abs(maxTurn.B) < 3, 'the yacht held her course');
      check(minGap > dSafe * 0.5, `passed clear (${minGap.toFixed(0)} m)`);
    },
  );
}

// A ship lying stopped dead ahead.
duel(
  'Ship stopped in the water ahead (Rule 18)',
  { type: 'tanker', x: 0, z: 0, hdg: 45, kts: 13 },
  { type: 'cargo', x: Math.sin(0.785) * 4 * NM, z: -Math.cos(0.785) * 4 * NM, hdg: 200, kts: 0, stopped: true },
  ({ maxTurn, minGap, dSafe }) => {
    check(Math.abs(maxTurn.A) > 20, `altered round her (${maxTurn.A.toFixed(0)}°)`);
    check(minGap > dSafe * 0.5, `passed clear (${minGap.toFixed(0)} m)`);
  },
);

// The advice on the bridge: judged when the risk first arises, and kept.
{
  console.log('== Advice as she crosses your bow');
  const you = (t, kts = 8) => ({ x: 0, z: -kts * KT * t, hdg: 0, vx: 0, vz: -kts * KT, status: STATUS.power });
  // From your port side, passing 300 m ahead of you after five minutes.
  const her = (t) => ({ x: 12 * KT * (t - 300) + 300, z: -8 * KT * 300 - 300, hdg: 90, vx: 12 * KT, vz: 0, status: STATUS.power });
  const raw = new Set();
  const kept = new Set();
  let held = null;
  for (let t = 0; t < 400; t += 1) {
    const own = you(t);
    const tgt = her(t);
    const e = encounter(own, tgt);
    held = holdEncounter(held, own, tgt, e);
    if (e.tcpa > 0 && e.cpa < 0.5 * NM) raw.add(e.role);
    if (held) kept.add(held.role);
  }
  check(raw.has('give-way') && raw.has('stand-on'), `the bearing alone would have changed its mind (${[...raw].join(', ')})`);
  check(kept.size === 1 && kept.has('stand-on'), `kept: ${[...kept].join(', ')}`);
  check(held === null, 'and dropped once she is past');
  // Lying stopped she must keep clear of you; get under way and it is judged again.
  const still = { ...you(0), vx: 0, vz: 0 };
  const tgt = { x: 2000, z: 0, hdg: 270, vx: -12 * KT, vz: 0, status: STATUS.power };
  const first = holdEncounter(null, still, tgt, encounter(still, tgt));
  const moving = { x: 0, z: 800, hdg: 0, vx: 0, vz: -8 * KT, status: STATUS.power };
  const second = holdEncounter(first, moving, tgt, encounter(moving, tgt));
  check(first?.kind === 'status' && first.role === 'stand-on' && second?.kind === 'crossing' && second.role === 'give-way', `stopped: ${first?.kind}, ${first?.role}; under way: ${second?.kind}, ${second?.role}`);
}

// --- 3. A busy hour off Miami -------------------------------------------------

function busy(name, focus, minutes) {
  console.log(`== ${name}`);
  const tr = new Traffic({ routes: ROUTES, env: { isClear, depth }, inChannel, random });
  tr.setDensity('busy');
  // You, lying stopped off the Cut: the AI must keep clear of you too.
  const you = { id: 'you', x: focus.x, z: focus.z, vx: 0, vz: 0, hdg: 90, status: STATUS.power, L: 50, B: 10, name: 'you' };
  const dt = 1 / 30;
  let worst = 0;
  let total = 0;
  let frames = 0;
  let aground = 0;
  let near = 0;
  let youClose = Infinity;
  let youBy = '';
  const kinds = new Map();
  let signals = 0;
  let spawned = new Set();
  for (let t = 0; t < minutes * 60; t += dt) {
    const t0 = performance.now();
    tr.update(dt, focus, [you]);
    const ms = performance.now() - t0;
    total += ms;
    worst = Math.max(worst, ms);
    frames++;
    signals += tr.events.length;
    tr.events.length = 0;
    if (frames % 30 === 0) {
      for (const s of tr.ships) {
        spawned.add(s.id);
        kinds.set(s.type, (kinds.get(s.type) ?? 0) + (spawned.size > kinds.size ? 0 : 0));
        if (land.isLand(s.pos.x, s.pos.z)) {
          aground++;
          if (trace && !s._toldLand) {
            s._toldLand = true;
            const q = unproject(s.pos.x, s.pos.z);
            console.log(`     t ${(t / 60).toFixed(1)} min: ${s.name} (${s.type}, ${s.route}) on land at ${q.lat.toFixed(4)},${q.lon.toFixed(4)} leg ${s.leg}/${s.path?.length} ${s.done ? 'done' : ''} avoid ${s.avoid?.why ?? '-'} hdg ${s.heading.toFixed(0)} ${(s.speed / KT).toFixed(1)} kt`);
          }
        }
        const g = segSeg(tr.capsule(s, {}), { ax: you.x - 25, az: you.z, bx: you.x + 25, bz: you.z, r: 5 });
        if (g < youClose) {
          youClose = g;
          youBy = `${s.name} (${s.type}, ${(s.speed / KT).toFixed(1)} kt, ${s.avoid?.why ?? 'no action'}, ${JSON.stringify(s.roles.get('you') ?? null)}, ${s._narrow ?? 'open'})`;
        }
      }
      for (let i = 0; i < tr.ships.length; i++)
        for (let j = i + 1; j < tr.ships.length; j++) {
          const a = tr.ships[i];
          const b = tr.ships[j];
          const d = segSeg(tr.capsule(a, {}), tr.capsule(b, {}));
          if (d < 0) {
            near++;
            if (trace && (a._toldNear ?? 0) < t - 60 && (a._toldNear = t)) console.log(`     t ${(t / 60).toFixed(1)} min: ${a.name} (${a.type}, ${a.route}${a.done ? ' done' : ''}, ${(a.speed / KT).toFixed(1)} kt) and ${b.name} (${b.type}, ${b.route}${b.done ? ' done' : ''}, ${(b.speed / KT).toFixed(1)} kt) overlap (${a.avoid?.why ?? '-'} / ${b.avoid?.why ?? '-'}) at ${unproject(a.pos.x, a.pos.z).lat.toFixed(4)},${unproject(a.pos.x, a.pos.z).lon.toFixed(4)}`);
          }
        }
    }
  }
  const types = {};
  console.log(`   ${spawned.size} ships over ${minutes} min, ${tr.ships.length} on the water at the end: ${tr.ships.map((s) => s.type).sort().join(', ')}`);
  console.log(`   ${signals} sound signals · update ${(total / frames).toFixed(3)} ms a frame on average, ${worst.toFixed(2)} ms at worst`);
  check(aground === 0, `nobody on land (${aground})`);
  check(near === 0, `no two hulls overlapping (${near})`);
  check(youClose > 20, `kept clear of you (closest ${youClose.toFixed(0)} m between hulls: ${youBy})`);
  check(total / frames < 0.5, 'cheap: under half a millisecond a frame');
  return types;
}
busy('A busy hour off Government Cut', project(25.7628, -80.09), 60);
busy('Half an hour off Nassau', project(25.12, -77.36), 30);

console.log(bad ? `\n${bad} check(s) failed` : '\nAll checks passed');
process.exit(bad ? 1 : 0);
