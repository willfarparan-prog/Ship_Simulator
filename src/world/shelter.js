// ---------------------------------------------------------------------------
// Wave shelter from the coastline, for the water round the camera.
//
// The ocean takes a shelter map (ocean.setShelter: 1 = open sea, 0 = no
// waves). This builds one for a 16 km square that follows the camera:
//
//  * land is 0, and waves die away over the last ~150 m before a beach;
//  * swell does not get round an island: with land upwind (toward where the
//    swell comes from) within 60 km, little of it reaches you;
//  * wind waves grow with fetch, the open water upwind. Fetch-limited wave
//    height goes as the square root of fetch (JONSWAP); full height needs
//    about 17,000 U^2/g of it, some 140 km at 18 kt. So Biscayne Bay, ~15 km
//    of fetch, gets about a third of the open-sea height.
//
// Fetch is measured on a coarse 120 km chart (400 m cells); the beach fade
// on a fine 16 km one (62.5 m cells).
//
// The work is spread over several frames so moving the square never stalls
// a frame.
// ---------------------------------------------------------------------------

const SIZE = 16000; // m
const N = 256; // cells a side (62.5 m)
const CELL = SIZE / N;
const SNAP = 2000; // the square moves in 2 km steps
const C_SIZE = 120000; // coarse chart for fetch, m
const CN = 300; // its cells a side (400 m)
const C_CELL = C_SIZE / CN;
const FETCH = 60000; // m: no land within this far upwind counts as open sea
const G = 9.81;
const SHORE = 150; // m over which waves die out at the beach
const SPREAD = (12 * Math.PI) / 180;

export class CoastShelter {
  constructor(land, ocean) {
    this.land = land;
    this.ocean = ocean;
    this.key = '';
    this.job = null;
    const canvas = (n) =>
      typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(n, n) : Object.assign(document.createElement('canvas'), { width: n, height: n });
    this.ctx = canvas(N).getContext('2d', { willReadFrequently: true });
    this.cctx = canvas(CN).getContext('2d', { willReadFrequently: true });
  }

  /** World position of the camera. Rebuilds when it moves or the sea changes. */
  update(x, z) {
    const cx = Math.round(x / SNAP) * SNAP;
    const cz = Math.round(z / SNAP) * SNAP;
    const p = this.ocean.params;
    const wind = Math.round(p.windFrom / 5) * 5;
    const swell = Math.round(p.swellFrom / 5) * 5;
    const speed = Math.round(p.windSpeed);
    const key = `${cx},${cz},${wind},${swell},${speed}`;
    if (key !== this.key && !this.job) {
      this.key = key;
      this.job = this.start(cx, cz, wind, swell, Math.max(speed, 1));
      // First build: finish at once so the sea is right from the first frame.
      if (!this.ready) while (!this.job.next().done);
    }
    if (this.job && this.job.next().done) this.job = null;
  }

  *start(cx, cz, windFrom, swellFrom, windSpeed) {
    const minX = cx - SIZE / 2;
    const minZ = cz - SIZE / 2;
    const land = this.rasterize(this.ctx, N, CELL, minX, minZ);
    const dist = distanceField(land);
    const cMinX = cx - C_SIZE / 2;
    const cMinZ = cz - C_SIZE / 2;
    const cland = this.rasterize(this.cctx, CN, C_CELL, cMinX, cMinZ);
    yield;

    // Upwind directions (toward where the waves come from), with a little
    // spread either side. Bearing 0 = from the north = toward -z.
    const dirs = (from) =>
      [-SPREAD, 0, SPREAD].map((d) => {
        const a = (from * Math.PI) / 180 + d;
        return [Math.sin(a), -Math.cos(a)];
      });
    const swellDirs = dirs(swellFrom);
    const windDirs = dirs(windFrom);
    const fullFetch = (17100 * windSpeed * windSpeed) / G;
    const maxSteps = Math.ceil(FETCH / C_CELL);
    const reach = (i, j, ux, uz) => {
      for (let t = 1; t <= maxSteps; t++) {
        const ii = Math.round(i + ux * t);
        const jj = Math.round(j + uz * t);
        if (ii < 0 || jj < 0 || ii >= CN || jj >= CN) return Infinity; // open beyond the chart
        if (cland[jj * CN + ii]) return t * C_CELL;
      }
      return Infinity;
    };

    // Exposure on the coarse cells under the fine square (plus a margin).
    const c0 = Math.floor((minX - cMinX) / C_CELL) - 1;
    const r0 = Math.floor((minZ - cMinZ) / C_CELL) - 1;
    const cw = Math.ceil(SIZE / C_CELL) + 3;
    const exposure = new Float32Array(cw * cw);
    for (let j = 0; j < cw; j++) {
      for (let i = 0; i < cw; i++) {
        let swell = 0;
        let wind = 0;
        for (const [ux, uz] of swellDirs) {
          const f = reach(c0 + i, r0 + j, ux, uz);
          swell += f === Infinity ? 1 : 0.6 * (f / FETCH) ** 2;
        }
        for (const [ux, uz] of windDirs) {
          const f = reach(c0 + i, r0 + j, ux, uz);
          wind += f === Infinity ? 1 : Math.min(1, Math.sqrt(f / fullFetch));
        }
        exposure[j * cw + i] = Math.max(swell / 3, 0.9 * (wind / 3));
      }
      if (j % 8 === 7) yield;
    }
    const chartAt = (e, x, z) => {
      const fx = Math.min(Math.max((x - cMinX) / C_CELL - 0.5 - c0, 0), cw - 1.001);
      const fz = Math.min(Math.max((z - cMinZ) / C_CELL - 0.5 - r0, 0), cw - 1.001);
      const i = Math.floor(fx);
      const j = Math.floor(fz);
      const tx = fx - i;
      const tz = fz - j;
      const a = e[j * cw + i] + (e[j * cw + i + 1] - e[j * cw + i]) * tx;
      const b = e[(j + 1) * cw + i] + (e[(j + 1) * cw + i + 1] - e[(j + 1) * cw + i]) * tx;
      return a + (b - a) * tz;
    };

    const data = new Uint8Array(N * N);
    // Distance to the shore for the sea colour, in 4 m steps up to 1 km:
    // the water shoals onto the beach (see water/bathy.js).
    const shore = new Uint8Array(N * N);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const k = j * N + i;
        if (land[k]) continue; // shelter 0, shore 0
        const wx = minX + (i + 0.5) * CELL;
        const wz = minZ + (j + 0.5) * CELL;
        const e = chartAt(exposure, wx, wz);
        let s = e;
        const t = Math.min(1, (dist[k] * CELL) / SHORE);
        s *= t * t * (3 - 2 * t);
        data[k] = Math.round(Math.min(1, s) * 255);
        shore[k] = Math.min(255, Math.round((dist[k] * CELL) / 4));
      }
      if (j % 64 === 63) yield;
    }
    this.ocean.setShelter({ data, shore, w: N, h: N, minX, minZ, sizeX: SIZE, sizeZ: SIZE });
    this.ready = true;
  }

  /** Land mask: row j covers z = minZ + (j + 0.5) * cell. */
  rasterize(ctx, N, CELL, minX, minZ) {
    const SIZE = N * CELL;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, N, N);
    ctx.fillStyle = '#fff';
    const maxX = minX + SIZE;
    const maxZ = minZ + SIZE;
    for (const p of this.land.polys) {
      if (p.maxX < minX || p.minX > maxX || p.maxZ < minZ || p.minZ > maxZ) continue;
      ctx.beginPath();
      for (let i = 0; i < p.pts.length; i += 2) {
        const px = (p.pts[i] - minX) / CELL;
        const pz = (p.pts[i + 1] - minZ) / CELL;
        if (i === 0) ctx.moveTo(px, pz);
        else ctx.lineTo(px, pz);
      }
      ctx.closePath();
      ctx.fill();
    }
    const img = ctx.getImageData(0, 0, N, N).data;
    const land = new Uint8Array(N * N);
    for (let k = 0; k < N * N; k++) land[k] = img[4 * k] > 100 ? 1 : 0;
    return land;
  }
}

/** Distance in cells to the nearest land cell (chamfer 3-4, capped at 255). */
function distanceField(land) {
  const INF = 1e9;
  const d = new Float32Array(N * N);
  for (let k = 0; k < N * N; k++) d[k] = land[k] ? 0 : INF;
  const a = 1;
  const b = Math.SQRT2;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const k = j * N + i;
      let v = d[k];
      if (i > 0) v = Math.min(v, d[k - 1] + a);
      if (j > 0) {
        v = Math.min(v, d[k - N] + a);
        if (i > 0) v = Math.min(v, d[k - N - 1] + b);
        if (i < N - 1) v = Math.min(v, d[k - N + 1] + b);
      }
      d[k] = v;
    }
  }
  for (let j = N - 1; j >= 0; j--) {
    for (let i = N - 1; i >= 0; i--) {
      const k = j * N + i;
      let v = d[k];
      if (i < N - 1) v = Math.min(v, d[k + 1] + a);
      if (j < N - 1) {
        v = Math.min(v, d[k + N] + a);
        if (i < N - 1) v = Math.min(v, d[k + N + 1] + b);
        if (i > 0) v = Math.min(v, d[k + N - 1] + b);
      }
      d[k] = v;
    }
  }
  for (let k = 0; k < N * N; k++) d[k] = Math.min(d[k], 255);
  return d;
}
