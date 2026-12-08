import { VesselSim, TICK } from './vessel-sim.js';
import { TestSea } from './test-sea.js';

// ---------------------------------------------------------------------------
// Reference runs: fixed manoeuvres on the test sea (sim/test-sea.js), each
// recorded tick by tick. scripts/reference.mjs saves them to reference/ and
// checks the sim against them later; a port (Unreal) must reproduce the same
// numbers within the port tolerances in sim/README.md.
//
// Every run starts at the origin heading north (000), engines running, at
// rest. `helm(t, v)` sets the controls at time t (seconds).
// ---------------------------------------------------------------------------

export const SCENARIOS = [
  {
    id: 'full-ahead',
    about: 'Still water, no wind: full ahead from rest. Acceleration and top speed.',
    seconds: 90,
    every: 1,
    sea: {},
    helm: (t, v) => {
      v.throttleCmd = 1;
    },
  },
  {
    id: 'turn',
    about: 'Still water: full ahead for 40 s, then hard over to starboard for 80 s. Turning circle.',
    seconds: 120,
    every: 1,
    sea: {},
    helm: (t, v) => {
      v.throttleCmd = 1;
      v.steerCmd = t >= 40 ? 1 : 0;
    },
  },
  {
    id: 'crash-stop',
    about: 'Still water: full ahead for 60 s, then full astern. Stopping distance.',
    seconds: 120,
    every: 1,
    sea: {},
    helm: (t, v) => {
      v.throttleCmd = t < 60 ? 1 : -1;
    },
  },
  {
    id: 'head-sea',
    about: 'Half ahead into a regular head sea, 2 m high, 6 s period. Heave and pitch.',
    seconds: 40,
    every: 0.25,
    sea: { waves: [{ height: 2, period: 6, towardDeg: 180 }] },
    helm: (t, v) => {
      v.throttleCmd = 0.5;
    },
  },
  {
    id: 'beam-sea',
    about: 'Stopped, beam-on to a regular sea from the east, 2 m high, 8 s period. Roll.',
    seconds: 40,
    every: 0.25,
    sea: { waves: [{ height: 2, period: 8, towardDeg: 270 }] },
    helm: (t, v) => {
      v.throttleCmd = 0;
    },
  },
  {
    id: 'beam-wind',
    about: 'Stopped in still water, 30 kt of wind from the east. Leeway and heel.',
    seconds: 60,
    every: 1,
    sea: { windSpeed: 30 * 0.514444, windFrom: 90 },
    helm: (t, v) => {
      v.throttleCmd = 0;
    },
  },
];

const r4 = (x) => Math.round(x * 1e4) / 1e4;

/** The numbers the sim works out from the hull before it moves at all. */
export function derived(v) {
  const vec = (a) => [r4(a.x), r4(a.y), r4(a.z)];
  return {
    massKg: r4(v.mass),
    cg: vec(v.cg),
    inertia: vec(v.I),
    pillars: v.pillars.length,
    windSide: r4(v.windSide),
    windFront: r4(v.windFront),
    windCE: vec(v.windCE),
    kU: r4(v.kU),
    kV: r4(v.kV),
    cV: r4(v.cV),
    cR: r4(v.cR),
    kR2: r4(v.kR2),
  };
}

/** Run one scenario for one boat; returns the recorded samples. */
export function runScenario(def, profile, sc) {
  const sea = new TestSea(sc.sea);
  const v = new VesselSim(def, sea, profile);
  v.place(0, 0, 0);
  const ctx = { ocean: sea, waypoint: null };
  const ticks = Math.round(sc.seconds / TICK);
  const each = Math.round(sc.every / TICK);
  const rows = [];
  const record = (t) => {
    const a = v.attitude;
    rows.push([r4(t), r4(v.pos.x), r4(v.pos.z), r4(v.pos.y), r4(v.heading), r4(a.pitch), r4(a.roll), r4(v.speed / 0.514444)]);
  };
  record(0);
  for (let i = 1; i <= ticks; i++) {
    const t = i * TICK;
    sc.helm(t - TICK, v); // controls as they stood during this tick
    sea.time = t;
    v.tick(TICK, ctx);
    if (i % each === 0) record(t);
  }
  return { columns: ['t', 'x', 'z', 'y', 'heading', 'pitch', 'roll', 'knots'], rows, derived: derived(v) };
}
