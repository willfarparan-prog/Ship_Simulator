import { project } from './geo.js';

// ---------------------------------------------------------------------------
// Where the AI traffic sails: the shipping lanes round Miami and into the
// Bahamas, from real latitudes and longitudes (rounded; the coastline is
// the game's, so each lane is checked against it by scripts/traffic.mjs).
//
//   pts       the lane, from its port (or southern) end
//   types     what sails it, with relative weights
//   oneWay    1: only from the first point on; -1: only from the last
//   keepRight metres to keep to the starboard side of the line (Rule 9:
//             keep to the starboard side of a narrow channel); ships sail
//             it the other way on the other side
//   channel   how many legs from the first point are a narrow channel
//             (Rule 9: small craft do not impede ships that can only
//             navigate inside it)
//   weight    how busy it is
//
// Plain JavaScript (no three.js) so the headless scripts can load it.
// ---------------------------------------------------------------------------

const P = (pts) => pts.map(([lat, lon]) => project(lat, lon));

// Government Cut and the outer channel to the sea buoy (world/places.js
// buoys it), shared by every lane out of PortMiami.
const MIAMI_CHANNEL = [
  [25.7655, -80.1435],
  [25.7636, -80.1300],
  [25.7630, -80.1170],
  [25.7628, -80.1000],
  [25.7628, -80.0780],
];

export const ROUTES = [
  {
    name: 'PortMiami - Straits northbound',
    pts: P([...MIAMI_CHANNEL, [25.80, -80.02], [26.10, -79.93], [26.70, -79.90]]),
    types: { container: 4, cargo: 3, bulk: 1, tanker: 1 },
    keepRight: 45,
    channel: 4,
    weight: 3,
  },
  {
    name: 'PortMiami - Straits southbound',
    pts: P([...MIAMI_CHANNEL, [25.70, -80.03], [25.45, -80.07], [25.10, -80.13]]),
    types: { container: 3, cargo: 3, tanker: 1 },
    keepRight: 45,
    channel: 4,
    weight: 2,
  },
  {
    name: 'PortMiami - Nassau',
    pts: P([...MIAMI_CHANNEL, [25.85, -79.85], [26.18, -79.25], [26.15, -78.55], [25.95, -77.90], [25.35, -77.38], [25.10, -77.35]]),
    types: { cruise: 5, cargo: 1 },
    keepRight: 45,
    channel: 4,
    weight: 3,
  },
  {
    name: 'PortMiami - Freeport',
    pts: P([...MIAMI_CHANNEL, [25.88, -79.85], [26.45, -78.86], [26.505, -78.78]]),
    types: { cruise: 2, cargo: 2, container: 1 },
    keepRight: 45,
    channel: 4,
    weight: 1,
  },
  {
    // The Gulf Stream sets north at 2-3 kt in the middle of the Straits:
    // ships bound north ride it, ships bound south stay inshore of it.
    name: 'Florida Straits northbound',
    pts: P([[25.10, -79.95], [25.60, -79.85], [26.00, -79.80], [26.80, -79.82]]),
    types: { container: 3, tanker: 2, bulk: 2, cargo: 1 },
    oneWay: 1,
    weight: 3,
  },
  {
    name: 'Florida coast southbound',
    pts: P([[25.20, -80.14], [25.50, -80.07], [25.80, -80.045], [26.10, -80.045], [26.45, -80.01], [26.80, -79.97]]),
    types: { cargo: 3, tanker: 2, bulk: 1, container: 1 },
    oneWay: -1,
    weight: 2,
  },
  {
    // From just outside the inlet: the game charts no dredged channel into
    // Port Everglades, so the ships start and finish where it is deep.
    name: 'Port Everglades - sea',
    pts: P([[26.0925, -80.082], [26.0925, -80.07], [26.00, -79.95], [25.85, -79.90]]),
    types: { cruise: 2, tanker: 2, container: 1, cargo: 1 },
    keepRight: 40,
    weight: 1,
  },
  {
    name: 'Bimini run',
    pts: P([[25.7628, -80.0780], [25.745, -79.70], [25.735, -79.33]]),
    types: { yacht: 3, sportfish: 3, cargo: 1 },
    keepRight: 60,
    weight: 2,
  },
  {
    name: 'Miami Beach shore run',
    pts: P([[25.735, -80.10], [25.80, -80.105], [25.88, -80.105], [25.97, -80.10], [26.08, -80.09]]),
    types: { sportfish: 3, yacht: 2, sail: 2, trawler: 1 },
    keepRight: 40,
    weight: 2,
  },
  {
    name: 'Nassau - NE Providence Channel',
    pts: P([[25.088, -77.35], [25.25, -77.25], [25.45, -77.00], [25.72, -76.88]]),
    types: { cargo: 2, yacht: 2, sportfish: 1 },
    keepRight: 40,
    weight: 1,
  },
];

/** Leg i of a route as { ax, az, bx, bz, len, ux, uz } (u: unit vector a to b). */
export function leg(route, i) {
  const a = route.pts[i];
  const b = route.pts[i + 1];
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  return { ax: a.x, az: a.z, bx: b.x, bz: b.z, len, ux: dx / len, uz: dz / len };
}

/** Is (x, z) inside one of the narrow channels (within `half` m of its line)? */
export function inChannel(x, z, half = 250) {
  for (const r of ROUTES) {
    for (let i = 0; i < (r.channel ?? 0); i++) {
      const l = leg(r, i);
      const t = Math.min(Math.max((x - l.ax) * l.ux + (z - l.az) * l.uz, 0), l.len);
      if (Math.hypot(l.ax + l.ux * t - x, l.az + l.uz * t - z) < half) return true;
    }
  }
  return false;
}
