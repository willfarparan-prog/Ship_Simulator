import * as THREE from 'three';
import { GlowPoints, LAMP, lightFade } from './world/nav-glow.js';

// Navigation buoys (IALA region B, as in the US: red right returning).
//   red   - nun buoy with a cone top, kept to starboard coming in from sea
//   green - can buoy with a flat top, kept to port coming in
//   safe  - red and white sphere marking the fairway
//   yellow - special mark (an anchorage, a mission area), X on top
// They float on the CPU wave model, the same one the boats use.
//
// Their lights have the characters of real US buoys, and a photocell that
// lights them at dusk and in thick weather:
//   red, green   Fl R 4s, Fl G 4s: a 0.4 s flash every 4 seconds
//   safe water   Mo (A) W: Morse A (short-long) every 8 seconds
//   yellow       Fl Y 4s
// Each buoy flashes on its own beat, so a line of them doesn't blink in step.

/** Light characters: { colour, name, period (s), on: [[from, to] s...] }. */
export const CHARACTERS = {
  red: { colour: 'red', name: 'Fl R 4s', period: 4, on: [[0, 0.4]] },
  green: { colour: 'green', name: 'Fl G 4s', period: 4, on: [[0, 0.4]] },
  safe: { colour: 'white', name: 'Mo (A) W', period: 8, on: [[0, 0.45], [1.05, 2.55]] },
  yellow: { colour: 'yellow', name: 'Fl Y 4s', period: 4, on: [[0, 0.4]] },
};

const MATS = {};
function mat(hex, opts = {}) {
  const key = hex + JSON.stringify(opts);
  return (MATS[key] ||= new THREE.MeshStandardMaterial({ color: hex, roughness: 0.55, ...opts }));
}

function makeBuoy(type) {
  const g = new THREE.Group();
  const colour = type === 'green' ? 0x1f8a3a : type === 'yellow' ? 0xf2c21a : 0xc8231b;
  const main = mat(colour);
  const dark = mat(0x222222, { roughness: 0.8 });
  const white = mat(0xf2f2f2);

  const hull = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.25, 1.2, 24), type === 'safe' ? white : main);
  hull.position.y = 0.1;
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 0.8, 0.7, 24), dark);
  skirt.position.y = -0.85;
  g.add(hull, skirt);

  if (type === 'safe') {
    // Red and white vertical stripes on a sphere.
    for (let i = 0; i < 8; i++) {
      const seg = new THREE.Mesh(
        new THREE.SphereGeometry(1.0, 8, 12, (i / 8) * Math.PI * 2, Math.PI / 4),
        i % 2 ? white : main,
      );
      seg.position.y = 1.6;
      g.add(seg);
    }
    const top = new THREE.Mesh(new THREE.SphereGeometry(0.35, 12, 8), main);
    top.position.y = 3.1;
    g.add(top);
  } else {
    // Lattice tower.
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 2.4, 6), main);
      leg.position.set(Math.cos(a) * 0.45, 1.85, Math.sin(a) * 0.45);
      leg.rotation.set(Math.sin(a) * 0.15, 0, -Math.cos(a) * 0.15);
      g.add(leg);
    }
    const board = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.9, 0.08), main);
    board.position.y = 2.2;
    g.add(board);
    const band = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.12, 0.1), mat(0xf5f5f0, { emissive: 0x555555 }));
    band.position.y = 2.05;
    g.add(band);
    if (type === 'yellow') {
      // Special mark: a yellow X.
      for (const a of [Math.PI / 4, -Math.PI / 4]) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.75, 0.12), main);
        bar.position.y = 3.35;
        bar.rotation.z = a;
        g.add(bar);
      }
    } else {
      const top =
        type === 'red'
          ? new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.7, 16), main)
          : new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.55, 16), main);
      top.position.y = 3.35;
      g.add(top);
    }
  }
  const lamp = new THREE.Mesh(
    new THREE.SphereGeometry(0.13, 10, 8),
    new THREE.MeshStandardMaterial({ color: 0x111111, emissive: type === 'green' ? 0x22ff55 : type === 'red' ? 0xff2a2a : type === 'yellow' ? 0xffcc22 : 0xffffff, emissiveIntensity: 0 }),
  );
  lamp.position.y = type === 'safe' ? 3.55 : 3.8;
  g.add(lamp);
  g.userData.lamp = lamp;
  return g;
}

export class Buoys {
  constructor(scene, ocean, spots) {
    this.ocean = ocean;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.time = 0;
    this.items = spots.map((s, i) => {
      const mesh = makeBuoy(s.type);
      this.group.add(mesh);
      const ch = CHARACTERS[s.type] ?? CHARACTERS.yellow;
      return { mesh, x: s.x, z: s.z, quat: new THREE.Quaternion(), ch, phase: (i * 1.37) % ch.period, lit: false };
    });
    // Seen from afar at night: a glow at each lamp.
    this.glow = new GlowPoints(this.group, spots.length);
    this._lamp = new THREE.Vector3();
    this._n = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._up = new THREE.Vector3(0, 1, 0);
  }

  /**
   * env: { night (0 day .. 1), vis (visibility, m), camera }. The photocell
   * lights them when it is dark or thick.
   */
  update(dt, origin, env = {}) {
    this.time += dt;
    const night = env.night ?? 0;
    const vis = env.vis ?? Infinity;
    const on = Math.max(night, vis < 1500 ? 0.6 : 0);
    this.glow.begin();
    const blend = 1 - Math.exp(-dt * 4);
    for (const b of this.items) {
      const h = this.ocean.sampleHeight(b.x, b.z);
      const n = this.ocean.sampleNormal(b.x, b.z, 1.2, this._n);
      this._q.setFromUnitVectors(this._up, n);
      b.quat.slerp(this._q, blend);
      b.mesh.quaternion.copy(b.quat);
      b.mesh.position.set(b.x - origin.x, h - 0.3, b.z - origin.z);
      const t = (this.time + b.phase) % b.ch.period;
      b.lit = on > 0.05 && b.ch.on.some(([f, to]) => t >= f && t < to);
      b.mesh.userData.lamp.material.emissiveIntensity = b.lit ? 5 : 0;
      if (b.lit && env.camera) {
        const lamp = b.mesh.userData.lamp;
        b.mesh.updateMatrixWorld();
        const p = lamp.getWorldPosition(this._lamp);
        const d = Math.hypot(p.x - env.camera.position.x, p.z - env.camera.position.z);
        // Lighted buoys carry 3 to 4 miles on a clear night.
        this.glow.add(p.x, p.y, p.z, LAMP[b.ch.colour], on * lightFade(d, 6500, vis));
      }
    }
    this.glow.end();
  }
}
