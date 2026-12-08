// ---------------------------------------------------------------------------
// A simple, exact sea for testing the boat physics on its own: still water,
// or a few regular (Airy) deep-water waves, with steady wind and current.
// It has the same interface as the game's ocean (see sim/vessel-sim.js), so
// a boat floats on it the same way, but its heights come from a formula, so
// any engine can reproduce them exactly. The reference runs use it
// (scripts/reference.mjs), which keeps them free of the FFT ocean.
//
// A wave: { height (m, crest to trough), period (s), towardDeg (compass
// direction it travels toward), phase (rad) }. Deep water: w^2 = g k.
// ---------------------------------------------------------------------------

const G = 9.81;

export class TestSea {
  constructor({ waves = [], windSpeed = 0, windFrom = 0, current = { x: 0, z: 0 }, depth = 1000 } = {}) {
    this.time = 0;
    this.params = { windSpeed, windFrom };
    this.current = current;
    this.depth = depth;
    this.waves = waves.map((w) => {
      const om = (2 * Math.PI) / w.period;
      const k = (om * om) / G;
      const a = (w.towardDeg * Math.PI) / 180;
      // Compass direction toward -> world x (east), z (south).
      return { amp: w.height / 2, om, k, dx: Math.sin(a), dz: -Math.cos(a), phase: w.phase ?? 0 };
    });
    this.set = { sigHeight: waves.length ? Math.max(...waves.map((w) => w.height)) : 0 };
  }

  sampleHeight(x, z, parts) {
    if (parts) parts.wake = 0;
    let h = 0;
    for (const w of this.waves) h += w.amp * Math.cos(w.k * (w.dx * x + w.dz * z) - w.om * this.time + w.phase);
    return h;
  }

  /** Horizontal orbital velocity `depth` metres down (linear theory). */
  orbitalVelocity(x, z, depth = 0, out = { x: 0, y: 0, z: 0 }) {
    out.x = out.y = out.z = 0;
    for (const w of this.waves) {
      const u = w.amp * w.om * Math.exp(-w.k * depth) * Math.cos(w.k * (w.dx * x + w.dz * z) - w.om * this.time + w.phase);
      out.x += u * w.dx;
      out.z += u * w.dz;
    }
    return out;
  }

  currentAt(x, z, out = { x: 0, z: 0 }) {
    out.x = this.current.x;
    out.z = this.current.z;
    return out;
  }

  /** depth: metres, or a function (x, z) => metres (a channel, a shoal). */
  depthAt(x, z) {
    return typeof this.depth === 'function' ? this.depth(x, z) : this.depth;
  }

  seabedAt(x, z, out = {}) {
    out.depth = this.depthAt(x, z);
    return out;
  }
}
