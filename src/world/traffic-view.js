import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Wake } from '../vessels/wake.js';

// ---------------------------------------------------------------------------
// Drawing for the AI traffic (sim/traffic.js holds the ships).
//
// Kept cheap for a laptop:
//   - each kind of ship is one low-poly model, colours baked into its
//     vertices, drawn as one instanced mesh: the whole traffic is nine draw
//     calls however many ships there are
//   - ships past the draw distance are skipped; only those within 2 km ride
//     the waves (big ships barely move; small boats pitch and roll)
//   - navigation lights are one cloud of points: masthead, sidelights and
//     sternlight, each shown only in its own arc (COLREGs Rule 21), so at
//     night you can tell which way a ship is heading from her lights
//   - foam wakes for the four nearest ships only
// ---------------------------------------------------------------------------

const D2R = Math.PI / 180;
const CAP = 24; // ships of one kind on the water at once

// --- Model building ------------------------------------------------------------

let seed = 11;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

class Kit {
  constructor() {
    this.parts = [];
  }
  add(geo, hex) {
    let g = geo.index ? geo.toNonIndexed() : geo;
    g.deleteAttribute('uv');
    const c = new THREE.Color(hex);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.parts.push(g);
    return g;
  }
  /** A box, its bottom at y. */
  box(w, h, l, hex, x, y, z) {
    return this.add(new THREE.BoxGeometry(w, h, l).translate(x, y + h / 2, z), hex);
  }
  /** A hull: deck outline with a pointed bow, extruded from y0 to y1. */
  hull(L, B, y0, y1, hex, bow = 0.18, stern = 1) {
    const s = new THREE.Shape();
    const bl = L * bow;
    // Shape y is forward (bow at +L/2); turned so it becomes -z.
    s.moveTo((-B / 2) * stern, -L / 2);
    s.lineTo((B / 2) * stern, -L / 2);
    s.lineTo(B / 2, L / 2 - bl);
    s.quadraticCurveTo(B / 2, L / 2 - bl * 0.15, 0, L / 2);
    s.quadraticCurveTo(-B / 2, L / 2 - bl * 0.15, -B / 2, L / 2 - bl);
    s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: y1 - y0, bevelEnabled: false, curveSegments: 5 });
    g.rotateX(-Math.PI / 2).translate(0, y0, 0);
    return this.add(g, hex);
  }
  /** A flat triangle (sails), in the ship's centre plane: points [z, y]. */
  sail(pts, hex) {
    const s = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)));
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.08, bevelEnabled: false });
    g.rotateY(-Math.PI / 2);
    return this.add(g, hex);
  }
  done() {
    const g = mergeGeometries(this.parts);
    g.computeBoundingSphere();
    return g;
  }
}

const WHITE = 0xf1f1ee;
const WINDOW = 0x1c2733;
const BOTTOM = 0x7d2a22;
const BOX_COLOURS = [0xb5372c, 0x2f5f9a, 0x2f7a4a, 0xd9822b, 0x8a8f96, 0xe0c341, 0x6b3a7a, 0xcfcfcf, 0x9c4a2a];

/** Accommodation block: white, a dark window band under the top. */
function house(k, w, h, l, x, y, z) {
  k.box(w, h, l, WHITE, x, y, z);
  k.box(w + 0.15, Math.min(2, h * 0.12), l + 0.15, WINDOW, x, y + h - Math.min(3.2, h * 0.25), z);
}

/**
 * Each model, with where its lights are (local metres: x starboard, y up,
 * z aft): masthead lights [y, z], sidelights [x, y, z], sternlight [y, z],
 * all-round lights [y, z, colour].
 */
const MODELS = {
  container(k, L, B) {
    k.hull(L, B, -6, 1.5, BOTTOM);
    k.hull(L, B, 1.5, 12, 0x1f3654);
    for (let z = -L / 2 + 30; z < L / 2 - 62; z += 13.5)
      for (const x of [-B / 3, 0, B / 3]) k.box(B / 3 - 0.6, 6 + Math.floor(rnd() * 4) * 2.6, 12.4, BOX_COLOURS[Math.floor(rnd() * BOX_COLOURS.length)], x, 12, z);
    house(k, 30, 28, 18, 0, 12, L / 2 - 42);
    k.box(B, 2.5, 6, WHITE, 0, 36.5, L / 2 - 47);
    k.box(6, 10, 8, 0x262626, 0, 40, L / 2 - 28);
    return { mast: [[30, -L / 2 + 14], [50, L / 2 - 42]], side: [B / 2, 38, L / 2 - 47], stern: [14, L / 2] };
  },
  bulk(k, L, B) {
    k.hull(L, B, -5, 1, BOTTOM);
    k.hull(L, B, 1, 9, 0x262a2e, 0.14);
    for (let i = 0; i < 7; i++) k.box(B - 10, 2, 16, 0x8c3b2c, 0, 9, -L / 2 + 30 + i * 22);
    for (let i = 0; i < 4; i++) {
      const z = -L / 2 + 41 + i * 44;
      k.box(1.6, 18, 1.6, 0xd6c440, 0, 9, z);
      k.box(1, 1, 22, 0xd6c440, 0, 22, z + 8);
    }
    house(k, 24, 20, 14, 0, 9, L / 2 - 26);
    k.box(B, 2, 5, WHITE, 0, 26, L / 2 - 31);
    k.box(5, 8, 7, 0x262626, 0, 29, L / 2 - 14);
    return { mast: [[24, -L / 2 + 10], [36, L / 2 - 26]], side: [B / 2, 27, L / 2 - 31], stern: [11, L / 2] };
  },
  tanker(k, L, B) {
    k.hull(L, B, -6, 1, BOTTOM);
    k.hull(L, B, 1, 10, 0x2a2b30, 0.14);
    k.box(5, 1.6, L * 0.7, 0x7a7f86, 0, 10, -10);
    k.box(B - 6, 1, 4, 0x7a7f86, 0, 10, -5);
    k.box(1.2, 8, 1.2, 0xd8d8d8, 0, 10, -5);
    house(k, 30, 22, 16, 0, 10, L / 2 - 28);
    k.box(B, 2, 5, WHITE, 0, 30, L / 2 - 34);
    k.box(6, 9, 8, 0x262626, 0, 32, L / 2 - 16);
    return { mast: [[26, -L / 2 + 12], [40, L / 2 - 28]], side: [B / 2, 31, L / 2 - 34], stern: [12, L / 2] };
  },
  cruise(k, L, B) {
    k.hull(L, B, -4, 1.5, 0x1f2f4a, 0.16, 0.92);
    k.hull(L, B, 1.5, 14, WHITE, 0.16, 0.92);
    k.box(B + 0.1, 1.2, L * 0.62, WINDOW, 0, 9, 12);
    // Decks stepping back toward the bow, windows (balconies) on every one.
    const decks = [
      [B - 1, 240, 14, 12, 10],
      [B - 3, 205, 26, 9, 18],
      [B - 9, 150, 35, 6, 30],
    ];
    for (const [w, l, y, h, z] of decks) {
      k.box(w, h, l, WHITE, 0, y, z);
      for (let yy = y + 1; yy < y + h - 0.5; yy += 3) k.box(w + 0.12, 1.1, l + 0.12, 0x2c4a6a, 0, yy, z);
    }
    k.box(B - 2, 3, 8, 0x1c2733, 0, 38, -100); // the bridge windows
    k.box(10, 12, 20, WHITE, 0, 41, 85);
    k.box(10.2, 3, 20.2, 0x1f5fa8, 0, 50, 85);
    return { mast: [[52, -90], [60, 40]], side: [B / 2, 40, -100], stern: [16, L / 2] };
  },
  cargo(k, L, B) {
    k.hull(L, B, -3, 1, BOTTOM);
    k.hull(L, B, 1, 6, 0x2c4f7c);
    k.box(B - 4, 2.5, 26, 0x3a5a3a, 0, 6, -24);
    k.box(B - 4, 2.5, 26, 0x3a5a3a, 0, 6, 6);
    for (const x of [-4.2, 0, 4.2]) k.box(4, 2.6, 12, BOX_COLOURS[Math.floor(rnd() * BOX_COLOURS.length)], x, 8.5, 6);
    k.box(1, 14, 1, 0xd6c440, 0, 6, -8);
    k.box(1, 14, 1, 0xd6c440, 0, 6, 22);
    house(k, 12, 10, 10, 0, 6, L / 2 - 14);
    k.box(B, 1.5, 3, WHITE, 0, 14, L / 2 - 17);
    k.box(2.5, 4, 3, 0x262626, 0, 16, L / 2 - 9);
    return { mast: [[18, -L / 2 + 8], [21, L / 2 - 14]], side: [B / 2, 15, L / 2 - 17], stern: [7, L / 2] };
  },
  yacht(k, L, B) {
    k.hull(L, B, -1.5, 3, WHITE, 0.25, 0.92);
    house(k, B - 1.4, 2.5, 20, 0, 3, 1);
    house(k, B - 2.6, 2.3, 12, 0, 5.5, 2);
    k.box(B - 4, 0.3, 8, WINDOW, 0, 7.8, 3);
    k.box(0.4, 2, 0.4, 0xdddddd, 0, 7.8, 3);
    return { mast: [[9.5, 3]], side: [B / 2 - 0.6, 5.6, -8], stern: [3.4, L / 2] };
  },
  sportfish(k, L, B) {
    k.hull(L, B, -0.8, 1.6, WHITE, 0.3, 0.95);
    house(k, B - 1, 1.5, 5, 0, 1.6, -1);
    for (const x of [-1.2, 1.2]) for (const z of [-1.5, 1.5]) k.box(0.12, 2.6, 0.12, 0xcccccc, x, 3.1, z);
    k.box(2.8, 0.2, 3.2, WHITE, 0, 5.7, 0);
    return { mast: [[6.2, 0]], side: [B / 2 - 0.3, 2.4, -2], stern: [1.8, L / 2] };
  },
  sail(k, L, B) {
    k.hull(L, B, -0.6, 1.1, WHITE, 0.35, 0.8);
    k.box(1.2, 1.6, 0.6, 0x222222, 0, -2.2, 0); // keel
    k.box(B * 0.6, 0.6, 4, WHITE, 0, 1.1, -0.5);
    k.box(0.18, 16, 0.18, 0xcfcfcf, 0, 1.1, -1);
    k.sail([[-0.8, 2.2], [-0.8, 16.5], [4.6, 2.2]], 0xf6f4ea);
    k.sail([[-1.2, 15], [-6.1, 1.5], [-1.2, 1.9]], 0xf6f4ea);
    return { mast: [], side: [B / 2 - 0.3, 1.5, -L / 2 + 1.5], stern: [1.3, L / 2] };
  },
  trawler(k, L, B) {
    k.hull(L, B, -1.6, 2.6, 0xa8362a, 0.25);
    k.box(B - 0.4, 0.4, L - 2, 0xeeeeee, 0, 2.2, 0.5);
    house(k, B - 2, 3, 5, 0, 2.6, -4);
    k.box(0.4, 7, 0.4, 0xdddddd, 0, 5.6, -4);
    for (const x of [-2.4, 2.4]) k.box(0.3, 6, 0.3, 0x444444, x, 2.6, 8);
    k.box(5.2, 0.3, 0.3, 0x444444, 0, 8.6, 8);
    k.box(16, 0.2, 0.2, 0x8a8a8a, 0, 8, -1.5); // outrigger booms
    return { mast: [], side: [B / 2 - 0.2, 4, -3], stern: [3, L / 2], round: [[12.6, -4, 'green'], [11.4, -4, 'white']] };
  },
};

// --- Lights -------------------------------------------------------------------

const LIGHT = { white: [1, 0.97, 0.85], red: [1, 0.12, 0.06], green: [0.15, 1, 0.35] };

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.8)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

// --- The view -----------------------------------------------------------------------

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

export class TrafficView {
  constructor(scene, ocean, types) {
    this.ocean = ocean;
    this.group = new THREE.Group();
    this.group.name = 'traffic';
    scene.add(this.group);
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65, metalness: 0.05 });
    this.kinds = {};
    for (const [type, T] of Object.entries(types)) {
      const k = new Kit();
      seed = 11 + type.length;
      const lights = MODELS[type](k, T.L, T.B);
      const mesh = new THREE.InstancedMesh(k.done(), material, CAP);
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.kinds[type] = { mesh, lights };
    }
    // Lights: up to eight a ship.
    const n = CAP * 4 * 8;
    this.lightPos = new Float32Array(n * 3);
    this.lightCol = new Float32Array(n * 3);
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(this.lightPos, 3));
    lg.setAttribute('color', new THREE.BufferAttribute(this.lightCol, 3));
    this.lights = new THREE.Points(
      lg,
      new THREE.PointsMaterial({ size: 9, sizeAttenuation: false, map: glowTexture(), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }),
    );
    this.lights.frustumCulled = false;
    this.lights.renderOrder = 2;
    this.group.add(this.lights);
    // Wakes for the nearest few.
    this.wakes = [];
    for (let i = 0; i < 4; i++) {
      const w = new Wake({ width: 6, life: 40, interval: 0.4, spread: 0.3 });
      w.ship = null;
      scene.add(w.mesh);
      this.wakes.push(w);
    }
  }

  set visible(v) {
    this.group.visible = v;
    for (const w of this.wakes) w.mesh.visible = v && w.mesh.visible;
  }

  get visible() {
    return this.group.visible;
  }

  /**
   * @param ships   traffic.ships
   * @param o { origin, camera, drawDist, daylight, night (0..1), vis (m) }
   */
  update(dt, ships, o) {
    const { origin, camera, drawDist, daylight } = o;
    const cx = origin.x + camera.position.x;
    const cz = origin.z + camera.position.z;
    for (const k of Object.values(this.kinds)) k.mesh.count = 0;
    const night = o.night ?? Math.min(1, Math.max(0, 1.25 - daylight * 1.6));
    const vis = o.vis ?? Infinity; // fog and rain dim the lights with distance
    let nl = 0;
    const P = this.lightPos;
    const C = this.lightCol;
    for (const s of ships) {
      const dx = s.pos.x - cx;
      const dz = s.pos.z - cz;
      const d = Math.hypot(dx, dz);
      s._camDist = d;
      if (d > drawDist + s.T.L) continue;
      const kind = this.kinds[s.type];
      if (kind.mesh.count >= CAP) continue;
      this.pose(s, d, dt);
      _e.set(s.pitch, -s.heading * D2R, s.roll);
      _q.setFromEuler(_e);
      _p.set(s.pos.x - origin.x, s.y, s.pos.z - origin.z);
      _m.compose(_p, _q, _s);
      kind.mesh.setMatrixAt(kind.mesh.count++, _m);

      // Navigation lights, each in its own arc as seen from the camera.
      if (night <= 0.02 || d > 12000) continue;
      const fade = night * Math.min(1, 1.6 - d / 8000) * Math.exp((-2.3 * d) / Math.max(vis, 1));
      if (fade <= 0) continue;
      const rel = ((Math.atan2(-dx, dz) / D2R - s.heading) % 360 + 720) % 360; // camera's bearing from her bow
      const sin = Math.sin(s.heading * D2R);
      const cos = Math.cos(s.heading * D2R);
      const put = (x, y, z, colour) => {
        // Local (x starboard, z aft) to world.
        const wx = s.pos.x + x * cos - z * sin;
        const wz = s.pos.z + x * sin + z * cos;
        P[nl * 3] = wx - origin.x;
        P[nl * 3 + 1] = y + s.y;
        P[nl * 3 + 2] = wz - origin.z;
        const c = LIGHT[colour];
        C[nl * 3] = c[0] * fade;
        C[nl * 3 + 1] = c[1] * fade;
        C[nl * 3 + 2] = c[2] * fade;
        nl++;
      };
      const L = kind.lights;
      const ahead = rel <= 112.5 || rel >= 247.5;
      if (ahead) for (const [y, z] of L.mast) put(0, y, z, 'white');
      if (rel <= 112.5) put(L.side[0], L.side[1], L.side[2], 'green');
      if (rel >= 247.5) put(-L.side[0], L.side[1], L.side[2], 'red');
      if (!ahead) put(0, L.stern[0], L.stern[1], 'white');
      for (const [y, z, colour] of L.round ?? []) put(0, y, z, colour);
    }
    for (const k of Object.values(this.kinds)) k.mesh.instanceMatrix.needsUpdate = true;
    this.lights.geometry.setDrawRange(0, nl);
    this.lights.geometry.attributes.position.needsUpdate = true;
    this.lights.geometry.attributes.color.needsUpdate = true;
    this.lights.visible = nl > 0;
    this.updateWakes(dt, ships, origin, daylight);
  }

  /** Riding the waves, close to the camera only. */
  pose(s, d, dt) {
    if (d > 2000) {
      s.y = 0;
      s.pitch = s.roll = 0;
      return;
    }
    const o = this.ocean;
    const k = Math.min(1, dt * 2.5);
    const h = o.sampleHeight(s.pos.x, s.pos.z);
    if (s.T.L > 80) {
      // A big ship averages the waves along her length: a slow, small heave.
      s.y += (h * 0.25 - s.y) * k * 0.5;
      s.pitch = s.roll = 0;
      return;
    }
    const sin = Math.sin(s.heading * D2R);
    const cos = Math.cos(s.heading * D2R);
    const half = s.T.L * 0.4;
    const hb = o.sampleHeight(s.pos.x + sin * half, s.pos.z - cos * half);
    const hs = o.sampleHeight(s.pos.x + cos * s.T.B, s.pos.z + sin * s.T.B);
    s.y += (h * 0.8 - s.y) * k;
    s.pitch += (Math.atan2(hb - h, half) * 0.7 - s.pitch) * k;
    s.roll += (Math.atan2(hs - h, s.T.B) * 0.6 - s.roll) * k;
  }

  updateWakes(dt, ships, origin, daylight) {
    // The four nearest ships under way within 1.5 km get a foam trail.
    const near = ships.filter((s) => s._camDist < 1500 && s.speed > 1).sort((a, b) => a._camDist - b._camDist).slice(0, this.wakes.length);
    for (const w of this.wakes) {
      if (w.ship && !near.includes(w.ship)) w.ship = null;
    }
    for (const s of near) {
      if (this.wakes.some((w) => w.ship === s)) continue;
      const w = this.wakes.find((x) => !x.ship);
      if (!w) break;
      w.ship = s;
      w.points.length = 0;
      w.last = null;
      w.width = s.T.B * 0.8;
      w.spread = s.T.L > 80 ? 0.2 : 0.35;
    }
    for (const w of this.wakes) {
      const s = w.ship;
      if (!s) {
        w.mesh.visible = false;
        continue;
      }
      const sin = Math.sin(s.heading * D2R);
      const cos = Math.cos(s.heading * D2R);
      const stern = { x: s.pos.x - sin * s.T.L * 0.5, z: s.pos.z + cos * s.T.L * 0.5 };
      const fwd = { x: sin, z: -cos };
      w.update(dt, this.ocean, origin, stern, fwd, s.speed, true, 1.5 * daylight, this.group.visible);
    }
  }
}
