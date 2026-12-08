// ---------------------------------------------------------------------------
// Storm test: one boat on a random sea for a few minutes, several seeds.
//
//   npm run storm -- yacht                       30 kt, stopped beam-on
//   npm run storm -- yacht --wind 45 --heading head --throttle 0.8
//   npm run storm -- tug --hold --long-crested --seeds 8
//
// Options:
//   --wind <kt>        wind speed (default 30); the sea is fully developed
//   --heading <h>      beam (default, stopped, sea from starboard), head,
//                      following, quarter (sea 45 deg on the starboard quarter)
//   --throttle <0..1>  engine order; 0 by default for beam, 0.6 otherwise
//   --hold             hold the heading exactly (captive in yaw), for the
//                      worst case beam-on; otherwise a simple autopilot
//                      steers when under way and a stopped boat drifts
//   --long-crested     every wave from the same direction (no spreading)
//   --seeds <n>        number of seeds (default 6), --seed0 <n> the first
//   --seconds <s>      length of each run (default 300)
//   --trace            print roll, heading and deck water every 0.25 s
//
// The sea is the game's (water/fft.js) as a direct sum of Airy waves: a
// Pierson-Moskowitz wind sea (peak w = 0.855 g / U) spread around the wind
// with the Mitsuyasu cos^2s(theta/2) law, a 1.2 m 11 s swell 30 deg off the
// wind, and the same choppy sideways motion, with the choppiness the game
// works out for that wind. Heights are found the way ocean.js does, by
// undoing the sideways motion. Wave orbital velocities follow linear theory.
//
// It prints the worst and RMS roll, the worst pitch, the most water on deck,
// the heading range and whether the boat capsized (roll past 100 deg).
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
const { FFTWaves } = await import('../src/water/fft.js');
const { Vector3, Quaternion } = await import('../src/sim/math.js');

const G = 9.81;
const KT = 0.514444;
const TAU = Math.PI * 2;

// --- Arguments ---------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};
const flag = (name) => argv.includes(`--${name}`);
const VALUED = ['wind', 'heading', 'throttle', 'seeds', 'seed0', 'seconds'];
const boatId = argv.find((a, i) => !a.startsWith('--') && !VALUED.includes(argv[i - 1]?.slice(2))) ?? 'yacht';
const def = FLEET.find((d) => d.id === boatId);
if (!def) {
  console.error(`No boat called ${boatId}. Boats: ${FLEET.map((d) => d.id).join(', ')}`);
  process.exit(2);
}
const windKts = Number(opt('wind', 30));
const heading = opt('heading', 'beam');
const relSea = { beam: 90, head: 0, following: 180, quarter: 135 }[heading];
if (relSea === undefined) {
  console.error('--heading must be beam, head, following or quarter');
  process.exit(2);
}
const throttle = Number(opt('throttle', heading === 'beam' ? 0 : 0.6));
const hold = flag('hold');
const longCrested = flag('long-crested');
const seeds = Number(opt('seeds', 6));
const seed0 = Number(opt('seed0', 1));
const seconds = Number(opt('seconds', 300));
const trace = flag('trace');
const U = windKts * KT;
const WIND_FROM = 90; // the sea comes from the east

// --- The sea -------------------------------------------------------------------
function mulberry(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class StormSea {
  constructor(seed, { n = 100, swellH = 1.2, swellT = 11, swellFrom = WIND_FROM + 30 } = {}) {
    const rand = mulberry(seed * 7919);
    this.time = 0;
    this.params = { windSpeed: U, windFrom: WIND_FROM };
    // The game's own choppiness and cascade sizes for this wind.
    const fft = new FFTWaves();
    const st = fft.build({ windSpeed: U, windFrom: WIND_FROM, heightScale: 1, choppiness: 0.75, swellHeight: swellH, swellPeriod: swellT, swellFrom });
    const kEdge = [(TAU * 32) / fft.L[0], (TAU * 32) / fft.L[1]];
    const chopOf = (k) => (k < kEdge[0] ? fft.chop[0] : k < kEdge[1] ? fft.chop[1] : fft.chop[2]);
    const wp = (0.855 * G) / U;
    const S = (w) => ((0.0081 * G * G) / w ** 5) * Math.exp(-1.25 * (wp / w) ** 4);
    const sp = 11.5 * Math.pow(0.855, -2.5);
    const toward = (from) => ((from + 180) * Math.PI) / 180;
    const w0 = wp * 0.6;
    const w1 = Math.sqrt(G * kEdge[1]); // down to the middle cascade's shortest
    const r = Math.pow(w1 / w0, 1 / n);
    const comps = [];
    let m0 = 0;
    for (let i = 0; i < n; i++) {
      const wl = w0 * r ** i;
      const dw = wl * (r - 1);
      const w = wl + dw * rand();
      const s = Math.min(Math.max(sp * (w < wp ? (w / wp) ** 5 : (w / wp) ** -2.5), 0.5), 40);
      let th = 0;
      for (;;) {
        th = (rand() * 2 - 1) * Math.PI;
        if (rand() < Math.abs(Math.cos(th / 2)) ** (2 * s)) break;
      }
      if (longCrested) th = 0;
      m0 += S(w) * dw;
      comps.push(this.wave(Math.sqrt(2 * S(w) * dw), w, toward(WIND_FROM) + th, rand() * TAU, chopOf));
    }
    for (let i = 0; i < 6; i++) {
      const w = (TAU / swellT) * (1 + (rand() - 0.5) * 0.16);
      const ang = longCrested ? toward(WIND_FROM) : toward(swellFrom) + (rand() - 0.5) * 0.2;
      comps.push(this.wave((swellH / 4) * Math.sqrt(2 / 6), w, ang, rand() * TAU, chopOf));
    }
    this.comps = comps;
    this.Hs = 4 * Math.sqrt(m0 + (swellH / 4) ** 2);
    this.Tp = TAU / wp;
    this.gameHs = st.sigHeight;
    this._d = { x: 0, y: 0, z: 0 };
  }

  wave(a, w, ang, ph, chopOf) {
    const k = (w * w) / G;
    return { a, w, k, dx: Math.sin(ang), dz: -Math.cos(ang), ph, ch: chopOf(k) };
  }

  /** Where the surface point that started at (x0, z0) is now. */
  displacement(x0, z0, o) {
    let dx = 0;
    let dz = 0;
    let y = 0;
    for (const c of this.comps) {
      const th = c.k * (c.dx * x0 + c.dz * z0) - c.w * this.time + c.ph;
      const s = Math.sin(th);
      y += c.a * Math.cos(th);
      dx -= c.ch * c.a * s * c.dx;
      dz -= c.ch * c.a * s * c.dz;
    }
    o.x = dx;
    o.y = y;
    o.z = dz;
    return o;
  }

  sampleHeight(x, z, parts) {
    if (parts) parts.wake = 0;
    const d = this._d;
    let x0 = x;
    let z0 = z;
    for (let it = 0; it < 3; it++) {
      this.displacement(x0, z0, d);
      x0 = x - d.x;
      z0 = z - d.z;
    }
    return this.displacement(x0, z0, d).y;
  }

  orbitalVelocity(x, z, depth = 0, out = { x: 0, y: 0, z: 0 }) {
    out.x = out.y = out.z = 0;
    for (const c of this.comps) {
      const u = c.a * c.w * Math.exp(-c.k * depth) * Math.cos(c.k * (c.dx * x + c.dz * z) - c.w * this.time + c.ph);
      out.x += u * c.dx;
      out.z += u * c.dz;
    }
    return out;
  }

  currentAt(x, z, out = { x: 0, z: 0 }) {
    out.x = out.z = 0;
    return out;
  }

  seabedAt(x, z, out = {}) {
    out.depth = 1000;
    return out;
  }
}

// --- Runs ----------------------------------------------------------------------
const { profile } = buildModel(def);
const course = (((WIND_FROM - relSea) % 360) + 360) % 360; // the sea on the starboard side
const up = new Vector3(0, 1, 0);
const _q = new Quaternion();
const _w = new Vector3();
const results = [];
console.log(`${def.name}: ${windKts} kt wind, heading ${heading} (${course.toFixed(0)}°), throttle ${throttle}${hold ? ', held' : ''}${longCrested ? ', long-crested' : ''}, ${seconds} s`);
for (let seed = seed0; seed < seed0 + seeds; seed++) {
  const sea = new StormSea(seed);
  const v = new VesselSim(def, sea, profile);
  v.place(0, 0, course);
  const ctx = { ocean: sea, waypoint: null };
  const ticks = Math.round(seconds / TICK);
  let maxRoll = 0;
  let sum2 = 0;
  let n = 0;
  let maxPitch = 0;
  let maxDeck = 0;
  let hMin = Infinity;
  let hMax = -Infinity;
  let capsized = null;
  for (let i = 1; i <= ticks; i++) {
    const t = i * TICK;
    const err = ((v.heading - course + 540) % 360) - 180;
    v.throttleCmd = throttle;
    if (throttle !== 0 && !hold) v.steerCmd = Math.max(-1, Math.min(1, -err / 15 - v.omega.y * 3));
    sea.time = t;
    v.tick(TICK, ctx);
    if (hold) {
      // Captive in yaw: turn the boat back onto its course about the vertical.
      const e = ((v.heading - course + 540) % 360) - 180;
      v.q.premultiply(_q.setFromAxisAngle(up, (e * Math.PI) / 180));
      _w.copy(up).applyQuaternion(_q.copy(v.q).invert());
      v.omega.addScaledVector(_w, -v.omega.dot(_w));
    }
    const a = v.attitude;
    if (t > 20) {
      // after the boat has settled
      maxRoll = Math.max(maxRoll, Math.abs(a.roll));
      maxPitch = Math.max(maxPitch, Math.abs(a.pitch));
      sum2 += a.roll * a.roll;
      n++;
      const hd = ((v.heading - course + 540) % 360) - 180;
      hMin = Math.min(hMin, hd);
      hMax = Math.max(hMax, hd);
    }
    maxDeck = Math.max(maxDeck, v.deckWater.tonnes);
    if (trace && i % 15 === 0) console.log(`  t ${t.toFixed(2)}  roll ${a.roll.toFixed(1)}  pitch ${a.pitch.toFixed(1)}  hdg ${v.heading.toFixed(0)}  deck ${v.deckWater.tonnes.toFixed(1)} t`);
    if (Math.abs(a.roll) > 100 || Math.abs(a.pitch) > 80) {
      capsized = t;
      break;
    }
  }
  const r = { seed, Hs: sea.Hs, maxRoll, rmsRoll: Math.sqrt(sum2 / Math.max(n, 1)), maxPitch, maxDeck, hMin, hMax, kts: v.speed / KT, capsized };
  results.push(r);
  console.log(
    `seed ${String(seed).padStart(2)}  Hs ${r.Hs.toFixed(1)} m  roll max ${r.maxRoll.toFixed(1)}° rms ${r.rmsRoll.toFixed(1)}°  pitch max ${r.maxPitch.toFixed(1)}°  deck water ${r.maxDeck.toFixed(0)} t  heading ${Math.round(hMin)}..${Math.round(hMax)}°  ${r.kts.toFixed(1)} kt` +
      (capsized ? `  CAPSIZED at ${capsized.toFixed(0)} s` : ''),
  );
}
const worst = Math.max(...results.map((r) => r.maxRoll));
const caps = results.filter((r) => r.capsized).length;
console.log(`worst roll ${worst.toFixed(1)}°, capsized ${caps} of ${results.length} (Tp ${(TAU / ((0.855 * G) / U)).toFixed(1)} s)`);
