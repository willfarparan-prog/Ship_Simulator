import { project } from './geo.js';

// ---------------------------------------------------------------------------
// Charted depth for navigation: the GEBCO sea bed (water/bathy.js, 400 m
// cells) with the dredged channels cut into it.
//
// The GEBCO grid is far too coarse to see a harbour channel: it puts 5 to
// 8 m in Government Cut, where the Port of Miami keeps 50 ft (15.2 m) for
// its ships. So the channels are laid over it here, from the chart: a flat
// bottom at the project depth, then side slopes of 1 in 5 up to the natural
// bottom. The edges of those slopes are the "banks" a ship feels (squat and
// bank effect, sim/shallow.js), and what she runs aground on if she strays.
//
// Plain JavaScript (no three.js) so the headless scripts can use it.
// ---------------------------------------------------------------------------

const P = (pts) => pts.map(([lat, lon]) => project(lat, lon));

/**
 * Dredged areas:
 *   channel  { pts, half (m, bottom half-width), depth (m), slope (run per m of rise) }
 *   basin    { x, z, r (m), depth (m) }, a round dredged pocket (a marina)
 */
export const DREDGED = [
  {
    // PortMiami: Fisherman's Channel, Government Cut, the outer channel out
    // to the sea buoy (the buoys in world/places.js mark it, 78 m either
    // side of the line).
    kind: 'channel',
    name: 'Miami Harbor',
    pts: P([
      [25.7700, -80.1650],
      [25.7672, -80.1505],
      [25.7655, -80.1435],
      [25.7636, -80.1300],
      [25.7630, -80.1170],
      [25.7628, -80.1000],
      [25.7628, -80.0780],
    ]),
    half: 80,
    depth: 15.5,
    slope: 5,
  },
];

for (const d of DREDGED) {
  if (d.kind !== 'channel') continue;
  d.legs = [];
  for (let i = 0; i < d.pts.length - 1; i++) {
    const a = d.pts[i];
    const b = d.pts[i + 1];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    d.legs.push({ ax: a.x, az: a.z, ux: (b.x - a.x) / len, uz: (b.z - a.z) / len, len });
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of d.pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  const pad = d.half + d.depth * d.slope;
  Object.assign(d, { minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad });
}

/** Distance from (x, z) to a channel's centreline. */
function offLine(d, x, z) {
  let best = Infinity;
  for (const l of d.legs) {
    const t = Math.min(Math.max((x - l.ax) * l.ux + (z - l.az) * l.uz, 0), l.len);
    best = Math.min(best, Math.hypot(l.ax + l.ux * t - x, l.az + l.uz * t - z));
  }
  return best;
}

/**
 * The deepest dredged depth at (x, z) from the list (and `extra`, such as a
 * mission's marina basin), or 0 outside them all. `natural` is the bottom
 * there without dredging; the side slopes climb from the channel to it.
 */
export function dredgedDepth(x, z, natural, extra) {
  let best = 0;
  const one = (d) => {
    if (d.kind === 'basin') {
      const r = Math.hypot(x - d.x, z - d.z);
      const slope = d.slope ?? 5;
      if (r < d.r + d.depth * slope) best = Math.max(best, d.depth - Math.max(0, r - d.r) / slope);
      return;
    }
    if (x < d.minX || x > d.maxX || z < d.minZ || z > d.maxZ) return;
    const off = offLine(d, x, z) - d.half;
    best = Math.max(best, d.depth - Math.max(0, off) / d.slope);
  };
  for (const d of DREDGED) one(d);
  if (extra) for (const d of extra) one(d);
  return Math.max(best, natural);
}

/**
 * Charted depth (m below mean sea level) at (x, z): 0 on land, else the
 * sea bed with the dredging. `seabed(x, z)` gives the natural depth;
 * `land` (world/land.js) the coastline; `extra()` any dredged areas a
 * mission adds.
 */
export function chartedDepth({ seabed, land, extra }) {
  return (x, z) => {
    const natural = seabed(x, z);
    // GEBCO grows the water a few cells inland, shoaling as it goes: the
    // game's coastline decides where the land really starts.
    if (natural < 12 && land?.isLand(x, z)) return 0;
    return dredgedDepth(x, z, natural, extra?.());
  };
}
