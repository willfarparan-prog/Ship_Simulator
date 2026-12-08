import * as THREE from 'three';
import { loadBathymetry, MAX_DEPTH } from './water/bathy.js';
import { currentAt } from './world/current.js';
import { FFTWaves, FFT_N } from './water/fft.js';

// ---------------------------------------------------------------------------
// Ocean
//
// The sea surface comes from an FFT ocean (water/fft.js): a wave spectrum
// (Pierson-Moskowitz wind sea plus a swell) turned into heights, choppy
// sideways motion, slopes and the surface's squeeze every frame by inverse
// FFTs on the GPU, in three cascades from kilometre swell to half-metre
// chop.
//
//  * The cascades move the vertices and drive normals and foam.
//  * Detail waves (ND), Gerstner ripples too small for the mesh and the
//    smallest cascade, only bend the per-pixel normal (ripples and glitter).
//
// The CPU floats boats and buoys on copies of the same surface read back
// from the GPU (sampleHeight / sampleNormal).
//
// Open world: the mesh is a grid whose cells grow with distance from the
// center. It is re-centred under the camera every frame. Wave phases are
// computed in JS with doubles, relative to the mesh's true world position,
// so the shader only ever sees small numbers and stays precise no matter how
// far you sail from the origin.
// ---------------------------------------------------------------------------

const G = 9.81;
const TAU = Math.PI * 2;

export const NUM_DETAIL = 24;

function mulberry32(seed) {
  let a = seed | 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Pierson-Moskowitz spectrum S(w) for a fully developed sea.
function pmSpectrum(w, wp) {
  const alpha = 0.0081;
  return ((alpha * G * G) / Math.pow(w, 5)) * Math.exp(-1.25 * Math.pow(wp / w, 4));
}

// Compass "from" bearing (deg, 0 = north) -> angle of the travel vector in
// the x/z plane. North is -Z, east is +X. Waves travel downwind.
function travelAngle(fromDeg) {
  const t = (fromDeg * Math.PI) / 180;
  return Math.atan2(Math.cos(t), -Math.sin(t));
}

export function buildWaveSet(p, st) {
  const rand = mulberry32(1337);
  const U = Math.max(p.windSpeed, 0.3); // m/s
  const wp = (0.855 * G) / U; // spectral peak frequency
  const windAng = travelAngle(p.windFrom);
  const detail = [];

  // Ripples (normal only): log-spaced frequencies, spreading wider around
  // the wind as they shorten.
  const band = (out, n, wMin, wMax, spreadMin, spreadMax, ampScale) => {
    const r = Math.pow(wMax / wMin, 1 / (n - 1));
    for (let i = 0; i < n; i++) {
      const w = wMin * Math.pow(r, i) * (1 + (rand() - 0.5) * 0.5 * (r - 1));
      const dw = w * (r - 1);
      const A = Math.sqrt(2 * pmSpectrum(w, wp) * dw) * ampScale;
      const t = n > 1 ? i / (n - 1) : 0;
      const spread = spreadMin + (spreadMax - spreadMin) * t;
      const ang = windAng + (rand() * 2 - 1) * spread;
      out.push({ dx: Math.cos(ang), dz: Math.sin(ang), k: (w * w) / G, w, A });
    }
  };
  // From the shortest wave the FFT draws down to ~20 cm.
  const wDetailMax = Math.sqrt(G * (TAU / 0.2));
  const wDetailMin = Math.min(Math.sqrt(G * (TAU / Math.max(st.shortest, 0.25))), wDetailMax * 0.5);
  band(detail, NUM_DETAIL, wDetailMin, wDetailMax, 0.6, 1.4, p.heightScale * 1.2);

  // Whitecaps: the Jacobian J (how much the surface is squeezed together)
  // wobbles around 1 with a spread of about sigmaJ, and crests break where it
  // drops lowest. How much of the sea is breaking at once follows the
  // measured whitecap cover, W = 3.84e-6 U^3.41 (Monahan & O'Muircheartaigh
  // 1980): about 1% at 18 kt, 2% at 25 kt, 17% at 45 kt. About half of that
  // is the crests breaking now; the rest is the foam they leave behind,
  // which the shader works out by looking back in time.
  const sigmaJ = st.sigmaJ;
  const breaking = Math.min(Math.max((U - 3) / 20, 0), 1);
  const cover = Math.min(3.84e-6 * U ** 3.41, 0.3);
  const fresh = Math.min(cover * 0.6, 0.14);
  const foamThreshold = U < 3 || fresh < 1e-5 ? -1 : 1 + sigmaJ * probit(fresh);
  const Tp = st.peakPeriod;

  return {
    detail,
    sigHeight: st.sigHeight,
    foamThreshold,
    foamWidth: sigmaJ * 0.45,
    breaking,
    windDir: { x: Math.cos(windAng), z: Math.sin(windAng) },
    peakPeriod: Tp,
    // Foam left by a breaking crest lasts a few seconds in a breeze and the
    // best part of a wave period in a gale.
    foamLife: THREE.MathUtils.clamp(Tp * 0.45, 2.5, 9),
    peakLength: st.peakLength,
  };
}

/** Normal deviate below which a fraction p falls (Abramowitz & Stegun 26.2.23). */
function probit(p) {
  const q = p < 0.5 ? p : 1 - p;
  const t = Math.sqrt(-2 * Math.log(Math.max(q, 1e-12)));
  const z = t - (2.515517 + 0.802853 * t + 0.010328 * t * t) / (1 + 1.432788 * t + 0.189269 * t * t + 0.001308 * t * t * t);
  return p < 0.5 ? -z : z;
}

// --- Grid ------------------------------------------------------------------

function buildGrid({ half = 300, inner = 0.25, extent = 60000 }) {
  // Coordinates c(i) = inner * (g^i - 1) / (g - 1); solve g so c(half) = extent.
  let lo = 1.000001;
  let hi = 1.5;
  for (let it = 0; it < 80; it++) {
    const g = (lo + hi) / 2;
    const v = (inner * (Math.pow(g, half) - 1)) / (g - 1);
    if (v > extent) hi = g;
    else lo = g;
  }
  const g = (lo + hi) / 2;

  const n = half * 2 + 1;
  const coord = new Float64Array(n);
  const cell = new Float64Array(n);
  for (let i = 0; i <= half; i++) {
    const c = (inner * (Math.pow(g, i) - 1)) / (g - 1);
    coord[half + i] = c;
    coord[half - i] = -c;
    cell[half + i] = cell[half - i] = inner * Math.pow(g, i);
  }

  const pos = new Float32Array(n * n * 3);
  const spacing = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const idx = j * n + i;
      pos[idx * 3] = coord[i];
      pos[idx * 3 + 1] = 0;
      pos[idx * 3 + 2] = coord[j];
      spacing[idx] = Math.max(cell[i], cell[j]);
    }
  }

  const indices = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      indices[k++] = a;
      indices[k++] = c;
      indices[k++] = b;
      indices[k++] = b;
      indices[k++] = c;
      indices[k++] = d;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSpacing', new THREE.BufferAttribute(spacing, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return { geo, inner };
}

// --- Shaders -----------------------------------------------------------------

const vertexShader = /* glsl */ `
  #define PI2 6.283185307
  uniform sampler2D uX0;          // FFT cascades: Dx, height, Dz, dDx/dz (water/fft.js)
  uniform sampler2D uX1;
  uniform sampler2D uX2;
  uniform vec3 uCL;               // their tile sizes (m)
  uniform vec2 uCOff0;            // mesh origin, wrapped to each tile
  uniform vec2 uCOff1;
  uniform vec2 uCOff2;
  uniform vec3 uCShel;            // share of each band that gets past a breakwater
  uniform sampler2D uShelter;     // R: 1 = open sea, 0 = fully sheltered; G: distance to shore
  uniform vec2 uShelterOffset;    // mesh origin minus shelter-map corner (m)
  uniform vec2 uShelterInvSize;
  uniform sampler2D uWake;        // boat wake simulation: R height, B foam
  uniform vec2 uWakeCenter;       // centre of the wake patch (render space)
  uniform float uWakeExtent;      // its size (m); 0 = none
  uniform float uWakeGain;        // hull pressure scale (see wakesim.js)
  #define WAKE_EDGE 0.6           // metres of hull depth whose pressure is drawn
  attribute float aSpacing;
  varying vec2 vLocal;
  varying vec3 vWorld;
  varying float vHeight;
  varying float vShelter;
  varying vec2 vWakeUV;

  void main() {
    vec2 p = position.xz;
    float sh = texture(uShelter, (p + uShelterOffset) * uShelterInvSize).r;
    // Breakwaters block long swell; short wind chop rebuilds inside.
    vec3 shc = sh + (1.0 - sh) * uCShel;
    // Waves shorter than the local grid cell would alias: read a mip level
    // as coarse as the cell, which has already smoothed them away.
    vec3 lod = max(log2(aSpacing * ${FFT_N}.0 / uCL) + 0.5, 0.0);
    float ht = 0.5 / ${FFT_N}.0;
    vec3 d = textureLod(uX0, (p + uCOff0) / uCL.x + ht, lod.x).xyz * shc.x
           + textureLod(uX1, (p + uCOff1) / uCL.y + ht, lod.y).xyz * shc.y
           + textureLod(uX2, (p + uCOff2) / uCL.z + ht, lod.z).xyz * shc.z;
    // Waves the boat makes, from the wake simulation.
    vec2 flatXZ = (modelMatrix * vec4(position, 1.0)).xz;
    vWakeUV = uWakeExtent > 0.0 ? (flatXZ - uWakeCenter) / uWakeExtent + 0.5 : vec2(-1.0);
    if (uWakeExtent > 0.0) {
      vec2 e = abs(vWakeUV - 0.5);
      float wf = 1.0 - smoothstep(0.4, 0.5, max(e.x, e.y));
      // The free surface the simulation moves (height plus the hull's
      // pressure term), so the sea meets the hull at its waterline rather
      // than sagging away from it. Inside the hull outline the pressure term
      // grows with the draft (a metre and a half on the tug), which would
      // lift the hidden water through a low deck, so only its first part,
      // the bit that matters at the hull's edge, is drawn.
      vec4 wk = textureLod(uWake, vWakeUV, 0.0);
      d.y += (wk.r + uWakeGain * min(wk.a, WAKE_EDGE)) * wf;
    }
    vec4 world = modelMatrix * vec4(position + d, 1.0);
    vLocal = p;
    vWorld = world.xyz;
    vHeight = d.y;
    vShelter = sh;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const fragmentShader = /* glsl */ `
  #define PI2 6.283185307
  uniform sampler2D uX0;          // FFT cascades (water/fft.js): X = Dx, h, Dz, dDx/dz
  uniform sampler2D uX1;
  uniform sampler2D uD0;          // D = dh/dx, dh/dz, dDx/dx, dDz/dz
  uniform sampler2D uD1;
  uniform sampler2D uD2;
  uniform vec3 uCL;
  uniform vec2 uCOff0;
  uniform vec2 uCOff1;
  uniform vec2 uCOff2;
  uniform vec3 uCShel;
  uniform sampler2D uHist0;       // the squeeze a while ago (two big cascades)
  uniform sampler2D uHist1;
  uniform sampler2D uHist2;
  uniform vec4 uDetail[ND];
  uniform float uDetailPhase[ND];

  uniform samplerCube uEnv;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uDeepColor;
  uniform vec3 uScatterColor;
  uniform float uSigHeight;
  uniform float uFoamAmount;
  uniform float uFoamThreshold;
  uniform float uFoamWidth;
  uniform vec2 uWindDir;          // where the waves run (downwind)
  uniform float uBreaking;        // 0 breeze .. 1 gale
  uniform vec3 uFoamTau;          // how long ago each of uHist0..2 was taken (s)
  uniform float uFoamLife;        // how fast their foam fades (s)
  uniform vec2 uNoiseOffset;
  uniform float uFogDensity;
  uniform sampler2D uShelter;     // G: distance to the shore / 1020 m (shelter map)
  uniform vec2 uShelterOffset;
  uniform vec2 uShelterInvSize;
  uniform sampler2D uDepth;       // R sqrt(depth / MAX_DEPTH), G murk (water/bathy.js)
  uniform vec2 uDepthOffset;      // mesh origin minus depth-map corner (m)
  uniform vec2 uDepthInvSize;
  uniform vec3 uMurkyDeep;        // Florida inshore water: greener, cloudier
  uniform vec3 uMurkyScatter;
  uniform vec3 uKClear;           // light lost per metre of water, per channel
  uniform vec3 uKMurky;
  uniform vec3 uSand;             // sea-bed reflectance
  uniform vec3 uGrass;
  uniform float uBedGain;
  uniform vec3 uSilt;             // light thrown back by silt in murky water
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
  uniform vec2 uGustOffset;       // mesh origin, wrapped to 16 km (pattern space)
  uniform vec2 uGustDrift;        // gust patches drifting downwind (cells)
  uniform sampler2D uWake;
  uniform float uWakeExtent;
  uniform float uWakeTexel;       // 1 / texels across
  uniform float uWakeGain;
  uniform sampler2D uAer;         // the wake's bubble layer: R cloud, G fresh churn
  uniform vec2 uWakeAnchor;       // patch centre from the pattern origin (m)
  uniform float uBoilScale;       // size of the boils behind the screws (m)
  uniform float uTime;
  #define WAKE_EDGE 0.6

  varying vec2 vLocal;
  varying vec3 vWorld;
  varying float vHeight;
  varying float vShelter;
  varying vec2 vWakeUV;

  // Periodic value noise (period 256 cells) so the pattern never jumps as
  // the mesh re-centres.
  float hash(vec2 p) {
    p = mod(p, 256.0);
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  // Cells for foam and boils: distance to the nearest and second nearest of
  // a jittered grid of points that wander with t, and the offset from the
  // nearest one. Foam gathers along the cell edges (F2 - F1 small), the way
  // bubbles crowd into a lacy net; boils are the domes in between.
  vec2 hash2(vec2 p) {
    p = mod(p, 1024.0);
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }
  vec4 cells(vec2 p, float t) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    float d1 = 8.0, d2 = 8.0;
    vec2 o1 = vec2(0.0);
    for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 h = hash2(i + g);
      vec2 pt = g + 0.5 + 0.4 * sin(t + 6.2831 * h) - f;
      float d = dot(pt, pt);
      if (d < d1) { d2 = d1; d1 = d; o1 = pt; }
      else if (d < d2) d2 = d;
    }
    return vec4(sqrt(d1), sqrt(d2), -o1);
  }

  // The squeeze (a, b, c) in cascade c of a history copy at tile position
  // uv (periodic), bilinear by hand: the two cascades sit side by side.
  vec3 histAt(sampler2D t, vec2 uv, int c) {
    vec2 f = fract(uv) * ${FFT_N}.0;
    vec2 i0 = floor(f);
    vec2 w = f - i0;
    ivec2 a = ivec2(i0) & ${FFT_N - 1};
    ivec2 b = (a + 1) & ${FFT_N - 1};
    int o = c * ${FFT_N};
    vec3 v00 = texelFetch(t, ivec2(o + a.x, a.y), 0).xyz;
    vec3 v10 = texelFetch(t, ivec2(o + b.x, a.y), 0).xyz;
    vec3 v01 = texelFetch(t, ivec2(o + a.x, b.y), 0).xyz;
    vec3 v11 = texelFetch(t, ivec2(o + b.x, b.y), 0).xyz;
    return mix(mix(v00, v10, w.x), mix(v01, v11, w.x), w.y);
  }
  float histJ(sampler2D t, vec2 uv0, vec2 uv1, vec3 shc) {
    vec3 q = histAt(t, uv0, 0) * shc.x + histAt(t, uv1, 1) * shc.y;
    return (1.0 + q.x) * (1.0 + q.y) - q.z * q.z;
  }

  void main() {
    float fw = length(fwidth(vLocal)); // metres covered by one pixel

    // Slopes, foam and bubbles from the boat's own wake.
    float wakeFoam = 0.0;
    float aer = 0.0;   // bubble cloud under the surface
    float boil = 0.0;  // fresh churn behind the screws
    vec2 wakeN = vec2(0.0);
    vec2 wp = vec2(0.0); // metres, fixed to the water (pattern space)
    if (uWakeExtent > 0.0) {
      vec2 e = abs(vWakeUV - 0.5);
      float wf = 1.0 - smoothstep(0.4, 0.5, max(e.x, e.y));
      if (wf > 0.0) {
        float cellM = uWakeExtent * uWakeTexel;
        vec2 g = vec2(1.0, uWakeGain);
        vec2 cap = vec2(1e9, WAKE_EDGE);
        float hx0 = dot(min(texture(uWake, vWakeUV - vec2(uWakeTexel, 0.0)).ra, cap), g);
        float hx1 = dot(min(texture(uWake, vWakeUV + vec2(uWakeTexel, 0.0)).ra, cap), g);
        float hz0 = dot(min(texture(uWake, vWakeUV - vec2(0.0, uWakeTexel)).ra, cap), g);
        float hz1 = dot(min(texture(uWake, vWakeUV + vec2(0.0, uWakeTexel)).ra, cap), g);
        wakeN = -vec2(hx1 - hx0, hz1 - hz0) / (2.0 * cellM) * wf;
        wakeFoam = texture(uWake, vWakeUV).b * wf;
        vec2 ab = texture(uAer, vWakeUV).rg * wf;
        aer = ab.x;
        boil = ab.y;
        wp = (vWakeUV - 0.5) * uWakeExtent + uWakeAnchor;
      }
    }
    // Turbulence and bubbles flatten the finest ripples: churned water looks
    // glassy next to the sea around it.
    float slick = smoothstep(0.02, 0.5, boil + 0.5 * aer);
    // Gusts: cat's-paw patches of rougher water drifting downwind, with
    // calmer, glassier water between them, so the chop is never even.
    vec2 gq = (vLocal + uGustOffset) / 32.0 + uGustDrift;
    float gust = vnoise(gq) * 0.65 + vnoise(gq * 2.0 + 5.0) * 0.35;
    float rough = mix(0.45, 1.3, smoothstep(0.25, 0.75, gust));
    // Bend the ripple crests so they never line up into even stripes.
    vec2 wq = (vLocal + uNoiseOffset) * 0.5;
    vec2 dw = (vec2(vnoise(wq + 3.0), vnoise(wq + 11.0)) - 0.5) * 1.5
            + (vec2(vnoise(wq * 4.0 + 7.0), vnoise(wq * 4.0 + 19.0)) - 0.5) * 0.5;
    // Slopes and squeeze of the FFT surface, from all three cascades (the
    // mipmaps fade out the waves too fine for this pixel). The squeeze that
    // makes whitecaps comes from the two big ones, the waves that break.
    float ht = 0.5 / ${FFT_N}.0;
    vec2 cuv0 = (vLocal + uCOff0) / uCL.x;
    vec2 cuv1 = (vLocal + uCOff1) / uCL.y;
    vec2 cuv2 = (vLocal + uCOff2) / uCL.z;
    vec3 shc = vShelter + (1.0 - vShelter) * uCShel;
    vec4 D0 = texture(uD0, cuv0 + ht) * shc.x;
    vec4 D1 = texture(uD1, cuv1 + ht) * shc.y;
    vec4 D2 = texture(uD2, cuv2 + ht) * shc.z;
    float c01 = texture(uX0, cuv0 + ht).w * shc.x + texture(uX1, cuv1 + ht).w * shc.y;
    float a01 = D0.z + D1.z;
    float b01 = D0.w + D1.w;
    vec2 slope = D0.xy + D1.xy + D2.xy;
    // Slope of the displaced surface: the sideways squeeze steepens crests.
    vec3 n = vec3(-slope.x / max(1.0 + a01 + D2.z, 0.25), 1.0, -slope.y / max(1.0 + b01 + D2.w, 0.25));
    for (int i = 0; i < ND; i++) {
      vec4 w = uDetail[i];
      float L = PI2 / w.z;
      float fade = 1.0 - smoothstep(0.15 * L, 0.5 * L, fw);
      float kA = w.z * w.w * fade * (1.0 - 0.75 * slick) * rough;
      float f = w.z * dot(w.xy, vLocal + dw * min(1.0, 2.0 / L)) + uDetailPhase[i];
      float c = cos(f);
      n.x -= w.x * kA * c;
      n.z -= w.y * kA * c;
    }
    n.xz += wakeN;
    // Boils: water welling up behind the screws in smooth domes that spread
    // and roll over each other.
    vec4 bc = vec4(1.0);
    if (boil > 0.01) {
      vec2 bw = vec2(vnoise(wp * 0.3 + 1.0), vnoise(wp * 0.3 + 8.0)) - 0.5;
      bc = cells(wp / uBoilScale + bw * 1.4, uTime * 1.3);
      float k = boil * 0.16 * smoothstep(0.0, 0.5, bc.x) * smoothstep(0.0, 0.12, bc.y - bc.x);
      n.xz += bc.zw * k;
    }
    n = normalize(n);
    float J = (1.0 + a01) * (1.0 + b01) - c01 * c01; // < 1 where the surface is compressed (crests)

    vec3 toCam = cameraPosition - vWorld;
    float dist = length(toCam);
    vec3 V = toCam / dist;

    // Far away, many waves average out inside a pixel: calm the normal.
    n = normalize(mix(n, vec3(0.0, 1.0, 0.0), smoothstep(800.0, 20000.0, dist) * 0.6));

    float NdV = clamp(dot(n, V), 0.0, 1.0);
    float F = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);

    vec3 R = reflect(-V, n);
    vec3 skyAmb = textureLod(uEnv, vec3(0.0, 1.0, 0.0), 7.0).rgb;

    vec3 L = uSunDir;
    float sunUp = smoothstep(-0.05, 0.1, L.y);
    float diffuse = max(dot(n, L), 0.0);

    // Water body: deep colour lit by sky, plus light scattered through the
    // thin tops of waves when looking toward the sun.
    float h01 = clamp(vHeight / (uSigHeight + 0.05) + 0.5, 0.0, 1.0);
    // Thin water: the tops of the waves, thinnest where they are steep and
    // squeezed into a crest. Light comes through them (most of all with the
    // sun behind the wave) and turns them a clear green.
    float steep = clamp(1.0 - n.y * n.y, 0.0, 1.0);
    float thin = h01 * h01 * (0.35 + 0.65 * smoothstep(0.02, 0.25, steep)) * (0.6 + 0.4 * clamp((1.0 - J) * 2.0, 0.0, 1.0));
    vec3 lt = normalize(L + n * 0.4);
    float sss = pow(clamp(dot(V, -lt), 0.0, 1.0), 3.0) * thin * sunUp;
    vec3 light = skyAmb + uSunColor * max(L.y, 0.0) * 0.12;
    // The sea bed shows through shallow water. Water swallows red light
    // within a few metres, green over tens and blue last, so white sand
    // under a metre or two looks pale aqua, under five turquoise, under
    // fifteen blue, and past thirty the bottom is gone. Light crosses the
    // water twice, down from the sky and back up along the (refracted)
    // view ray. Seagrass lies over the sand in dark patches.
    vec2 dm = texture(uDepth, (vLocal + uDepthOffset) * uDepthInvSize).rg;
    float depth = dm.r * dm.r * MAX_DEPTH;
    // Where the chart says the water by the shore is shallow, it shoals
    // onto the beach (about 1 in 25); dredged cuts and deep docks keep
    // their depth.
    vec2 su = (vLocal + uShelterOffset) * uShelterInvSize;
    bool inShelter = su.x > 0.0 && su.y > 0.0 && su.x < 1.0 && su.y < 1.0;
    float shoreM = inShelter ? texture(uShelter, su).g * 1020.0 : 1020.0;
    depth = mix(depth, min(depth, 0.25 + shoreM / 25.0), smoothstep(12.0, 5.0, depth));
    float murk = dm.g;
    vec3 K = mix(uKClear, uKMurky, murk);
    float cosT = sqrt(1.0 - (1.0 - NdV * NdV) / 1.77); // view ray under the surface
    vec3 T = exp(-K * depth * (1.0 + 1.0 / cosT));
    vec2 bq = (vLocal + uGustOffset) / 64.0;
    float patches = vnoise(bq) * 0.6 + vnoise(bq * 3.0 + 9.0) * 0.4;
    float grass = smoothstep(0.5, 0.72, patches) * (0.45 + 0.4 * murk);
    vec3 bed = mix(uSand, uGrass, grass) * (0.85 + 0.3 * vnoise(bq * 9.0 + 2.0));

    vec3 deepC = mix(uDeepColor, uMurkyDeep, murk);
    vec3 scatC = mix(uScatterColor, uMurkyScatter, murk);
    vec3 body = deepC * light;
    vec3 crestTint = scatC * vec3(0.8, 1.25, 0.95); // a touch greener than the body
    body += scatC * light * (0.12 + 0.5 * h01 * h01) + crestTint * (light * thin * 0.45 + uSunColor * sss * 1.1);
    vec3 lightIn = light + uSunColor * max(L.y, 0.0) * 0.35;
    body = body * (1.0 - T) + bed * uBedGain * T * lightIn;
    // Silt the tide stirs up makes murky water milky green, in big patches.
    body += uSilt * murk * (0.55 + 0.9 * smoothstep(0.3, 0.75, patches)) * lightIn;

    // Hulls under the surface show through, bent a little by the waves and
    // fading with the light's path through the water, red first.
    if (uUnderOn > 0.5) {
      vec2 suv = gl_FragCoord.xy / uScreen;
      float wz = viewDepth(gl_FragCoord.z);
      vec2 ruv = suv + n.xz * (0.03 / (1.0 + dist * 0.01));
      float sd = texture(uUnderDepth, ruv).r;
      if (sd >= 1.0 || viewDepth(sd) < wz) {
        ruv = suv;
        sd = texture(uUnderDepth, suv).r;
      }
      if (sd < 1.0) {
        float hz = viewDepth(sd);
        if (hz > wz) {
          float path = (hz - wz) * dist / wz;
          vec3 Th = exp(-K * path * 1.6);
          body = body * (1.0 - Th) + texture(uUnder, ruv).rgb * Th;
        }
      }
    }

    // The bubble cloud: light bounces around the bubbles instead of sinking
    // into the deep, so churned water glows turquoise, paling toward milky
    // aqua where it is thick. It sits under the surface, so the sky's
    // reflection and the sun's glitter still lie over it (it stays see-
    // through), and it is patchy, in drifting plumes.
    float cloudIn = aer * 1.5 + boil * 1.2 + clamp(wakeFoam, 0.0, 1.0) * 0.5;
    if (cloudIn > 0.003) {
      // Plumes: domain-warped noise, so the edges come out ragged and the
      // inside lumpy rather than an even glow.
      vec2 pw = wp * 0.14 + vec2(vnoise(wp * 0.07 + 4.0), vnoise(wp * 0.07 + 9.0)) * 1.6;
      float plume = vnoise(pw) * 0.6 + vnoise(pw * 2.7 + vec2(3.0, 2.0 * sin(uTime * 0.04))) * 0.4;
      float cloud = 1.0 - exp(-cloudIn * (0.15 + 1.9 * plume * plume));
      float lit = max(L.y, 0.0);
      vec3 tint = scatC + vec3(0.0, 0.015, 0.06); // a touch bluer than the wave tops
      vec3 bubbleCol = tint * (light * 2.3 + uSunColor * lit * 0.8) + light * 0.02;
      vec3 milky = vec3(0.5, 0.75, 0.8) * (skyAmb * 0.8 + uSunColor * lit * 0.18);
      bubbleCol = mix(bubbleCol, milky, smoothstep(0.55, 0.95, cloud) * 0.3);
      // Upwelling centres of the boils are the brightest.
      bubbleCol *= 1.0 + 0.4 * boil * (1.0 - smoothstep(0.0, 0.7, bc.x));
      body = mix(body, bubbleCol, cloud * 0.75);
    }

    // Sun glitter: Blinn-Phong that gets rougher with distance.
    vec3 H = normalize(L + V);
    float shin = mix(900.0, 120.0, smoothstep(10.0, 4000.0, dist));
    float specF = 0.02 + 0.98 * pow(1.0 - clamp(dot(H, V), 0.0, 1.0), 5.0);
    vec3 spec = uSunColor * pow(max(dot(n, H), 0.0), shin) * (shin + 8.0) / 25.0 * specF * sunUp;

    // Reflection: sky above the horizon; rays bent downward hit the back of
    // the next wave, so they pick up dark water instead of bright sky.
    vec3 refl = texture(uEnv, normalize(vec3(R.x, max(R.y, 0.0) + 0.01, R.z))).rgb;
    refl = mix(refl, body * 1.5, smoothstep(0.0, -0.15, R.y));
    vec3 col = mix(body, refl, F) + spec;

    // Whitecaps. A crest breaks where the surface is squeezed hardest (J
    // low), and not along its whole length at once: it goes in stretches,
    // tens of metres long. The foam it throws stays on the water while the
    // wave runs on, so it trails behind the crest over the back of the wave,
    // thinning into lace and streaks as it ages. To find it, look back in
    // time at this very spot: a few seconds ago, was a crest breaking here?
    // (The waves are known exactly at any time, so this is just the phases
    // run back by w * tau.)
    vec2 wd = uWindDir;
    vec2 gp = vLocal + uGustOffset;            // metres, fixed to the sea
    float along = dot(gp, wd);
    float across = dot(gp, vec2(-wd.y, wd.x));
    float seg = vnoise(vec2(across / 22.0, along / 7.0)) * 0.7 + vnoise(vec2(across / 9.0, along / 3.0) + 7.0) * 0.3;
    float segMask = smoothstep(0.62 - 0.32 * uBreaking, 0.82 - 0.3 * uBreaking, seg);
    // Ragged edges: the breaking threshold wanders a little from metre to
    // metre, so a patch's outline is torn rather than a smooth blob.
    float rag = vnoise(gp * 0.7) * 0.6 + vnoise(gp * 2.1 + 9.0) * 0.4;
    float thr = uFoamThreshold + (rag - 0.5) * uFoamWidth * 3.0;
    float brk0 = smoothstep(thr, thr - uFoamWidth, J) * segMask;
    float resid = 0.0; // foam left by crests that broke here a while ago
    float age = 0.0;
    if (uFoamThreshold > -0.5 && dist < 4000.0) {
      // (Copies of the squeeze kept a moment ago, at this spot of water.)
      float jh[3];
      jh[0] = histJ(uHist0, cuv0, cuv1, shc);
      jh[1] = histJ(uHist1, cuv0, cuv1, shc);
      jh[2] = histJ(uHist2, cuv0, cuv1, shc);
      for (int h = 0; h < 3; h++) {
        float tau = uFoamTau[h];
        // (Soft-edged: the foam a crest leaves thins out toward its edges.)
        float bh = smoothstep(thr + uFoamWidth * 2.0, thr - uFoamWidth, jh[h]) * exp(-tau / uFoamLife);
        if (bh > resid) {
          resid = bh;
          age = tau;
        }
      }
      resid = pow(resid, 0.7) * segMask;
    }
    // Gale: foam blown into long, thin streaks down the wind (Beaufort 8
    // and up), wavering and broken, thickest where crests have just broken.
    float wob = (vnoise(vec2(across / 25.0, along / 40.0)) - 0.5) * 14.0;
    float ridge = 1.0 - abs(vnoise(vec2((across + wob) / 5.0, along / 45.0)) * 2.0 - 1.0);
    float lines = smoothstep(0.9, 0.985, ridge);
    // In stretches tens of metres long, here and there, not ruled across the sea.
    float lineBreak = smoothstep(0.55, 0.8, vnoise(vec2(across / 18.0, along / 14.0) + 21.0));
    float windrow = lines * lineBreak * smoothstep(0.6, 1.0, uBreaking) * (0.3 + 0.7 * clamp(resid * 3.0, 0.0, 1.0));

    resid = max(resid, windrow * 0.7);
    float whiteAmt = max(brk0, resid);
    if (whiteAmt > 0.002) {
      vec2 fp = gp;
      // Under and around any foam the water is full of bubbles, which turns
      // it pale turquoise: a soft halo, so a patch never has a cut-out edge.
      float halo = smoothstep(0.0, 0.7, whiteAmt);
      col = mix(col, scatC * 2.2 + skyAmb * 0.12, halo * 0.35 * uFoamAmount);
      // Fresh: the tumbling white mass on the crest, lumpy, fraying at the
      // edges into fine bubbles rather than ending in a line.
      vec2 warp = vec2(vnoise(fp * 0.19), vnoise(fp * 0.19 + 17.0)) - 0.5;
      float lump = vnoise(fp * 0.9 + warp * 2.0) * 0.5 + vnoise(fp * 2.3 + warp) * 0.3 + vnoise(fp * 6.0 + warp * 3.0) * 0.2;
      float fine = vnoise(fp * 4.5 + warp * 4.0) * 0.6 + vnoise(fp * 11.0) * 0.4;
      float freshCov = smoothstep(0.0, 0.35, brk0 * 1.2 - (1.0 - lump) * 0.5 - (1.0 - fine) * 0.25 + 0.2);
      // Old: marbled streaks drawn out downwind, which open up into lace
      // and thin away as the foam ages, the water showing through.
      float ageF = clamp(age / max(uFoamTau.z, 0.1), 0.0, 1.0);
      vec2 sp = vec2(across, along * 0.35);
      vec2 sw = vec2(vnoise(sp * 0.15), vnoise(sp * 0.15 + 17.0)) - 0.5;
      float m1 = 1.0 - abs(vnoise(sp * 0.35 + sw * 3.0) * 2.0 - 1.0);
      float m2 = 1.0 - abs(vnoise(sp * 0.9 + sw * 2.0 + 5.0) * 2.0 - 1.0);
      float marb = m1 * 0.5 + m2 * 0.3 + fine * 0.2 + vnoise(fp * 0.25 + 3.0) * 0.2;
      float th = 1.05 - 0.75 * clamp(resid, 0.0, 1.0);
      float lace = smoothstep(th - 0.06, th + 0.22, marb);
      lace *= (0.85 - 0.45 * ageF) * smoothstep(0.0, 0.25, resid);
      float wc = max(freshCov, lace);
      // Close up, even thick foam is not a sheet of snow: it is heaped
      // bubbles, brighter and duller in clumps, with the water showing
      // through where it is thinnest.
      float nearF = 1.0 - smoothstep(0.03, 0.2, fw);
      float bub = vnoise(fp * 3.0 + warp * 3.0) * 0.5 + vnoise(fp * 7.5 + 4.0) * 0.3 + vnoise(fp * 17.0 + 9.0) * 0.2;
      wc *= mix(1.0, smoothstep(0.12, 0.55, bub + wc * 0.3 - 0.12), nearF * 0.75);
      // Far away the pattern is finer than a pixel: just a light veil.
      wc = mix(wc, whiteAmt * 0.4, smoothstep(0.4, 4.0, fw));
      wc *= uFoamAmount;
      // Lit like the heaped bubbles it is, sunlit tops bright, hollows
      // in cool sky-blue shade.
      vec3 wcol = vec3(0.95, 0.97, 0.98) * (skyAmb * 1.05 + uSunColor * max(L.y, 0.0) * (0.12 + 0.35 * diffuse));
      wcol *= mix(vec3(0.8, 0.88, 0.94), vec3(1.04), smoothstep(0.2, 0.75, lump * 0.6 + fine * 0.2 + marb * 0.2));
      wcol *= mix(1.0, 0.8 + 0.3 * bub, nearF);
      col = mix(col, wcol, clamp(wc, 0.0, 1.0));
    }
    vec3 foamCol = vec3(0.92) * (skyAmb * 1.1 + uSunColor * (0.15 + 0.85 * diffuse) * max(L.y, 0.0) * 0.25);

    // Wake foam: white on top of the bubble cloud, in marbled streaks that
    // are solid where the churn is fresh and break into thinner, lacier
    // threads as it ages. Thin foam lets the water show through.
    if (wakeFoam > 0.002 || boil > 0.01) {
      // Fresh churn behind the screws is white at the top too.
      float wfm = clamp(max(wakeFoam, boil * 0.8), 0.0, 1.0);
      vec2 warp = vec2(vnoise(wp * 0.21), vnoise(wp * 0.21 + 17.0)) - 0.5;
      // Marbling: sinuous ridges (folded noise) where foam gathers first,
      // spreading to cover more as the churn is denser.
      float m1 = 1.0 - abs(vnoise(wp * 0.3 + warp * 2.5) * 2.0 - 1.0);
      float m2 = 1.0 - abs(vnoise(wp * 0.85 + warp * 1.5 + 5.0) * 2.0 - 1.0);
      float coarse = vnoise(wp * 0.35 + 5.0) * 0.6 + vnoise(wp * 0.9 + 2.0) * 0.4;
      float cover = (m1 * 0.6 + m2 * 0.4) * 0.8 + coarse * 0.35;
      float th = 1.0 - 0.85 * wfm;
      float surf = smoothstep(th, th + 0.2, cover);
      // Inside the streaks: a net of bubbles with the water showing through
      // the holes, which close up as the foam thickens.
      // Two sizes of cell, and only some of them open, so it never settles
      // into an even honeycomb; even thick foam keeps a few holes.
      vec4 lc = cells(wp * 1.6 + warp * 2.5 + 13.0, uTime * 0.15);
      vec4 lc2 = cells(wp * 3.7 + warp * 1.5 + 31.0, uTime * 0.25);
      float hole1 = smoothstep(0.12, 0.6, lc.y - lc.x) * smoothstep(0.45, 0.8, vnoise(wp * 0.6 + 21.0));
      float hole2 = smoothstep(0.1, 0.35, lc2.y - lc2.x) * smoothstep(0.3, 0.65, vnoise(wp * 1.1 + 41.0));
      float openness = mix(0.6, 0.15, smoothstep(0.4, 0.9, wfm));
      surf *= 1.0 - max(hole1, hole2) * openness;
      surf *= 0.6 + 0.4 * wfm; // thin foam is see-through
      // Fresh, dense churn: nearly solid, but still bubbly and torn.
      float fine = vnoise(wp * 2.5 + vec2(0.0, uTime * 0.7)) * 0.5 + vnoise(wp * 5.3 - vec2(uTime * 0.9, 0.0)) * 0.5;
      surf = max(surf, smoothstep(0.75, 1.0, wfm) * smoothstep(0.3, 0.7, fine * 0.7 + coarse * 0.5) * (1.0 - max(hole1, hole2) * 0.3));
      // Lumpy: heaps of foam catch the light, hollows sit in shade.
      // Folds and hollows sit in cool blue-grey shade.
      foamCol *= mix(vec3(0.7, 0.8, 0.9), vec3(1.08), smoothstep(0.25, 0.8, fine * 0.6 + coarse * 0.4));
      surf = mix(surf, wfm * 0.5, smoothstep(0.3, 3.0, fw));
      col = mix(col, foamCol, clamp(surf, 0.0, 1.0));
    }

    // Haze toward the horizon, matched to the sky's own horizon colour.
    vec3 fogDir = normalize(vec3(-V.x, 0.02, -V.z));
    vec3 fogCol = textureLod(uEnv, fogDir, 2.0).rgb;
    float fogF = 1.0 - exp(-pow(dist * uFogDensity, 1.3));
    col = mix(col, fogCol, fogF);

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// --- Ocean -------------------------------------------------------------------

export const DEFAULT_SEA = {
  windSpeed: 18 * 0.514444, // m/s (18 kt, Beaufort 5)
  windFrom: 230, // degrees, compass
  heightScale: 1.0,
  choppiness: 0.75,
  swellHeight: 1.2, // m
  swellPeriod: 11, // s
  swellFrom: 260,
  foam: 1.0,
};

export class Ocean {
  constructor(envMap) {
    this.params = { ...DEFAULT_SEA };
    this.time = 0;

    const rand = mulberry32(42);
    this.fft = new FFTWaves();
    this.detailPhaseAcc = Float64Array.from({ length: NUM_DETAIL }, () => rand() * TAU);

    const { geo, inner } = buildGrid({});
    this.snap = inner;

    this.uniforms = {
      uX0: { value: null },
      uX1: { value: null },
      uX2: { value: null },
      uD0: { value: null },
      uD1: { value: null },
      uD2: { value: null },
      uCL: { value: new THREE.Vector3(1000, 163, 26) },
      uCOff0: { value: new THREE.Vector2() },
      uCOff1: { value: new THREE.Vector2() },
      uCOff2: { value: new THREE.Vector2() },
      uCShel: { value: new THREE.Vector3() },
      uHist0: { value: null },
      uHist1: { value: null },
      uHist2: { value: null },
      uDetail: { value: Array.from({ length: NUM_DETAIL }, () => new THREE.Vector4()) },
      uDetailPhase: { value: new Float32Array(NUM_DETAIL) },
      uEnv: { value: envMap },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color(1, 1, 1) },
      uDeepColor: { value: new THREE.Color(0.012, 0.045, 0.075) },
      uScatterColor: { value: new THREE.Color(0.02, 0.2, 0.17) },
      uSigHeight: { value: 1 },
      uFoamAmount: { value: 1 },
      uFoamThreshold: { value: 0.5 },
      uFoamWidth: { value: 0.2 },
      uWindDir: { value: new THREE.Vector2(1, 0) },
      uBreaking: { value: 0 },
      uFoamTau: { value: new THREE.Vector3(1, 2, 4) },
      uFoamLife: { value: 4 },
      uNoiseOffset: { value: new THREE.Vector2() },
      uDepth: { value: null },
      uDepthOffset: { value: new THREE.Vector2() },
      uDepthInvSize: { value: new THREE.Vector2(1, 1) },
      uMurkyDeep: { value: new THREE.Color(0.01, 0.06, 0.06) },
      uMurkyScatter: { value: new THREE.Color(0.025, 0.2, 0.15) },
      // Diffuse attenuation (1/m) for red, green, blue: the Bahamas banks
      // are some of the clearest water anywhere; Biscayne Bay much less so.
      uKClear: { value: new THREE.Vector3(0.38, 0.06, 0.025) },
      uKMurky: { value: new THREE.Vector3(0.6, 0.22, 0.3) },
      uSand: { value: new THREE.Color(0.78, 0.75, 0.64) }, // white aragonite sand
      uGrass: { value: new THREE.Color(0.06, 0.08, 0.035) },
      uBedGain: { value: 0.42 },
      uSilt: { value: new THREE.Color(0.007, 0.045, 0.04) },
      uUnderOn: { value: 0 },
      uUnder: { value: null },
      uUnderDepth: { value: null },
      uScreen: { value: new THREE.Vector2(1, 1) },
      uCamNear: { value: 0.1 },
      uCamFar: { value: 1e5 },
      uLocalDeep: { value: new THREE.Color() }, // the colours where the camera is (bow wave strips)
      uLocalScatter: { value: new THREE.Color() },
      uLocalGlow: { value: new THREE.Color() },
      uLocalK: { value: new THREE.Vector3(0.4, 0.06, 0.03) },
      uGustOffset: { value: new THREE.Vector2() },
      uGustDrift: { value: new THREE.Vector2() },
      uFogDensity: { value: 4.5e-5 },
      uShelter: { value: null },
      uShelterOffset: { value: new THREE.Vector2() },
      uShelterInvSize: { value: new THREE.Vector2(1, 1) },
      uWake: { value: null },
      uAer: { value: null },
      uWakeAnchor: { value: new THREE.Vector2() },
      uBoilScale: { value: 2 },
      uTime: { value: 0 },
      uWakeGain: { value: 0 },
      uWakeCenter: { value: new THREE.Vector2() },
      uWakeExtent: { value: 0 },
      uWakeTexel: { value: 1 / 512 },
    };
    this.setShelter(null);
    this.setBathymetry(null);
    loadBathymetry()
      .then((b) => this.setBathymetry(b))
      .catch((e) => console.warn('sea-bed depths not loaded:', e));

    this.material = new THREE.ShaderMaterial({
      defines: { ND: NUM_DETAIL, MAX_DEPTH: MAX_DEPTH.toFixed(1) },
      uniforms: this.uniforms,
      vertexShader,
      fragmentShader,
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.meshWorld = { x: 0, z: 0 };

    this.setParams({});
  }

  setParams(changes) {
    Object.assign(this.params, changes);
    const st = this.fft.build(this.params);
    const set = buildWaveSet(this.params, st);
    this.set = set;
    const u = this.uniforms;
    set.detail.forEach((w, i) => u.uDetail.value[i].set(w.dx, w.dz, w.k, w.A));
    u.uCL.value.set(st.L[0], st.L[1], st.L[2]);
    // Breakwaters stop the long waves; short chop rebuilds behind them.
    const kc = this.fft.kc;
    this.shelK = kc.map((k) => Math.min(Math.max((1.5 * k) / TAU, 0), 0.6));
    u.uCShel.value.set(this.shelK[0], this.shelK[1], this.shelK[2]);
    u.uSigHeight.value = set.sigHeight;
    u.uFoamAmount.value = this.params.foam;
    u.uFoamThreshold.value = set.foamThreshold;
    u.uFoamWidth.value = set.foamWidth;
    u.uWindDir.value.set(set.windDir.x, set.windDir.z);
    u.uBreaking.value = set.breaking;
    u.uFoamLife.value = set.foamLife;
    // Look back about this far for crests that broke here.
    const tp = set.peakPeriod;
    this.foamLags = [tp * 0.15, tp * 0.35, tp * 0.6];
  }

  /** The GPU work for the waves needs the renderer (main.js hands it over). */
  setRenderer(renderer) {
    this.fft.setRenderer(renderer);
    const o = this.fft.out.textures;
    const u = this.uniforms;
    u.uX0.value = o[0];
    u.uD0.value = o[1];
    u.uX1.value = o[2];
    u.uD1.value = o[3];
    u.uX2.value = o[4];
    u.uD2.value = o[5];
  }

  /** Advance time and re-centre the surface under the camera. */
  update(dt, camera, origin) {
    this.uniforms.uTime.value = (this.uniforms.uTime.value + dt) % (100 * Math.PI); // every animation below repeats over this
    this.time += dt;
    const { detail } = this.set;
    // The waves at this moment (GPU), and copies for the CPU.
    this.fft.update(this.time, this.set.peakPeriod);
    const u = this.uniforms;
    const ht = this._ht || (this._ht = [null, null, null]);
    const ha = this._ha || (this._ha = [0, 0, 0]);
    this.fft.history(this.time, this.foamLags, ht, ha);
    u.uHist0.value = ht[0];
    u.uHist1.value = ht[1];
    u.uHist2.value = ht[2];
    u.uFoamTau.value.set(ha[0], ha[1], ha[2]);
    for (let i = 0; i < NUM_DETAIL; i++) {
      this.detailPhaseAcc[i] = (this.detailPhaseAcc[i] - detail[i].w * dt) % TAU;
    }

    // Snap to the finest grid cell so nearby vertices never swim.
    const s = this.snap;
    this.mesh.position.set(Math.round(camera.position.x / s) * s, 0, Math.round(camera.position.z / s) * s);
    const mx = origin.x + this.mesh.position.x;
    const mz = origin.z + this.mesh.position.z;
    this.meshWorld.x = mx;
    this.meshWorld.z = mz;

    const wrap = (v) => ((v % TAU) + TAU) % TAU;
    // The mesh origin within each cascade's tile (doubles here, so the
    // shader only sees small numbers).
    const L = this.fft.L;
    const mod = (v, m) => ((v % m) + m) % m;
    u.uCOff0.value.set(mod(mx, L[0]), mod(mz, L[0]));
    u.uCOff1.value.set(mod(mx, L[1]), mod(mz, L[1]));
    u.uCOff2.value.set(mod(mx, L[2]), mod(mz, L[2]));
    for (let i = 0; i < NUM_DETAIL; i++) {
      const w = detail[i];
      this.uniforms.uDetailPhase.value[i] = wrap(w.k * (w.dx * mx + w.dz * mz) + this.detailPhaseAcc[i]);
    }
    const sm = this.shelter;
    this.uniforms.uShelterOffset.value.set(mx - sm.minX, mz - sm.minZ);
    const bm = this.bathy;
    this.uniforms.uDepthOffset.value.set(mx - bm.minX, mz - bm.minZ);
    const P = 512; // noise period in metres (256 cells of 2 m)
    this.uniforms.uNoiseOffset.value.set(((mx % P) + P) % P, ((mz % P) + P) % P);
    // Gust and sea-bed patterns: 32 m and 64 m cells, so 16 km wraps whole.
    const PG = 16384;
    this.uniforms.uGustOffset.value.set(((mx % PG) + PG) % PG, ((mz % PG) + PG) % PG);
    const ang = Math.atan2(Math.cos((this.params.windFrom * Math.PI) / 180), -Math.sin((this.params.windFrom * Math.PI) / 180));
    const drift = (0.5 * this.params.windSpeed * dt) / 32; // cat's paws run at about half the wind speed
    const gd = this.uniforms.uGustDrift.value;
    gd.set((gd.x - Math.cos(ang) * drift) % 256, (gd.y - Math.sin(ang) * drift) % 256);
    // The water colour where the camera is, for the strips along the hulls:
    // the same mix as the shader, seen from about 50 degrees up.
    this.localColours(mx, mz);
  }

  localColours(x, z) {
    const u = this.uniforms;
    const { depth, murk } = this.seabedAt(x, z);
    const path = depth * 2.2;
    const T = this._T || (this._T = new THREE.Color());
    const K = this._K || (this._K = new THREE.Vector3());
    K.copy(u.uKClear.value).lerp(u.uKMurky.value, murk);
    u.uLocalK.value.copy(K);
    T.setRGB(Math.exp(-K.x * path), Math.exp(-K.y * path), Math.exp(-K.z * path));
    const keep = this._keep || (this._keep = new THREE.Color());
    keep.setRGB(1 - T.r, 1 - T.g, 1 - T.b);
    u.uLocalDeep.value.copy(u.uDeepColor.value).lerp(u.uMurkyDeep.value, murk).multiply(keep);
    u.uLocalScatter.value.copy(u.uScatterColor.value).lerp(u.uMurkyScatter.value, murk).multiply(keep);
    // Bare sand with a little seagrass, on average.
    u.uLocalGlow.value.copy(u.uSand.value).lerp(u.uGrass.value, 0.12 + 0.15 * murk).multiplyScalar(u.uBedGain.value).multiply(T);
    const silt = this._silt || (this._silt = new THREE.Color());
    u.uLocalGlow.value.add(silt.copy(u.uSilt.value).multiplyScalar(murk));
  }

  setSun(dir, color) {
    this.uniforms.uSunDir.value.copy(dir);
    this.uniforms.uSunColor.value.copy(color);
  }

  // --- CPU queries (world coordinates, doubles) ---------------------------

  /**
   * The moment the CPU queries below describe. update() sets it to now; the
   * physics ticks (sim/vessel-sim.js) run a little behind the frame and set
   * their own time here, then put it back. Within the CPU copies' window
   * (a few tenths of a second either side of now).
   */
  setSampleTime(t) {
    this.fft.pick(t);
  }

  /** Displacement of the surface point that started at (x0, z0). */
  displacement(x0, z0, out = { x: 0, y: 0, z: 0 }) {
    const sh = this.shelterAt(x0, z0);
    const k = this.shelK;
    return this.fft.sample(x0, z0, sh + (1 - sh) * k[0], sh + (1 - sh) * k[1], sh + (1 - sh) * k[2], out);
  }

  /**
   * Velocity of the water from the waves at world (x0, z0), `depth` metres
   * below the surface (m/s, { x, y, z }). Each wave moves the water round in
   * an orbit as it passes: forward on the crest, back in the trough, up on
   * the front face, down the back. The orbits shrink with depth (e^-kd), so
   * a deep hull feels mainly the long waves. Taken from how the surface
   * moved between the two CPU copies either side of now.
   */
  orbitalVelocity(x0, z0, depth = 0, out = { x: 0, y: 0, z: 0 }) {
    const sh = this.shelterAt(x0, z0);
    const k = this.shelK;
    return this.fft.sample(x0, z0, sh + (1 - sh) * k[0], sh + (1 - sh) * k[1], sh + (1 - sh) * k[2], out, true, depth);
  }

  /** Surface current (the Gulf Stream) at world (x, z), m/s { x, z }. */
  currentAt(x, z, out = { x: 0, z: 0 }) {
    return currentAt(x, z, this._depthAt || (this._depthAt = (px, pz) => this.seabedAt(px, pz, this._sb || (this._sb = {})).depth), out);
  }

  /**
   * Wave shelter map (from the harbour): data is a W x H Uint8Array where
   * 255 = open sea and 0 = no swell gets in. Row j covers
   * z = minZ + (j + 0.5) * size / H. Outside the map the edge values repeat,
   * same as the GPU's clamp-to-edge.
   */
  /** Hook up a WakeSim (see water/wakesim.js); origin is the floating origin. */
  setWake(sim, origin) {
    this.wake = sim; // the CPU side floats boats on it too (sampleHeight)
    const u = this.uniforms;
    u.uWake.value = sim.texture;
    u.uWakeExtent.value = sim.extent;
    u.uWakeTexel.value = 1 / sim.N;
    u.uWakeGain.value = sim.uniforms.uGain.value;
    u.uWakeCenter.value.set(sim.center.x - origin.x, sim.center.z - origin.z);
    u.uAer.value = sim.aerTexture;
    const P = 8192; // the foam patterns repeat this far apart
    u.uWakeAnchor.value.set((((sim.center.x - sim.anchor.x) % P) + P) % P, (((sim.center.z - sim.anchor.z) % P) + P) % P);
    u.uBoilScale.value = THREE.MathUtils.clamp((sim.vessel?.def.hull.B ?? 6) * 0.22, 0.7, 6);
  }

  /** Stop drawing and floating on the boat's wake (the simulation is off). */
  clearWake() {
    this.wake = null;
    this.uniforms.uWakeExtent.value = 0;
  }

  setShelter(map) {
    if (!map) map = { data: new Uint8Array([255]), w: 1, h: 1, minX: -1e6, minZ: -1e6, sizeX: 2e6, sizeZ: 2e6 };
    this.shelter = map;
    // R: how open the sea is; G: distance to the shore. One texture, as the
    // water shader is short of texture slots.
    const n = map.w * map.h;
    const rg = new Uint8Array(n * 2);
    for (let i = 0; i < n; i++) {
      rg[i * 2] = map.data[i];
      rg[i * 2 + 1] = map.shore ? map.shore[i] : 255;
    }
    const tex = new THREE.DataTexture(rg, map.w, map.h, THREE.RGFormat, THREE.UnsignedByteType);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    this.uniforms.uShelter.value?.dispose?.();
    this.uniforms.uShelter.value = tex;
    this.uniforms.uShelterInvSize.value.set(1 / map.sizeX, 1 / map.sizeZ);
  }

  /** Sea-bed depth (m, capped at MAX_DEPTH) and murk (0..1) at world (x, z). */
  setBathymetry(map) {
    if (!map) {
      map = { tex: new Uint8Array([255, 0]), depths: new Float32Array([MAX_DEPTH]), murk: new Float32Array([0]), w: 1, h: 1, minX: -1e6, minZ: -1e6, sizeX: 2e6, sizeZ: 2e6 };
    }
    this.bathy = map;
    const tex = new THREE.DataTexture(map.tex, map.w, map.h, THREE.RGFormat, THREE.UnsignedByteType);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    this.uniforms.uDepth.value?.dispose?.();
    this.uniforms.uDepth.value = tex;
    this.uniforms.uDepthInvSize.value.set(1 / map.sizeX, 1 / map.sizeZ);
  }

  seabedAt(x, z, out = { depth: 0, murk: 0 }) {
    const m = this.bathy;
    if (m.w === 1) {
      out.depth = MAX_DEPTH;
      out.murk = 0;
      return out;
    }
    const fx = Math.min(Math.max(((x - m.minX) / m.sizeX) * m.w - 0.5, 0), m.w - 1.001);
    const fz = Math.min(Math.max(((z - m.minZ) / m.sizeZ) * m.h - 0.5, 0), m.h - 1.001);
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const k = j * m.w + i;
    const bl = (a) => (a[k] + (a[k + 1] - a[k]) * tx) * (1 - tz) + (a[k + m.w] + (a[k + m.w + 1] - a[k + m.w]) * tx) * tz;
    out.depth = bl(m.depths);
    out.murk = bl(m.murk);
    return out;
  }

  /** Bilinear shelter factor at world (x, z), 0..1. */
  shelterAt(x, z, data) {
    const m = this.shelter;
    if (m.w === 1) return 1;
    const fx = Math.min(Math.max(((x - m.minX) / m.sizeX) * m.w - 0.5, 0), m.w - 1);
    const fz = Math.min(Math.max(((z - m.minZ) / m.sizeZ) * m.h - 0.5, 0), m.h - 1);
    const i = Math.min(Math.floor(fx), m.w - 2);
    const j = Math.min(Math.floor(fz), m.h - 2);
    const tx = fx - i;
    const tz = fz - j;
    const d = data ?? m.data;
    const a = d[j * m.w + i];
    const b = d[j * m.w + i + 1];
    const c = d[(j + 1) * m.w + i];
    const e = d[(j + 1) * m.w + i + 1];
    return ((a + (b - a) * tx) * (1 - tz) + (c + (e - c) * tx) * tz) / 255;
  }

  /**
   * Water height at world (x, z): the waves plus any simulated boat wake.
   * Inverts the waves' sideways (choppy) motion. If `parts` is given, its `wake`
   * is set to the wake's share of the height.
   */
  sampleHeight(x, z, parts) {
    const d = this._d || (this._d = { x: 0, y: 0, z: 0 });
    let x0 = x;
    let z0 = z;
    for (let it = 0; it < 4; it++) {
      this.displacement(x0, z0, d);
      x0 = x - d.x;
      z0 = z - d.z;
    }
    // The drawn surface adds the wake at the point before the sideways
    // motion, so sample it there too.
    const wake = this.wake ? this.wake.sample(x0, z0) : 0;
    if (parts) parts.wake = wake;
    return this.displacement(x0, z0, d).y + wake;
  }

  /** Approximate surface normal at world (x, z), smoothed over `span` metres. */
  sampleNormal(x, z, span = 1, out = new THREE.Vector3()) {
    const hl = this.sampleHeight(x - span, z);
    const hr = this.sampleHeight(x + span, z);
    const hd = this.sampleHeight(x, z - span);
    const hu = this.sampleHeight(x, z + span);
    return out.set(hl - hr, 2 * span, hd - hu).normalize();
  }
}
