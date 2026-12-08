import * as THREE from 'three';

// Foam trail behind a boat: a ribbon of points dropped at the stern that
// spread out and fade with age. Each edge is re-seated on the waves every
// frame so the foam rides the swell.

// Shared frothy foam texture: dense churn down the middle, broken streaks
// toward the edges. u runs across the wake, v along it (tiles).
let foamTexture = null;
function getFoamTexture() {
  if (foamTexture) return foamTexture;
  const W = 128;
  const H = 256;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d');
  let seed = 9;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 2600; i++) {
    const u = rnd();
    const across = 1 - Math.abs(u - 0.5) * 2; // 1 in the middle, 0 at edges
    if (rnd() > 0.25 + 0.75 * across) continue;
    const x = u * W;
    const y = rnd() * H;
    const r = 1 + rnd() * 4 * (0.4 + across);
    g.fillStyle = `rgba(255,255,255,${0.15 + 0.35 * rnd() * across})`;
    for (const dy of [-H, 0, H]) {
      g.beginPath();
      g.ellipse(x, y + dy, r, r * (1.5 + rnd() * 3), 0, 0, Math.PI * 2);
      g.fill();
    }
  }
  foamTexture = new THREE.CanvasTexture(cv);
  foamTexture.wrapT = THREE.RepeatWrapping;
  foamTexture.colorSpace = THREE.SRGBColorSpace;
  return foamTexture;
}

export class Wake {
  constructor(opts = {}) {
    this.width = opts.width ?? 4; // starting width (m)
    this.life = opts.life ?? 30; // seconds
    this.spread = opts.spread ?? 0.25; // widening, m/s per m/s of boat speed
    this.interval = opts.interval ?? 0.25;
    this.max = Math.ceil(this.life / this.interval) + 2;
    this.points = [];
    this.timer = 0;

    const n = this.max;
    this.positions = new Float32Array(n * 2 * 3);
    this.colors = new Float32Array(n * 2 * 4);
    this.uvs = new Float32Array(n * 2 * 2);
    this.travelled = 0;
    this.last = null;
    // Square patch { x, z, half } (world m) where the GPU wake simulation
    // draws this boat's foam; the ribbon fades out inside it.
    this.simArea = null;
    this.frame = 0;
    const idx = [];
    for (let i = 0; i < n - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 4));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(this.uvs, 2));
    this.geometry.setIndex(idx);
    this.geometry.setDrawRange(0, 0);
    this.material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      map: getFoamTexture(),
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  update(dt, ocean, origin, stern, fwd, speed, propWet, light, near) {
    this.timer += dt;
    for (const p of this.points) p.age += dt;
    while (this.points.length && this.points[0].age > this.life) this.points.shift();

    if (this.timer >= this.interval) {
      this.timer = 0;
      const strength = THREE.MathUtils.clamp(Math.abs(speed) / 4, 0, 1) * (propWet ? 1 : 0.2);
      const step = this.last ? Math.hypot(stern.x - this.last.x, stern.z - this.last.z) : 0;
      // A jump no boat could make in one interval (moved by hand, or reset):
      // break the ribbon rather than stretch it across the gap.
      if (step > 60 * this.interval + 20 && this.points.length) this.points[this.points.length - 1].end = true;
      this.travelled += step;
      this.last = { x: stern.x, z: stern.z };
      if (strength > 0.02) {
        // The first point after a break starts clear too, so nothing is drawn
        // across the gap.
        const start = !!this.points[this.points.length - 1]?.end;
        this.points.push({ x: stern.x, z: stern.z, dx: fwd.x, dz: fwd.z, age: 0, speed: Math.abs(speed), strength, dist: this.travelled, start });
        if (this.points.length > this.max) this.points.shift();
      } else if (this.points.length) {
        // Break the ribbon so a stopped boat does not drag a strip behind it.
        this.points[this.points.length - 1].end = true;
      }
    }

    const pts = this.points;
    this.frame = (this.frame + 1) | 0;
    this.mesh.visible = near && pts.length > 1;
    if (!this.mesh.visible) return;

    // Newest point follows the stern so the trail stays attached.
    const P = this.positions;
    const C = this.colors;
    let v = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const t = p.age / this.life;
      const half = (this.width + p.age * (0.4 + this.spread * p.speed)) * 0.5;
      // Perpendicular to the boat's heading when the point was dropped.
      const nx = -p.dz;
      const nz = p.dx;
      const lx = p.x + nx * half;
      const lz = p.z + nz * half;
      const rx = p.x - nx * half;
      const rz = p.z - nz * half;
      // The sea under each edge, refreshed every other frame (alternate
      // points each frame): it moves little in 1/30 s, and this is the
      // busiest caller of sampleHeight.
      if (p.hl === undefined || ((i + this.frame) & 1) === 0 || i === pts.length - 1) {
        p.hl = ocean.sampleHeight(lx, lz);
        p.hr = ocean.sampleHeight(rx, rz);
      }
      P[v * 3] = lx - origin.x;
      P[v * 3 + 1] = p.hl + 0.06;
      P[v * 3 + 2] = lz - origin.z;
      P[v * 3 + 3] = rx - origin.x;
      P[v * 3 + 4] = p.hr + 0.06;
      P[v * 3 + 5] = rz - origin.z;
      const fadeIn = Math.min(p.age / 0.6, 1);
      let a = (1 - t) * (1 - t) * p.strength * fadeIn * (p.end || p.start ? 0 : 1);
      if (this.simArea) {
        const sa = this.simArea;
        const d = Math.max(Math.abs(p.x - sa.x), Math.abs(p.z - sa.z));
        a *= THREE.MathUtils.smoothstep(d, sa.half * 0.75, sa.half);
      }
      const tv = p.dist / (this.width * 4);
      this.uvs[v * 2] = 0;
      this.uvs[v * 2 + 1] = tv;
      this.uvs[v * 2 + 2] = 1;
      this.uvs[v * 2 + 3] = tv;
      for (let k = 0; k < 2; k++) {
        const c = (v + k) * 4;
        C[c] = light;
        C[c + 1] = light;
        C[c + 2] = light;
        C[c + 3] = a;
      }
      v += 2;
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
    this.geometry.attributes.uv.needsUpdate = true;
    this.geometry.setDrawRange(0, (pts.length - 1) * 6);
  }
}
