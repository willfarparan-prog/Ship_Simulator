// Builds src/world/coast-data.js: the land of South Florida and the Bahamas,
// in sim metres.
//
//   node scripts/build-world.mjs <dir with Natural Earth geojson>
//
// Source: Natural Earth 1:10m land and minor islands (public domain,
// naturalearthdata.com), ne_10m_land.geojson and ne_10m_minor_islands.geojson.
// Those are good to about 1 km, which is fine out in the Bahamas but merges
// Miami's waterfront into one blob. So the Miami Beach shore, Government Cut
// and its jetties, Fisher Island, PortMiami (Dodge Island), Watson Island and
// Virginia Key are traced by hand below (good to roughly 100 m).

import fs from 'node:fs';
import path from 'node:path';
import { project } from '../src/world/geo.js';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node scripts/build-world.mjs <natural-earth-dir>');

// Map bounds: Palm Beach to Cuba's north coast, Florida Bay to the Exumas.
const BOX = { w: -80.95, e: -75.45, s: 22.95, n: 27.65 };

// --- Hand-traced Miami (lon, lat) ----------------------------------------------

// Replaces the Natural Earth mainland coast between these two of its own
// vertices (Hollywood beach, going south, and Coconut Grove).
const MIAMI_FROM = [-80.1128, 26.0688];
const MIAMI_TO = [-80.2309, 25.7312];
const MIAMI_COAST = [
  // Atlantic shore of Sunny Isles, Bal Harbour and Miami Beach, going south.
  [-80.1175, 25.98], [-80.12, 25.93], [-80.1212, 25.9], [-80.121, 25.87], [-80.1222, 25.84],
  [-80.1245, 25.815], [-80.1278, 25.795], [-80.13, 25.78], [-80.1315, 25.77],
  // Government Cut north jetty, out and back.
  [-80.1322, 25.7668], [-80.1175, 25.7652], [-80.1172, 25.7644], [-80.133, 25.7655],
  // South Pointe, then up the bay side of Miami Beach.
  [-80.1365, 25.766], [-80.1395, 25.7685], [-80.142, 25.774], [-80.1425, 25.782], [-80.1418, 25.79],
  [-80.143, 25.8], [-80.144, 25.81], [-80.142, 25.825], [-80.1395, 25.84], [-80.137, 25.855],
  [-80.136, 25.87], [-80.1355, 25.885], [-80.136, 25.9],
  // Head of the bay.
  [-80.145, 25.907], [-80.153, 25.903],
  // Mainland shore going south: Aventura, Little River, Edgewater, downtown,
  // Brickell, the Rickenbacker landing, Vizcaya.
  [-80.161, 25.892], [-80.169, 25.878], [-80.176, 25.862], [-80.183, 25.842], [-80.186, 25.825],
  [-80.188, 25.81], [-80.189, 25.795], [-80.188, 25.785], [-80.1865, 25.778], [-80.187, 25.772],
  [-80.186, 25.769], [-80.19, 25.762], [-80.196, 25.755], [-80.205, 25.748], [-80.212, 25.742],
  [-80.22, 25.735],
];

const MIAMI_ISLANDS = {
  'Fisher Island': [
    [-80.15, 25.7638], [-80.144, 25.7646], [-80.1385, 25.7632], [-80.1368, 25.76], [-80.139, 25.756],
    [-80.1445, 25.7543], [-80.1495, 25.7558], [-80.1515, 25.76],
  ],
  'Government Cut south jetty': [[-80.137, 25.761], [-80.119, 25.7612], [-80.119, 25.7604], [-80.137, 25.76]],
  PortMiami: [
    [-80.1835, 25.7795], [-80.179, 25.7822], [-80.17, 25.783], [-80.16, 25.7815], [-80.151, 25.7785],
    [-80.1462, 25.7748], [-80.147, 25.7712], [-80.154, 25.77], [-80.164, 25.771], [-80.174, 25.7735],
    [-80.182, 25.7765],
  ],
  'Watson Island': [
    [-80.1815, 25.7905], [-80.1745, 25.7912], [-80.169, 25.7885], [-80.17, 25.785], [-80.177, 25.7842],
    [-80.1825, 25.7865],
  ],
  'Virginia Key': [
    [-80.1625, 25.7505], [-80.1545, 25.752], [-80.147, 25.75], [-80.144, 25.744], [-80.147, 25.7385],
    [-80.156, 25.7375], [-80.163, 25.741], [-80.165, 25.746],
  ],
};

// --- Geometry helpers ------------------------------------------------------------

/** Sutherland-Hodgman clip of a ring against the map box. */
function clip(ring) {
  const edges = [
    (p) => p[0] >= BOX.w, (p) => p[0] <= BOX.e, (p) => p[1] >= BOX.s, (p) => p[1] <= BOX.n,
  ];
  const cut = [
    (a, b) => lerpAt(a, b, 0, BOX.w), (a, b) => lerpAt(a, b, 0, BOX.e),
    (a, b) => lerpAt(a, b, 1, BOX.s), (a, b) => lerpAt(a, b, 1, BOX.n),
  ];
  let out = ring;
  for (let k = 0; k < 4 && out.length; k++) {
    const inp = out;
    out = [];
    for (let i = 0; i < inp.length; i++) {
      const a = inp[i];
      const b = inp[(i + 1) % inp.length];
      const ia = edges[k](a);
      const ib = edges[k](b);
      if (ia) out.push(a);
      if (ia !== ib) out.push(cut[k](a, b));
    }
  }
  return out;
}
function lerpAt(a, b, axis, v) {
  const t = (v - a[axis]) / (b[axis] - a[axis]);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** Which side of the box a point lies on (or null). */
function side(p) {
  if (p[0] === BOX.w) return 'w';
  if (p[0] === BOX.e) return 'e';
  if (p[1] === BOX.s) return 's';
  if (p[1] === BOX.n) return 'n';
  return null;
}

/**
 * Clipping leaves runs of points along the box edge (where the mainland or
 * Cuba carries on off the map), often doubling back on themselves. Drop the
 * middle points of every such run, so each is one straight cut edge.
 */
function tidyCuts(r) {
  let changed = true;
  while (changed && r.length > 3) {
    changed = false;
    for (let i = 0; i < r.length; i++) {
      const a = r[(i - 1 + r.length) % r.length];
      const b = r[i];
      const c = r[(i + 1) % r.length];
      const sb = side(b);
      if (sb && side(a) === sb && side(c) === sb) {
        r.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return r;
}

const near = (p, q) => Math.abs(p[0] - q[0]) < 2e-4 && Math.abs(p[1] - q[1]) < 2e-4;

function rings(file) {
  const gj = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const out = [];
  for (const f of gj.features) {
    const g = f.geometry;
    if (!g) continue;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    for (const p of polys) out.push(p[0]); // no lakes in this area
  }
  return out;
}

// --- Build -------------------------------------------------------------------------

const land = [];
const seen = new Set();
for (const file of ['ne_10m_land.geojson', 'ne_10m_minor_islands.geojson']) {
  for (let ring of rings(file)) {
    // Splice the hand-traced Miami shore into the mainland.
    const i0 = ring.findIndex((p) => near(p, MIAMI_FROM));
    const i1 = ring.findIndex((p) => near(p, MIAMI_TO));
    if (i0 >= 0 && i1 > i0) ring = [...ring.slice(0, i0 + 1), ...MIAMI_COAST, ...ring.slice(i1)];
    else if (i0 >= 0 || i1 >= 0) throw new Error('Miami splice points not in order');

    // Ignore any Natural Earth island in the hand-traced area.
    const c = ring.reduce((s, p) => [s[0] + p[0] / ring.length, s[1] + p[1] / ring.length], [0, 0]);
    if (ring.length < 100 && c[0] > -80.19 && c[0] < -80.13 && c[1] > 25.735 && c[1] < 25.8) continue;

    const r = tidyCuts(clip(ring.slice(0, -1))); // geojson repeats the first point
    if (r.length < 3) continue;
    const key = r.map((p) => p.map((v) => v.toFixed(4)).join(',')).join(' ');
    if (seen.has(key)) continue; // a few minor islands appear in both files
    seen.add(key);
    land.push({ name: null, ring: r, big: ring.length > 1000 });
  }
}
for (const [name, ring] of Object.entries(MIAMI_ISLANDS)) land.push({ name, ring, big: false });

// Project to metres, drop repeated points, make every ring counter-clockwise
// seen from above (x east, z south, so positive shoelace area in x/-z).
const out = [];
let verts = 0;
for (const l of land) {
  // Each point carries the box side it sits on, to find cut edges later.
  let pts = [];
  for (const ll of l.ring) {
    const p = project(ll[1], ll[0]);
    const q = [Math.round(p.x), Math.round(p.z), side(ll)];
    const last = pts[pts.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) pts.push(q);
  }
  if (pts.length > 1 && pts[0][0] === pts.at(-1)[0] && pts[0][1] === pts.at(-1)[1]) pts.pop();
  if (pts.length < 3) continue;
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    a += x1 * -z2 - x2 * -z1;
  }
  if (Math.abs(a) < 2 * 2000) continue; // under 2000 m², a speck
  if (a < 0) pts.reverse();
  verts += pts.length;
  // Cut edges: both ends on the same side of the box (map edge, not shore).
  const cut = [];
  for (let i = 0; i < pts.length; i++) {
    const s1 = pts[i][2];
    if (s1 && s1 === pts[(i + 1) % pts.length][2]) cut.push(i);
  }
  // Which country, from the clipped ring's middle.
  const lon = l.ring.reduce((s, p) => s + p[0], 0) / l.ring.length;
  const lat = l.ring.reduce((s, p) => s + p[1], 0) / l.ring.length;
  const region = lat < 23.4 ? 'cuba' : lon < -79.6 && lat > 24.4 ? 'florida' : 'bahamas';
  out.push({ name: l.name, region, area: Math.round(Math.abs(a) / 2), pts: pts.map((p) => [p[0], p[1]]).flat(), cut });
}
out.sort((p, q) => q.area - p.area);

const header = `// Generated by scripts/build-world.mjs: do not edit by hand.
// Land of South Florida and the Bahamas in sim metres (x east, z south),
// from Natural Earth 1:10m (public domain) plus a hand-traced Miami waterfront.
// Each ring is counter-clockwise seen from above: [x0, z0, x1, z1, ...].
// cut: edges (from point i to i + 1) that are the map's edge, not a shore.
`;
const body = out
  .map((p) => `  { name: ${JSON.stringify(p.name)}, region: '${p.region}', area: ${p.area}, cut: [${p.cut}], pts: [${p.pts.join(',')}] }`)
  .join(',\n');
fs.writeFileSync(new URL('../src/world/coast-data.js', import.meta.url), `${header}export const COAST = [\n${body},\n];\n`);
console.log(`${out.length} land polygons, ${verts} vertices`);
const bySize = out.slice(0, 12).map((p) => `${p.name ?? p.region} ${(p.area / 1e6).toFixed(1)} km²`);
console.log(bySize.join('\n'));
