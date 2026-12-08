import * as THREE from 'three';
import { sectionPoints, widthAt } from '../vessels/hull.js';

// ---------------------------------------------------------------------------
// Water against the hull.
//
// The wake simulation is too coarse (a cell is 0.7 m or more) to show what
// happens right at the hull, so each boat near the camera gets a thin strip
// of water down each side, from the stem to the quarter, drawn over the sea:
//   - At the bow, the bow wave of Noblesse et al.: a crest whose height is
//     set by speed, draft and how bluff the bow is, reached along a parabola
//     from the stem, which then leaves the hull and runs off at ~20°. Bluff
//     bows break it into heaving white water; fine bows throw a glassy sheet
//     that turns white only at its crest (see update() for the relations).
//   - Along the sides there is a low band of churned water.
//   - Whenever the hull and a wave meet hard (the water climbing the side
//     fast, as when the bow pitches into an oncoming crest), the water piles
//     up against it: a flow hitting a wall at speed w heaps up by about
//     Cr w^2 / 2g, Cr ~ 3 at a bow that is driving into it (the run-up of
//     wave slamming), less along the flat sides. The heap is white, and the
//     white water it throws down stays on the sea around the bow (wakesim).
// The strip follows the real waterline: every frame each station finds the
// height where the water meets the hull section, so a planing bow that rises
// clear has no bow wave there. Only water lifted above the sea is drawn, so
// its edges melt into the ocean.
// ---------------------------------------------------------------------------

const G = 9.81;
const NS = 32; // stations along the hull, packed toward the bow
const NR = 10; // rows from the hull outwards
const S_END = 0.94; // stop short of the transom
const PROF_DY = 0.1; // height step of the measured hull outline (m)

const _m = new THREE.Vector3();
const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _r = new THREE.Vector3();
const _w = new THREE.Vector3();
const _pv = new THREE.Vector3();
const _up = new THREE.Vector3();
const _f = new THREE.Vector3();
const _s = new THREE.Vector3();

const vertexShader = /* glsl */ `
  attribute float aFoam;
  attribute float aAlpha;
  attribute vec2 aFlow; // metres aft from the stem, metres out from the hull
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying float vFoam;
  varying float vAlpha;
  varying vec2 vFlow;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    vFoam = aFoam;
    vAlpha = aAlpha;
    vFlow = aFlow;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const fragmentShader = /* glsl */ `
  uniform samplerCube uEnv;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uDeepColor;
  uniform vec3 uScatterColor;
  uniform vec3 uLocalGlow;
  uniform vec3 uLocalK;           // light lost per metre of water here
  uniform float uUnderOn;         // hulls seen through the water (water/underwater.js)
  uniform sampler2D uUnder;
  uniform sampler2D uUnderDepth;
  uniform vec2 uScreen;
  uniform float uCamNear;
  uniform float uCamFar;
  float viewDepth(float d) {
    float z = d * 2.0 - 1.0;
    return 2.0 * uCamNear * uCamFar / (uCamFar + uCamNear - z * (uCamFar - uCamNear));
  }
  uniform float uFlow; // how far the water has streamed past the hull (m)
  uniform float uTime;
  uniform float uScale; // pattern size, from the bow wave's length scale
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying float vFoam;
  varying float vAlpha;
  varying vec2 vFlow;

  float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  void main() {
    vec3 n = normalize(vNormal);
    if (!gl_FrontFacing) n = -n;
    // Small ripples racing aft over the lifted water, so its face glints and
    // moves like a sheet of fast water rather than a still surface.
    {
      vec2 rq = vec2((vFlow.x - uFlow) * 2.6, vFlow.y * 3.2) / sqrt(uScale);
      float e = 0.35;
      float r0 = vnoise(rq + vec2(0.0, uTime * 0.6));
      float gx = vnoise(rq + vec2(e, uTime * 0.6)) - r0;
      float gy = vnoise(rq + vec2(0.0, e + uTime * 0.6)) - r0;
      vec3 t1 = normalize(cross(n, vec3(0.0, 1.0, 0.0)) + vec3(1e-4));
      vec3 t2 = normalize(cross(t1, n));
      n = normalize(n + (t1 * gx + t2 * gy) * 0.9);
    }
    vec3 V = normalize(cameraPosition - vWorld);
    if (dot(n, V) < 0.0) n = normalize(n + V * (0.05 - dot(n, V)));
    float NdV = clamp(dot(n, V), 0.0, 1.0);
    float F = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
    vec3 L = uSunDir;
    float sunUp = smoothstep(-0.05, 0.1, L.y);
    vec3 skyAmb = textureLod(uEnv, vec3(0.0, 1.0, 0.0), 7.0).rgb;
    vec3 light = skyAmb + uSunColor * max(L.y, 0.0) * 0.12;

    // Thin, lifted water: light gets through it, so it is greener and
    // brighter than the deep sea, most of all looking toward the sun.
    float sss = pow(clamp(dot(V, -normalize(L + n * 0.4)), 0.0, 1.0), 3.0) * sunUp;
    vec3 body = uDeepColor * light + uScatterColor * (light * 0.55 + uSunColor * sss * 0.5);
    body += uLocalGlow * (light + uSunColor * max(uSunDir.y, 0.0) * 0.35); // inshore water is milkier
    // The hull under this water shows through it, as in the open sea.
    if (uUnderOn > 0.5) {
      vec2 suv = gl_FragCoord.xy / uScreen;
      float sd = texture(uUnderDepth, suv).r;
      float wz = viewDepth(gl_FragCoord.z);
      if (sd < 1.0) {
        float hz = viewDepth(sd);
        if (hz > wz) {
          float dist = length(cameraPosition - vWorld);
          vec3 Th = exp(-uLocalK * (hz - wz) * dist / wz * 1.6);
          body = body * (1.0 - Th) + texture(uUnder, suv).rgb * Th;
        }
      }
    }
    vec3 R = reflect(-V, n);
    vec3 refl = texture(uEnv, normalize(vec3(R.x, max(R.y, 0.0) + 0.01, R.z))).rgb;
    vec3 H = normalize(L + V);
    vec3 spec = uSunColor * pow(max(dot(n, H), 0.0), 400.0) * 16.0 * F * sunUp;
    vec3 col = mix(body, refl, F) + spec;

    // White water, carried aft along the hull at the speed the water passes
    // it, and fanning out from the stem as the wave spreads: so it streams
    // in long streaks that lean outward, not in blobs. Where it is thick it
    // is a churned mass of lumps of foam at all sizes; where it thins it
    // pulls apart into curling threads and patches, the lit, bubbly water
    // showing between. Sized with the wave (U^2/g): big ships tear bigger
    // patches.
    float along = vFlow.x - uFlow;
    float fan = vFlow.y / (1.0 + 0.12 * max(vFlow.x, 0.0) / uScale);
    vec2 sp = vec2(along * 0.55, fan * 2.2) / uScale;
    vec2 warp = vec2(vnoise(sp * 0.7 + 3.0), vnoise(sp * 0.7 + 7.0)) - 0.5;
    float streak = vnoise(vec2(along * 0.25, fan * 3.0) / uScale) * 0.65
      + vnoise(vec2(along * 0.6, fan * 6.0) / uScale + 9.0) * 0.35;
    float fine = vnoise(sp * 9.0 + vec2(0.0, uTime * 1.5)) * 0.5 + vnoise(sp * 19.0 - vec2(uTime * 2.1, 0.0)) * 0.5;
    float d = vFoam * (0.55 + 0.8 * streak);
    vec2 q = sp * 1.6 + warp * 2.2;
    float lumps = vnoise(q) * 0.5 + vnoise(q * 2.3 + 5.0) * 0.3 + vnoise(q * 5.1 + vec2(uTime * 0.8, 0.0)) * 0.2;
    float cov = smoothstep(0.92 - d, 1.12 - d, lumps);
    float rid = 1.0 - abs(vnoise(q * 1.3 + 11.0 + warp) * 2.0 - 1.0);
    float threads = smoothstep(0.8, 0.96, rid) * smoothstep(0.05, 0.4, d) * smoothstep(0.3, 0.6, vnoise(q * 0.6 + 21.0) + d * 0.4);
    float foam = max(cov, threads * 0.75) * (0.8 + 0.2 * fine);
    // Once the pattern is only a few pixels across, an even shade.
    foam = mix(foam, d * 0.8, smoothstep(0.15, 0.6, length(fwidth(sp * 4.1))));
    foam = clamp(foam, 0.0, 1.0);
    float lump = lumps;

    // Foam colour: sunlit tops warm white, faces turned away pick up the
    // blue of the sky, and thin foam is tinted by the bubbly water under it.
    float diffuse = max(dot(n, L), 0.0);
    float upF = clamp(n.y * 0.5 + 0.5, 0.0, 1.0);
    float lit = max(L.y, 0.0);
    vec3 foamCol = vec3(0.95, 0.97, 0.98) * (skyAmb * (0.75 + 0.35 * upF) + uSunColor * lit * (0.15 + 0.85 * diffuse) * 0.28);
    vec3 tint = uScatterColor + vec3(0.0, 0.015, 0.06);
    vec3 under = tint * (light * 2.4 + uSunColor * lit * 0.8) + light * 0.03;
    foamCol = mix(under + light * 0.12, foamCol, smoothstep(0.2, 0.8, foam));
    foamCol *= mix(vec3(0.82, 0.88, 0.94), vec3(1.04), smoothstep(0.25, 0.8, lump * 0.7 + fine * 0.3));
    // Bubbles under the surface light the water up turquoise before it
    // turns white.
    col = mix(col, under, clamp(vFoam * 0.6, 0.0, 0.5));
    col = mix(col, foamCol, foam);

    float a = vAlpha * mix(0.8, 1.0, foam);
    gl_FragColor = vec4(col, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const smooth = (e0, e1, x) => {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
};

export class BowWaves {
  constructor(scene, ocean) {
    this.scene = scene;
    this.ocean = ocean;
    this.items = new Map();
    this.spray = null; // optional: crest spray goes here (main.js sets it)
    this.wakeSim = null; // optional: slams leave white water on the sea here
  }

  setup(v) {
    const h = v.def.hull;
    const st = [];
    // Stations bunch up at the bow, where the wave rises and breaks within a
    // few metres, and spread out down the parallel body.
    const sAt = (i) => 0.004 + Math.pow(i / NS, 1.7) * (S_END - 0.004);
    for (let i = 0; i <= NS; i++) {
      const s = sAt(i);
      const w = Math.max(h.halfWidth(s), 0);
      const keel = h.keel(s);
      const deck = h.deck(s);
      const sec = sectionPoints(h.section(s), Math.max(w, 0.01), keel, deck, 30);
      const ds = 0.01;
      const dhw = (h.halfWidth(Math.min(s + ds, 1)) - h.halfWidth(Math.max(s - ds, 0))) / (2 * ds * h.L);
      const half = Math.max(0.6 * Math.max(sAt(Math.min(i + 1, NS)) - s, s - sAt(Math.max(i - 1, 0))) * h.L, 0.3);
      st.push({ s, z: -h.L / 2 + s * h.L, w, keel, deck, sec, dhw, half });
    }
    BowWaves.measureModel(v, st);
    // Waterline entrance half-angle at the stem: how bluff the bow is, which
    // sets how high it pushes the water (fine bows part it, bluff bows pile
    // it up and break it).
    // Measured from where the waterline actually starts: a raked bow (the
    // go-fast's) overhangs dry ahead of its forefoot, and counting that run
    // would make the bow look far finer than it is. Slope between the first
    // wet station and one a little aft of it.
    const wAt = (sx) => widthAt(sectionPoints(h.section(sx), Math.max(h.halfWidth(sx), 0.01), h.keel(sx), h.deck(sx), 30), h.T);
    let s0 = 0;
    while (s0 < 0.5 && wAt(s0) <= 0.002 * h.L) s0 += 0.005;
    const s1 = Math.min(s0 + 0.04, 1);
    const entrance = Math.atan2(Math.max(wAt(s1) - wAt(s0), 0), (s1 - s0) * h.L);
    const nv = 2 * (NS + 1) * NR;
    const geo = new THREE.BufferGeometry();
    const attr = (n) => new THREE.BufferAttribute(new Float32Array(nv * n), n).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', attr(3));
    geo.setAttribute('normal', attr(3));
    geo.setAttribute('aFoam', attr(1));
    geo.setAttribute('aAlpha', attr(1));
    geo.setAttribute('aFlow', attr(2));
    const idx = [];
    for (let side = 0; side < 2; side++) {
      const base = side * (NS + 1) * NR;
      for (let i = 0; i < NS; i++) {
        for (let r = 0; r < NR - 1; r++) {
          const a = base + i * NR + r;
          const b = a + NR;
          idx.push(a, b, a + 1, a + 1, b, b + 1);
        }
      }
    }
    geo.setIndex(idx);
    const u = this.ocean.uniforms;
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uEnv: u.uEnv,
        uSunDir: u.uSunDir,
        uSunColor: u.uSunColor,
        uDeepColor: u.uLocalDeep,
        uScatterColor: u.uLocalScatter,
        uLocalGlow: u.uLocalGlow,
        uLocalK: u.uLocalK,
        uUnderOn: u.uUnderOn,
        uUnder: u.uUnder,
        uUnderDepth: u.uUnderDepth,
        uScreen: u.uScreen,
        uCamNear: u.uCamNear,
        uCamFar: u.uCamFar,
        uFlow: { value: 0 },
        uTime: { value: 0 },
        uScale: { value: 1 },
      },
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 1.5; // over the sea (1), under the spray (2)
    this.scene.add(mesh);
    const item = {
      st,
      mesh,
      hgt: new Float32Array(2 * (NS + 1)),
      dImm: new Float32Array(2 * (NS + 1)), // how fast the water climbs the side (m/s)
      dImmS: new Float32Array(2 * (NS + 1)), // the same, smoothed along the hull (last frame)
      slam: new Float32Array(2 * (NS + 1)), // white water from the last slam, fading
      wl: new Float32Array(2 * (NS + 1)), // waterline height found last frame
      crest: new Float32Array(2 * (NS + 1)), // height of the crest standing off the hull
      sprayAcc: new Float32Array(2 * (NS + 1)),
      entrance,
      flow: 0,
      fwd: 0, // water speed past the hull ahead (m/s), smoothed
      lat: 0, // and sideways
      fresh: true,
    };
    this.items.set(v, item);
    return item;
  }

  /**
   * How far out the boat as drawn reaches at each station, by height: belt
   * fenders, rubbing strakes and bulbs stand proud of the hull lines, and the
   * water against the side has to show outside them, not inside. Done once,
   * from the model's own vertices (in hull coordinates).
   */
  static measureModel(v, st) {
    const T = v.def.hull.T;
    const y0 = T - 2;
    const nb = Math.round(5 / PROF_DY); // T - 2 .. T + 3
    for (const S of st) S.prof = new Float32Array(nb);
    const model = v.model;
    if (!model) return;
    model.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
    const m = new THREE.Matrix4();
    model.traverse((o) => {
      if (!o.isMesh || !o.geometry?.attributes.position) return;
      const pos = o.geometry.attributes.position;
      m.multiplyMatrices(inv, o.matrixWorld);
      for (let i = 0; i < pos.count; i++) {
        _m.fromBufferAttribute(pos, i).applyMatrix4(m);
        const b = Math.round((_m.y - y0) / PROF_DY);
        if (b < 0 || b >= nb) continue;
        const ax = Math.abs(_m.x);
        for (const S of st) {
          if (Math.abs(_m.z - S.z) < S.half && ax > S.prof[b]) S.prof[b] = ax;
        }
      }
    });
    // Flat panels only have vertices at their edges: spread each reading a
    // little up and down so the faces between are covered too.
    const reach = Math.round(0.3 / PROF_DY);
    for (const S of st) {
      const src = S.prof.slice();
      for (let b = 0; b < nb; b++) {
        let mx = 0;
        for (let k = Math.max(0, b - reach); k <= Math.min(nb - 1, b + reach); k++) mx = Math.max(mx, src[k]);
        S.prof[b] = mx;
      }
      S.profY0 = y0;
    }
  }

  /** Outermost reach of the hull or anything on it at height y (model). */
  static reach(S, y) {
    const b = Math.round((y - S.profY0) / PROF_DY);
    const p = b >= 0 && b < S.prof.length ? S.prof[b] : 0;
    return Math.max(widthAt(S.sec, y), p);
  }

  hide(v) {
    const it = this.items.get(v);
    if (it) {
      it.mesh.visible = false;
      it.fresh = true; // its saved waterlines go stale while away
    }
  }

  /** Model point (x, y, z) to world, into `out`. */
  static toWorld(v, x, y, z, out) {
    return out.set(x, y, z).sub(v.cg).applyQuaternion(v.q).add(v.pos);
  }

  update(v, dt, origin) {
    const it = this.items.get(v) ?? this.setup(v);
    const ocean = this.ocean;
    const h = v.def.hull;
    const L = h.L;
    const U = Math.abs(v.speed);
    _up.set(0, 1, 0).applyQuaternion(v.q);
    const upY = Math.max(_up.y, 0.3);
    _w.copy(v.omega).applyQuaternion(v.q);
    const geo = it.mesh.geometry;
    const P = geo.attributes.position.array;
    const FO = geo.attributes.aFoam.array;
    const AL = geo.attributes.aAlpha.array;
    const FL = geo.attributes.aFlow.array;
    const uni = it.mesh.material.uniforms;
    it.flow += U * dt;
    uni.uFlow.value = it.flow % 20000;
    uni.uTime.value = (uni.uTime.value + dt) % 1000;
    const time = uni.uTime.value;
    const plane = v.def.physics.planing ? smooth(6, 16, U) : 0;
    const kUp = 1 - Math.exp(-dt * 8);
    const kDown = 1 - Math.exp(-dt * 2.5);

    // Speed through the water ahead, and sideways (drift or a skid in a
    // turn): through the water, not over the ground, so a current or the
    // orbits of the waves under the hull (vessel.waterVel) count. A boat
    // stemming a 3-knot current has a bow wave though she stands still, and
    // the wave grows as she meets the forward-running water of a crest.
    _f.set(0, 0, -1).applyQuaternion(v.q);
    _s.set(1, 0, 0).applyQuaternion(v.q);
    const wv = v.waterVel;
    const rvx = v.vel.x - (wv ? wv.x : 0);
    const rvz = v.vel.z - (wv ? wv.z : 0);
    const kf = it.fresh ? 1 : 1 - Math.exp(-dt / 0.3);
    it.fwd += (Math.max(rvx * _f.x + rvz * _f.z, 0) - it.fwd) * kf;
    it.lat += (rvx * _s.x + rvz * _s.z - it.lat) * kf;
    const fwd = it.fwd;
    const lat = it.lat;
    const kSlam = Math.exp(-dt / 1.2);
    let slamAt = -1; // the hardest slam this frame, for the white water it leaves
    let slamW = 0;
    const Ls = Math.max((fwd * fwd) / G, 1e-3); // the bow wave's length scale, U^2/g
    const Fd = fwd / Math.sqrt(G * h.T); // draft Froude number
    uni.uScale.value += (THREE.MathUtils.clamp(Ls / 4, 0.8, 4) - uni.uScale.value) * (1 - Math.exp(-dt));
    let any = false;

    for (let side = 0; side < 2; side++) {
      const sg = side === 0 ? 1 : -1;

      // The bow wave, after Noblesse et al. (J. Ship Research 2006; review in
      // J. Hydrodynamics 2013): its crest stands
      //   Zb = 2.2 / (1 + F) * tan(a) / cos(a) * U^2 / g
      // above the sea, a parabola rising from the stem to the crest, then
      // falling away as a wave of length 2 pi U^2 / g. The side the water
      // comes at (in a skid) meets a bluffer bow. A steady wave cannot stand
      // higher than U^2 / 2g (Bernoulli): a bow that would push it higher
      // breaks it instead, into unsteady white water.
      const drift = Math.atan2(sg * lat, Math.max(fwd, 0.5));
      const a = THREE.MathUtils.clamp(it.entrance + drift, 0.02, 1.3);
      let zb = (2.2 / (1 + Fd)) * (Math.tan(a) / Math.cos(a));
      const breaking = smooth(0.3, 0.55, zb) * smooth(1, 3, fwd);
      zb = Math.min(zb, 0.42);
      const zs = 0.55 * zb; // rise of water right at the stem
      const tb = Math.max(2 * (zb - zs), 0.12); // crest, in units of U^2/g aft of the stem
      const skim = 1 - 0.85 * plane; // a planing hull skims rather than pushes
      const Zb = zb * Ls * skim;
      const Xb = tb * Ls;
      // Breaking water heaves about; a fine, fast bow throws a steadier sheet.
      const unsteady = 0.04 + 0.14 * breaking;

      for (let i = 0; i <= NS; i++) {
        const S = it.st[i];
        const k = side * (NS + 1) + i;

        // Where does the water meet this section? Walk the waterline height
        // until the hull point sits at the local water level, starting from
        // last frame's answer.
        let y = it.fresh ? h.T : it.wl[k];
        let water = 0;
        for (let iter = 0; iter < 2; iter++) {
          const hw = widthAt(S.sec, y);
          BowWaves.toWorld(v, sg * hw, y, S.z, _p);
          water = ocean.sampleHeight(_p.x, _p.z);
          y = Math.min(Math.max(y + (water - _p.y) / upY, S.keel - 0.5), S.deck);
        }
        // How fast the water is climbing the hull side (or the hull driving
        // down into it), m/s, smoothed over ~0.08 s.
        const raw = it.fresh || dt <= 0 ? 0 : ((y - it.wl[k]) * upY) / dt;
        it.dImm[k] += (raw - it.dImm[k]) * (1 - Math.exp(-Math.max(dt, 0) / 0.08));
        it.wl[k] = y;
        const dry = y <= S.keel + 0.03 || S.w < 0.005;
        const hw = dry ? 0 : widthAt(S.sec, y);
        BowWaves.toWorld(v, sg * (hw + 0.03), y, S.z, _p);
        // Horizontal outward normal of the hull side here. At the stem the
        // side faces almost straight ahead; the water still parts to each
        // side, so lean it no further forward than ~35°.
        _n.set(sg, 0, -Math.min(S.dhw, 0.7)).normalize().applyQuaternion(v.q);
        _n.y = 0;
        _n.normalize();

        // A slam: the water meeting the hull fast heaps up against it.
        // (Smoothed along the hull: water heaps up in a mound along the
        // stretch that meets the wave, not in spikes station by station.)
        const wUp = dry ? 0 : Math.max(it.dImmS[k], 0);
        const bowness = smooth(0.45, 0.04, S.s); // 1 at the stem, 0 from amidships
        const Cr = 1 + 2 * bowness;
        const slap = wUp > 0.25 ? Cr * (wUp * wUp) / (2 * G) + 0.12 * (wUp - 0.25) : 0;
        it.slam[k] = Math.max(it.slam[k] * kSlam, smooth(0.6, 2.5, wUp) * (0.4 + 0.6 * bowness));
        if (wUp * (0.3 + bowness) > slamW) {
          slamW = wUp * (0.3 + bowness);
          slamAt = k;
        }

        // The bow wave profile at this distance aft of the stem.
        const X = S.s * L;
        const t = X / Ls;
        let contact = 0;
        let crest = 0;
        if (!dry && fwd > 0.3) {
          if (t <= tb) {
            const u = t / tb;
            contact = (zs + (zb - zs) * u * (2 - u)) * Ls * skim;
          } else {
            const ph = t - tb;
            contact = ph < Math.PI / 2 ? Zb * Math.cos(ph) : 0;
            // Aft of its crest the wave leaves the hull: its crest runs off
            // at about 20° and fades as it spreads.
            crest = Zb * Math.exp(-ph / 1.4);
          }
          const wob = 1 + unsteady * (Math.sin(time * 2.3 + i * 0.9 + side * 2) * 0.7 + Math.sin(time * 5.1 + i * 2.3) * 0.3);
          contact *= wob;
          crest *= wob;
        }
        let target = 0;
        if (!dry) {
          const wash = Math.min(0.025 * U, 0.25) * (1 - 0.6 * plane);
          target = contact + slap + wash;
          target = Math.min(target, 0.6 * (S.deck - y) + 0.3, 0.15 * L, 6);
        }
        const cur = it.hgt[k];
        it.hgt[k] = cur + (target - cur) * (target > cur ? kUp : kDown);
        const ccur = it.crest[k];
        it.crest[k] = ccur + (crest - ccur) * (crest > ccur ? kUp : kDown);
        const hgt = it.hgt[k];
        const crestH = it.crest[k];
        if (hgt > 0.03 || crestH > 0.05) any = true;

        // Across the strip: the water climbing the hull, falling away
        // outward, and (aft of the crest) the crest running off the hull.
        const off0 = Math.max(X - Xb, 0) * 0.36; // tan 20°
        const cw = Math.max(0.5, 1.6 * crestH);
        const Wc = 0.6 + 1.8 * hgt + Math.min(0.02 * U, 0.3);
        const Wt = Math.max(Wc, crestH > 0.05 ? off0 + 2.2 * cw : 0);
        _r.copy(_p).addScaledVector(_n, Wt);
        const waterOut = ocean.sampleHeight(_r.x, _r.z);
        const endFade = smooth(S_END, S_END - 0.2, S.s);
        const peak = Math.max(hgt, crestH);
        const front = t <= tb; // ahead of the crest: the smooth, glassy rise
        for (let r = 0; r < NR; r++) {
          const tr = r / (NR - 1);
          const vi = k * NR + r;
          const yo = Wt * tr; // metres out from the hull
          const uc = Math.min(yo / Wc, 1);
          let lc = hgt * (1 - uc) * (1 - uc) * (1 + 2 * uc);
          // Water heaped up by a slam is a tumbling mass, not a smooth dome.
          const sl = it.slam[k];
          // (Gently: the strip is coarse, and sharp lumps in it read as ice.)
          if (sl > 0.05) lc *= 1 + sl * 0.12 * (Math.sin(time * 5 + i * 0.55 + r * 0.45) * 0.65 + Math.sin(time * 8.3 + i * 0.9 - r * 0.7) * 0.35);
          // A fine bow's crest is a sheet that plunges: its outer face is
          // steeper than its back.
          const dc = yo - off0;
          const wsd = dc > 0 ? cw * (0.55 + 0.45 * breaking) : cw;
          const lw = crestH > 0.05 ? crestH * Math.exp(-(dc / wsd) * (dc / wsd)) : 0;
          const lift = Math.max(lc, lw);
          // Water that climbs a flared bow rides up the hull face, which
          // leans outward as it rises, and a belt fender at the waterline
          // stands out past the hull lines: keep each row outside whatever is
          // drawn at its height, or the water hides inside it.
          const climb = dry ? 0 : BowWaves.reach(S, Math.min(y + lift / upY, S.deck)) - hw;
          const off = Math.max(climb, 0) + 0.03 + yo;
          const x = _p.x + _n.x * off;
          const z = _p.z + _n.z * off;
          const base = water + (waterOut - water) * tr;
          P[vi * 3] = x - origin.x;
          P[vi * 3 + 1] = base + lift + 0.02;
          P[vi * 3 + 2] = z - origin.z;
          // White water: the crest as it tumbles, the churn along the hull
          // behind it, and all of it once the bow is breaking. The front face
          // of a steady bow wave stays glassy until its crest.
          const fCrest = lw > 0 ? Math.pow(lw / crestH, 2) * (0.55 + 0.45 * breaking) : 0;
          const fHull = (1 - uc) * (front ? 0.15 + 0.85 * breaking * (0.4 + 0.6 * t / tb) : 0.8);
          const fWash = (1 - smooth(0.3, 0.95, uc)) * Math.min(1, 0.35 + 0.02 * U);
          const fSlam = it.slam[k] * 1.4 * (1 - 0.6 * uc);
          FO[vi] = Math.max(Math.min(1, Math.max(fCrest, fHull, fWash) * (0.6 + 0.4 * Math.min(peak * 2, 1))), fSlam);
          // Only lifted water shows: where the strip lies flat it is the sea
          // itself, which the ocean already draws (and better, wave by wave).
          AL[vi] = dry ? 0 : (1 - smooth(0.7, 1, tr)) * endFade * smooth(0.02, 0.3, lift);
          FL[vi * 2] = X;
          FL[vi * 2 + 1] = yo;
        }

        // Spray off the crest where it tumbles, and off the stem when the
        // bow is breaking.
        if (this.spray && !dry && fwd > 2) {
          const lip = front ? hgt * breaking * (i < 3 ? 1 : 0.3) : crestH * (0.3 + 0.7 * breaking);
          it.sprayAcc[k] += lip * fwd * 1.6 * dt;
          while (it.sprayAcc[k] >= 1) {
            it.sprayAcc[k] -= 1;
            const rnd = Math.random;
            const out = off0 + (rnd() - 0.3) * cw;
            const hy = water + (front ? hgt : crestH) * (0.7 + 0.3 * rnd());
            const kick = 0.8 + 0.25 * Math.sqrt(fwd) + rnd();
            this.spray.spawn(
              _p.x + _n.x * out + (rnd() - 0.5) * 0.5,
              hy,
              _p.z + _n.z * out + (rnd() - 0.5) * 0.5,
              v.vel.x * 0.9 + _n.x * kick * (0.6 + rnd()),
              kick * (0.4 + rnd() * 0.8),
              v.vel.z * 0.9 + _n.z * kick * (0.6 + rnd()),
              0.6 + rnd() * 0.9,
              0.02 + rnd() * rnd() * 0.08,
              water,
            );
          }
        }
      }
    }
    // Smooth the climb rates along each side for next frame (two passes of
    // a 1-2-1 filter).
    for (let side = 0; side < 2; side++) {
      const b = side * (NS + 1);
      const src = it.dImm;
      const dst = it.dImmS;
      for (let i = 0; i <= NS; i++) dst[b + i] = src[b + i];
      for (let pass = 0; pass < 2; pass++) {
        let prev = dst[b];
        for (let i = 0; i <= NS; i++) {
          const cur = dst[b + i];
          const next = i < NS ? dst[b + i + 1] : cur;
          dst[b + i] = 0.25 * prev + 0.5 * cur + 0.25 * next;
          prev = cur;
        }
      }
    }
    // The white water a slam throws down stays on the sea as the boat moves
    // on: hand it to the wake simulation, at the strip's outer edge there.
    if (this.wakeSim && this.wakeSim.vessel === v && slamAt >= 0 && slamW > 0.8) {
      const S = it.st[slamAt % (NS + 1)];
      const sg = slamAt < NS + 1 ? 1 : -1;
      BowWaves.toWorld(v, sg * (S.w + 0.8 + 0.3 * slamW), h.T, S.z, _p);
      const r = THREE.MathUtils.clamp(0.06 * L + 0.5 * slamW, 1.2, 6);
      this.wakeSim.splash(_p.x, _p.z, r, smooth(0.8, 3, slamW) * Math.min(dt * 8, 0.5));
    }
    it.fresh = false;
    it.mesh.visible = any;
    if (!any) return;
    for (const k of ['position', 'aFoam', 'aAlpha', 'aFlow']) geo.attributes[k].needsUpdate = true;
    geo.computeVertexNormals();
  }
}

