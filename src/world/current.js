// ---------------------------------------------------------------------------
// Ocean current: the Florida Current (the start of the Gulf Stream).
//
// Between Florida and the Bahamas the Gulf Stream runs north through the
// Straits of Florida in a jet about 80 km wide. Its core, 15–30 km off
// Miami, sets north at 3–4 knots at the surface; it eases toward either side
// and the water on the banks, in Biscayne Bay and along the beaches is
// close to slack. South of Miami the stream comes in from the west along
// the Keys and turns north.
//
// This is a smooth model of that average picture, not a forecast: speed
// falls off from the core like a bell curve, fades out over the shelf where
// the water shoals below about 100 m (from the sea-bed depths), and the
// direction swings from north-east in the south of the map to just east of
// north off Palm Beach.
// ---------------------------------------------------------------------------

import { unproject } from './geo.js';

const KT = 0.514444;
const CORE_KTS = 3.4; // surface speed in the core
const HALF_WIDTH = 0.2; // degrees of longitude to about 1/e of the core speed

/** Longitude of the core at a latitude. */
function coreLon(lat) {
  // Off the Keys the jet hugs the reef line; off Miami it sits about 20 km
  // out; further north it leans toward the Florida coast again.
  if (lat < 25.2) return -80.0 + (25.2 - lat) * 0.35;
  return -79.85 - (lat - 25.2) * 0.04;
}

/**
 * Surface current at world (x, z), in m/s as { x, z } (+x east, -z north).
 * `depthAt(x, z)` gives the water depth there (m), to quiet the shallows.
 */
export function currentAt(x, z, depthAt, out = { x: 0, z: 0 }) {
  const { lat, lon } = unproject(x, z);
  out.x = 0;
  out.z = 0;
  if (lat < 24.2 || lat > 27.6) return out;
  const d = (lon - coreLon(lat)) / HALF_WIDTH;
  let speed = CORE_KTS * KT * Math.exp(-d * d);
  if (speed < 0.01) return out;
  const depth = depthAt ? depthAt(x, z) : 1000;
  speed *= smooth(20, 120, depth);
  // Set: north-east in the south of the map, turning to about 010° by 26.5°N.
  const set = lat < 25.2 ? 45 - (lat - 24.2) * 30 : 15 - Math.min(lat - 25.2, 1.3) * 4;
  const a = (set * Math.PI) / 180;
  out.x = Math.sin(a) * speed;
  out.z = -Math.cos(a) * speed;
  return out;
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
