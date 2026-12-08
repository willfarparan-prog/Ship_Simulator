import * as THREE from 'three';
import { sectionPoints, widthAt, smooth } from './hull.js';
import {
  mat, glass, wallMat, GLOSS, CHROME, STEEL, SEAT,
  roundedRect, at, wallStrip, slab, add, box, rbox, cyl, sphere, lathe, tube, sideProfile, radar, navLight, bowName, mergeGeometries,
} from './parts.js';

// =============================================================================
// Superyacht - 50 m tri-deck motor yacht in champagne paint: raked plumb bow,
// black glass bridge that sweeps up into the sun deck, black elliptical
// hardtop with a black mast, long dark hull and main-deck glazing.
//
// Model coordinates as in hull.js: x starboard, y up from the keel, z aft.
// The hull shell goes up to the main deck (open aft deck and side decks);
// forward of the saloon a forecastle rises flush with the hull to the upper
// deck, raked forward at the bow so the stem runs in one line to the top.
// =============================================================================

const lerp = THREE.MathUtils.lerp;
const D2R = Math.PI / 180;

const CHAMP = 0xc8b58f; // champagne paint
const PAINT = { roughness: 0.3, metalness: 0.1 }; // matches the hull shell
const BLACK = 0x0d0e10;
const TEAK = 0x9c7550;
const CREAM = 0xede6d7;
const FOREDECK = 0xcdbf9f;

const L = 50;
const HB = 4.7; // half beam
const WL = 2.6; // waterline (draft)
const DM = 4.8; // main deck
const DSW = 3.1; // swim platform
const DU = 7.4; // upper deck (and the top of the forecastle)
const DS = 10.35; // sun deck
const S_FWD = 0.48; // aft end of the forecastle / front of the main saloon
const S_SWIM = 0.93; // step down to the swim platform
const HMAX = 7.85; // top of the forecastle at the stem

const zOf = (s) => -L / 2 + s * L;
const sOf = (z) => (z + L / 2) / L;

export const yachtHull = {
  bulwark: (s) => (s < 0.3 ? 0.85 : 0), // bow bulwark; glass rails aft don't hold water
  drain: (s) => (s > S_SWIM - 0.01 ? 0.6 : 5), // the swim platform is open astern
  rails: (s) => s > S_FWD, // side decks, aft deck, swim platform: glass rails, the sea runs across
  // Watertight volumes above the main deck (physics): the forecastle, the
  // main saloon under the upper deck, and the bridge-deck house on top.
  houses: [
    { x: (s) => yachtHull.halfWidth(s), z0: zOf(0), z1: zOf(S_FWD), top: DU, rows: 10 },
    { x: 3.9, z0: zOf(S_FWD), z1: zOf(S_FWD) + 12, top: DU },
    { x: 3.55, z0: -2, z1: 12.5, base: DU, top: DS - 0.35 },
  ],
  L,
  B: 2 * HB,
  T: WL,
  stations: 96,
  profilePoints: 18,
  deckCols: 10,
  roughness: 0.32,
  camber: 0,
  halfWidth: (s) => {
    if (s < 0.32) return HB * Math.pow(1 - Math.pow(1 - s / 0.32, 2), 0.55);
    if (s > 0.85) return HB * (1 - 0.07 * ((s - 0.85) / 0.15) ** 2);
    return HB;
  },
  // Raked stem running down to a forefoot; the run lifts to a shallow transom.
  keel: (s) => (s < 0.1 ? 4.4 * (1 - s / 0.1) ** 1.6 : s > 0.74 ? 2.35 * ((s - 0.74) / 0.26) ** 1.5 : 0),
  deck: (s) => lerp(DM, DSW, smooth(S_SWIM - 0.004, S_SWIM + 0.008, s)),
  section: (s) => ({ type: 'chine', chine: 0.9, deadrise: (s < 0.32 ? lerp(34, 20, s / 0.32) : s > 0.75 ? lerp(20, 14, (s - 0.75) / 0.25) : 20) * D2R }),
  livery: {
    base: CHAMP,
    bands: [
      { from: 0, to: WL - 0.05, color: 0x2a2e33 }, // antifouling
      { from: 3.3, to: 3.92, color: 0x101317, start: 0.345, end: 0.69 }, // lower-deck hull windows
      { from: 3.25, to: (s) => 4.05 - 0.45 * smooth(0.88, 0.925, s), color: 0x101317, start: 0.775, end: 0.925 }, // beach club
      { from: 4.28, to: 4.46, color: 0x7d8389, start: 0.085, end: 0.14 }, // bow light slot
      { from: 4.32, to: 4.42, color: 0x15181b, start: 0.09, end: 0.135 },
      ...[0.55, 0.6, 0.645].map((s0) => ({ from: 4.47, to: 4.56, color: 0xa69a80, start: s0, end: s0 + 0.015 })), // vents
    ],
  },
};

const hw = yachtHull.halfWidth;
// The forecastle top: sheer rising to the bow, pushed forward at the stem (rake).
const topY = (s) => DU + 0.45 * Math.max(0, 1 - s / 0.3) ** 2;
const rake = (s) => 2.0 * Math.max(0, 1 - s / 0.22) ** 1.5;

/** Paint for the forecastle sides: champagne with the main-deck glazing band. */
function forecastleMaterial() {
  const W = 2048;
  const H = 256;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const hex = (n) => '#' + new THREE.Color(n).getHexString();
  const py = (y) => H * (1 - (y - DM) / (HMAX - DM));
  const px = (s) => (s / S_FWD) * W;
  g.fillStyle = hex(CHAMP);
  g.fillRect(0, 0, W, H);
  // Main-deck windows: one long dark band whose forward end tapers to a point.
  const glassGrad = g.createLinearGradient(0, py(6.65), 0, py(5.15));
  glassGrad.addColorStop(0, '#26313a');
  glassGrad.addColorStop(1, '#0c1014');
  g.fillStyle = glassGrad;
  for (let x = Math.floor(px(0.145)); x < W; x++) {
    const s = (x + 0.5) / W * S_FWD;
    const bottom = 5.15 + 1.5 * smooth(0.21, 0.145, s);
    const y0 = py(6.65);
    g.fillRect(x, y0, 1, py(bottom) - y0);
  }
  // Floor-to-ceiling panes amidships, with champagne mullions.
  g.fillRect(px(0.3), py(6.65), px(0.375) - px(0.3), py(4.95) - py(6.65));
  g.fillStyle = hex(CHAMP);
  for (const s of [0.3, 0.3375, 0.375, 0.43]) g.fillRect(px(s) - 6, py(6.7), 12, py(4.9) - py(6.7));
  // A thin highlight along the top of the glass.
  g.fillStyle = 'rgba(255,255,255,0.18)';
  g.fillRect(px(0.2), py(6.65), W, 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return new THREE.MeshStandardMaterial({ map: t, ...PAINT });
}

/** A strip between two polylines; u from uOf(i), v from height. */
function ribbon(bottom, top, uOf, flip = false) {
  const pos = [];
  const uv = [];
  const idx = [];
  const v = (y) => (y - DM) / (HMAX - DM);
  for (let i = 0; i < bottom.length; i++) {
    pos.push(...bottom[i], ...top[i]);
    uv.push(uOf(i), v(bottom[i][1]), uOf(i), v(top[i][1]));
    if (i > 0) {
      const a = 2 * (i - 1);
      if (flip) idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      else idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Skin through a stack of closed rings (same point count), capped on top. */
function loft(rings) {
  const n = rings[0].length;
  const pos = [];
  const idx = [];
  for (const r of rings) for (const p of r) pos.push(...p);
  for (let k = 0; k < rings.length - 1; k++) {
    for (let i = 0; i < n; i++) {
      const a = k * n + i;
      const b = k * n + ((i + 1) % n);
      idx.push(a, b, a + n, b, b + n, a + n);
    }
  }
  const top = rings[rings.length - 1];
  const c = top.reduce((m, p) => [m[0] + p[0] / n, m[1] + p[1] / n, m[2] + p[2] / n], [0, 0, 0]);
  const ci = pos.length / 3;
  pos.push(...c);
  const t0 = (rings.length - 1) * n;
  for (let i = 0; i < n; i++) idx.push(ci, t0 + ((i + 1) % n), t0 + i);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Frameless glass balustrade with a chrome handrail. */
function glassRail(g, pts, h = 1.0) {
  add(g, wallStrip(pts, h, { closed: false, pitch: 1.5 }), glass(0x9fb9c2, 0.22));
  tube(g, pts.map(([x, y, z]) => [x, y + h + 0.03, z]), 0.03, 0xdedede, CHROME);
}

/** Points along the hull edge on one side between two stations. */
function edge(s0, s1, side, y, inset = 0.08, n = 24) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const s = s0 + ((s1 - s0) * i) / n;
    pts.push([side * (hw(s) - inset), typeof y === 'function' ? y(s) : y, zOf(s)]);
  }
  return pts;
}

/** A plan outline following the hull edge from s0 to s1 (closed). */
function edgeOutline(s0, s1, inset = 0.03, n = 24) {
  const stb = edge(s0, s1, 1, 0, inset, n).map(([x, , z]) => [x, z]);
  return [...stb, ...stb.slice().reverse().map(([x, z]) => [-x, z])];
}

function sofa(g, w, d, x, y, z, ry = 0) {
  const grp = new THREE.Group();
  grp.position.set(x, y, z);
  grp.rotation.y = ry;
  rbox(grp, w, 0.42, d, 0.08, CREAM, 0, 0, 0, SEAT);
  rbox(grp, w, 0.5, 0.22, 0.08, CREAM, 0, 0.35, d / 2 - 0.11, SEAT);
  g.add(grp);
}

export function buildYacht(g, h) {
  const ex = { spinners: [], steerers: [], props: [] };
  const paint = mat(CHAMP, PAINT);
  const black = mat(BLACK, { roughness: 0.18, metalness: 0.4 });

  // --- Forecastle: hull sides carried up to the upper deck, raked at the bow.
  const N = 48;
  const sides = [];
  const skins = [];
  for (const side of [1, -1]) {
    const bottom = [];
    const top = [];
    for (let i = 0; i <= N; i++) {
      const s = (S_FWD * i) / N;
      bottom.push([side * hw(s), DM, zOf(s)]);
      top.push([side * hw(s), topY(s), zOf(s) - rake(s)]);
    }
    sides.push(top);
    skins.push(ribbon(bottom, top, (i) => i / N, side > 0));
  }
  const fore = add(g, mergeGeometries(skins), forecastleMaterial());
  fore.userData.noMerge = true;
  // Foredeck surface over it, crowned on the centreline.
  {
    const pos = [];
    const idx = [];
    const [stb, port] = sides;
    for (let i = 0; i <= N; i++) {
      const c = [0, stb[i][1] + 0.12 * Math.min(1, stb[i][0] / 1.5), stb[i][2]];
      pos.push(...port[i], ...c, ...stb[i]);
      if (i > 0) {
        const a = 3 * (i - 1);
        for (const j of [0, 1]) idx.push(a + j, a + j + 1, a + j + 3, a + j + 1, a + j + 4, a + j + 3);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    add(g, geo, mat(FOREDECK, { roughness: 0.6, side: THREE.DoubleSide }));
  }
  box(g, 2 * HB, DU - DM, 0.2, paint, 0, DM, zOf(S_FWD) - 0.1); // bulkhead at the saloon front
  // Bow bulwark with a capping rail.
  const bowPts = [];
  for (let i = Math.round((0.3 / S_FWD) * N); i >= 0; i--) bowPts.push(sides[1][i]);
  for (let i = 1; i <= Math.round((0.3 / S_FWD) * N); i++) bowPts.push(sides[0][i]);
  const bw = wallStrip(bowPts, 0.9, { closed: false, pitch: 4 });
  add(g, bw, wallMat('plain', CHAMP, { side: THREE.DoubleSide }));
  tube(g, bw.userData.top, 0.07, CHAMP, PAINT, { smooth: true });
  bowName(g, fore, 'LUXURY', 0x6d8db3, { z: -3.4, y: 7.02, x: HB + 0.1, height: 0.42, width: 2.3 });

  // --- Main deck: saloon set in from the sides, open aft deck, swim platform.
  const zSaloon = zOf(S_FWD);
  add(g, wallStrip(at(roundedRect(7.8, 12, 0.6, { cz: zSaloon + 6 }), DM), DU - 0.4 - DM, { pitch: 2.1 }), wallMat('bridge', 0x15171a, { glassHex: 0x0b0e12 }));
  slab(g, edgeOutline(S_FWD, 0.912), DU - 0.4, 0.4, CHAMP, PAINT); // upper deck, overhanging the aft deck
  for (const sx of [-1, 1]) {
    glassRail(g, edge(S_FWD + 0.01, S_SWIM - 0.005, sx, DM));
    cyl(g, 0.07, DU - 0.4 - DM, 0xdedede, sx * 3.9, (DM + DU - 0.4) / 2, 20.2, 'y', CHROME);
  }
  const zStern = zOf(S_SWIM - 0.005);
  for (const sx of [-1, 1]) glassRail(g, [[sx * (hw(S_SWIM) - 0.08), DM, zStern], [sx * 1.1, DM, zStern]]);
  // Beach club front with dark glass doors, stairs down to the swim platform.
  box(g, 2 * hw(S_SWIM) - 0.1, DM - DSW, 0.7, paint, 0, DSW, zStern + 0.25);
  for (const sx of [-1, 1]) box(g, 2.6, 1.3, 0.04, mat(0x0c1014, { roughness: 0.05, metalness: 0.8 }), sx * 2.6, DSW + 0.15, zStern + 0.62);
  for (let k = 0; k < 4; k++) box(g, 2, (DM - DSW) * (1 - k / 4), 0.32, TEAK, 0, DSW, zStern + 0.75 + k * 0.32, { roughness: 0.8 });
  slab(g, edgeOutline(S_SWIM + 0.01, 1, 0.05, 6), DSW, 0.04, TEAK, { roughness: 0.8 });
  for (const sx of [-1, 1]) navLight(g, sx * 2.2, WL - 0.15, L / 2 + 0.02, 0x3fd0ff, 0.1); // underwater lights
  // Aft deck lounge.
  sofa(g, 5.2, 0.9, 0, DM, 19.4);
  rbox(g, 2.2, 0.45, 1.1, 0.1, TEAK, 0, DM, 17.8, GLOSS);
  for (const sx of [-1, 1]) sofa(g, 2.2, 0.8, sx * 2.7, DM, 17.6, sx * Math.PI / 2);

  // --- Upper deck: black glass bridge sweeping up into the sun deck. -------
  add(g, wallStrip(at(roundedRect(7.1, 14.5, 0.9, { cz: 5.25 }), DU), DS - 0.35 - DU, { pitch: 2.3 }), wallMat('bridge', 0x15171a, { glassHex: 0x0b0e12 }));
  const rings = [];
  const K = 14;
  for (let k = 0; k <= K; k++) {
    const t = Math.sin(((k / K) * Math.PI) / 2);
    const y = DU + t * (DS - 0.35 - DU);
    const front = -2 - 5.6 * Math.sqrt(Math.max(0, 1 - t * t));
    const w = 3.65 - 0.45 * t * t;
    const l = 3 - front;
    rings.push(at(roundedRect(2 * w, l, 0.3, { cz: (front + 3) / 2, rFront: Math.min(w * 0.92, l / 2 - 0.01), segs: 10 }), y).map(([x, yy, z]) => [x, yy, z]));
  }
  const pod = add(g, loft(rings), new THREE.MeshStandardMaterial({ color: 0x07090b, roughness: 0.05, metalness: 0.85, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
  pod.userData.noShadow = true;
  tube(g, rings[0], 0.05, CHAMP, PAINT, { closed: true });
  // The helm console inside is built with the cockpit (cockpit/layouts.js).
  for (const sx of [-1, 1]) navLight(g, sx * 3.66, DU + 1.9, -3.2, sx > 0 ? 0x22ff55 : 0xff2a2a, 0.1);
  // Glass rails from the bow bulwark along both sides and across the aft deck.
  const deckY = (s) => (s < S_FWD ? topY(s) : DU);
  const railS = edge(0.3, 0.91, 1, deckY);
  const railP = edge(0.3, 0.91, -1, deckY);
  glassRail(g, railS);
  glassRail(g, railP);
  glassRail(g, [railS[railS.length - 1], railP[railP.length - 1]]);
  // Upper aft deck: dining table and chairs; slim fins carrying the sun deck.
  rbox(g, 1.2, 0.75, 3.4, 0.08, 0xf2efe8, 0, DU, 16.2, GLOSS);
  for (const sx of [-1, 1]) {
    for (const z of [15.1, 16.2, 17.3]) rbox(g, 0.55, 0.9, 0.55, 0.1, CREAM, sx * 1.0, DU, z, SEAT);
    box(g, 0.14, DS - 0.35 - DU, 0.9, paint, sx * 3.45, DU, 16.0);
  }
  // Foredeck: lounge, spa pool, sun pad, capstans and a flagstaff.
  const fy = topY(0.3) + 0.12;
  sofa(g, 4.4, 0.9, 0, fy, -12.4, Math.PI);
  for (const sx of [-1, 1]) sofa(g, 2.6, 0.8, sx * 2.0, fy, -11.1, sx * Math.PI / 2);
  rbox(g, 2.0, 0.7, 1.1, 0.1, TEAK, 0, fy, -11.0, GLOSS);
  rbox(g, 3.2, 0.55, 2.4, 0.3, paint, 0, topY(0.2), -15.5);
  rbox(g, 2.8, 0.04, 2.0, 0.02, mat(0x3fb3c4, { roughness: 0.05, metalness: 0.2 }), 0, topY(0.2) + 0.5, -15.5);
  rbox(g, 3.2, 0.3, 2.1, 0.15, CREAM, 0, topY(0.13), -18.4, SEAT);
  for (const sx of [-1, 1]) lathe(g, [[0.22, 0], [0.18, 0.1], [0.16, 0.35], [0.22, 0.42], [0, 0.45]], 0xdedede, sx * 0.75, topY(0.08), -21.2, CHROME, 14);
  cyl(g, 0.03, 1.6, 0xdedede, 0, topY(0) + 0.8, zOf(0) - rake(0) + 0.6, 'y', CHROME);

  // --- Sun deck: deck, bulwarks, loungers. ----------------------------------
  slab(g, roundedRect(7.5, 18.5, 1.0, { cz: 7.25, rFront: 3.0 }), DS - 0.35, 0.35, CHAMP, PAINT);
  slab(g, roundedRect(6.9, 8.8, 0.5, { cz: 11.9 }), DS, 0.03, TEAK, { roughness: 0.8 });
  const sdEdge = [[-3.6, DS, 2], [-3.6, DS, 15.6], [-3.0, DS, 16.35], [3.0, DS, 16.35], [3.6, DS, 15.6], [3.6, DS, 2]];
  const sb = wallStrip(sdEdge, 0.7, { closed: false, pitch: 4 });
  add(g, sb, wallMat('plain', CHAMP, { side: THREE.DoubleSide }));
  glassRail(g, sb.userData.top, 0.4);
  for (const sx of [-1, 1]) sideProfile(g, [[1.2, DS], [6.4, DS], [6.4, DS + 0.9], [2.8, DS + 1.35], [1.3, DS + 0.75]], 0.12, CHAMP, sx * 3.62, 0, 0, PAINT, 0.03);
  for (const x of [-2.4, -0.8, 0.8, 2.4]) rbox(g, 0.8, 0.35, 2.0, 0.1, CREAM, x, DS + 0.03, 13.3, SEAT);
  sofa(g, 4, 0.9, 0, DS, 3.0, Math.PI);
  rbox(g, 1.6, 0.7, 0.9, 0.08, TEAK, 0, DS, 4.4, GLOSS);

  // --- Hardtop and mast, all black. ----------------------------------------
  const HT = 12.95;
  rbox(g, 2.6, HT - DS, 3.4, 0.2, black, 0, DS, 7.6);
  for (const sx of [-1, 1]) cyl(g, 0.09, HT - DS, black, sx * 3.0, (DS + HT) / 2, 0.4);
  slab(g, roundedRect(8.0, 10.6, 3.2, { cz: 4.3, rFront: 3.9 }), HT, 0.3, black);
  const top = HT + 0.3;
  rbox(g, 0.55, 5.2, 1.5, 0.12, black, 0, top, 7.6);
  for (let y = top + 0.6; y < top + 5; y += 0.42) box(g, 0.4, 0.035, 0.05, 0xdcdcdc, 0, y, 8.4, CHROME); // ladder
  rbox(g, 0.25, 0.25, 3.0, 0.08, black, 0, top + 4.9, 7.9);
  rbox(g, 0.28, 0.28, 2.6, 0.08, black, 0, top + 3.75, 6.5);
  rbox(g, 0.6, 0.5, 0.6, 0.1, black, 0, top + 4.0, 5.4);
  sphere(g, 0.28, black, 0, top + 4.75, 5.4, GLOSS, 14);
  rbox(g, 0.26, 0.26, 2.6, 0.08, black, 0, top + 2.3, 6.3);
  cyl(g, 0.35, 0.55, black, 0, top + 2.85, 5.1, 'y', GLOSS);
  for (const [x, r, z] of [[1.3, 0.95, 9.4], [-1.4, 0.8, 8.4]]) {
    cyl(g, 0.22, 0.4, black, x, top + 0.2, z);
    sphere(g, r, black, x, top + 0.35 + r, z, GLOSS, 20);
  }
  for (const [x, z, len] of [[2.6, 9.4, 4.5], [-2.6, 9.4, 4.5], [2.9, 2.4, 3.4], [3.1, 0.8, 3.4]]) cyl(g, 0.035, len, 0x111111, x, top + len / 2, z, 'y');
  ex.spinners.push(radar(g, 0, top, 1.0, 1.6, 0x151515));
  navLight(g, 0, top + 5.4, 7.6, 0xffffee, 0.12);

  // --- Portholes, stabilisers, running gear. -------------------------------
  const secAt = (s) => sectionPoints(h.section(s), hw(s), h.keel(s), h.deck(s), 40);
  for (const s of [0.235, 0.305]) {
    const x = widthAt(secAt(s), 3.55);
    for (const sx of [-1, 1]) {
      cyl(g, 0.21, 0.04, 0xdedede, sx * (x - 0.005), 3.55, zOf(s), 'x', CHROME, 18);
      cyl(g, 0.16, 0.04, 0x0d0f12, sx * (x + 0.01), 3.55, zOf(s), 'x', GLOSS, 18);
    }
  }
  const xs = widthAt(secAt(0.45), 1.2);
  for (const sx of [-1, 1]) {
    const fin = box(g, 1.7, 0.1, 1.0, black, sx * (xs + 0.7), 1.0, zOf(0.45));
    fin.rotation.z = -sx * 0.3;
  }
  for (const sx of [-1, 1]) {
    const px = sx * 1.5;
    tube(g, [[sx * 1.25, 1.55, 12.5], [px, 0.62, 20.0]], 0.08, 0x9a9ea2, STEEL);
    box(g, 0.08, 0.7, 0.3, 0x9a9ea2, px, 0.75, 19.2, STEEL);
    const prop = new THREE.Group();
    prop.position.set(px, 0.62, 20.15);
    prop.userData.noMerge = true;
    cyl(prop, 0.12, 0.35, 0xb08d57, 0, 0, 0, 'z', CHROME, 12);
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      const bl = box(prop, 0.04, 0.5, 0.3, 0xb08d57, 0, 0, 0, CHROME);
      bl.geometry.translate(0, -0.25 + 0.05, 0);
      bl.position.set(-Math.sin(a) * 0.05, Math.cos(a) * 0.05, 0);
      bl.rotation.set(0, 0.45, a);
    }
    g.add(prop);
    ex.props.push(prop);
    const rud = new THREE.Group();
    rud.position.set(px, 1.45, 21.6);
    rud.userData.noMerge = true;
    rbox(rud, 0.12, 1.35, 1.0, 0.05, black, 0, -1.35, 0.15);
    g.add(rud);
    ex.steerers.push(rud);
  }
  return ex;
}

export const YACHT = {
  id: 'yacht',
  name: 'Superyacht',
  blurb: '50 m tri-deck motor yacht · twin screws · 17 kt',
  hull: yachtHull,
  deckColor: TEAK,
  deckRoughness: 0.8,
  build: buildYacht,
  eye: [0, DU + 1.75, -5.0], // at the helm, behind the black glass
  chase: { dist: 90, height: 0.24, target: 8 },
  spawn: { x: 120, z: 40, heading: 95 },
  wake: { width: 9, life: 60, spread: 0.08, interval: 0.3 },
  physics: {
    KG: 4.0, // three decks of superstructure over a 4.8 m hull: GM ~1.2 m, roll period ~7 s
    kRoll: 0.4, // with the water the hull carries round as it rolls
    bilgeKeels: { area: 3.5, r: 4.9, cd: 5 }, // each; r from G to the keel's edge
    fins: { area: 2.8, arm: 4.5, maxAngle: 25, rate: 40, zeroSpeed: 2, damping: 0.3, hold: 0.4 }, // zero-speed stabilisers
    kPitch: 0.26,
    kYaw: 0.26,
    pillarsLong: 16,
    pillarsAcross: 4,
    topSpeedKts: 17,
    bollardPull: 4.5e5,
    steering: 'rudder',
    maxSteer: 35,
    steerRate: 15,
    rudderArea: 1.8,
    engineLag: 3,
    prop: [0, 0.62, 20.1],
    rudder: [0, 0.8, 21.6],
  },
};
