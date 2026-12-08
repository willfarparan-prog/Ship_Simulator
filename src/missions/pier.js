import { fenderLine } from '../sim/fenders.js';

// ---------------------------------------------------------------------------
// A T-head pier, as data: what boats hit, the fenders along its face, the
// bollards lines are made fast to, and boxes to draw it from
// (world/piers.js). No drawing here, so missions run headless too.
//
//            bollards  o   o   o   o   o   o   o   o   o
//          ===============================================  <- fendered face
//          |                 T-head                      |
//          =======================+=======================
//                                 |  trestle
//                                 |
//   shore ------------------------+--------------------------
//
// shore: where the trestle leaves the land; along: unit vector along the
// shore (x, z); out: unit vector from the shore out over the water. The
// head's face (the side away from the shore) is the berth.
// ---------------------------------------------------------------------------

const DECK = 2.0; // m above mean sea level

function capsule(ax, az, bx, bz, r, kind = 'pier') {
  return {
    ax, az, bx, bz, r, kind,
    minX: Math.min(ax, bx) - r,
    maxX: Math.max(ax, bx) + r,
    minZ: Math.min(az, bz) - r,
    maxZ: Math.max(az, bz) + r,
  };
}

export function tHeadPier({ shore, along, out, reach = 60, headLength = 90, headWidth = 8, trestleWidth = 6, bollardPitch = 10, fender = {} }) {
  const P = (s, o) => ({ x: shore.x + along.x * s + out.x * o, z: shore.z + along.z * s + out.z * o });
  const half = headLength / 2;
  const hw = headWidth / 2;
  const centre = P(0, reach);
  const faceOff = reach + hw; // the face, from the shore
  const a = P(-half + 1, faceOff);
  const b = P(half - 1, faceOff);
  const t0 = P(0, -15);
  const t1 = P(0, reach - hw);
  const h0 = P(-half + hw, reach);
  const h1 = P(half - hw, reach);
  const bollards = [];
  for (let s = -half + 4; s <= half - 4 + 1e-6; s += bollardPitch) bollards.push({ ...P(s, faceOff - 1.0), y: DECK + 0.6, s });
  return {
    shore,
    along,
    out,
    centre,
    deck: DECK,
    faceOff,
    // Berth face: a point on it and its outward normal.
    face: { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, nx: out.x, nz: out.z, length: headLength },
    obstacles: [
      capsule(t0.x, t0.z, t1.x, t1.z, trestleWidth / 2),
      capsule(h0.x, h0.z, h1.x, h1.z, hw),
    ],
    fenders: [fenderLine(a.x, a.z, b.x, b.z, { reach: 0.9, travel: 0.5, load: 50e3, ...fender })],
    bollards,
    // For drawing: decks, as centre and size along `along` and `out`.
    boxes: [
      { ...P(0, (reach - hw - 15) / 2), lenAlong: trestleWidth, lenOut: reach - hw + 15 },
      { ...centre, lenAlong: headLength, lenOut: headWidth },
    ],
    fenderRun: { a, b },
    /** Point s metres along the face (+ = `along`), o metres out from it. */
    onFace: (s, o = 0) => P(s, faceOff + o),
  };
}
