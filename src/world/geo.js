// ---------------------------------------------------------------------------
// Real-world coordinates.
//
// The world is South Florida and the Bahamas at true scale. Latitude and
// longitude become metres through a transverse Mercator projection, the
// same kind of grid UTM uses. It keeps shapes and distances true: along any
// line it is off by less than 0.1%, anywhere from Key Largo to the Exumas.
//
// Sim coordinates are metres from the seaward end of Government Cut, the
// entrance to the Port of Miami: +x is east and -z is north, y is up from
// mean sea level. Plain JavaScript, no three.js, so the build scripts can
// use it too.
// ---------------------------------------------------------------------------

const D2R = Math.PI / 180;

// Projection centre, in the middle of the map.
const LAT0 = 25.5;
const LON0 = -78.2;

// Earth radius: the Gaussian mean radius of the WGS84 ellipsoid at LAT0,
// which matches both north-south and east-west distances there.
const A = 6378137;
const E2 = 0.00669437999014;
const s0 = Math.sin(LAT0 * D2R);
const W = 1 - E2 * s0 * s0;
export const EARTH_R = Math.sqrt(((A * (1 - E2)) / Math.pow(W, 1.5)) * (A / Math.sqrt(W)));

function tm(lat, lon) {
  const phi = lat * D2R;
  const lam = (lon - LON0) * D2R;
  const b = Math.cos(phi) * Math.sin(lam);
  return {
    e: EARTH_R * Math.atanh(b),
    n: EARTH_R * (Math.atan2(Math.tan(phi), Math.cos(lam)) - LAT0 * D2R),
  };
}

/** Sim zero point: seaward end of Government Cut, Miami. */
export const ORIGIN = { lat: 25.763, lon: -80.117 };
const O = tm(ORIGIN.lat, ORIGIN.lon);

/** Latitude/longitude (degrees) to sim metres {x, z}. */
export function project(lat, lon) {
  const p = tm(lat, lon);
  return { x: p.e - O.e, z: -(p.n - O.n) };
}

/** Sim metres to {lat, lon} in degrees. */
export function unproject(x, z) {
  const e = (x + O.e) / EARTH_R;
  const d = (-z + O.n) / EARTH_R + LAT0 * D2R;
  const lat = Math.asin(Math.sin(d) / Math.cosh(e)) / D2R;
  const lon = LON0 + Math.atan2(Math.sinh(e), Math.cos(d)) / D2R;
  return { lat, lon };
}

export const NM = 1852; // metres per nautical mile

/** "25.7634°N 80.1201°W" */
export function formatLatLon(lat, lon, digits = 4) {
  return `${Math.abs(lat).toFixed(digits)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(digits)}°${lon >= 0 ? 'E' : 'W'}`;
}
