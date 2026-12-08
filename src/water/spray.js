import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Spray: droplets thrown off the hull.
//
// Every frame each boat near the camera checks points round its waterline
// against the same CPU wave model it floats on:
//   - bow spray: where the hull face drives into the water faster than about
//     2 m/s (fine bows at speed, or any hull pushing into a wave);
//   - slamming: where the hull plunges down into a wave;
//   - sheets off a planing hull, where the water first meets the bottom;
//   - the rooster tail thrown up behind racing outboards.
// Droplets fly ballistically with a little air drag and vanish when they fall
// back into the sea. Each is drawn as a small streak stretched along its
// motion (what the eye sees of a fast drop in one frame), so a burst reads as
// flung water rather than smoke. A few fainter, larger puffs stand in for the
// fine mist that hard impacts also throw up.
// ---------------------------------------------------------------------------

const G = 9.81;
const _p = new THREE.Vector3();
const _r = new THREE.Vector3();
const _n = new THREE.Vector3();
const _w = new THREE.Vector3();
const _pv = new THREE.Vector3();
const _f = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

const vertexShader = /* glsl */ `
  attribute vec2 corner;         // quad corner, -1..1
  attribute vec3 iPos;           // render space
  attribute vec3 iVel;           // m/s
  attribute float iSize;         // m across
  attribute float iAlpha;
  uniform float uExposure;       // s of motion smeared into one frame
  varying vec2 vUv;
  varying float vAlpha;
  void main() {
    vec4 mv = viewMatrix * vec4(iPos, 1.0);
    vec2 vel = (viewMatrix * vec4(iVel, 0.0)).xy;
    float sp = length(vel);
    vec2 dir = sp > 1e-3 ? vel / sp : vec2(0.0, 1.0);
    vec2 perp = vec2(-dir.y, dir.x);
    float len = iSize + sp * uExposure;
    mv.xy += dir * corner.y * 0.5 * len + perp * corner.x * 0.5 * iSize;
    gl_Position = projectionMatrix * mv;
    vUv = corner;
    // A streak spreads the same water over a longer mark: fainter.
    vAlpha = iAlpha * sqrt(iSize / len);
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uColor;
  varying vec2 vUv;
  varying float vAlpha;
  void main() {
    float r2 = dot(vUv, vUv);
    if (r2 > 1.0) discard;
    float a = (1.0 - smoothstep(0.25, 1.0, r2)) * vAlpha;
    gl_FragColor = vec4(uColor * (0.9 + 0.1 * vUv.y), a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class Spray {
  constructor(scene, ocean, max = 9000) {
    this.ocean = ocean;
    this.max = max;
    this.count = 0;
    // World positions (Float64 so they stay precise far from the origin).
    this.px = new Float64Array(max);
    this.py = new Float64Array(max);
    this.pz = new Float64Array(max);
    this.vx = new Float32Array(max);
    this.vy = new Float32Array(max);
    this.vz = new Float32Array(max);
    this.age = new Float32Array(max);
    this.life = new Float32Array(max);
    this.size0 = new Float32Array(max);
    this.floor = new Float32Array(max); // sea level where it was thrown

    this.mist = new Uint8Array(max); // 1 = a faint mist puff, not a drop

    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.alpha = new Float32Array(max);
    this.size = new Float32Array(max);
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('corner', new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 2));
    geo.setIndex([0, 1, 2, 2, 1, 3]);
    const inst = (arr, n) => new THREE.InstancedBufferAttribute(arr, n).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iPos', inst(this.pos, 3));
    geo.setAttribute('iVel', inst(this.vel, 3));
    geo.setAttribute('iAlpha', inst(this.alpha, 1));
    geo.setAttribute('iSize', inst(this.size, 1));
    geo.instanceCount = 0;
    this.uniforms = { uExposure: { value: 1 / 45 }, uColor: { value: new THREE.Color(1.6, 1.7, 1.8) } };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide, // the quad can come out mirrored, depending on the motion
    });
    this.points = new THREE.Mesh(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    scene.add(this.points);
    this.state = new Map(); // per-vessel emitter state
  }

  spawn(x, y, z, vx, vy, vz, life, size, floor, mist = 0) {
    if (this.count >= this.max) return;
    const i = this.count++;
    this.mist[i] = mist;
    this.px[i] = x;
    this.py[i] = y;
    this.pz[i] = z;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.vz[i] = vz;
    this.age[i] = 0;
    this.life[i] = life;
    this.size0[i] = size;
    this.floor[i] = floor;
  }

  /** Per-vessel data: waterline points with outward normals (body frame). */
  setup(v) {
    const h = v.def.hull;
    const pts = v.contactPoints.map((cp) => {
      const zm = cp.z + v.cg.z; // back to model coords
      const s = THREE.MathUtils.clamp((zm + h.L / 2) / h.L, 0, 1);
      const ds = 0.01;
      const dhw = (h.halfWidth(Math.min(s + ds, 1)) - h.halfWidth(Math.max(s - ds, 0))) / (2 * ds * h.L);
      let n;
      if (Math.abs(cp.x) < 1e-3) n = new THREE.Vector3(0, 0, -1);
      else n = new THREE.Vector3(Math.sign(cp.x), 0, -dhw).normalize();
      return { r: cp, n, s, prevImm: 0, acc: 0, pad: 0 };
    });
    // Fenders and strakes stand out past the hull lines: start the spray
    // outside them, not inside where it would seem stuck to their face.
    const model = v.model;
    if (model) {
      model.updateMatrixWorld(true);
      const inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
      const m = new THREE.Matrix4();
      const q = new THREE.Vector3();
      model.traverse((o) => {
        if (!o.isMesh || !o.geometry?.attributes.position) return;
        const pos = o.geometry.attributes.position;
        m.multiplyMatrices(inv, o.matrixWorld);
        for (let i = 0; i < pos.count; i++) {
          q.fromBufferAttribute(pos, i).applyMatrix4(m).sub(v.cg); // body frame
          for (const pt of pts) {
            if (pt.r.x === 0 || Math.sign(q.x) !== Math.sign(pt.r.x)) continue;
            if (Math.abs(q.z - pt.r.z) > 0.6 || Math.abs(q.y - pt.r.y) > 0.5) continue;
            pt.pad = Math.max(pt.pad, Math.abs(q.x) - Math.abs(pt.r.x));
          }
        }
      });
    }
    const scale = Math.sqrt(h.L / 12);
    // Bigger hulls throw bigger lumps of water, within reason.
    const drop = THREE.MathUtils.clamp(scale, 0.8, 1.3);
    const st = { pts, roost: 0, planing: !!v.def.physics.planing, scale, drop };
    this.state.set(v, st);
    return st;
  }

  /** Throw spray off one boat. */
  emit(v, dt) {
    if (dt <= 0) return;
    const st = this.state.get(v) ?? this.setup(v);
    const ocean = this.ocean;
    const sc = st.scale;
    _w.copy(v.omega).applyQuaternion(v.q); // world angular velocity
    const rand = Math.random;
    // Ease off as the pool fills, so a busy boat thins out rather than
    // stopping dead at the cap.
    const budget = 1 - THREE.MathUtils.smoothstep(this.count, this.max * 0.5, this.max * 0.95);
    for (const pt of st.pts) {
      _r.copy(pt.r).applyQuaternion(v.q);
      _p.copy(_r).add(v.pos);
      const water = ocean.sampleHeight(_p.x, _p.z);
      const imm = water - _p.y; // how far the waterline point is under the surface
      // How fast the water is climbing here. The boat's own wake is read
      // back ten times a second, so the raw rate spikes at each new copy;
      // smoothing over ~0.1 s keeps those steps from passing for slaps.
      const raw = (imm - pt.prevImm) / dt;
      pt.prevImm = imm;
      pt.dImm = (pt.dImm ?? 0) + (raw - (pt.dImm ?? 0)) * (1 - Math.exp(-dt / 0.1));
      const dImm = pt.dImm;
      if (imm < -0.6 * sc) continue; // clear of the water
      _pv.crossVectors(_w, _r).add(v.vel); // point velocity
      _n.copy(pt.n).applyQuaternion(v.q);
      _n.y = 0;
      _n.normalize();
      const into = _pv.dot(_n); // speed the hull face pushes into the water

      // Bow spray, slamming, and the sheets off a planing bottom.
      // Once a planing hull is up, only a small patch aft is wet and its
      // spray leaves the chines (the planing term below), not the bow face.
      const skim = st.planing ? THREE.MathUtils.smoothstep(v.speed, 6, 16) : 0;
      let rate = 0;
      rate += Math.min(Math.max(0, into - 3) ** 2 * 4, 60) * (1 - 0.85 * skim);
      rate += Math.max(0, dImm - 1.5) ** 2 * 8 * (pt.s < 0.5 ? 1 : 0.4);
      if (st.planing && v.speed > 7 && imm > -0.15 && Math.abs(pt.r.x) > 1e-3) rate += (v.speed - 7) * 0.9 * (pt.s < 0.75 ? 1 : 0.3);
      rate *= budget;
      if (rate <= 0) continue;
      pt.acc += rate * dt / sc;
      while (pt.acc >= 1) {
        pt.acc -= 1;
        const kick = Math.min(Math.max(into, dImm * 0.7, st.planing ? v.speed * 0.25 : 0), 8 * sc + 2);
        // One splash: a handful of drops flung out and up together, so
        // they read as a sheet breaking up, plus now and then a wisp of mist.
        const out0 = 0.35 + rand() * 0.45;
        const up0 = 0.3 + rand() * 0.5;
        const k = 6 + Math.floor(rand() * 6);
        for (let d = 0; d < k; d++) {
          const out = (out0 + (rand() - 0.5) * 0.2) * kick;
          const up = (up0 + (rand() - 0.5) * 0.25) * kick + rand() * 1.0;
          this.spawn(
            _p.x + _n.x * (pt.pad + 0.15 * sc) + (rand() - 0.5) * 0.4 * sc,
            water + 0.05,
            _p.z + _n.z * (pt.pad + 0.15 * sc) + (rand() - 0.5) * 0.4 * sc,
            v.vel.x * 0.8 + _n.x * out + (rand() - 0.5) * 0.6,
            up,
            v.vel.z * 0.8 + _n.z * out + (rand() - 0.5) * 0.6,
            0.8 + rand() * 1.2,
            (0.025 + rand() * rand() * 0.09) * st.drop,
            water,
          );
        }
        if (rand() < 0.12 && kick > 4) {
          this.spawn(
            _p.x + _n.x * (pt.pad + 0.4 * sc),
            water + 0.3,
            _p.z + _n.z * (pt.pad + 0.4 * sc),
            v.vel.x * 0.85 + _n.x * out0 * kick * 0.5,
            up0 * kick * 0.5,
            v.vel.z * 0.85 + _n.z * out0 * kick * 0.5,
            1.0 + rand() * 0.8,
            (0.4 + rand() * 0.4) * st.drop,
            water,
            1,
          );
        }
      }
    }

    // Rooster tail: racing outboards near the surface throw a plume up and back.
    if (st.planing && v.speed > 9 && v.engine > 0.3 && v.propWater < 0.6) {
      _f.set(0, 0, -1).applyQuaternion(v.q);
      _r.copy(v.propR).applyQuaternion(v.q);
      _p.copy(_r).add(v.pos);
      const water = ocean.sampleHeight(_p.x, _p.z);
      st.roost += (v.speed - 9) * v.engine * 16 * dt;
      while (st.roost >= 1) {
        st.roost -= 1;
        const up = 2.5 + rand() * (2 + v.speed * 0.12);
        const back = (0.2 + rand() * 0.25) * v.speed;
        const mist = rand() < 0.25 ? 1 : 0;
        this.spawn(
          _p.x + (rand() - 0.5) * 0.6,
          water + 0.1,
          _p.z + (rand() - 0.5) * 0.6,
          v.vel.x - _f.x * back + (rand() - 0.5) * 1.5,
          up,
          v.vel.z - _f.z * back + (rand() - 0.5) * 1.5,
          1.2 + rand() * 1.2,
          mist ? 0.5 + rand() * 0.5 : 0.06 + rand() * rand() * 0.18,
          water,
          mist,
        );
      }
    }
  }

  update(dt, origin, camera, renderer, light) {
    // Drops are heavy for their size and barely slowed by the air; mist is
    // caught by it at once.
    const dragDrop = Math.exp(-dt * 0.25);
    const dragMist = Math.exp(-dt * 1.6);
    let n = 0;
    for (let i = 0; i < this.count; i++) {
      const mist = this.mist[i];
      const drag = mist ? dragMist : dragDrop;
      this.age[i] += dt;
      this.vy[i] -= G * dt * (mist ? 0.25 : 1);
      this.vx[i] *= drag;
      this.vy[i] *= drag;
      this.vz[i] *= drag;
      this.px[i] += this.vx[i] * dt;
      this.py[i] += this.vy[i] * dt;
      this.pz[i] += this.vz[i] * dt;
      const dead = this.age[i] > this.life[i] || (this.age[i] > 0.1 && this.vy[i] < 0 && this.py[i] < this.floor[i] - 0.2);
      if (dead) continue;
      // Compact live particles to the front.
      if (n !== i) {
        this.px[n] = this.px[i];
        this.py[n] = this.py[i];
        this.pz[n] = this.pz[i];
        this.vx[n] = this.vx[i];
        this.vy[n] = this.vy[i];
        this.vz[n] = this.vz[i];
        this.age[n] = this.age[i];
        this.life[n] = this.life[i];
        this.size0[n] = this.size0[i];
        this.floor[n] = this.floor[i];
        this.mist[n] = mist;
      }
      const t = this.age[n] / this.life[n];
      const n3 = n * 3;
      this.pos[n3] = this.px[n] - origin.x;
      this.pos[n3 + 1] = this.py[n];
      this.pos[n3 + 2] = this.pz[n] - origin.z;
      this.vel[n3] = this.vx[n];
      this.vel[n3 + 1] = this.vy[n];
      this.vel[n3 + 2] = this.vz[n];
      if (mist) {
        this.alpha[n] = Math.min(1, this.age[n] * 6) * (1 - t) * 0.08;
        this.size[n] = this.size0[n] * (1 + 1.5 * t);
      } else {
        this.alpha[n] = Math.min(1, this.age[n] * 20) * (1 - t * t) * 0.75;
        this.size[n] = this.size0[n] * (1 + 0.3 * t);
      }
      n++;
    }
    this.count = n;
    const geo = this.points.geometry;
    geo.instanceCount = n;
    for (const k of ['iPos', 'iVel', 'iAlpha', 'iSize']) {
      const a = geo.attributes[k];
      a.clearUpdateRanges();
      a.addUpdateRange(0, n * a.itemSize);
      a.needsUpdate = true;
    }
    this.uniforms.uColor.value.setRGB(1.5, 1.6, 1.7).multiplyScalar(light);
  }
}
