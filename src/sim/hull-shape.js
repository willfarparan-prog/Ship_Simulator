import { MathUtils } from './math.js';

// ---------------------------------------------------------------------------
// Hull shape maths: pure functions of a hull spec, no drawing. The physics
// (buoyancy pillars, collision points, deck heights for water on deck) and
// the mesh builder in vessels/hull.js both use these.
//
// A hull is described by functions of s, the position along the hull from
// bow (s = 0) to stern (s = 1): halfWidth(s), keel(s), deck(s), section(s),
// and optionally camber, bulwark(s). See vessels/hull.js for details.
//
// Model coordinates: x = starboard, y = up from the keel baseline,
// z = aft (the bow points toward -Z).
// ---------------------------------------------------------------------------

/** Cross-section points from the keel centreline (x = 0) up to the deck edge. */
export function sectionPoints(sec, w, keel, deck, n = 14) {
  const pts = [];
  const H = Math.max(deck - keel, 0.01);
  if (sec.type === 'chine') {
    // Straight V bottom out to the chine, then a slightly flared topside.
    const cx = w * (sec.chine ?? 0.85);
    const cy = Math.min(keel + cx * Math.tan(sec.deadrise), deck - 0.05 * H);
    const nb = Math.ceil(n * 0.55);
    for (let i = 0; i <= nb; i++) {
      const t = i / nb;
      pts.push({ x: cx * t, y: keel + (cy - keel) * t });
    }
    const nt = n - nb;
    for (let i = 1; i <= nt; i++) {
      const t = i / nt;
      pts.push({ x: cx + (w - cx) * Math.pow(t, 0.7), y: cy + (deck - cy) * t });
    }
    return pts;
  }
  const e = 2 / sec.n;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * (Math.PI / 2);
    pts.push({ x: w * Math.pow(Math.sin(a), e), y: deck - H * Math.pow(Math.cos(a), e) });
  }
  return pts;
}

/** Height of the hull bottom at half-breadth x on a section. */
function bottomAt(pts, x) {
  if (x <= pts[0].x) return pts[0].y;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].x >= x) {
      const a = pts[i - 1];
      const b = pts[i];
      const t = (x - a.x) / Math.max(b.x - a.x, 1e-6);
      return a.y + (b.y - a.y) * t;
    }
  }
  return pts[pts.length - 1].y;
}

/** Half breadth of a section at height y. */
export function widthAt(pts, y) {
  if (y <= pts[0].y) return 0;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].y >= y) {
      const a = pts[i - 1];
      const b = pts[i];
      const t = (y - a.y) / Math.max(b.y - a.y, 1e-6);
      return a.x + (b.x - a.x) * t;
    }
  }
  return pts[pts.length - 1].x;
}

/** Height of the deck at s, x (camber: spec.camber metres at the centreline). */
export function deckHeight(spec, s, x = 0) {
  const w = Math.max(spec.halfWidth(s), 1e-3);
  const c = typeof spec.camber === 'function' ? spec.camber(s) : (spec.camber ?? 0);
  const f = Math.min(Math.abs(x) / w, 1);
  return spec.deck(s) + c * (1 - f * f);
}

/**
 * Buoyancy "pillars": a grid of vertical columns under the hull. Each one
 * knows its footprint area, the height of the hull bottom beneath it and the
 * deck above it. Model coordinates.
 */
export function buildPillars(spec, nz, nx) {
  const { L, T } = spec;
  const pillars = [];
  const dz = L / nz;
  for (let k = 0; k < nz; k++) {
    const s = (k + 0.5) / nz;
    const w = spec.halfWidth(s);
    const keel = spec.keel(s);
    const deck = spec.deck(s);
    if (w < 0.02) continue;
    const pts = sectionPoints(spec.section(s), w, keel, deck, 40);
    const yRef = MathUtils.clamp(T, keel + 0.15 * (deck - keel), deck);
    const half = Math.max(widthAt(pts, yRef), 0.05);
    const dx = (2 * half) / nx;
    for (let j = 0; j < nx; j++) {
      const x = -half + (j + 0.5) * dx;
      const bottom = bottomAt(pts, Math.abs(x));
      pillars.push({ x, y: bottom, z: -L / 2 + s * L, area: dx * dz, top: deck });
    }
  }
  return pillars;
}

export const smooth = (e0, e1, x) => {
  const t = MathUtils.clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Points around the hull at the waterline (model coordinates), used for
 * collisions. Bow tip, both sides, stern corners.
 */
export function waterlinePoints(spec, n = 12) {
  const pts = [];
  for (let k = 0; k <= n; k++) {
    const s = k / n;
    const w = spec.halfWidth(s);
    const keel = spec.keel(s);
    const deck = spec.deck(s);
    const z = -spec.L / 2 + s * spec.L;
    if (w < 0.05) {
      pts.push({ x: 0, y: spec.T, z });
      continue;
    }
    const sec = sectionPoints(spec.section(s), w, keel, deck, 30);
    const yRef = Math.min(Math.max(spec.T, keel + 0.1), deck);
    const hw = Math.max(widthAt(sec, yRef), w * 0.6);
    pts.push({ x: hw, y: spec.T, z }, { x: -hw, y: spec.T, z });
  }
  return pts;
}

/** Height of the gunwale (watertight edge) at station s, model coords. */
export function gunwaleHeight(h, s) {
  const b = h.bulwark ? h.bulwark(s) : 0;
  return h.deck(s) + (b > 0 ? b - 0.05 : 0);
}

/**
 * Watertight deckhouses and superstructure (hull.houses, model coords):
 *   { x, z0, z1, top, base?, rows? }
 * x is the half-width, a number or a function of s (a forecastle that follows
 * the hull's own taper: x: hull.halfWidth); from z0 to z1 along the hull, up
 * to height top. A house stands on the deck unless it has a base height: a
 * bridge-deck house on top of a saloon. They float the boat once the deck
 * goes under, which is most of a small ship's stability at large angles of
 * heel, and the sea can't stand on the deck where they are.
 */
export function houseHalfWidth(spec, hs, z) {
  return typeof hs.x === 'function' ? hs.x((z + spec.L / 2) / spec.L) : hs.x;
}

/** The house standing on the deck at (x, z), if any. */
export function inHouse(spec, x, z) {
  for (const hs of spec.houses ?? []) {
    if (hs.base != null || z <= hs.z0 || z >= hs.z1) continue;
    if (Math.abs(x) < houseHalfWidth(spec, hs, z)) return hs;
  }
  return null;
}

/**
 * Open rails instead of a bulwark at station s (hull.rails(s) true): the sea
 * runs straight across that deck, so the hull floats only up to the deck
 * there and no water stands on it beyond what the scuppers are draining.
 */
export function openRails(spec, s) {
  return typeof spec.rails === 'function' ? !!spec.rails(s) : !!spec.rails;
}

/** Buoyancy columns from the deck (or the house's base) up to its top. */
export function buildHousePillars(spec, nx = 4, nz = 6) {
  const out = [];
  for (const hs of spec.houses ?? []) {
    const rows = hs.rows ?? nz;
    const dz = (hs.z1 - hs.z0) / rows;
    for (let k = 0; k < rows; k++) {
      const z = hs.z0 + (k + 0.5) * dz;
      const s = (z + spec.L / 2) / spec.L;
      const hx = houseHalfWidth(spec, hs, z);
      if (hx < 0.05) continue;
      const dx = (2 * hx) / nx;
      for (let j = 0; j < nx; j++) {
        const x = -hx + (j + 0.5) * dx;
        const y = hs.base ?? deckHeight(spec, s, x);
        if (hs.top > y) out.push({ x, y, z, area: dx * dz, top: hs.top, house: true });
      }
    }
  }
  return out;
}
