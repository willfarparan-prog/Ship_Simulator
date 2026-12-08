// ---------------------------------------------------------------------------
// Sea-bed depth for the water colour.
//
// gebco-miami-bahamas.i16 is a cut of the GEBCO 2025 grid (GEBCO Compilation
// Group (2025) GEBCO 2025 Grid, www.gebco.net, public domain): 720 rows by 960 columns of little-endian int16 heights in
// metres (negative is under water), rows running north from 24.4°N and
// columns east from 80.8°W, 1/240° (about 450 m) apart. It covers Miami,
// the Florida Straits and the Great Bahama Bank down to the Tongue of the
// Ocean.
//
// At load it is resampled onto the sim's flat grid (see world/geo.js) as a
// 400 m texture: R is the square root of the depth over 200 m (fine steps
// in the shallows, where the colour changes fastest), G how murky the
// water is. The Florida side, Biscayne Bay and the beaches, is greener and
// cloudier than the gin-clear water on the Bahamas banks.
// ---------------------------------------------------------------------------

import { unproject } from '../world/geo.js';

const ROWS = 720;
const COLS = 960;
const LAT0 = 24.4 + 1 / 480; // centre of the first cell
const LON0 = -80.8 + 1 / 480;
const STEP = 1 / 240;

export const MAX_DEPTH = 200; // m; deeper than this looks the same

// The texture: 1024 x 848 cells of 400 m, covering x -74 to 335.6 km and
// z -185 to 154.2 km (Fort Lauderdale to Andros, Key Largo to Nassau).
const CELL = 400;
const W = 1024;
const H = 848;
const MIN_X = -74000;
const MIN_Z = -185000;

/** Load and resample the depths. Resolves to the map ocean.setBathymetry takes. */
export async function loadBathymetry() {
  const res = await fetch(new URL('./gebco-miami-bahamas.i16', import.meta.url));
  if (!res.ok) throw new Error(`sea-bed depths: HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  const view = new DataView(buf);
  const n = ROWS * COLS;
  if (buf.byteLength !== n * 2) throw new Error('sea-bed depths: wrong size');

  // Depth in metres, NaN on land.
  let depth = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const h = view.getInt16(k * 2, true);
    depth[k] = h < 0 ? -h : NaN;
  }
  // The grid is coarser than the coastline: cells that straddle the shore
  // count as land even where the sim has water (beaches, the port's cuts).
  // Grow the water a few cells inland, shoaling as it goes.
  for (let pass = 0; pass < 4; pass++) {
    const next = depth.slice();
    for (let j = 0; j < ROWS; j++) {
      for (let i = 0; i < COLS; i++) {
        const k = j * COLS + i;
        if (!Number.isNaN(depth[k])) continue;
        let sum = 0;
        let cnt = 0;
        for (let dj = -1; dj <= 1; dj++) {
          for (let di = -1; di <= 1; di++) {
            const ii = i + di;
            const jj = j + dj;
            if (ii < 0 || jj < 0 || ii >= COLS || jj >= ROWS) continue;
            const v = depth[jj * COLS + ii];
            if (!Number.isNaN(v)) {
              sum += v;
              cnt++;
            }
          }
        }
        if (cnt) next[k] = Math.max(0.5, (sum / cnt) * 0.6);
      }
    }
    depth = next;
  }

  const sample = (lat, lon) => {
    const fy = (lat - LAT0) / STEP;
    const fx = (lon - LON0) / STEP;
    if (fx < 0 || fy < 0 || fx > COLS - 1 || fy > ROWS - 1) return MAX_DEPTH;
    const i = Math.min(Math.floor(fx), COLS - 2);
    const j = Math.min(Math.floor(fy), ROWS - 2);
    const tx = fx - i;
    const ty = fy - j;
    const g = (ii, jj) => {
      const v = depth[jj * COLS + ii];
      return Number.isNaN(v) ? 0 : v;
    };
    const a = g(i, j) + (g(i + 1, j) - g(i, j)) * tx;
    const b = g(i, j + 1) + (g(i + 1, j + 1) - g(i, j + 1)) * tx;
    return a + (b - a) * ty;
  };

  // Latitude and longitude on a coarse lattice, interpolated in between:
  // the projection bends too gently over 6 km to notice.
  const LS = 16;
  const lw = W / LS + 1;
  const lh = H / LS + 1;
  const llLat = new Float64Array(lw * lh);
  const llLon = new Float64Array(lw * lh);
  for (let j = 0; j < lh; j++) {
    for (let i = 0; i < lw; i++) {
      const p = unproject(MIN_X + i * LS * CELL, MIN_Z + j * LS * CELL);
      llLat[j * lw + i] = p.lat;
      llLon[j * lw + i] = p.lon;
    }
  }

  const tex = new Uint8Array(W * H * 2);
  const depths = new Float32Array(W * H);
  const murk = new Float32Array(W * H);
  for (let j = 0; j < H; j++) {
    const fj = (j + 0.5) / LS;
    const lj = Math.min(Math.floor(fj), lh - 2);
    const tj = fj - lj;
    for (let i = 0; i < W; i++) {
      const fi = (i + 0.5) / LS;
      const li = Math.min(Math.floor(fi), lw - 2);
      const ti = fi - li;
      const q = lj * lw + li;
      const lerp2 = (arr) => {
        const a = arr[q] + (arr[q + 1] - arr[q]) * ti;
        const b = arr[q + lw] + (arr[q + lw + 1] - arr[q + lw]) * ti;
        return a + (b - a) * tj;
      };
      const lat = lerp2(llLat);
      const lon = lerp2(llLon);
      const d = Math.min(MAX_DEPTH, sample(lat, lon));
      // Murky inshore on the Florida side (west of the Gulf Stream), fading
      // out over the shelf edge.
      const west = Math.min(1, Math.max(0, (-79.95 - lon) / 0.15));
      const m = west * (1 - smooth(12, 40, d));
      const k = j * W + i;
      depths[k] = d;
      murk[k] = m;
      tex[k * 2] = Math.round(Math.sqrt(d / MAX_DEPTH) * 255);
      tex[k * 2 + 1] = Math.round(m * 255);
    }
  }

  return { tex, depths, murk, w: W, h: H, minX: MIN_X, minZ: MIN_Z, sizeX: W * CELL, sizeZ: H * CELL };
}

/** Depth (m) at world (x, z) from the map loadBathymetry gives, bilinear. */
export function seabedDepth(m, x, z) {
  const fx = Math.min(Math.max(((x - m.minX) / m.sizeX) * m.w - 0.5, 0), m.w - 1.001);
  const fz = Math.min(Math.max(((z - m.minZ) / m.sizeZ) * m.h - 0.5, 0), m.h - 1.001);
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const tx = fx - i;
  const tz = fz - j;
  const k = j * m.w + i;
  const d = m.depths;
  return (d[k] + (d[k + 1] - d[k]) * tx) * (1 - tz) + (d[k + m.w] + (d[k + m.w + 1] - d[k + m.w]) * tx) * tz;
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
