// ---------------------------------------------------------------------------
// Changing weather, run headless.
//
//   npm run weather            the stories, smoothness, cost, traffic in fog
//   npm run weather -- --trace  an hourly log of each story
//
// 1. Stories: each one sailed for twelve hours on a ship heading east out
//    of Miami at 10 knots. The trade wind stays a trade wind; the cold front
//    builds, its squall line comes through, and the wind veers round to the
//    north-west; the squalls bring rain that shuts the visibility down; the
//    sea fog closes in for hours and then lifts (a thirteen-hour run).
// 2. Smooth and repeatable: the sea's wind never jumps (the waves follow
//    it), nothing is ever NaN, and the same seed gives the same weather.
// 3. Cost: microseconds per update, cells and all.
// 4. Traffic in fog: two ships meeting in 400 m visibility slow down, sound
//    a prolonged blast every two minutes or less (Rule 35), alter to
//    starboard for a ship ahead they cannot see (Rule 19(d)), and pass clear.
// Fails (exit 1) if any check fails.
// ---------------------------------------------------------------------------

const { Weather, STORIES } = await import('../src/sim/weather.js');
const { Traffic, TRAFFIC_TYPES } = await import('../src/sim/traffic.js');
const { angleTo } = await import('../src/sim/colregs.js');

const trace = process.argv.includes('--trace');
const KT = 0.514444;
const NM = 1852;
let bad = 0;
const check = (ok, text) => {
  console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${text}`);
  if (!ok) bad++;
};

/** Twelve hours of a story on a ship heading east at 10 knots. */
function sail(story, { hours = 12, startHour = 8, seed = 3, dt = 10 } = {}) {
  const w = new Weather({ story, startHour, seed });
  const pos = { x: 0, z: 0 };
  const log = [];
  let from0 = null;
  let unwrapped = 0;
  let prev = null;
  let maxSeaStep = 0;
  let maxSeaTurn = 0;
  let nan = false;
  for (let t = 0; t <= hours * 3600; t += dt) {
    pos.x += 10 * KT * dt;
    w.update(dt, pos);
    const L = w.local;
    if (![L.windSpeed, L.windFrom, L.rain, L.visibility, w.sea.windSpeed, w.sea.windFrom].every(Number.isFinite)) nan = true;
    // The base wind's direction, unwrapped: how far it has swung.
    const from = w.base.fromDeg;
    if (from0 === null) from0 = from;
    else unwrapped += angleTo(from, prev.from);
    if (prev) {
      maxSeaStep = Math.max(maxSeaStep, Math.abs(w.sea.windSpeed - prev.sea));
      maxSeaTurn = Math.max(maxSeaTurn, Math.abs(angleTo(w.sea.windFrom, prev.seaFrom)));
    }
    prev = { from, sea: w.sea.windSpeed, seaFrom: w.sea.windFrom };
    log.push({ h: t / 3600, kts: L.windSpeed / KT, from: L.windFrom, rain: L.rain, vis: L.visibility, cells: w.cells.length });
  }
  if (trace) {
    console.log(`   -- ${story}`);
    for (const e of log.filter((_, i) => i % 360 === 0)) console.log(`      ${e.h.toFixed(0).padStart(2)} h  ${e.kts.toFixed(0).padStart(2)} kt from ${e.from.toFixed(0).padStart(3)}  rain ${e.rain.toFixed(1).padStart(5)} mm/h  vis ${(e.vis / NM).toFixed(1).padStart(5)} nm  cells ${e.cells}`);
  }
  const under = (m) => (log.filter((e) => e.vis < m).length * dt) / 60;
  return {
    w,
    log,
    veer: unwrapped,
    maxKts: Math.max(...log.map((e) => e.kts)),
    minKts: Math.min(...log.map((e) => e.kts)),
    minVis: Math.min(...log.map((e) => e.vis)),
    maxRain: Math.max(...log.map((e) => e.rain)),
    under,
    maxSeaStep,
    maxSeaTurn,
    nan,
  };
}

// --- 1. The stories -----------------------------------------------------------

const runs = {};
for (const id of Object.keys(STORIES)) runs[id] = sail(id, { hours: id === 'fog' ? 13 : 12 });

console.log('== Trade wind');
{
  const r = runs.trades;
  check(r.minKts > 6 && r.maxKts < 28, `a steady breeze (${r.minKts.toFixed(0)} to ${r.maxKts.toFixed(0)} kt)`);
  check(r.log.every((e) => e.from > 50 && e.from < 170), 'from the east the whole time');
  check(r.under(NM) < 20, `only the odd shower cuts the visibility (${r.under(NM).toFixed(0)} min under 1 nm)`);
}

console.log('== Cold front');
{
  const r = runs.front;
  check(r.veer > 120, `the wind veered ${r.veer.toFixed(0)}° (clockwise, want > 120)`);
  check(r.maxKts >= 25, `and blew hard (${r.maxKts.toFixed(0)} kt at most)`);
  const line = r.log.filter((e) => e.h > 4 && e.h < 8 && e.rain > 10);
  check(line.length > 0, `the squall line came through (${line.length ? `heavy rain from ${line[0].h.toFixed(1)} h` : 'no heavy rain'})`);
  const late = r.log.filter((e) => e.h > 11);
  check(late.every((e) => e.vis > 5 * NM), 'clear behind it');
}

console.log('== Squalls');
{
  const r = runs.squalls;
  check(r.minVis < 2000, `rain brought the visibility down to ${r.minVis.toFixed(0)} m`);
  check(r.maxKts > 25, `with gusts in the squalls (${r.maxKts.toFixed(0)} kt)`);
  check(r.under(NM) < 180, `but they pass (${r.under(NM).toFixed(0)} min under 1 nm in 12 h)`);
}

console.log('== Sea fog');
{
  const r = runs.fog;
  check(r.under(1000) > 60, `thick for hours (${r.under(1000).toFixed(0)} min under 1 km)`);
  check(r.minVis < 500, `down to ${r.minVis.toFixed(0)} m in the banks`);
  const late = r.log.filter((e) => e.h > 12.25);
  check(late.every((e) => e.vis > 5 * NM), `and lifted by the end (${(Math.min(...late.map((e) => e.vis)) / NM).toFixed(1)} nm)`);
  check(r.maxKts < 15, `in a light wind (${r.maxKts.toFixed(0)} kt at most)`);
}

// --- 2. Smooth and repeatable ----------------------------------------------------

console.log('== Smooth and repeatable');
for (const [id, r] of Object.entries(runs)) {
  check(!r.nan, `${id}: never NaN`);
  // The waves follow the wind over a quarter of an hour: even a squall's
  // 40 knot gust front moves them by a small step at a time.
  check(r.maxSeaStep < 0.25 && r.maxSeaTurn < 2, `${id}: the sea's wind never jumps (${r.maxSeaStep.toFixed(3)} m/s, ${r.maxSeaTurn.toFixed(2)}° per 10 s at most)`);
}
{
  const a = sail('front', { hours: 6 });
  const b = sail('front', { hours: 6 });
  const c = sail('front', { hours: 6, seed: 4 });
  const same = a.log.every((e, i) => e.kts === b.log[i].kts && e.vis === b.log[i].vis);
  const differs = a.log.some((e, i) => e.kts !== c.log[i].kts);
  check(same, 'the same seed gives the same weather');
  check(differs, 'another seed gives other weather');
}
{
  // A stopped clock still says what the weather is.
  const w = new Weather({ story: 'fog', startHour: 10 });
  w.update(0, { x: 0, z: 0 });
  check(Number.isFinite(w.local.visibility) && Number.isFinite(w.local.windSpeed), 'a stopped clock still gives the weather');
}

// --- 3. Cost -----------------------------------------------------------------------

console.log('== Cost');
{
  const w = new Weather({ story: 'squalls', startHour: 14 });
  const pos = { x: 0, z: 0 };
  for (let i = 0; i < 2000; i++) w.update(1 / 60, pos); // warm up
  const N = 20000;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) {
    pos.x += 0.1;
    w.update(1 / 60, pos);
  }
  const us = ((performance.now() - t0) / N) * 1000;
  check(us < 50, `${us.toFixed(1)} µs per frame with ${w.cells.length} cells (want < 50)`);
}

// --- 4. Traffic in fog -------------------------------------------------------------

console.log('== Traffic in fog (Rules 6, 19, 35)');
{
  let seed = 11;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const VIS = 400;
  const tr = new Traffic({ routes: [], env: { isClear: () => true, depth: () => 1000, visibility: () => VIS }, random });
  tr.count = 0;
  const mk = (o) => {
    const far = 40000;
    const r = (o.hdg * Math.PI) / 180;
    const s = tr.add({ ...o, path: [{ x: o.x, z: o.z }, { x: o.x + Math.sin(r) * far, z: o.z - Math.cos(r) * far }], speed: o.kts * KT });
    s.T = { ...TRAFFIC_TYPES[o.type] };
    return s;
  };
  // Head-on, a little offset, neither able to see the other.
  const A = mk({ type: 'container', x: 0, z: 0, hdg: 0, kts: 16 });
  const B = mk({ type: 'bulk', x: 40, z: -6 * NM, hdg: 180, kts: 13 });
  const cruise = { A: A.cruise, B: B.cruise };
  const h0 = { A: A.heading, B: B.heading };
  const blasts = { A: [], B: [] };
  let minRange = Infinity;
  let minSpeed = { A: Infinity, B: Infinity };
  const first = { A: null, B: null };
  for (let t = 0; t < 60 * 60; t += 0.5) {
    tr.update(0.5, null);
    for (const e of tr.events.splice(0)) if (e.kind === 'fog') blasts[e.ship === A ? 'A' : 'B'].push(t);
    const range = Math.hypot(A.pos.x - B.pos.x, A.pos.z - B.pos.z);
    minRange = Math.min(minRange, range);
    for (const [k, s] of [['A', A], ['B', B]]) {
      minSpeed[k] = Math.min(minSpeed[k], s.speed);
      const turn = angleTo(s.heading, h0[k]);
      if (first[k] === null && Math.abs(turn) > 5) first[k] = { dir: Math.sign(turn), range };
    }
    if (trace && t % 120 === 0) console.log(`      t ${t}s A ${A.heading.toFixed(0)}° ${(A.speed / KT).toFixed(1)} kt | B ${B.heading.toFixed(0)}° ${(B.speed / KT).toFixed(1)} kt | ${(range / NM).toFixed(2)} nm`);
  }
  const gaps = (l) => l.slice(1).map((t, i) => t - l[i]);
  const maxGap = Math.max(...gaps(blasts.A), ...gaps(blasts.B));
  check(minSpeed.A < cruise.A * 0.6 && minSpeed.B < cruise.B * 0.6, `both slowed to a safe speed (${(minSpeed.A / KT).toFixed(1)} and ${(minSpeed.B / KT).toFixed(1)} kt)`);
  check(blasts.A.length >= 20 && blasts.B.length >= 20 && maxGap <= 120, `fog signals every ${maxGap.toFixed(0)} s or less (${blasts.A.length} and ${blasts.B.length} in the hour)`);
  check(first.A?.dir > 0 && first.B?.dir > 0, `both altered to starboard for a ship ahead (${first.A ? `A at ${(first.A.range / NM).toFixed(1)} nm` : 'A never'}, ${first.B ? `B at ${(first.B.range / NM).toFixed(1)} nm` : 'B never'})`);
  const clear = (A.T.L + B.T.L) / 2;
  check(minRange > clear * 1.5, `passed clear (${minRange.toFixed(0)} m between them at the closest)`);
}

console.log(bad ? `\n${bad} check(s) failed` : '\nAll weather checks passed');
process.exit(bad ? 1 : 0);
