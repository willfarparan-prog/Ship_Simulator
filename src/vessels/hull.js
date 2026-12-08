import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Procedural hulls.
//
// A hull is described by functions of s, the position along the hull from
// bow (s = 0) to stern (s = 1):
//   halfWidth(s)  half beam at deck level (m)
//   keel(s)       height of the keel above the baseline (m) - rises at the
//                 bow forefoot and under the stern
//   deck(s)       height of the deck edge above the baseline (m) - sheer
//   section(s)    shape of the cross section: { type: 'round', n } for a
//                 superellipse (n = 2 round bilge, n = 8 boxy tanker), or
//                 { type: 'chine', deadrise, chine } for a planing V hull.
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

const _c = new THREE.Color();

/**
 * Build hull shell (with vertex colours from spec.colorAt) and deck geometry.
 */
export function buildHull(spec) {
  const { L } = spec;
  const NS = spec.stations ?? 64;
  const NP = spec.profilePoints ?? 14;

  const stations = [];
  for (let i = 0; i <= NS; i++) {
    const s = i / NS;
    const w = Math.max(spec.halfWidth(s), 0);
    const keel = spec.keel(s);
    const deck = spec.deck(s);
    stations.push({ s, z: -L / 2 + s * L, w, keel, deck, pts: sectionPoints(spec.section(s), w, keel, deck, NP) });
  }

  // --- Shell ---
  // UVs: u = s along the hull, v = height / liveryHeight, so a livery
  // texture can paint crisp stripes at exact heights.
  const yMax = liveryHeight(spec);
  const pos = [];
  const col = [];
  const uvs = [];
  const idx = [];
  const colorAt = spec.colorAt ?? ((c) => c.setRGB(1, 1, 1));
  const row = NP + 1;
  for (const sgn of [1, -1]) {
    const base = pos.length / 3;
    for (const st of stations) {
      for (const p of st.pts) {
        pos.push(sgn * p.x, p.y, st.z);
        colorAt(_c, p.y, st.s, st.deck, st.keel);
        col.push(_c.r, _c.g, _c.b);
        uvs.push(st.s, p.y / yMax);
      }
    }
    for (let i = 0; i < NS; i++) {
      for (let j = 0; j < NP; j++) {
        const a = base + i * row + j;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        if (sgn > 0) idx.push(a, b, c, b, d, c);
        else idx.push(a, c, b, b, c, d);
      }
    }
  }

  // Transom: fan across the last section.
  const last = stations[NS];
  if (last.w > 0.01) {
    const centre = pos.length / 3;
    const cy = (last.keel + last.deck) / 2;
    pos.push(0, cy, last.z);
    colorAt(_c, cy, 1, last.deck, last.keel);
    col.push(_c.r, _c.g, _c.b);
    uvs.push(0.999, cy / yMax);
    const start = pos.length / 3;
    const ring = [...last.pts.map((p) => [p.x, p.y]), ...last.pts.slice().reverse().map((p) => [-p.x, p.y])];
    for (const [x, y] of ring) {
      pos.push(x, y, last.z);
      colorAt(_c, y, 1, last.deck, last.keel);
      col.push(_c.r, _c.g, _c.b);
      uvs.push(0.999, y / yMax);
    }
    for (let k = 0; k < ring.length - 1; k++) idx.push(centre, start + k, start + k + 1);
  }

  const shell = new THREE.BufferGeometry();
  shell.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  shell.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  shell.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  shell.setIndex(idx);
  shell.computeVertexNormals();

  // --- Deck --- (cambered: higher on the centreline so water runs off;
  // spec.deckOpen(s, x, z) leaves holes, e.g. for a sunken cockpit)
  const NX = spec.deckCols ?? 8;
  const dpos = [];
  const duv = [];
  const didx = [];
  for (const st of stations) {
    for (let j = 0; j <= NX; j++) {
      const f = -1 + (2 * j) / NX;
      dpos.push(f * st.w, deckHeight(spec, st.s, f * st.w), st.z);
      duv.push(f * st.w, st.z);
    }
  }
  const row2 = NX + 1;
  for (let i = 0; i < NS; i++) {
    for (let j = 0; j < NX; j++) {
      if (spec.deckOpen) {
        const sc = (stations[i].s + stations[i + 1].s) / 2;
        const xc = (-1 + (2 * (j + 0.5)) / NX) * (stations[i].w + stations[i + 1].w) * 0.5;
        if (spec.deckOpen(sc, xc, -L / 2 + sc * L)) continue;
      }
      const a = i * row2 + j;
      const b = a + 1;
      const c = a + row2;
      const d = c + 1;
      didx.push(a, c, b, b, c, d);
    }
  }
  const deck = new THREE.BufferGeometry();
  deck.setAttribute('position', new THREE.Float32BufferAttribute(dpos, 3));
  deck.setAttribute('uv', new THREE.Float32BufferAttribute(duv, 2));
  deck.setIndex(didx);
  deck.computeVertexNormals();

  return { shell, deck, stations };
}

function liveryHeight(spec) {
  let m = 0;
  for (let i = 0; i <= 50; i++) m = Math.max(m, spec.deck(i / 50));
  return m;
}

/**
 * Hull paint as a texture. spec.livery = { base, bands: [{ from, to, color,
 * start, end }] } where from / to are heights (m) or functions (s, deck) and
 * start / end limit a band along the hull (s). Painted in order.
 */
export function paintLivery(spec) {
  const lv = spec.livery;
  const W = 2048;
  const H = 512;
  const yMax = liveryHeight(spec);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#' + new THREE.Color(lv.base).getHexString();
  g.fillRect(0, 0, W, H);
  const val = (f, s, deck) => (typeof f === 'function' ? f(s, deck) : f);
  for (const b of lv.bands) {
    g.fillStyle = '#' + new THREE.Color(b.color).getHexString();
    const s0 = b.start ?? 0;
    const s1 = b.end ?? 1;
    for (let px = Math.floor(s0 * W); px < Math.ceil(s1 * W); px++) {
      const s = (px + 0.5) / W;
      const deck = spec.deck(s);
      const y0 = val(b.from, s, deck);
      const y1 = val(b.to, s, deck);
      if (y1 <= y0) continue;
      g.fillRect(px, H * (1 - y1 / yMax), 1, (H * (y1 - y0)) / yMax);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/** Height of the deck at s, x (camber: spec.camber metres at the centreline). */
export function deckHeight(spec, s, x = 0) {
  const w = Math.max(spec.halfWidth(s), 1e-3);
  const c = typeof spec.camber === 'function' ? spec.camber(s) : (spec.camber ?? 0);
  const f = Math.min(Math.abs(x) / w, 1);
  return spec.deck(s) + c * (1 - f * f);
}

/**
 * Points along one side of the deck edge from s0 to s1 (side +1 starboard,
 * -1 port), moved inboard by `inset` and down by `drop`. [x, y, z] lists.
 */
export function edgePath(spec, s0, s1, side, inset = 0, drop = 0, n = 24) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const s = s0 + ((s1 - s0) * i) / n;
    pts.push([side * Math.max(spec.halfWidth(s) - inset, 0), spec.deck(s) - drop, -spec.L / 2 + s * spec.L]);
  }
  return pts;
}

/** Deck edge outline as a closed loop (for fenders and rails). */
export function deckOutline(spec, n = 80, inset = 0, drop = 0) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    pts.push(new THREE.Vector3(Math.max(spec.halfWidth(s) - inset, 0), spec.deck(s) - drop, -spec.L / 2 + s * spec.L));
  }
  for (let i = n - 1; i > 0; i--) {
    const p = pts[i];
    pts.push(new THREE.Vector3(-p.x, p.y, p.z));
  }
  return pts;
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
    const yRef = THREE.MathUtils.clamp(T, keel + 0.15 * (deck - keel), deck);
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

// Handy shape helpers ---------------------------------------------------------

export const smooth = (e0, e1, x) => {
  const t = THREE.MathUtils.clamp((x - e0) / (e1 - e0), 0, 1);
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
