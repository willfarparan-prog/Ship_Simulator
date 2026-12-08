import * as THREE from 'three';
import { deckOutline, deckHeight, edgePath, smooth } from './hull.js';
import {
  mat, glass, wallMat, sideProfile, GLOSS, CHROME, STEEL, RUBBER, NONSKID, SEAT,
  roundedRect, at, wallStrip, slab, add, box, rbox, cyl, sphere, lathe, tube, railing,
  deckhouse, funnel, radar, navLight, bitts, winch, lifeboat, bowName, sternName,
} from './parts.js';
import { YACHT } from './yacht.js';

// ---------------------------------------------------------------------------
// The fleet. Each definition has:
//   hull     - shape functions (see hull.js), sizes in metres, and a livery
//   build()  - adds superstructure and details in model coordinates
//              (x starboard, y up from keel baseline, bow toward -Z) and
//              returns the moving parts { spinners, steerers, props }
//   physics  - mass distribution, propulsion and handling
//   eye      - bridge / helm camera position
// Mass is not set by hand: it comes from the hull volume at its draft.
// ---------------------------------------------------------------------------

const lerp = THREE.MathUtils.lerp;
const D2R = Math.PI / 180;

const WHITE = 0xf3f3ef;
const SHIP_WHITE = 0xeeeeea;

function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deck height at model z (and x), for placing things on deck. */
const deckAt = (h, z, x = 0) => deckHeight(h, THREE.MathUtils.clamp((z + h.L / 2) / h.L, 0, 1), x);
const sOf = (h, z) => (z + h.L / 2) / h.L;

/** A path round the bow between two stations, port to starboard. */
function bowPath(h, s1, inset, drop, n = 16) {
  return [...edgePath(h, s1, 0, -1, inset, drop, n), ...edgePath(h, 0, s1, 1, inset, drop, n).slice(1)];
}
/** A path round the stern from s0, starboard to port (across the transom). */
function sternPath(h, s0, inset, drop, n = 12, aft = 0) {
  const p = [...edgePath(h, s0, 1, 1, inset, drop, n), ...edgePath(h, 1, s0, -1, inset, drop, n)];
  return p.map((q) => (Math.abs(q[2] - h.L / 2) < 1e-6 ? [q[0], q[1], q[2] + aft] : q));
}

/** A solid bulwark along an open path, with a capping rail. */
function bulwark(g, pts, height, color, cap = 0xe8e8e4, capR = 0.08) {
  const geo = wallStrip(pts, height, { closed: false, pitch: 4 });
  add(g, geo, wallMat('plain', color, { side: THREE.DoubleSide }));
  tube(g, geo.userData.top, capR, cap, STEEL);
}

/** Bridge-style wheelhouse: a solid lower band, then raked glass, then a visor roof. */
function wheelhouse(g, outline, y, { lower = 1, glassH = 2.2, flare = 0.3, pitch = 1.4, wall = SHIP_WHITE, overhang = 0.7, roofT = 0.3, rail = true }) {
  add(g, wallStrip(at(outline, y), lower, { pitch: 3 }), wallMat('plain', wall));
  return deckhouse(g, outline, y + lower, glassH, { style: 'bridge', pitch, flare, wall, roof: wall, overhang, roofT, rail });
}

/** Bridge wing: an open platform out to the ship's side with a solid screen. */
function bridgeWing(g, side, xIn, xOut, z0, z1, y) {
  const x0 = side * xIn;
  const x1 = side * xOut;
  const outline = [
    [x0, z0],
    [x1, z0 + 0.6],
    [x1, z1],
    [x0, z1],
  ];
  slab(g, outline, y - 0.3, 0.3, SHIP_WHITE);
  bulwark(g, [[x0, y, z0], [x1, y, z0 + 0.6], [x1, y, z1], [x0 + side * 1.5, y, z1]], 1.2, SHIP_WHITE, SHIP_WHITE, 0.07);
  // Brackets underneath.
  for (const t of [0.35, 0.8]) {
    const bx = lerp(x0, x1, t);
    const b = box(g, 0.25, 2.4, 0.25, SHIP_WHITE, bx, y - 2.6, (z0 + z1) / 2);
    b.rotation.z = side * 0.6;
  }
  navLight(g, x1, y + 1.4, z0 + 1.2, side > 0 ? 0x22ff55 : 0xff2a2a, 0.2);
}

/** Ship's radar mast: a tripod with a platform, a radar, lights and aerials. */
function shipMast(g, x, y, z, height, ex) {
  const top = [x, y + height, z];
  for (const [dx, dz] of [[-2.2, 1.8], [2.2, 1.8], [0, -1.6]]) tube(g, [[x + dx, y, z + dz], top], 0.18, SHIP_WHITE, STEEL);
  slab(g, roundedRect(4.2, 3, 0.4, { cx: x, cz: z }), y + height, 0.2, SHIP_WHITE, STEEL);
  railing(g, at(roundedRect(4, 2.8, 0.4, { cx: x, cz: z }), y + height + 0.2), { closed: true, h: 0.9, spacing: 1.2, r: 0.03 });
  ex.spinners.push(radar(g, x, y + height + 0.2, z, 5.5));
  cyl(g, 0.1, 5, SHIP_WHITE, x, y + height + 2.7, z + 0.8, 'y', STEEL);
  cyl(g, 0.06, 6, SHIP_WHITE, x, y + height + 4.2, z + 0.8, 'x', STEEL); // yard
  navLight(g, x, y + height + 5.3, z + 0.8, 0xffffee, 0.18);
  for (const sx of [-2.6, 2.6]) cyl(g, 0.03, 4, 0x222222, x + sx, y + height + 2.4, z + 0.8, 'y');
}

/** Foremast with a lamp. */
function foremast(g, x, y, z, h) {
  lathe(g, [[0.5, 0], [0.38, h * 0.85], [0.2, h], [0, h + 0.05]], SHIP_WHITE, x, y, z, STEEL, 14);
  box(g, 2.4, 0.15, 1.2, SHIP_WHITE, x, y + h * 0.7, z, STEEL);
  navLight(g, x, y + h + 0.2, z, 0xffffee, 0.2);
}

/** A stockless anchor stowed in its hawse pipe on the bow. */
function anchor(g, side, x, y, z) {
  const grp = new THREE.Group();
  grp.position.set(side * x, y, z);
  grp.rotation.y = side * 0.35;
  const dark = 0x1e1e1e;
  box(grp, 0.5, 3.2, 0.5, dark, 0, -3.2, 0, STEEL);
  rbox(grp, 3, 0.7, 1.4, 0.2, dark, 0, -3.9, 0, STEEL);
  for (const s of [-1, 1]) {
    const f = rbox(grp, 0.5, 1.8, 1.2, 0.15, dark, s * 1.2, -3.6, -0.15, STEEL);
    f.rotation.z = s * 0.35;
  }
  cyl(grp, 0.75, 0.3, 0x111111, 0, 0.1, 0, 'x', RUBBER); // hawse pipe
  g.add(grp);
}

/** Accommodation block: decks of cabins, a wheelhouse, bridge wings and the mast. */
function shipAccommodation(g, ex, { D, front, tiers, w, l, wings }) {
  let y = D;
  for (let k = 0; k < tiers; k++) {
    const lk = l - k * 0.5;
    const wk = w - k * 0.3;
    deckhouse(g, roundedRect(wk, lk, 1.1, { cz: front + lk / 2 }), y, 2.8, {
      style: 'rows',
      pitch: 3.3,
      wall: SHIP_WHITE,
      overhang: k === tiers - 1 ? 0.3 : 0.7,
      roofT: 0.22,
      rail: k > 0 && k < tiers - 1,
    });
    y += 3.02;
  }
  // Wheelhouse with a curved front and wings out to the ship's side.
  const whL = l * 0.5;
  const wh = roundedRect(w - 4, whL, 1.2, { cz: front + whL / 2, bulge: 0.8 });
  wheelhouse(g, wh, y, { lower: 1.1, glassH: 2.3, flare: 0.35, pitch: 1.5, overhang: 0.9, roofT: 0.35 });
  const floor = y + 1.1;
  for (const side of [-1, 1]) bridgeWing(g, side, (w - 4) / 2 - 0.4, wings, front - 0.2, front + 4.2, floor);
  const roof = y + 1.1 + 2.3 + 0.35;
  shipMast(g, 0, roof, front + whL * 0.6, 6.5, ex);
  ex.spinners.push(radar(g, 4.5, roof, front + 1.6, 4.2));
  for (const sx of [-1, 1]) {
    cyl(g, 0.15, 1.2, SHIP_WHITE, sx * 7, roof + 0.6, front + whL - 1.5, 'y', STEEL);
    sphere(g, 0.75, 0xf7f7f7, sx * 7, roof + 1.6, front + whL - 1.5, GLOSS, 14); // satcom domes
  }
  return { floor, roof };
}

/** Free-fall lifeboat on its launching ramp, pointing aft and down. */
function freeFallLifeboat(g, z, y, deckY, L = 8.5, B = 3.1) {
  const lb = lifeboat(L, B, 0xff6a00);
  lb.position.set(0, y + 0.2, z);
  lb.rotation.x = 0.55;
  g.add(lb);
  const ramp = new THREE.Group();
  ramp.position.set(0, y, z);
  ramp.rotation.x = 0.55;
  for (const sx of [-1, 1]) box(ramp, 0.35, 0.4, L + 2.5, 0x9aa3a8, sx * 1.1, -0.4, 0, STEEL);
  g.add(ramp);
  for (const sx of [-1, 1]) box(g, 0.35, y - deckY - 1.2, 0.35, 0x9aa3a8, sx * 1.1, deckY, z + L * 0.42, STEEL);
}

// =============================================================================
// Harbor tug - 32 m ASD (azimuth stern drive) tug, ~70 t bollard pull
// =============================================================================

const TUG_NAVY = 0x1c2f4a;
const BUFF = 0xcbb78c;

const tugHull = {
  // Bulwark all round (top above the deck edge), freeing ports to drain it.
  bulwark: () => 1.0,
  drain: 8,
  // The main deckhouse is watertight: it floats the tug when the deck goes
  // under (see buildTug: 8.8 x 12 m, from the deck to 8.25 m).
  houses: [{ x: 4.4, z0: -6.5, z1: 5.5, top: 8.25 }],
  L: 32,
  B: 12,
  T: 4.2,
  stations: 64,
  profilePoints: 18,
  camber: 0.15,
  halfWidth: (s) => {
    if (s < 0.4) return 6 * Math.pow(1 - Math.pow(1 - s / 0.4, 2), 0.5);
    if (s > 0.8) return 6 * (1 - 0.15 * ((s - 0.8) / 0.2) ** 2);
    return 6;
  },
  keel: (s) => (s < 0.22 ? 3 * (1 - s / 0.22) ** 2 : s > 0.72 ? 2.6 * ((s - 0.72) / 0.28) ** 1.5 : 0),
  deck: (s) => 5.4 + 1.6 * Math.max(0, 1 - s / 0.45) ** 2 - 0.3 * smooth(0.6, 1, s),
  section: (s) => ({ type: 'round', n: s < 0.4 ? lerp(2.2, 4, s / 0.4) : s > 0.75 ? lerp(4, 3, (s - 0.75) / 0.25) : 4 }),
  livery: {
    base: TUG_NAVY,
    bands: [
      { from: 0, to: 4.3, color: 0x8e2323 }, // antifouling
      { from: 4.3, to: 4.62, color: 0x151515 }, // boot top
      { from: (s, d) => d - 0.32, to: (s, d) => d + 1, color: 0xf2f2ee }, // sheer stripe
    ],
  },
};

function buildTug(g, h) {
  const ex = { spinners: [] };
  const dz = (z, x = 0) => deckAt(h, z, x);

  // Bulwark all round, painted like the hull, white cap rail.
  const edge = [...edgePath(h, 0, 1, 1, 0.25, 0.05, 48), ...edgePath(h, 1, 0, -1, 0.25, 0.05, 48).slice(0, -1)];
  const bw = wallStrip(edge, 1.05, { pitch: 4 });
  add(g, bw, wallMat('plain', TUG_NAVY, { side: THREE.DoubleSide }));
  tube(g, bw.userData.top, 0.11, 0xf2f2ee, GLOSS, { closed: true });
  // Freeing ports low in the bulwark.
  for (const side of [-1, 1]) {
    for (const z of [-2, 2, 6, 10]) box(g, 0.06, 0.25, 1.2, 0x0b1320, side * (h.halfWidth(sOf(h, z)) - 0.22), dz(z, 6) - 0.02, z);
  }

  // Fendering: D-fender round the sheer, a big cylinder fender on the bow, and the stern fender.
  tube(g, deckOutline(h, 96, -0.32, 0.72).map((v) => v.toArray()), 0.48, 0x161616, RUBBER, { closed: true, smooth: true, radial: 10 });
  tube(g, bowPath(h, 0.17, -0.62, 1.7, 10), 0.82, 0x161616, RUBBER, { smooth: true, radial: 12 });
  tube(g, sternPath(h, 0.88, -0.4, 1.05, 8, 0.45), 0.6, 0x161616, RUBBER, { smooth: true, radial: 10 });
  for (let i = -3; i <= 3; i++) {
    // Rubber blocks below the bow fender.
    const s = 0.04 + Math.abs(i) * 0.025;
    const z = -16 + s * 32;
    const x = Math.sign(i) * (h.halfWidth(s) * 0.85);
    const b = rbox(g, 0.7, 1.2, 0.7, 0.15, 0x161616, x, h.deck(s) - 3.3, z, RUBBER);
    b.rotation.y = -Math.sign(i) * 0.5;
  }

  // Foredeck: towing winch (ASD tugs tow over the bow), staple, bitts.
  winch(g, 0, dz(-8.5), -8.5, { r: 0.75, len: 2.8, drum: 0x2a2f33, frame: TUG_NAVY });
  const ys = dz(-13.4);
  tube(g, [[-1.3, ys, -13.4], [-1.3, ys + 1.5, -13.6], [1.3, ys + 1.5, -13.6], [1.3, ys, -13.4]], 0.17, 0xf2f2ee, GLOSS, { smooth: true });
  for (const sx of [-1, 1]) {
    bitts(g, sx * 3.3, dz(-11, 3.3), -11, 0.22);
    bitts(g, sx * 4.3, dz(9.5, 4.3), 9.5, 0.22);
    bitts(g, sx * 3.2, dz(13.6, 3.2), 13.6, 0.2, 'x');
  }
  // Aft deck: capstan and towing hook.
  lathe(g, [[0.5, 0], [0.42, 0.2], [0.35, 0.8], [0.45, 0.95], [0, 1]], 0x2a2f33, 0, dz(12.5), 12.5, STEEL);
  rbox(g, 0.5, 1.4, 0.5, 0.1, TUG_NAVY, 0, dz(7.6), 7.6);
  box(g, 0.25, 0.25, 1.4, 0xf2f2ee, 0, dz(7.6) + 1.3, 8.1, STEEL);

  // Main deckhouse with portholes; boat deck on top with rails.
  deckhouse(g, roundedRect(8.8, 12, 1.4, { cz: -0.5 }), 5.2, 3.05, { style: 'portholes', pitch: 1.9, wall: WHITE, overhang: 0.15, rail: true });
  for (const sx of [-1, 1]) rbox(g, 0.08, 1.95, 0.85, 0.05, 0x5d6870, sx * 4.42, 5.55, 2.6, STEEL);
  rbox(g, 0.85, 1.95, 0.08, 0.05, 0x5d6870, 1.6, 5.55, 5.52, STEEL);

  // Wheelhouse: 360-degree glass leaning outward, visor roof.
  wheelhouse(g, roundedRect(7.4, 5.8, 1.1, { cz: -3.0, taper: 0.12 }), 8.5, { lower: 0.75, glassH: 1.95, flare: 0.28, pitch: 1.25, wall: WHITE, overhang: 0.45 });
  const roofY = 8.5 + 0.75 + 1.95 + 0.3;

  // Mast, radar, lights, searchlight, aerials.
  lathe(g, [[0.2, 0], [0.16, 3.6], [0.1, 5.2], [0, 5.25]], BUFF, 0, roofY, -2.2, GLOSS, 14);
  cyl(g, 0.07, 3.2, BUFF, 0, roofY + 3.4, -2.2, 'x', GLOSS);
  ex.spinners.push(radar(g, 0, roofY, -4.6, 2.2));
  navLight(g, 0, roofY + 5.4, -2.2, 0xffffee);
  for (const k of [0, 1]) navLight(g, 0, roofY + 4.0 + k * 0.6, -2.42, 0xffffee, 0.1);
  for (const sx of [-1, 1]) {
    box(g, 0.08, 0.45, 0.7, 0x111111, sx * 3.75, roofY, -4.2);
    navLight(g, sx * 3.85, roofY + 0.22, -4.3, sx > 0 ? 0x22ff55 : 0xff2a2a, 0.11);
    cyl(g, 0.02, 3, 0x222222, sx * 2.6, roofY + 1.5, -0.8, 'y');
  }
  lathe(g, [[0, 0], [0.12, 0], [0.12, 0.35], [0.3, 0.45], [0.3, 0.8], [0, 0.85]], 0x2a2a2a, 1.9, roofY, -5.1, STEEL, 12);
  cyl(g, 0.24, 0.05, 0xffffff, 1.9, roofY + 0.62, -5.42, 'z', { emissive: 0xfff6d0, emissiveIntensity: 0.6 });

  // Exhaust stacks, raked aft: buff casing, black top.
  for (const sx of [-1, 1]) {
    const st = new THREE.Group();
    st.position.set(sx * 3.0, 8.4, 2.5);
    st.rotation.x = 0.1;
    rbox(st, 1.3, 3.0, 2.2, 0.5, BUFF, 0, 0, 0, GLOSS);
    rbox(st, 1.32, 0.6, 2.22, 0.5, 0x151515, 0, 3.0, 0, GLOSS);
    for (const z2 of [-0.4, 0.4]) cyl(st, 0.16, 0.6, 0x333333, 0, 3.8, z2, 'y', STEEL);
    g.add(st);
  }

  // Life-raft canisters on cradles.
  for (const sx of [-1, 1]) {
    for (const z of [3.6, 4.9]) {
      box(g, 0.9, 0.25, 0.25, 0x5d6870, sx * 3.4, 8.5, z, STEEL);
      rbox(g, 1.2, 0.7, 0.7, 0.33, 0xffffff, sx * 3.4, 8.75, z, GLOSS);
    }
  }

  sternName(g, 'BISCAYNE', 'MIAMI', 0xffffff, { z: 16.06, y: 5.55, width: 4.2 });
  return ex;
}

// =============================================================================
// Oil tanker - Aframax class: 245 m, 44 m beam, ~130,000 t loaded
// =============================================================================

const TANKER_HULL = 0x2a2e33;

const tankerHull = {
  bulwark: (s) => (s < 0.1 ? 1.45 : s > 0.84 ? 1.25 : 0), // forecastle and poop; rails between
  drain: 4,
  L: 245,
  B: 44,
  T: 14,
  stations: 80,
  profilePoints: 16,
  camber: 0.5,
  deckCols: 10,
  halfWidth: (s) => {
    if (s < 0.18) return 22 * Math.pow(1 - Math.pow(1 - s / 0.18, 2.4), 0.5);
    if (s > 0.8) return 22 * (1 - 0.28 * ((s - 0.8) / 0.2) ** 2);
    return 22;
  },
  keel: (s) => (s < 0.03 ? 4 * (1 - s / 0.03) ** 2 : s > 0.84 ? 8 * ((s - 0.84) / 0.16) ** 1.6 : 0),
  deck: (s) => 21 + 3 * smooth(0.09, 0.05, s),
  section: (s) => ({ type: 'round', n: s < 0.18 ? lerp(2.5, 8, s / 0.18) : s > 0.8 ? lerp(8, 3, (s - 0.8) / 0.2) : 8 }),
  livery: {
    base: TANKER_HULL,
    bands: [
      { from: 0, to: 13.5, color: 0x8b1f1f },
      { from: 13.5, to: 14.9, color: 0x121212 },
      { from: (s, d) => d - 0.25, to: (s, d) => d + 1, color: 0xdcdcd6 }, // deck edge
    ],
  },
};

function buildTanker(g, h) {
  const ex = { spinners: [] };
  const D = 21;
  const dz = (z, x = 0) => deckAt(h, z, x);

  // Forecastle bulwark, main-deck guard rails, poop-deck bulwark.
  bulwark(g, bowPath(h, 0.1, 0.3, 0.05, 16), 1.5, TANKER_HULL);
  for (const side of [-1, 1]) railing(g, edgePath(h, 0.1, 0.84, side, 0.45, 0, 30), { h: 1.1, spacing: 2.5, r: 0.04 });
  bulwark(g, sternPath(h, 0.84, 0.3, 0.05, 10), 1.3, TANKER_HULL);

  // Cargo pipes and the raised catwalk running fore and aft.
  const z0 = -98;
  const z1 = 82;
  const len = z1 - z0;
  const zc = (z0 + z1) / 2;
  for (const x of [-3.2, -1.6, 0, 1.6, 3.2]) cyl(g, 0.42, len, 0xd9d6c6, x, D + 1.3, zc, 'z', STEEL, 12);
  for (const x of [-4.6, 4.6]) cyl(g, 0.2, len, 0xb9b39f, x, D + 1.6, zc, 'z', STEEL, 8);
  for (let z = z0 + 4; z < z1; z += 9) {
    box(g, 10.5, 0.3, 0.35, 0x7f8a78, 0, D + 0.75, z, STEEL); // pipe supports
    for (const sx of [-1, 1]) box(g, 0.3, 2.2, 0.3, 0x7f8a78, sx * 0.7, D + 0.5, z, STEEL);
  }
  slab(g, [[-0.85, z0], [0.85, z0], [0.85, z1], [-0.85, z1]], D + 2.75, 0.12, 0x7f8a78, NONSKID);
  for (const sx of [-1, 1]) railing(g, [[sx * 0.8, D + 2.87, z0], [sx * 0.8, D + 2.87, z1]], { h: 1, spacing: 2.2, r: 0.03, color: 0xe6e3d0 });

  // Manifold amidships with hose cranes.
  for (const z of [-4, -1.5, 1, 3.5]) cyl(g, 0.38, 38, 0xd9d6c6, 0, D + 1.9, z, 'x', STEEL, 12);
  for (const sx of [-1, 1]) {
    slab(g, [[sx * 15, -8], [sx * 20.5, -8], [sx * 20.5, 8], [sx * 15, 8]], D + 1.0, 0.15, 0x7f8a78, NONSKID);
    railing(g, [[sx * 15, D + 1.15, -8], [sx * 15, D + 1.15, 8]], { h: 1, spacing: 2, r: 0.03 });
    // Hose crane: pedestal, cab and a raised jib.
    lathe(g, [[1, 0], [0.85, 0.4], [0.7, 6], [0.9, 6.3], [0, 6.4]], 0xe8e5da, sx * 12, dz(10, 12), 10, GLOSS, 16);
    const jib = new THREE.Group();
    jib.position.set(sx * 12, dz(10, 12) + 6.6, 10);
    jib.rotation.set(0.28, sx * 0.35, 0);
    rbox(jib, 1.6, 1.6, 2.2, 0.3, 0xe8b100, 0, -0.4, 0.6, GLOSS);
    rbox(jib, 0.7, 0.8, 17, 0.2, 0xe8b100, 0, 0, -8.2, GLOSS);
    cyl(jib, 0.03, 6, 0x222222, 0, -3, -16.3, 'y');
    g.add(jib);
  }

  // Tank domes, vent masts and fire monitors along the cargo deck.
  for (let z = -90; z <= 70; z += 20) {
    for (const sx of [-1, 1]) {
      lathe(g, [[1.1, 0], [1.1, 0.5], [0.8, 0.85], [0, 0.95]], 0x7f8a78, sx * 8, dz(z, 8), z, STEEL, 14);
      cyl(g, 0.15, 4.5, 0xd9d6c6, sx * 11, dz(z + 6, 11) + 2.25, z + 6, 'y', STEEL, 8);
    }
  }
  for (const z of [-75, -35, 25, 60]) {
    for (const sx of [-1, 1]) {
      box(g, 1.6, 2.6, 1.6, 0x7f8a78, sx * 6, dz(z, 6), z, STEEL);
      cyl(g, 0.14, 1.6, 0xc62828, sx * 6, dz(z, 6) + 3, z - 0.6, 'z', GLOSS, 8);
    }
  }
  for (let z = -80; z <= 75; z += 31) for (const sx of [-1, 1]) bitts(g, sx * 19.5, dz(z, 19.5), z, 0.4);

  // Forecastle: windlasses with chain to the hawse pipes, mooring winches, foremast, anchors.
  for (const sx of [-1, 1]) {
    winch(g, sx * 4.2, dz(-108, 4.2), -108, { r: 0.9, len: 2.6, drum: 0x30383c, frame: 0x55704f });
    tube(g, [[sx * 4.2, dz(-108) + 1.3, -109.3], [sx * 5.2, dz(-113) + 0.2, -113.5]], 0.16, 0x1e1e1e, STEEL);
    cyl(g, 0.6, 0.3, 0x1e1e1e, sx * 5.4, dz(-114) + 0.15, -114, 'y', STEEL);
    winch(g, sx * 7.5, dz(-101, 7.5), -101, { r: 0.7, len: 2.2, drum: 0x30383c, frame: 0x55704f });
    winch(g, sx * 9, dz(114, 9), 114, { r: 0.7, len: 2.2, drum: 0x30383c, frame: 0x55704f });
    anchor(g, sx, h.halfWidth(sOf(h, -112.4)) * 0.95, 21.4, -112.4);
  }
  foremast(g, 0, dz(-115), -115, 12);

  // Accommodation, funnel rising just behind it, lifeboat on the stern.
  shipAccommodation(g, ex, { D, front: 84, tiers: 6, w: 31, l: 22, wings: 21.6 });
  funnel(g, {
    y: D,
    z: 104,
    w: 8.5,
    l: 11,
    h: 29,
    rake: 2.2,
    base: 0xe9e4d8,
    bands: [
      [0.72, 0.86, 0xb71c1c],
      [0.94, 1, 0x151515],
    ],
    logo: { at: 0.79, size: 1.5, color: 0xb71c1c },
    pipes: 3,
  });
  freeFallLifeboat(g, 115.5, D + 6, D);
  // Rescue boat and davit on the starboard side.
  const rb = lifeboat(5.5, 2.2, 0xff6a00);
  rb.position.set(17.6, D + 3.3, 99);
  g.add(rb);
  rbox(g, 0.4, 5, 0.4, 0.1, 0xe8b100, 19.4, D, 99, GLOSS);
  rbox(g, 2.4, 0.4, 0.4, 0.1, 0xe8b100, 18.4, D + 4.8, 99, GLOSS);

  bowName(g, g.userData.shell, 'AURORA SPIRIT', 0xffffff, { z: -102, y: 19, x: 20, height: 2.1, width: 21 });
  sternName(g, 'AURORA SPIRIT', 'NASSAU', 0xffffff, { z: h.L / 2 + 0.06, y: 17.2, width: 17 });
  return ex;
}

// =============================================================================
// Container ship - 220 m, 32 m beam, 22 kt, ~2,800 TEU
// =============================================================================

const BOX_HULL = 0x1c3554;

const containerHull = {
  bulwark: (s) => (s < 0.1 ? 1.45 : s > 0.92 ? 1.25 : 0),
  drain: 4,
  L: 220,
  B: 32.2,
  T: 11,
  stations: 80,
  profilePoints: 16,
  camber: 0.4,
  deckCols: 10,
  halfWidth: (s) => {
    if (s < 0.28) return 16.1 * Math.pow(1 - Math.pow(1 - s / 0.28, 2.2), 0.55);
    if (s > 0.72) return 16.1 * (1 - 0.35 * ((s - 0.72) / 0.28) ** 2);
    return 16.1;
  },
  keel: (s) => (s < 0.03 ? 3 * (1 - s / 0.03) ** 2 : s > 0.8 ? 7 * ((s - 0.8) / 0.2) ** 1.6 : 0),
  deck: (s) => 19 + 2.5 * smooth(0.08, 0.04, s),
  section: (s) => ({ type: 'round', n: s < 0.28 ? lerp(2.2, 7, s / 0.28) : s > 0.72 ? lerp(7, 2.6, (s - 0.72) / 0.28) : 7 }),
  livery: {
    base: BOX_HULL,
    bands: [
      { from: 0, to: 10.5, color: 0xa32222 },
      { from: 10.5, to: 11.8, color: 0x121212 },
      { from: (s, d) => d - 0.6, to: (s, d) => d - 0.35, color: 0xf0f0ea, start: 0.03, end: 0.97 }, // sheer line
      { from: (s, d) => d - 0.22, to: (s, d) => d + 1, color: 0xdcdcd6 },
    ],
  },
};

let containerMat = null;
/** Corrugated steel, white so each container's own colour tints it. */
function containerMaterial() {
  if (containerMat) return containerMat;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#e4e4e4';
  g.fillRect(0, 0, 256, 128);
  const ribs = 10;
  for (let i = 0; i < ribs; i++) {
    const x0 = (i / ribs) * 256;
    const grd = g.createLinearGradient(x0, 0, x0 + 256 / ribs, 0);
    grd.addColorStop(0, 'rgba(255,255,255,0.35)');
    grd.addColorStop(0.45, 'rgba(255,255,255,0)');
    grd.addColorStop(0.55, 'rgba(0,0,0,0.12)');
    grd.addColorStop(1, 'rgba(0,0,0,0.28)');
    g.fillStyle = grd;
    g.fillRect(x0, 0, 256 / ribs, 128);
  }
  g.fillStyle = 'rgba(0,0,0,0.35)';
  g.fillRect(0, 0, 256, 7);
  g.fillRect(0, 121, 256, 7);
  const r = mulberry32(11);
  for (let i = 0; i < 40; i++) {
    g.fillStyle = `rgba(${60 + r() * 40},${35 + r() * 20},20,${0.04 + r() * 0.08})`;
    g.fillRect(r() * 256, 7, 1 + r() * 3, 20 + r() * 90);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 8;
  containerMat = new THREE.MeshStandardMaterial({ map: t, roughness: 0.7, metalness: 0.25 });
  return containerMat;
}

function buildContainerShip(g, h) {
  const ex = { spinners: [] };
  const D = 19;
  const dz = (z, x = 0) => deckAt(h, z, x);
  const rand = mulberry32(7);
  // Shipping-line colours, roughly in proportion to how often you see them.
  const palette = [
    0x1d4f91, 0x1d4f91, 0x2b6cb0, 0x0f3b6e, 0xb03a2e, 0xb03a2e, 0xd35400, 0x7f8c8d, 0x7f8c8d, 0xd6d2c4, 0xd6d2c4,
    0x2e7d4f, 0x6d3b2a, 0xc9a227, 0x135e6b, 0x4a4f55, 0x4a4f55, 0x8e2c48,
  ];
  const slots = [];
  const halfAt = (z) => h.halfWidth(sOf(h, z));
  const bays = [];
  for (let i = 0; i <= 10; i++) bays.push(-91 + 13 * i);
  bays.push(65, 78);

  const widths = [];
  bays.forEach((zc, bi) => {
    const hw = Math.min(halfAt(zc - 6.3), halfAt(zc + 6.3)) - 0.8;
    const rows = Math.min(12, Math.floor((2 * hw) / 2.5));
    widths.push(rows * 2.5);
    if (rows < 2) return;
    const width = rows * 2.5;
    rbox(g, width + 0.4, 0.9, 12.8, 0.12, 0x56636b, 0, D, zc, STEEL); // hatch cover
    const maxTier = bi < 2 ? 3 : bi < 4 ? 5 : 6;
    for (let r = 0; r < rows; r++) {
      const x = -width / 2 + 1.25 + r * 2.5;
      const tiers = Math.max(1, maxTier - Math.floor(rand() * 2.2));
      for (let t = 0; t < tiers; t++) slots.push([x, D + 0.9 + t * 2.6, zc]);
    }
  });

  const cgeo = new THREE.BoxGeometry(2.44, 2.59, 12.19);
  const uv = cgeo.attributes.uv;
  for (let i = 0; i < 8; i++) uv.setX(i, uv.getX(i) * 5); // long sides: more ribs
  const im = new THREE.InstancedMesh(cgeo, containerMaterial(), slots.length);
  const m4 = new THREE.Matrix4();
  const c = new THREE.Color();
  slots.forEach(([x, y, z], i) => {
    m4.makeTranslation(x, y + 1.295, z + (rand() - 0.5) * 0.06);
    im.setMatrixAt(i, m4);
    c.setHex(palette[Math.floor(rand() * palette.length)]).multiplyScalar(0.9 + rand() * 0.18);
    im.setColorAt(i, c);
  });
  g.add(im);

  // Lashing bridges between pairs of bays.
  for (let i = 0; i < bays.length - 1; i++) {
    if (bays[i + 1] - bays[i] !== 13 || i % 2) continue;
    const z = bays[i] + 6.5;
    const width = Math.min(widths[i], widths[i + 1]);
    if (width < 5) continue;
    for (const y of [D + 0.9 + 2.6, D + 0.9 + 5.2]) {
      box(g, width, 0.15, 0.6, 0x7e868c, 0, y, z, STEEL);
      railing(g, [[-width / 2, y + 0.15, z], [width / 2, y + 0.15, z]], { h: 1, spacing: 2.5, r: 0.025, color: 0xe0b000, mid: false });
    }
    for (let x = -width / 2; x <= width / 2 + 0.01; x += 5) box(g, 0.25, 5.4, 0.25, 0x7e868c, x, D + 0.9, z, STEEL);
  }

  // Side rails along the walkways and the bow and stern bulwarks.
  for (const side of [-1, 1]) railing(g, edgePath(h, 0.1, 0.92, side, 0.35, 0, 30), { h: 1.1, spacing: 2.5, r: 0.04 });
  bulwark(g, bowPath(h, 0.1, 0.3, 0.05, 16), 1.5, BOX_HULL);
  bulwark(g, sternPath(h, 0.92, 0.3, 0.05, 8), 1.3, BOX_HULL);

  // Breakwater across the forecastle, stiffened behind.
  const bwPts = [[-8.6, -97.5], [0, -101], [8.6, -97.5]].map(([x, z]) => [x, dz(z, x) - 0.1, z]);
  bulwark(g, bwPts, 2.8, 0xe2e2dc, 0xe2e2dc, 0.1);
  for (let x = -7.5; x <= 7.6; x += 2.5) {
    const z = -101 + Math.abs(x) * (3.5 / 8.6) + 0.5;
    const rib = box(g, 0.15, 2.4, 1.0, 0xe2e2dc, x, dz(z, x), z + 0.3);
    rib.rotation.y = Math.sign(x) * 0.39;
  }
  for (const sx of [-1, 1]) {
    winch(g, sx * 3.6, dz(-104, 3.6), -104, { r: 0.8, len: 2.4, drum: 0x30383c, frame: 0x6b7a83 });
    tube(g, [[sx * 3.6, dz(-104) + 1.2, -105.2], [sx * 4.6, dz(-107.5) + 0.2, -107.5]], 0.14, 0x1e1e1e, STEEL);
    winch(g, sx * 8, dz(104, 8), 104, { r: 0.7, len: 2.2, drum: 0x30383c, frame: 0x6b7a83 });
    anchor(g, sx, h.halfWidth(sOf(h, -101.5)) * 0.95, 19.8, -101.5);
  }
  foremast(g, 0, dz(-106), -106, 11);
  for (let z = -70; z <= 90; z += 32) for (const sx of [-1, 1]) bitts(g, sx * 15, dz(z, 15), z, 0.35);

  // Accommodation forward of the engine room; separate funnel aft.
  shipAccommodation(g, ex, { D, front: 45, tiers: 7, w: 26, l: 13, wings: 15.9 });
  rbox(g, 13, 3.5, 17, 0.3, SHIP_WHITE, 0, D, 93, GLOSS); // engine casing
  funnel(g, {
    y: D + 3.5,
    z: 93,
    w: 7,
    l: 10,
    h: 15,
    rake: 1.6,
    base: 0xeceff1,
    bands: [
      [0.58, 0.8, 0x00838f],
      [0.9, 1, 0x151515],
    ],
    logo: { at: 0.69, size: 1.3, color: 0x00838f },
    pipes: 2,
  });
  freeFallLifeboat(g, 104.5, D + 4.8, D, 8, 3);

  bowName(g, g.userData.shell, 'OCEAN MERIDIAN', 0xffffff, { z: -92, y: 17.2, x: 16, height: 1.8, width: 20 });
  bowName(g, g.userData.shell, 'MERIDIAN LINES', 0xffffff, { z: 0, y: 15.4, x: 16.1, height: 3.6, width: 62 });
  sternName(g, 'OCEAN MERIDIAN', 'MAJURO', 0xffffff, { z: h.L / 2 + 0.06, y: 15.6, width: 15 });
  return ex;
}

// =============================================================================
// Miami-style go-fast boat - 12.5 m deep-V offshore powerboat, twin outboards
// =============================================================================

const PINK = 0xff2d95;
const TEAL = 0x16d1c4;
const GELCOAT = 0xfafafa;

// The cockpit opening in the deck (model coordinates).
const CK = { hw: 0.92, z0: -0.2, z1: 4.3, r: 0.42 };
const COCKPIT_SOLE = 1.05; // cockpit floor height (model)
function inCockpit(x, z) {
  if (z < CK.z0 || z > CK.z1 || Math.abs(x) > CK.hw) return false;
  const cx = Math.abs(x) - (CK.hw - CK.r);
  const cz = z < CK.z0 + CK.r ? CK.z0 + CK.r - z : z > CK.z1 - CK.r ? z - (CK.z1 - CK.r) : 0;
  return cx <= 0 || cz <= 0 || cx * cx + cz * cz <= CK.r * CK.r;
}

// The pink swoosh: sweeps down and fattens toward the stern.
const swooshY = (s, d) => d - 0.3 - 0.4 * smooth(0.25, 1, s);
const swooshW = (s) => 0.025 + 0.08 * smooth(0.12, 0.9, s);

const speedHull = {
  // Water that comes aboard runs off the deck into the self-bailing cockpit.
  floor: (s, x, z) => (inCockpit(x, z) ? COCKPIT_SOLE : null),
  drain: 12,
  L: 12.5,
  B: 2.6,
  T: 0.6,
  stations: 96,
  profilePoints: 22,
  deckCols: 28,
  roughness: 0.2,
  // Crowned foredeck, flatter aft.
  camber: (s) => 0.06 + 0.2 * smooth(0.55, 0.2, s),
  deckOpen: (s, x, z) => inCockpit(x, z),
  halfWidth: (s) => (s < 0.5 ? 1.3 * Math.pow(1 - Math.pow(1 - s / 0.5, 2), 0.6) : 1.3 * (1 - 0.06 * ((s - 0.5) / 0.5))),
  keel: (s) => (s < 0.35 ? 1.0 * (1 - s / 0.35) ** 1.6 : 0),
  deck: (s) => 1.5 + 0.25 * (1 - s),
  section: (s) => ({ type: 'chine', deadrise: (24 + 20 * Math.max(0, 1 - s / 0.4)) * D2R, chine: 0.85 }),
  livery: {
    base: GELCOAT,
    bands: [
      { from: 0, to: 0.52, color: 0x111111 }, // bottom paint
      { from: (s, d) => swooshY(s, d) - swooshW(s), to: (s, d) => swooshY(s, d) + swooshW(s), color: PINK, start: 0.1 },
      { from: (s, d) => swooshY(s, d) - swooshW(s) - 0.075, to: (s, d) => swooshY(s, d) - swooshW(s) - 0.04, color: TEAL, start: 0.18 },
    ],
  },
};

/** A big racing outboard; returns the swivelling group and its propeller. */
function outboard(x, y, z) {
  const grp = new THREE.Group();
  grp.position.set(x, y, z);
  grp.userData.noMerge = true;
  const black = mat(0x0d0d0d, { roughness: 0.18, metalness: 0.3 });
  // Sculpted cowl: rounded nose, crowned top sloping away aft.
  sideProfile(grp, [[-0.36, 0.02], [0.52, 0.02], [0.6, 0.3], [0.5, 0.6], [0.2, 0.76], [-0.15, 0.74], [-0.4, 0.5], [-0.44, 0.2]], 0.56, black, 0, 0, 0.12, undefined, 0.09);
  rbox(grp, 0.5, 0.2, 0.95, 0.07, 0x262626, 0, -0.14, 0.14, GLOSS); // lower cowl
  for (const sx of [-1, 1]) {
    tube(grp, [[sx * 0.3, 0.52, -0.2], [sx * 0.3, 0.5, 0.2], [sx * 0.3, 0.42, 0.62]], 0.014, PINK, GLOSS, { smooth: true });
    tube(grp, [[sx * 0.3, 0.44, -0.24], [sx * 0.3, 0.42, 0.2], [sx * 0.3, 0.34, 0.6]], 0.006, 0xdedede, CHROME, { smooth: true });
  }
  rbox(grp, 0.34, 1.0, 0.42, 0.08, 0x1a1a1a, 0, -0.98, 0.18, GLOSS); // midsection
  box(grp, 0.5, 0.03, 0.62, 0x1a1a1a, 0, -1.02, 0.22, GLOSS); // cavitation plate
  // Gearcase torpedo, fin and skeg.
  const torpedo = new THREE.LatheGeometry(
    [[0, 0], [0.06, 0.05], [0.085, 0.18], [0.085, 0.48], [0.06, 0.62], [0, 0.66]].map(([r, t]) => new THREE.Vector2(r, t)),
    12,
  );
  torpedo.rotateX(Math.PI / 2);
  add(grp, torpedo, mat(0x1a1a1a, GLOSS), { y: -1.32, z: -0.1 });
  box(grp, 0.08, 0.32, 0.4, 0x1a1a1a, 0, -1.32, 0.18, GLOSS);
  box(grp, 0.03, 0.26, 0.28, 0x1a1a1a, 0, -1.58, 0.36, GLOSS);
  // Propeller.
  const prop = new THREE.Group();
  prop.position.set(0, -1.32, 0.6);
  prop.userData.noMerge = true;
  cyl(prop, 0.05, 0.16, 0x777777, 0, 0, 0, 'z', CHROME, 10);
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2;
    const bl = box(prop, 0.015, 0.17, 0.09, 0x9a9a9a, 0, 0, 0, CHROME);
    bl.rotation.set(0, 0.5, a);
    bl.position.set(-Math.sin(a) * 0.12, Math.cos(a) * 0.12, 0);
  }
  grp.add(prop);
  return { grp, prop };
}

function buildSpeedboat(g, h) {
  const ex = { steerers: [], props: [] };
  const dz = (z, x = 0) => deckAt(h, z, x);
  const SOLE = COCKPIT_SOLE;

  // Chrome rub rail round the sheer.
  tube(g, deckOutline(h, 120, -0.02, 0.05).map((v) => v.toArray()), 0.04, 0xdedede, CHROME, { closed: true, smooth: true, radial: 8 });

  // Sunken cockpit: liner walls, non-skid sole, padded coaming.
  const ck = roundedRect(CK.hw * 2, CK.z1 - CK.z0, CK.r, { cz: (CK.z0 + CK.z1) / 2, segs: 8 });
  add(g, wallStrip(at(ck, SOLE), (p) => dz(p[2], p[0]) + 0.02 - SOLE, { inward: true, pitch: 1 }), mat(GELCOAT, GLOSS));
  slab(g, ck, SOLE - 0.06, 0.06, 0xbfc4c8, NONSKID);
  tube(g, ck.map(([x, z]) => [x, dz(z, x) + 0.02, z]), 0.075, 0xf2f2f2, SEAT, { closed: true, smooth: true, radial: 8 });

  // Helm and co-pilot bolsters, rear bench.
  for (const sx of [-1, 1]) {
    const x = sx * 0.44;
    rbox(g, 0.5, 0.42, 0.5, 0.06, GELCOAT, x, SOLE, 1.65, GLOSS);
    rbox(g, 0.62, 0.2, 0.62, 0.09, 0xffffff, x, SOLE + 0.42, 1.65, SEAT);
    rbox(g, 0.64, 0.05, 0.64, 0.02, PINK, x, SOLE + 0.4, 1.65, SEAT);
    const back = rbox(g, 0.6, 0.72, 0.18, 0.08, 0xffffff, x, SOLE + 0.55, 1.98, SEAT);
    back.rotation.x = 0.18;
    for (const bx of [-1, 1]) rbox(g, 0.1, 0.36, 0.5, 0.04, PINK, x + bx * 0.3, SOLE + 0.55, 1.7, SEAT);
  }
  rbox(g, 1.78, 0.42, 0.62, 0.08, 0xffffff, 0, SOLE, 3.82, SEAT);
  rbox(g, 1.8, 0.08, 0.64, 0.03, TEAL, 0, SOLE + 0.4, 3.82, SEAT);
  rbox(g, 1.78, 0.5, 0.16, 0.06, 0xffffff, 0, SOLE + 0.42, 4.1, SEAT);

  // Dash with gauges, wheel and throttles.
  const dashTop = dz(0.4) + 0.08;
  rbox(g, 1.82, dashTop - SOLE, 0.48, 0.1, 0x161616, 0, SOLE, 0.32, { roughness: 0.35, metalness: 0.2 });
  for (const gx of [0.25, 0.45, 0.65, -0.3, -0.5]) {
    cyl(g, 0.055, 0.03, 0x0c0c0c, gx, dashTop - 0.2, 0.57, 'z', CHROME, 12);
    cyl(g, 0.045, 0.01, 0xffffff, gx, dashTop - 0.2, 0.59, 'z', { emissive: 0x7fd4ff, emissiveIntensity: 0.4 }, 12);
  }
  const wheel = new THREE.Group();
  wheel.position.set(0.44, dashTop - 0.06, 0.78);
  wheel.rotation.x = -0.55;
  add(wheel, new THREE.TorusGeometry(0.17, 0.018, 8, 28), mat(0xd8d8d8, CHROME));
  cyl(wheel, 0.03, 0.12, 0x222222, 0, 0, 0, 'z', CHROME);
  for (let k = 0; k < 3; k++) {
    const sp = box(wheel, 0.015, 0.17, 0.015, 0xd8d8d8, 0, 0, 0, CHROME);
    sp.position.set(0, 0, 0);
    sp.geometry.translate(0, 0.085, 0);
    sp.rotation.z = (k * Math.PI * 2) / 3;
  }
  g.add(wheel);
  for (const tx of [0.06, 0.16]) {
    const lv = cyl(g, 0.018, 0.26, 0xd8d8d8, tx, dashTop + 0.04, 0.6, 'y', CHROME);
    lv.rotation.x = 0.4;
    sphere(g, 0.04, 0x111111, tx, dashTop + 0.16, 0.66, GLOSS, 8);
  }

  // Wraparound windscreen on the deck just ahead of the cockpit, with a chrome frame.
  const arc = [];
  for (let i = 0; i <= 18; i++) {
    const a = (-1 + (2 * i) / 18) * 1.35;
    const x = 1.04 * Math.sin(a);
    const z = 0.2 - 0.62 * Math.cos(a);
    arc.push([x, dz(z, x) - 0.01, z]);
  }
  const ws = wallStrip(arc, 0.42, { closed: false, flare: -0.3, pitch: 1 });
  add(g, ws, glass(0x1d2c36, 0.42));
  const top = ws.userData.top;
  tube(g, top, 0.022, 0xdedede, CHROME, { smooth: true });
  tube(g, [arc[0], top[0]], 0.02, 0xdedede, CHROME);
  tube(g, [arc[arc.length - 1], top[top.length - 1]], 0.02, 0xdedede, CHROME);

  // Grab rails beside the cockpit, cleats, bow light, foredeck vents.
  for (const sx of [-1, 1]) {
    const x = sx * 1.1;
    tube(g, [[x, dz(0.6, x), 0.6], [x, dz(0.6, x) + 0.11, 0.75], [x, dz(3.8, x) + 0.11, 3.65], [x, dz(3.8, x), 3.8]], 0.018, 0xdedede, CHROME);
    for (const z of [-4.6, 5.7]) {
      const xc = sx * (h.halfWidth(sOf(h, z)) - 0.15);
      rbox(g, 0.05, 0.05, 0.22, 0.02, 0xdedede, xc, dz(z, xc) - 0.01, z, CHROME);
    }
    rbox(g, 0.28, 0.05, 0.7, 0.02, TEAL, sx * 0.5, dz(-2.2, 0.5) - 0.02, -2.2, GLOSS);
  }
  rbox(g, 0.12, 0.05, 0.22, 0.02, 0xdedede, 0, dz(-5.6) - 0.01, -5.6, CHROME);
  navLight(g, -0.04, dz(-5.6) + 0.06, -5.62, 0xff2a2a, 0.035);
  navLight(g, 0.04, dz(-5.6) + 0.06, -5.62, 0x22ff55, 0.035);

  // Engine hatch with scoops, then the transom bracket and twin outboards.
  rbox(g, 1.9, 0.24, 1.7, 0.14, GELCOAT, 0, dz(5.15) - 0.05, 5.15, GLOSS);
  for (const sx of [-1, 1]) {
    rbox(g, 0.36, 0.14, 0.9, 0.06, TEAL, sx * 0.5, dz(5.15) + 0.17, 5.1, GLOSS);
    box(g, 0.28, 0.08, 0.02, 0x111111, sx * 0.5, dz(5.15) + 0.2, 4.64);
  }
  const zt = h.L / 2;
  rbox(g, 1.7, 0.35, 0.55, 0.08, 0x141414, 0, h.deck(1) - 0.85, zt + 0.22, GLOSS);
  for (const sx of [-1, 1]) {
    const { grp, prop } = outboard(sx * 0.5, h.deck(1) - 0.25, zt + 0.62);
    g.add(grp);
    ex.steerers.push(grp);
    ex.props.push(prop);
  }

  bowName(g, g.userData.shell, 'NEON TIDE', 0x1a1a1a, { z: 4.2, y: 1.32, x: 1.35, height: 0.24, width: 1.7 });
  return ex;
}

// =============================================================================

export const FLEET = [
  {
    id: 'tug',
    name: 'Harbor tug',
    blurb: '32 m ASD tug · twin azimuth thrusters · 70 t bollard pull',
    hull: tugHull,
    deckColor: 0x7d3a2c,
    build: buildTug,
    eye: [0, 10.75, -4.9],
    chase: { dist: 55, height: 0.32, target: 7 },
    spawn: { x: 25, z: -20, heading: 215 },
    wake: { width: 7, life: 30, spread: 0.1, interval: 0.25 },
    physics: {
      KG: 3.6,
      kRoll: 0.36,
      kPitch: 0.26,
      kYaw: 0.26,
      pillarsLong: 10,
      pillarsAcross: 4,
      topSpeedKts: 13,
      bollardPull: 700e3,
      steering: 'vector',
      maxSteer: 75,
      steerRate: 45,
      engineLag: 2,
      prop: [0, 0.8, 13],
    },
  },
  {
    id: 'tanker',
    name: 'Oil tanker',
    blurb: 'Aframax · 245 m · ~130,000 t loaded · 15 kt',
    hull: tankerHull,
    deckColor: 0x56704f,
    build: buildTanker,
    eye: [0, 21 + 6 * 3.02 + 1.1 + 1.7, 84.6], // inside the wheelhouse, behind the front windows
    chase: { dist: 420, height: 0.22, target: 30 },
    spawn: { x: 450, z: -700, heading: 230 },
    wake: { width: 34, life: 120, spread: 0.08, interval: 0.5 },
    physics: {
      KG: 11.5,
      kRoll: 0.38,
      kPitch: 0.25,
      kYaw: 0.25,
      pillarsLong: 16,
      pillarsAcross: 5,
      topSpeedKts: 15,
      bollardPull: 2.6e6,
      steering: 'rudder',
      maxSteer: 35,
      steerRate: 2.5,
      rudderArea: 58,
      engineLag: 10,
      prop: [0, 4, 115],
      rudder: [0, 5, 118.5],
    },
  },
  {
    id: 'container',
    name: 'Container ship',
    blurb: '220 m · ~2,800 TEU · 22 kt',
    hull: containerHull,
    deckColor: 0x6b6f72,
    build: buildContainerShip,
    eye: [0, 19 + 7 * 3.02 + 1.1 + 1.7, 45.6], // inside the wheelhouse, behind the front windows
    chase: { dist: 380, height: 0.22, target: 30 },
    spawn: { x: -500, z: -750, heading: 200 },
    wake: { width: 26, life: 120, spread: 0.08, interval: 0.5 },
    physics: {
      KG: 12.4,
      kRoll: 0.38,
      kPitch: 0.25,
      kYaw: 0.25,
      pillarsLong: 16,
      pillarsAcross: 5,
      topSpeedKts: 22,
      bollardPull: 3.5e6,
      steering: 'rudder',
      maxSteer: 35,
      steerRate: 2.5,
      rudderArea: 41,
      engineLag: 8,
      prop: [0, 4, 104],
      rudder: [0, 5, 107.5],
    },
  },
  {
    id: 'speedboat',
    name: 'Go-fast boat',
    blurb: 'Miami-style 12.5 m offshore powerboat · twin outboards · planes at speed',
    hull: speedHull,
    deckColor: GELCOAT,
    deckRoughness: 0.25,
    build: buildSpeedboat,
    eye: [0.44, 2.5, 1.9],
    chase: { dist: 22, height: 0.18, target: 1.8 },
    spawn: { x: -25, z: 15, heading: 215 },
    wake: { width: 2.2, life: 16, spread: 0.05, interval: 0.1 },
    physics: {
      KG: 0.75,
      clrY: 0.8,
      trimAft: 0.3,
      kRoll: 0.4,
      kPitch: 0.27,
      kYaw: 0.27,
      pillarsLong: 14,
      pillarsAcross: 4,
      topSpeedKts: 70,
      bollardPull: 30e3,
      steering: 'vector',
      maxSteer: 28,
      steerRate: 70,
      autoCenter: true,
      engineLag: 0.8,
      planing: 0.0065,
      heaveDamping: 0.5,
      pitchDamping: 0.6,
      rollDamping: 0.9,
      yawDamping: 0.25,
      hullLift: 3,
      swayDrag: 2,
      prop: [0, -0.35, 6.8],
    },
  },
  YACHT,
];
