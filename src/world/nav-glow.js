import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Lights seen at night: a glow for each lamp, a few pixels across whatever
// the distance (a light is seen long after the boat carrying it is lost),
// fading with range and with the fog.
//
//   GlowPoints   a pool of glows, filled afresh each frame
//   lightFade    how bright a light of a given range looks from d metres
//   FleetLights  your boats' navigation lights, each shown only in its own
//                arc (Rule 21): masthead light over the bow and 112.5
//                degrees either side, green sidelight to starboard and red
//                to port from right ahead to 22.5 degrees abaft the beam,
//                sternlight over the stern's 135 degrees. A boat at anchor
//                shows her white lights all round and no sidelights.
// ---------------------------------------------------------------------------

let _glowTex = null;
export function glowTexture() {
  if (_glowTex) return _glowTex;
  const n = 64;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.18, 'rgba(255,255,255,0.85)');
  grd.addColorStop(0.45, 'rgba(255,255,255,0.18)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, n, n);
  _glowTex = new THREE.CanvasTexture(c);
  return _glowTex;
}

export const LAMP = {
  white: [1, 0.97, 0.85],
  green: [0.15, 1, 0.35],
  red: [1, 0.12, 0.06],
  yellow: [1, 0.78, 0.15],
};

/**
 * Brightness (0..1) of a light of nominal range `range` seen from d metres
 * through air of visibility `vis` (fog and rain dim it with distance).
 */
export function lightFade(d, range, vis) {
  return Math.min(1, Math.max(0, 1.5 - d / range)) * Math.exp((-2.3 * d) / Math.max(vis, 1));
}

export class GlowPoints {
  constructor(scene, max, size = 11) {
    this.max = max;
    // Lamps are far brighter than anything they light: past the tone curve
    // a lit lamp reads white-hot at its core, coloured at its edge.
    this.gain = 3;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.points = new THREE.Points(
      g,
      new THREE.PointsMaterial({ size, sizeAttenuation: false, map: glowTexture(), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }),
    );
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    scene.add(this.points);
    this.n = 0;
  }

  begin() {
    this.n = 0;
  }

  /** (x, y, z) in scene coordinates; colour [r, g, b] times brightness. */
  add(x, y, z, colour, k) {
    if (this.n >= this.max || k < 0.01) return;
    const i = this.n++ * 3;
    this.pos[i] = x;
    this.pos[i + 1] = y;
    this.pos[i + 2] = z;
    k *= this.gain;
    this.col[i] = colour[0] * k;
    this.col[i + 1] = colour[1] * k;
    this.col[i + 2] = colour[2] * k;
  }

  end() {
    const g = this.points.geometry;
    g.setDrawRange(0, this.n);
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
    this.points.visible = this.n > 0;
  }
}

/** Where a boat's lamps are, in her own frame (x starboard, z aft), and what each is. */
function findLamps(v) {
  const lamps = [];
  const set = new Set(v.lamps);
  v.body.updateMatrixWorld(true);
  const inv = v.body.matrixWorld.clone().invert();
  const p = new THREE.Vector3();
  v.model.traverse((o) => {
    if (!o.isMesh || !set.has(o.material)) return;
    const hex = o.material.emissive.getHex();
    const colour = hex === 0x22ff55 ? 'green' : hex === 0xff2a2a ? 'red' : 'white';
    // Lamps of one colour may be merged into one mesh: one cluster of
    // vertices per lamp.
    const pa = o.geometry.attributes.position;
    const m = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
    const found = [];
    for (let i = 0; i < pa.count; i++) {
      p.fromBufferAttribute(pa, i).applyMatrix4(m);
      let c = found.find((f) => f.first.distanceTo(p) < 0.6);
      if (!c) found.push((c = { first: p.clone(), sum: new THREE.Vector3(), n: 0 }));
      c.sum.add(p);
      c.n++;
    }
    for (const f of found) lamps.push({ pos: f.sum.divideScalar(f.n), colour });
  });
  // The aftmost white lamp in the after part of the boat is her sternlight;
  // the other whites are masthead (or towing) lights.
  const whites = lamps.filter((l) => l.colour === 'white');
  const aft = whites.reduce((a, l) => (!a || l.pos.z > a.pos.z ? l : a), null);
  for (const l of lamps) l.arc = l.colour === 'green' ? 'starboard' : l.colour === 'red' ? 'port' : l === aft && l.pos.z > 0 ? 'stern' : 'masthead';
  return lamps;
}

export class FleetLights {
  constructor(scene, vessels) {
    this.glow = new GlowPoints(scene, 64);
    this.boats = vessels.map((v) => ({ v, lamps: findLamps(v) }));
    this._c = new THREE.Vector3();
    this._w = new THREE.Vector3();
  }

  /**
   * @param o { camera, skip (a boat not to draw: yours from its bridge),
   *            night (0..1), vis (m) }
   */
  update(o) {
    const g = this.glow;
    g.begin();
    if (o.night > 0.02) {
      for (const { v, lamps } of this.boats) {
        if (v === o.skip || !v.systems.lights) continue;
        const d = Math.hypot(v.body.position.x - o.camera.position.x, v.body.position.z - o.camera.position.z);
        const big = v.def.hull.L > 50;
        const anchored = v.systems.anchor?.state === 'down';
        // The camera's bearing from her bow (0 ahead, 90 on her starboard beam).
        const c = v.body.worldToLocal(this._c.copy(o.camera.position));
        const rel = ((Math.atan2(c.x, -c.z) * 180) / Math.PI + 360) % 360;
        for (const l of lamps) {
          let show;
          if (anchored) show = l.colour === 'white';
          else if (l.arc === 'masthead') show = rel <= 112.5 || rel >= 247.5;
          else if (l.arc === 'starboard') show = rel <= 112.5;
          else if (l.arc === 'port') show = rel >= 247.5;
          else show = rel > 112.5 && rel < 247.5;
          if (!show) continue;
          const range = l.arc === 'masthead' ? (big ? 11000 : 3700) : big ? 5500 : 3700;
          const k = o.night * lightFade(d, range, o.vis);
          const w = v.body.localToWorld(this._w.copy(l.pos));
          g.add(w.x, w.y, w.z, LAMP[l.colour], k);
        }
      }
    }
    g.end();
  }
}
