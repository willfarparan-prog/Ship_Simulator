import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ---------------------------------------------------------------------------
// Parts for building boats that look like real boats: rounded deckhouses with
// window bands, raked glass, railings, bulwarks, funnels, masts and so on.
//
// Model coordinates as in hull.js: x starboard, y up from the keel, z aft
// (the bow points toward -Z). Outlines are lists of [x, z] in plan view;
// 3D paths are lists of [x, y, z].
//
// Builders add lots of small meshes; mergeByMaterial() then folds them into
// one mesh per material so a whole ship costs a handful of draw calls.
// ---------------------------------------------------------------------------

// --- Materials ---------------------------------------------------------------

const matCache = new Map();
export function mat(color, opts = {}) {
  const key = color + JSON.stringify(opts);
  if (!matCache.has(key)) {
    matCache.set(key, new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05, ...opts }));
  }
  return matCache.get(key);
}
export const GLOSS = { roughness: 0.22, metalness: 0.05 };
export const CHROME = { roughness: 0.12, metalness: 1 };
export const STEEL = { roughness: 0.45, metalness: 0.6 };
export const RUBBER = { roughness: 0.95, metalness: 0 };
export const NONSKID = { roughness: 0.9, metalness: 0 };
export const SEAT = { roughness: 0.45, metalness: 0 };
export const LAMP = (hex) => ({ emissive: hex, emissiveIntensity: 3, roughness: 0.3 });

const glassCache = new Map();
/** Tinted see-through glass (windscreens). */
export function glass(tint = 0x1b2a33, opacity = 0.4) {
  const key = tint + ':' + opacity;
  if (!glassCache.has(key)) {
    glassCache.set(
      key,
      new THREE.MeshStandardMaterial({
        color: tint,
        roughness: 0.04,
        metalness: 0.6,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
  }
  return glassCache.get(key);
}

// --- Canvas textures for walls --------------------------------------------------

function canvas(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  return c;
}

const hex = (n) => '#' + n.toString(16).padStart(6, '0');

/**
 * Window layouts, as fractions of one tile (one window pitch wide, one storey
 * high). Each draws twice: once in colour, once as a roughness / metalness map
 * so the glass reflects the sky and the paint does not.
 */
const WALL_STYLES = {
  plain: () => {},
  rows: (g, w, h, pass) => {
    // One window per pitch, rounded corners, with a frame.
    rrect(g, w * 0.31, h * 0.28, w * 0.38, h * 0.32, w * 0.04);
    pass.glass();
  },
  bridge: (g, w, h, pass) => {
    // Tall glass with thin mullions.
    g.beginPath();
    g.rect(w * 0.035, h * 0.07, w * 0.93, h * 0.74);
    pass.glass();
  },
  band: (g, w, h, pass) => {
    // Continuous dark glazing, as on yachts.
    g.beginPath();
    g.rect(-2, h * 0.16, w + 4, h * 0.42);
    pass.glass();
  },
  portholes: (g, w, h, pass) => {
    g.beginPath();
    g.arc(w * 0.5, h * 0.4, Math.min(w, h) * 0.17, 0, Math.PI * 2);
    pass.glass();
  },
  hull: () => {},
};

function rrect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

const wallCache = new Map();
/**
 * Paint for a wall strip: `style` is one of WALL_STYLES; bands is an optional
 * list of [from, to, colour] (fractions of the height, 0 = bottom) painted
 * across the whole tile, used for funnels. logo draws a simple emblem.
 */
export function wallMat(style, wall = 0xf2f2ee, { bands = [], logo = null, glassHex = 0x18232c, side = THREE.FrontSide } = {}) {
  const key = [style, wall, JSON.stringify(bands), JSON.stringify(logo), glassHex, side].join('|');
  if (wallCache.has(key)) return wallCache.get(key);
  const W = 256;
  const H = 256;
  const paint = (rm) =>
    canvas(W, H, (g) => {
      // Base paint, with a faint stain line along the bottom and a seam each side.
      g.fillStyle = rm ? 'rgb(0,150,10)' : hex(wall);
      g.fillRect(0, 0, W, H);
      for (const [a, b, c] of bands) {
        g.fillStyle = rm ? 'rgb(0,130,10)' : hex(c);
        g.fillRect(0, H * (1 - b), W, H * (b - a));
      }
      if (!rm) {
        const grd = g.createLinearGradient(0, H * 0.9, 0, H);
        grd.addColorStop(0, 'rgba(0,0,0,0)');
        grd.addColorStop(1, 'rgba(40,30,20,0.18)');
        g.fillStyle = grd;
        g.fillRect(0, H * 0.9, W, H * 0.1);
        if (style !== 'hull') {
          g.fillStyle = 'rgba(0,0,0,0.06)';
          g.fillRect(0, 0, 2, H);
        }
      }
      if (logo && !rm) {
        // A white disc with a stylised wave, centred in the band, on each side.
        // logo.size is a radius in metres; the tile spans logo.perim x logo.h.
        const rx = (logo.size * W) / logo.perim;
        const ry = (logo.size * H) / logo.h;
        for (const u of [0.25, 0.75]) {
          const cx = W * u;
          const cy = H * (1 - logo.at);
          g.fillStyle = '#ffffff';
          g.beginPath();
          g.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
          g.fill();
          g.strokeStyle = hex(logo.color);
          g.lineWidth = ry * 0.22;
          g.beginPath();
          for (let k = 0; k <= 20; k++) {
            const t = k / 20;
            const px = cx - rx * 0.7 + t * rx * 1.4;
            const py = cy + Math.sin(t * Math.PI * 2) * ry * 0.22;
            if (k === 0) g.moveTo(px, py);
            else g.lineTo(px, py);
          }
          g.stroke();
        }
      }
      const pass = {
        glass: () => {
          if (rm) {
            g.fillStyle = 'rgb(0,14,210)';
            g.fill();
            return;
          }
          const grd = g.createLinearGradient(0, 0, 0, H);
          const c = new THREE.Color(glassHex);
          grd.addColorStop(0, `rgb(${c.r * 255 + 25},${c.g * 255 + 30},${c.b * 255 + 38})`);
          grd.addColorStop(1, hex(glassHex));
          g.fillStyle = grd;
          g.fill();
          g.strokeStyle = 'rgba(255,255,255,0.35)';
          g.lineWidth = 3;
          g.stroke();
        },
      };
      g.fillStyle = '#000';
      WALL_STYLES[style](g, W, H, pass);
    });

  const map = new THREE.CanvasTexture(paint(false));
  map.colorSpace = THREE.SRGBColorSpace;
  const rm = new THREE.CanvasTexture(paint(true));
  for (const t of [map, rm]) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.anisotropy = 8;
  }
  const m = new THREE.MeshStandardMaterial({ map, roughnessMap: rm, metalnessMap: rm, roughness: 1, metalness: 1, side });
  wallCache.set(key, m);
  return m;
}

// --- Outlines --------------------------------------------------------------------

/**
 * Rectangle with rounded corners in plan view, centred on (cx, cz).
 * bulge pushes the front face forward into a curve; taper narrows the front.
 */
export function roundedRect(w, l, r, { cx = 0, cz = 0, segs = 6, bulge = 0, taper = 0, rFront = r } = {}) {
  const hw = w / 2;
  const hl = l / 2;
  const corners = [
    [hw - rFront, -hl + rFront, rFront, -90],
    [hw - r, hl - r, r, 0],
    [-hw + r, hl - r, r, 90],
    [-hw + rFront, -hl + rFront, rFront, 180],
  ];
  const pts = [];
  for (const [x, z, rr, a0] of corners) {
    for (let i = 0; i <= segs; i++) {
      const a = THREE.MathUtils.degToRad(a0 + (90 * i) / segs);
      pts.push([x + rr * Math.cos(a), z + rr * Math.sin(a)]);
    }
  }
  return pts.map(([x, z]) => {
    const f = THREE.MathUtils.clamp(-z / hl, 0, 1);
    const nx = x * (1 - taper * f);
    const nz = z - bulge * (1 - (x / hw) ** 2) * f;
    return [cx + nx, cz + nz];
  });
}

function loopArea(pts) {
  let A = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    A += a[0] * b[b.length - 1] - b[0] * a[a.length - 1];
  }
  return A / 2;
}

/** Outward normals at each point of a plan path ([x, z] or [x, y, z]). */
function pathNormals(pts, closed) {
  const n = pts.length;
  const X = (p) => p[0];
  const Z = (p) => p[p.length - 1];
  const edge = (i) => {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const dx = X(b) - X(a);
    const dz = Z(b) - Z(a);
    const L = Math.hypot(dx, dz) || 1;
    return [dz / L, -dx / L];
  };
  const out = [];
  for (let i = 0; i < n; i++) {
    let e0 = i > 0 || closed ? edge((i - 1 + n) % n) : null;
    let e1 = i < n - 1 || closed ? edge(i) : null;
    e0 ??= e1;
    e1 ??= e0;
    let nx = e0[0] + e1[0];
    let nz = e0[1] + e1[1];
    const L = Math.hypot(nx, nz) || 1;
    nx /= L;
    nz /= L;
    // Mitre so offset edges stay parallel (capped at sharp corners).
    const k = 1 / Math.max(nx * e1[0] + nz * e1[1], 0.5);
    out.push([nx * k, nz * k]);
  }
  return out;
}

/** Grow (d > 0) or shrink a closed plan outline. */
export function offsetLoop(pts, d) {
  const loop = loopArea(pts) > 0 ? pts : pts.slice().reverse();
  const nrm = pathNormals(loop, true);
  return loop.map((p, i) => [p[0] + nrm[i][0] * d, p[1] + nrm[i][1] * d]);
}

export const at = (outline, y) => outline.map(([x, z]) => [x, y, z]);

// --- Surfaces --------------------------------------------------------------------

/**
 * A wall following a path of [x, y, z] points, h high (a number, or a
 * function of the point). flare leans the top outward (negative: inward);
 * shift moves the whole top edge (a rake). UVs: u = metres along the path /
 * pitch, v = 0 at the bottom to 1 at the top.
 */
export function wallStrip(points, h, { flare = 0, shift = [0, 0, 0], closed = true, pitch = 2, inward = false, u0 = 0 } = {}) {
  let pts = points.map((p) => [...p]);
  if (closed && (loopArea(pts) < 0) !== inward) pts.reverse();
  const nrm = pathNormals(pts, closed);
  const pos = [];
  const uv = [];
  const top = [];
  let len = 0;
  const count = closed ? pts.length + 1 : pts.length;
  for (let k = 0; k < count; k++) {
    const i = k % pts.length;
    const p = pts[i];
    if (k > 0) {
      const q = pts[k - 1];
      len += Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    }
    const hh = typeof h === 'function' ? h(p) : h;
    const t = [p[0] + nrm[i][0] * flare + shift[0], p[1] + hh + shift[1], p[2] + nrm[i][1] * flare + shift[2]];
    pos.push(...p, ...t);
    uv.push(u0 + len / pitch, 0, u0 + len / pitch, 1);
    if (k < pts.length) top.push(t);
  }
  const idx = [];
  for (let k = 0; k < count - 1; k++) {
    const b0 = 2 * k;
    idx.push(b0, b0 + 1, b0 + 2, b0 + 2, b0 + 1, b0 + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.userData.top = top;
  geo.userData.length = len;
  return geo;
}

/** Flat slab (deck, roof, platform) from a plan outline, bottom at y. */
export function slabGeo(outline, y, t) {
  const shape = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, -z)));
  const geo = new THREE.ExtrudeGeometry(shape, { depth: t, bevelEnabled: false, curveSegments: 4 });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, y, 0);
  return geo;
}

export function add(g, geo, material, { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0 } = {}) {
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  g.add(m);
  return m;
}

export function slab(g, outline, y, t, color, opts) {
  return add(g, slabGeo(outline, y, t), color.isMaterial ? color : mat(color, opts));
}

// --- Primitives ------------------------------------------------------------------

/** Box whose bottom sits at y. */
export function box(g, w, h, l, color, x, y, z, opts) {
  return add(g, new THREE.BoxGeometry(w, h, l), color.isMaterial ? color : mat(color, opts), { x, y: y + h / 2, z });
}

/** Rounded box whose bottom sits at y. */
export function rbox(g, w, h, l, r, color, x, y, z, opts, segs = 3) {
  r = Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3, l / 2 - 1e-3);
  return add(g, new RoundedBoxGeometry(w, h, l, segs, r), color.isMaterial ? color : mat(color, opts), { x, y: y + h / 2, z });
}

/** Cylinder along an axis ('x', 'y' or 'z'), centred at (x, y, z). r may be [top, bottom]. */
export function cyl(g, r, len, color, x, y, z, axis = 'y', opts, segs = 16) {
  const [rt, rb] = Array.isArray(r) ? r : [r, r];
  const m = add(g, new THREE.CylinderGeometry(rt, rb, len, segs), color.isMaterial ? color : mat(color, opts), { x, y, z });
  if (axis === 'x') m.rotation.z = -Math.PI / 2;
  if (axis === 'z') m.rotation.x = Math.PI / 2;
  return m;
}

export function sphere(g, r, color, x, y, z, opts, segs = 12) {
  return add(g, new THREE.SphereGeometry(r, segs, Math.ceil(segs * 0.75)), color.isMaterial ? color : mat(color, opts), { x, y, z });
}

/**
 * A smooth solid from a side profile: pts are [z, y] (bottom edge first,
 * front to back, then round the top back to the start), extruded across
 * the boat to `width` with rounded edges.
 */
export function sideProfile(g, pts, width, color, x, y, z, opts, bevel = 0.06) {
  const v = pts.map(([pz, py]) => new THREE.Vector2(-pz, py));
  const shape = new THREE.Shape();
  shape.moveTo(v[0].x, v[0].y);
  shape.lineTo(v[1].x, v[1].y);
  shape.splineThru(v.slice(2).concat([v[0]]));
  const depth = Math.max(width - 2 * bevel, 0.01);
  const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 4, curveSegments: 24 });
  geo.rotateY(Math.PI / 2);
  geo.translate(-depth / 2, 0, 0);
  geo.computeVertexNormals();
  return add(g, geo, color.isMaterial ? color : mat(color, opts), { x, y, z });
}

/** Surface of revolution about the vertical axis from [radius, height] pairs. */
export function lathe(g, profile, color, x, y, z, opts, segs = 20) {
  const geo = new THREE.LatheGeometry(
    profile.map(([r, h]) => new THREE.Vector2(r, h)),
    segs,
  );
  return add(g, geo, color.isMaterial ? color : mat(color, opts), { x, y, z });
}

function pathCurve(pts, closed, smooth) {
  const v = pts.map((p) => new THREE.Vector3(...p));
  if (smooth) return new THREE.CatmullRomCurve3(v, closed, 'centripetal');
  const path = new THREE.CurvePath();
  for (let i = 0; i < v.length - 1; i++) path.add(new THREE.LineCurve3(v[i], v[i + 1]));
  if (closed) path.add(new THREE.LineCurve3(v[v.length - 1], v[0]));
  return path;
}

/** Pipe or rail along a path. */
export function tube(g, pts, r, color, opts, { closed = false, smooth = false, radial = 6 } = {}) {
  const curve = pathCurve(pts, closed, smooth);
  const segs = Math.max(2, Math.ceil(curve.getLength() / Math.max(r * 6, 0.25)));
  return add(g, new THREE.TubeGeometry(curve, Math.min(segs, 600), r, radial, closed), color.isMaterial ? color : mat(color, opts));
}

/** Guard rail: top rail, mid rail and posts along a path. */
export function railing(g, pts, { h = 1, spacing = 1.5, r = 0.025, color = 0xe6e6e0, closed = false, mid = true, opts = STEEL } = {}) {
  if (pts.length < 2) return;
  const curve = pathCurve(pts, closed, false);
  const len = curve.getLength();
  const geos = [];
  const segs = Math.min(800, Math.max(2, Math.ceil(len / 0.6)));
  for (const k of mid ? [1, 0.5] : [1]) {
    const up = pts.map((p) => [p[0], p[1] + h * k, p[2]]);
    geos.push(new THREE.TubeGeometry(pathCurve(up, closed, false), segs, r, 5, closed));
  }
  const n = Math.max(2, Math.round(len / spacing));
  for (let i = 0; i <= (closed ? n - 1 : n); i++) {
    const p = curve.getPointAt(i / n);
    const post = new THREE.CylinderGeometry(r, r, h, 5);
    post.translate(p.x, p.y + h / 2, p.z);
    geos.push(post);
  }
  const merged = mergeGeometries(geos.map((q) => q.toNonIndexed()));
  return add(g, merged, mat(color, opts));
}

// --- Bigger parts ----------------------------------------------------------------

/**
 * A deckhouse level: walls with windows round an outline, and a deck slab on
 * top that overhangs by `overhang`. Returns the outline of its top deck.
 */
export function deckhouse(g, outline, y, h, { style = 'rows', wall = 0xf2f2ee, pitch = 2.4, flare = 0, roof = 0xd4d6d6, overhang = 0.3, roofT = 0.25, rail = false } = {}) {
  add(g, wallStrip(at(outline, y), h, { flare, pitch }), wallMat(style, wall));
  const top = flare ? offsetLoop(outline, flare) : outline;
  const deck = offsetLoop(top, overhang);
  slab(g, deck, y + h, roofT, roof, { roughness: 0.8 });
  if (rail) railing(g, at(offsetLoop(deck, -0.12), y + h + roofT), { closed: true, h: 1, spacing: 1.6 });
  return deck;
}

/**
 * A funnel: rounded casing raked aft with painted bands, a dark top and
 * exhaust pipes.
 */
export function funnel(g, { x = 0, y, z, w, l, h, rake = 0, base, bands, logo, pipes = 2 }) {
  const segs = 8;
  const outline = roundedRect(w, l, Math.min(w, l) * 0.48, { cx: x, cz: z, segs });
  // Put the emblem in the middle of each side: halfway along the straight
  // between the front-right corner (points 0..segs) and the back-right one.
  let perim = 0;
  let mid = 0;
  for (let i = 1; i <= outline.length; i++) {
    const a = outline[i - 1];
    const b = outline[i % outline.length];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (i === segs + 1) mid = perim + d / 2;
    perim += d;
  }
  const geo = wallStrip(at(outline, y), h, { shift: [0, 0, rake], pitch: perim, u0: 0.25 - mid / perim });
  add(g, geo, wallMat('plain', base, { bands, logo: logo && { ...logo, perim, h } }));
  // Cap: a dark top plate set a little below the rim, and the exhausts.
  const topOutline = outline.map(([px, pz]) => [px, pz + rake]);
  slab(g, offsetLoop(topOutline, -0.15), y + h - 0.6, 0.15, 0x1b1b1b, RUBBER);
  for (let i = 0; i < pipes; i++) {
    const zz = z + rake + (i - (pipes - 1) / 2) * (l * 0.28);
    cyl(g, w * 0.09, 2.2, 0x2a2a2a, x, y + h + 0.3, zz, 'y', STEEL);
  }
  return outline;
}

/** Lattice-free radar antenna on a pedestal; returns the part that turns. */
export function radar(g, x, y, z, len = 2.4, color = 0x2b2b2b) {
  cyl(g, 0.18, 0.5, 0x3a3a3a, x, y + 0.25, z, 'y', STEEL);
  const spin = new THREE.Group();
  spin.position.set(x, y + 0.55, z);
  spin.userData.noMerge = true;
  rbox(spin, len, 0.22, 0.32, 0.08, color, 0, 0, 0, GLOSS);
  g.add(spin);
  return spin;
}

/** Navigation light. */
export function navLight(g, x, y, z, hexColor, r = 0.12) {
  sphere(g, r, 0x222222, x, y, z, LAMP(hexColor), 8);
}

/** Mooring bitts: two short posts on a base plate. */
export function bitts(g, x, y, z, r = 0.25, along = 'z', color = 0x2a2a2a) {
  const dx = along === 'x' ? r * 2.2 : 0;
  const dz = along === 'z' ? r * 2.2 : 0;
  box(g, along === 'x' ? r * 7 : r * 3, 0.12, along === 'z' ? r * 7 : r * 3, color, x, y, z, STEEL);
  for (const s of [-1, 1]) {
    cyl(g, r, r * 3.2, color, x + s * dx, y + r * 1.6, z + s * dz, 'y', STEEL);
    cyl(g, r * 1.25, r * 0.3, color, x + s * dx, y + r * 3.2, z + s * dz, 'y', STEEL);
  }
}

/** Mooring winch / windlass: a drum on a frame, axis across the ship. */
export function winch(g, x, y, z, { r = 0.6, len = 2.4, drum = 0x303a40, frame = 0x5d6d4f } = {}) {
  for (const s of [-1, 1]) rbox(g, 0.35, r * 2.6, r * 2.4, 0.08, frame, x + s * (len / 2 + 0.18), y, z);
  cyl(g, r, len, drum, x, y + r * 1.4, z, 'x', STEEL);
  for (const s of [-1, 1]) cyl(g, r * 1.5, 0.12, drum, x + s * (len / 2 - 0.06), y + r * 1.4, z, 'x', STEEL);
  rbox(g, len * 0.35, r * 1.2, r * 1.6, 0.1, frame, x + len / 2 + 0.9, y, z);
}

/**
 * Enclosed lifeboat. Bow toward -Z, keel at y = 0 of the returned group.
 */
export function lifeboat(L = 8, B = 3, color = 0xff6a00) {
  const grp = new THREE.Group();
  const prof = [
    [0, 0],
    [0.35, 0.03],
    [0.75, 0.1],
    [0.95, 0.25],
    [1, 0.45],
    [1, 0.72],
    [0.9, 0.88],
    [0.6, 0.97],
    [0, 1],
  ];
  const geo = new THREE.LatheGeometry(
    prof.map(([r, t]) => new THREE.Vector2(r, t * L)),
    20,
  );
  geo.rotateX(Math.PI / 2); // length along +Z
  geo.scale(B / 2, (B / 2) * 0.95, 1);
  geo.translate(0, (B / 2) * 0.95, -L / 2);
  add(grp, geo, mat(color, GLOSS));
  // Conning tower with windows, near the stern.
  rbox(grp, B * 0.42, B * 0.38, L * 0.22, 0.25, color, 0, B * 0.85, L * 0.12, GLOSS);
  box(grp, B * 0.44, B * 0.1, L * 0.18, 0x15202a, 0, B * 1.02, L * 0.12, { roughness: 0.1, metalness: 0.6 });
  // White rubbing strake.
  const strake = [];
  for (let i = 0; i <= 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    strake.push([Math.cos(a) * (B / 2 + 0.03), B * 0.47, Math.sin(a) * (L / 2 - 0.2)]);
  }
  tube(grp, strake, 0.06, 0xf0f0f0, undefined, { closed: true, smooth: true });
  return grp;
}

// --- Names and lettering ------------------------------------------------------

const decalMatCache = new Map();
function letteringMat(text, color, sub) {
  const key = text + color + (sub ?? '');
  if (decalMatCache.has(key)) return decalMatCache.get(key);
  const c = canvas(1024, 256, (g, W, H) => {
    g.clearRect(0, 0, W, H);
    g.fillStyle = hex(color);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `bold ${sub ? 120 : 170}px "Helvetica Neue", Arial, sans-serif`;
    g.fillText(text, W / 2, sub ? H * 0.36 : H / 2, W * 0.96);
    if (sub) {
      g.font = 'bold 72px "Helvetica Neue", Arial, sans-serif';
      g.fillText(sub, W / 2, H * 0.8, W * 0.6);
    }
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  const m = new THREE.MeshStandardMaterial({
    map: t,
    transparent: true,
    roughness: 0.5,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
  });
  decalMatCache.set(key, m);
  return m;
}

/**
 * Paint a name on both sides of the hull near `z`, projected onto the shell
 * so it follows the curve of the bow.
 */
export function bowName(g, shell, text, color, { z, y, x, height, width }) {
  shell.updateMatrixWorld(true);
  const m = letteringMat(text, color);
  for (const side of [1, -1]) {
    const geo = new DecalGeometry(
      shell,
      new THREE.Vector3(side * x, y, z),
      new THREE.Euler(0, side * Math.PI / 2, 0),
      new THREE.Vector3(width, height, x * 1.6 + 2),
    );
    // Keep only the side facing the projector.
    const mesh = add(g, geo, m);
    mesh.userData.noMerge = true;
    mesh.userData.noShadow = true;
  }
}

/** Name and home port on a flat transom. */
export function sternName(g, text, port, color, { z, y, width }) {
  const geo = new THREE.PlaneGeometry(width, width / 4);
  const mesh = add(g, geo, letteringMat(text, color, port), { x: 0, y, z });
  mesh.userData.noMerge = true;
  mesh.userData.noShadow = true;
}

// --- Merging -----------------------------------------------------------------------

/**
 * Fold every mesh under root (except those marked userData.noMerge, and
 * instanced meshes) into one mesh per material.
 */
export function mergeByMaterial(root) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const groups = new Map();
  const remove = [];
  const rel = new THREE.Matrix4();
  const visit = (o) => {
    if (o !== root && o.userData.noMerge) return;
    for (const c of o.children) visit(c);
    if (!o.isMesh || o.isInstancedMesh || o === root || Array.isArray(o.material)) return;
    let geo = o.geometry.clone();
    rel.multiplyMatrices(inv, o.matrixWorld);
    geo.applyMatrix4(rel);
    if (geo.index) geo = geo.toNonIndexed();
    for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'uv'].includes(k)) geo.deleteAttribute(k);
    if (!geo.attributes.normal) geo.computeVertexNormals();
    if (!geo.attributes.uv) geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
    geo.clearGroups();
    geo.morphAttributes = {};
    const key = o.material.uuid;
    if (!groups.has(key)) groups.set(key, { material: o.material, geos: [] });
    groups.get(key).geos.push(geo);
    remove.push(o);
  };
  visit(root);
  for (const o of remove) o.parent?.remove(o);
  for (const { material, geos } of groups.values()) {
    const merged = mergeGeometries(geos);
    if (merged) root.add(new THREE.Mesh(merged, material));
  }
}

export { mergeGeometries };
