import * as THREE from 'three';

// ---------------------------------------------------------------------------
// FFT ocean (after Tessendorf, "Simulating Ocean Water", 2001).
//
// The sea is built the way oceanographers describe it: as a spectrum, the
// energy held by waves of every length and every direction at once, not a
// handful of hand-picked waves. Each wave vector k gets a random amplitude
// and phase whose size follows the spectrum; every frame each of them is
// turned on by its own frequency (deep water: w^2 = g k) and an inverse FFT
// on the GPU adds them all up, 65,536 waves per grid, into heights, the
// sideways motion that sharpens crests and flattens troughs (choppiness),
// slopes for the lighting, and the squeeze of the surface (the Jacobian)
// where crests break.
//
// The spectrum is Pierson-Moskowitz for the wind sea (as before), spread
// around the wind with the Mitsuyasu cos^2s(theta/2) law (long waves keep to
// the wind, short ones fan wide), plus a narrow swell from its own
// direction.
//
// Three cascades, square tiles of different sizes, each holding one band of
// wavelengths, so one sea runs from kilometre swell down to half-metre
// chop without tiling you can see: the big tile carries the long waves,
// the middle one the waves of tens of metres, the small one the short
// chop. Their sizes are not multiples of each other, so the tiles never
// line up. The biggest is sized to hold about eight of the dominant waves.
//
// The boats float on exactly what is drawn: a few times a second the GPU
// also works out the surface for a moment just ahead and copies it back to
// the CPU without waiting; the CPU then reads heights between the two
// copies either side of now.
//
// All wave frequencies are rounded to multiples of 2 pi / 1024 s, so the
// whole sea repeats exactly every 1024 s and the shader's phases stay
// precise however long the sim runs.
// ---------------------------------------------------------------------------

const G = 9.81;
const TAU = Math.PI * 2;
export const FFT_N = 256;
const HALF = FFT_N / 2;
export const NC = 3;
const T_REP = 1024;
const W0 = TAU / T_REP;
const SNAP_DT = 1 / 20; // CPU copies, seconds apart
const SNAP_LEAD = 0.2; // made this far ahead of time
const N_SNAPS = 8;
export const HIST_N = 12; // past copies of the squeeze, for foam
const CPU_W = FFT_N * NC;

function lgamma(x) {
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(TAU) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Normalisation of cos^2s(theta/2) over a full circle. */
function spreadNorm(s) {
  return Math.exp((2 * s - 1) * Math.LN2 + 2 * lgamma(s + 1) - lgamma(2 * s + 1)) / Math.PI;
}

/** Two independent standard normals, fixed for each (cascade, wave vector). */
function gauss2(c, nx, nz, out) {
  let a = (Math.imul(c + 1, 0x9e3779b1) ^ Math.imul(nx + 1000, 0x85ebca77) ^ Math.imul(nz + 3000, 0xc2b2ae3d)) | 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next();
  next();
  const u1 = Math.max(next(), 1e-12);
  const u2 = next();
  const m = Math.sqrt(-2 * Math.log(u1));
  out[0] = m * Math.cos(TAU * u2);
  out[1] = m * Math.sin(TAU * u2);
  return out;
}

// Compass "from" bearing (deg, 0 = north) -> angle of travel in the x/z
// plane (north is -Z, east is +X). Waves travel downwind.
export function travelAngle(fromDeg) {
  const t = (fromDeg * Math.PI) / 180;
  return Math.atan2(Math.cos(t), -Math.sin(t));
}

// --- Shaders ---------------------------------------------------------------

const quadVert = /* glsl */ `
  in vec3 position;
  void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const head = /* glsl */ `
  precision highp float;
  precision highp int;
  precision highp sampler2D;
  vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
  vec2 ci(vec2 a) { return vec2(-a.y, a.x); } // times i
`;

// The spectrum at time t. Each texel packs two complex spectra of real
// fields (F + iG), so one inverse FFT gives two fields: F as the real part,
// G as the imaginary part.
//   o0 = (Dx + i Dz, h + i dh/dx)       o1 = (dh/dz + i dDx/dx, dDz/dz + i dDx/dz)
// SINGLE (the CPU copy) only needs o0 = (Dx + i Dz, h).
const evolveFrag = /* glsl */ `
  ${head}
  uniform sampler2D uH0;   // h0(k), conj(h0(-k))
  uniform vec3 uL;         // tile sizes (m)
  uniform vec3 uChop;      // choppiness of each cascade
  uniform float uU;        // time / repeat period
  uniform float uW0;       // frequency step
  layout(location = 0) out vec4 o0;
  #ifndef SINGLE
  layout(location = 1) out vec4 o1;
  #endif
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    int c = p.x / ${FFT_N};
    int i = p.x - c * ${FFT_N};
    int j = p.y;
    float L = c == 0 ? uL.x : (c == 1 ? uL.y : uL.z);
    float chop = c == 0 ? uChop.x : (c == 1 ? uChop.y : uChop.z);
    vec2 n = vec2(float(i < ${HALF} ? i : i - ${FFT_N}), float(j < ${HALF} ? j : j - ${FFT_N}));
    vec2 kv = n * (6.283185307179586 / L);
    float k = length(kv);
    o0 = vec4(0.0);
    #ifndef SINGLE
    o1 = vec4(0.0);
    #endif
    if (k < 1e-7) return;
    vec4 h0 = texelFetch(uH0, p, 0);
    float m = floor(sqrt(9.81 * k) / uW0);
    float ph = 6.283185307179586 * fract(m * uU);
    vec2 e = vec2(cos(ph), -sin(ph));
    // Runs along +k: h0 e^{-iwt} + conj(h0(-k)) e^{+iwt}
    vec2 h = cmul(h0.xy, e) + cmul(h0.zw, vec2(e.x, -e.y));
    vec2 ih = ci(h);
    // Sideways motion toward the crests: D = i (k/|k|) h
    vec2 Dx = ih * (kv.x / k) * chop;
    vec2 Dz = ih * (kv.y / k) * chop;
    o0.xy = Dx + ci(Dz);
    #ifdef SINGLE
    o0.zw = h;
    #else
    o0.zw = h + ci(ih * kv.x);
    vec2 a = -h * (kv.x * kv.x / k) * chop;
    vec2 b = -h * (kv.y * kv.y / k) * chop;
    vec2 cc = -h * (kv.x * kv.y / k) * chop;
    o1 = vec4(ih * kv.y + ci(a), b + ci(cc));
    #endif
  }
`;

// One radix-2 stage of an inverse Stockham FFT along rows (each 256-texel
// stretch is its own cascade) or columns.
const fftFrag = /* glsl */ `
  ${head}
  uniform sampler2D uIn0;
  uniform sampler2D uIn1;
  uniform int uSub;      // size of the sub-transforms this stage makes
  uniform int uHoriz;
  layout(location = 0) out vec4 o0;
  #ifndef SINGLE
  layout(location = 1) out vec4 o1;
  #endif
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    int idx = uHoriz == 1 ? (p.x & ${FFT_N - 1}) : p.y;
    int hs = uSub >> 1;
    int ev = (idx / uSub) * hs + (idx % hs);
    ivec2 pe = p;
    ivec2 po = p;
    if (uHoriz == 1) {
      int base = p.x - (p.x & ${FFT_N - 1});
      pe.x = base + ev;
      po.x = base + ev + ${HALF};
    } else {
      pe.y = ev;
      po.y = ev + ${HALF};
    }
    float ang = 6.283185307179586 * float(idx) / float(uSub);
    vec2 tw = vec2(cos(ang), sin(ang));
    vec4 e = texelFetch(uIn0, pe, 0);
    vec4 o = texelFetch(uIn0, po, 0);
    o0 = vec4(e.xy + cmul(tw, o.xy), e.zw + cmul(tw, o.zw));
    #ifndef SINGLE
    e = texelFetch(uIn1, pe, 0);
    o = texelFetch(uIn1, po, 0);
    o1 = vec4(e.xy + cmul(tw, o.xy), e.zw + cmul(tw, o.zw));
    #endif
  }
`;

// Unpack into one pair of textures per cascade, for the water shader:
//   X = (Dx, h, Dz, dDx/dz)     D = (dh/dx, dh/dz, dDx/dx, dDz/dz)
const assembleFrag = /* glsl */ `
  ${head}
  uniform sampler2D uZ0;
  uniform sampler2D uZ1;
  layout(location = 0) out vec4 x0;
  layout(location = 1) out vec4 d0;
  layout(location = 2) out vec4 x1;
  layout(location = 3) out vec4 d1;
  layout(location = 4) out vec4 x2;
  layout(location = 5) out vec4 d2;
  void unpack(ivec2 q, out vec4 X, out vec4 D) {
    vec4 z0 = texelFetch(uZ0, q, 0); // Dx, Dz, h, dh/dx
    vec4 z1 = texelFetch(uZ1, q, 0); // dh/dz, a, b, c
    X = vec4(z0.x, z0.z, z0.y, z1.w);
    D = vec4(z0.w, z1.x, z1.y, z1.z);
  }
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    unpack(p, x0, d0);
    unpack(p + ivec2(${FFT_N}, 0), x1, d1);
    unpack(p + ivec2(${2 * FFT_N}, 0), x2, d2);
  }
`;

// A copy of how the surface is squeezed (a, b, c) for the two big cascades,
// kept a while so the water shader can look back for crests that broke.
const histFrag = /* glsl */ `
  ${head}
  uniform sampler2D uX0;
  uniform sampler2D uD0;
  uniform sampler2D uX1;
  uniform sampler2D uD1;
  layout(location = 0) out vec4 o;
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    int c = p.x / ${FFT_N};
    ivec2 q = ivec2(p.x & ${FFT_N - 1}, p.y);
    vec4 d = c == 0 ? texelFetch(uD0, q, 0) : texelFetch(uD1, q, 0);
    float cc = c == 0 ? texelFetch(uX0, q, 0).w : texelFetch(uX1, q, 0).w;
    o = vec4(d.z, d.w, cc, 0.0);
  }
`;

const floatRT = (w, h, count = 1) =>
  new THREE.WebGLRenderTarget(w, h, {
    count,
    type: THREE.FloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    generateMipmaps: false,
  });

export class FFTWaves {
  constructor() {
    this.renderer = null;
    this.L = [1000, 163, 26];
    this.kc = [0.05, 0.3, 2]; // typical wavenumber of each band (energy weighted)
    this.chop = [1, 1, 1];
    this.generation = 0;
    this.snaps = []; // { t, data } CPU copies, oldest first
    this.pool = [];
    this.inFlight = 0;
    this.nextSnap = 0;
    this.a = null; // the copies either side of now
    this.b = null;
    this.f = 0;
    this.invDt = 0;
    this.histT = new Float64Array(HIST_N).fill(-1e9);
    this.histNext = 0;
    this.histLast = -1e9;
    this.h0 = new Float32Array(CPU_W * FFT_N * 4);
    this.h0Tex = new THREE.DataTexture(this.h0, CPU_W, FFT_N, THREE.RGBAFormat, THREE.FloatType);
    this.h0Tex.minFilter = this.h0Tex.magFilter = THREE.NearestFilter;
  }

  /**
   * Fill the spectrum for these sea settings. Returns the numbers the rest
   * of the sea needs: tile sizes, the shortest wave drawn, significant
   * height, and how much the surface squeezes (for whitecaps).
   */
  build(p) {
    const U = Math.max(p.windSpeed, 0.3);
    const wp = (0.855 * G) / U; // peak frequency (Pierson-Moskowitz)
    const lp = (TAU * G) / (wp * wp);
    const windAng = travelAngle(p.windFrom);
    const ws = TAU / Math.max(p.swellPeriod, 2);
    const ls = (TAU * G) / (ws * ws);
    const swellAng = travelAngle(p.swellFrom);
    // p.tile fixes the tile size (the weather does, so a wind that builds
    // or veers changes the waves' heights, not the waves themselves).
    const L0 = p.tile ?? THREE.MathUtils.clamp(Math.max(8 * lp, 6 * ls), 1000, 5000);
    const L = [L0, L0 / 6.13, L0 / 6.13 / 6.29];
    this.L = L;
    // Band edges in |k|: the big tile holds waves down to 1/32 of its size,
    // the middle one down to 1/32 of its own, the small one to 1/100.
    const kEdge = [0, (TAU * 32) / L[0], (TAU * 32) / L[1], (TAU * 100) / L[2]];
    const hs2 = p.heightScale * p.heightScale;
    // Spreading: s at the peak for a fully developed sea (U/cp = 0.855).
    const sp = 11.5 * Math.pow(0.855, -2.5);
    const sigW = 0.08 * ws;
    const swellVar = (p.swellHeight / 4) ** 2;

    const psiW = new Float32Array(CPU_W * FFT_N);
    const psiS = new Float32Array(CPU_W * FFT_N);
    let swellSum = 0;
    const normCache = new Map();
    const norm = (s) => {
      const key = Math.round(s * 50);
      let v = normCache.get(key);
      if (v === undefined) normCache.set(key, (v = spreadNorm(key / 50)));
      return v;
    };
    for (let c = 0; c < NC; c++) {
      const dk = TAU / L[c];
      const dk2 = dk * dk;
      for (let j = 0; j < FFT_N; j++) {
        const nz = j < HALF ? j : j - FFT_N;
        for (let i = 0; i < FFT_N; i++) {
          const nx = i < HALF ? i : i - FFT_N;
          const kx = nx * dk;
          const kz = nz * dk;
          const k = Math.hypot(kx, kz);
          if (k < kEdge[c] || k >= kEdge[c + 1] || k === 0) continue;
          const idx = j * CPU_W + c * FFT_N + i;
          const w = Math.sqrt(G * k);
          const th = Math.atan2(kz, kx);
          // Wind sea.
          const S = ((0.0081 * G * G) / w ** 5) * Math.exp(-1.25 * (wp / w) ** 4);
          const Sk = (S * G) / (2 * w); // per unit k
          const r = w / wp;
          const s = THREE.MathUtils.clamp(sp * (r < 1 ? r ** 5 : r ** -2.5), 0.5, 40);
          const D = norm(s) * Math.pow(Math.abs(Math.cos((th - windAng) / 2)), 2 * s);
          psiW[idx] = ((Sk * D) / k) * hs2 * dk2;
          // Swell (shape only; scaled below to its height).
          const sw = Math.exp(-((w - ws) ** 2) / (2 * sigW * sigW)) * Math.pow(Math.abs(Math.cos((th - swellAng) / 2)), 50);
          if (sw > 1e-6) {
            psiS[idx] = ((sw * G) / (2 * w) / k) * dk2;
            swellSum += psiS[idx];
          }
        }
      }
    }
    const swellScale = swellSum > 0 ? swellVar / swellSum : 0;

    // Amplitudes, and the statistics of each band.
    const h0 = this.h0;
    h0.fill(0);
    const amp = new Float32Array(CPU_W * FFT_N * 2);
    const g = [0, 0];
    const varC = [0, 0, 0];
    const k2C = [0, 0, 0];
    const kC = [0, 0, 0];
    for (let c = 0; c < NC; c++) {
      const dk = TAU / L[c];
      for (let j = 0; j < FFT_N; j++) {
        const nz = j < HALF ? j : j - FFT_N;
        for (let i = 0; i < FFT_N; i++) {
          const idx = j * CPU_W + c * FFT_N + i;
          const v = psiW[idx] + psiS[idx] * swellScale; // variance in this cell of k
          if (v <= 0) continue;
          const nx = i < HALF ? i : i - FFT_N;
          const k = Math.hypot(nx, nz) * dk;
          gauss2(c, nx, nz, g);
          const a = Math.sqrt(v / 2);
          amp[idx * 2] = a * g[0];
          amp[idx * 2 + 1] = a * g[1];
          varC[c] += v;
          k2C[c] += k * k * v;
          kC[c] += k * v;
        }
      }
    }
    for (let c = 0; c < NC; c++) {
      for (let j = 0; j < FFT_N; j++) {
        const jm = (FFT_N - j) & (FFT_N - 1);
        for (let i = 0; i < FFT_N; i++) {
          const im = (FFT_N - i) & (FFT_N - 1);
          const idx = j * CPU_W + c * FFT_N + i;
          const mdx = jm * CPU_W + c * FFT_N + im;
          h0[idx * 4] = amp[idx * 2];
          h0[idx * 4 + 1] = amp[idx * 2 + 1];
          h0[idx * 4 + 2] = amp[mdx * 2]; // conj(h0(-k))
          h0[idx * 4 + 3] = -amp[mdx * 2 + 1];
        }
      }
    }
    this.h0Tex.needsUpdate = true;

    // Choppiness: the crests of the bands so far just start to fold (the
    // Jacobian reaches 0) about 3.2 standard deviations out at choppiness 1.
    let cum = 0;
    for (let c = 0; c < NC; c++) {
      cum += k2C[c];
      this.chop[c] = THREE.MathUtils.clamp(p.choppiness / (3.2 * Math.sqrt(Math.max(cum, 1e-10))), 0, 1.5);
      this.kc[c] = varC[c] > 0 ? kC[c] / varC[c] : (kEdge[c] + kEdge[c + 1]) / 2;
    }
    // Spread of the squeeze from the two big bands (the ones the foam reads).
    const sigmaJ = Math.sqrt(this.chop[0] ** 2 * k2C[0] + this.chop[1] ** 2 * k2C[1]);

    this.generation++;
    this.snaps.length = 0;
    this.a = this.b = null;
    this.histT.fill(-1e9);
    this.histLast = -1e9;
    if (this.renderer) this.prime(this.time ?? 0);

    return {
      L,
      sigHeight: 4 * Math.sqrt(varC[0] + varC[1] + varC[2]),
      sigmaJ: Math.max(sigmaJ, 1e-3),
      shortest: TAU / kEdge[3],
      peakLength: lp,
      peakPeriod: TAU / wp,
    };
  }

  setRenderer(renderer) {
    this.renderer = renderer;
    const W = CPU_W;
    // Ping-pong pairs: two complex fields per texel, two textures per pass
    // for the drawn sea; one for the CPU copy.
    this.work = [floatRT(W, FFT_N, 2), floatRT(W, FFT_N, 2)];
    this.cpuWork = [floatRT(W, FFT_N), floatRT(W, FFT_N)];
    // What the water shader reads: (X, D) for each cascade, mipmapped so
    // waves too fine for a pixel (or a vertex) fade out instead of glittering.
    this.out = new THREE.WebGLRenderTarget(FFT_N, FFT_N, {
      count: 6,
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      generateMipmaps: true,
      depthBuffer: false,
      anisotropy: 4,
    });
    for (const t of this.out.textures) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.generateMipmaps = true;
      t.anisotropy = 4;
    }
    this.hist = Array.from({ length: HIST_N }, () => {
      const rt = new THREE.WebGLRenderTarget(2 * FFT_N, FFT_N, {
        type: THREE.HalfFloatType,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: false,
        generateMipmaps: false,
      });
      return rt;
    });

    const mat = (frag, uniforms, defines = {}) =>
      new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: quadVert, fragmentShader: frag, uniforms, defines, depthTest: false, depthWrite: false });
    const common = {
      uL: { value: new THREE.Vector3() },
      uChop: { value: new THREE.Vector3() },
      uU: { value: 0 },
      uW0: { value: W0 },
      uH0: { value: this.h0Tex },
    };
    this.mEvolve = mat(evolveFrag, common);
    this.mEvolve1 = mat(evolveFrag, common, { SINGLE: 1 });
    const fftU = { uIn0: { value: null }, uIn1: { value: null }, uSub: { value: 2 }, uHoriz: { value: 1 } };
    this.mFFT = mat(fftFrag, fftU);
    this.mFFT1 = mat(fftFrag, fftU, { SINGLE: 1 });
    this.mAssemble = mat(assembleFrag, { uZ0: { value: null }, uZ1: { value: null } });
    this.mHist = mat(histFrag, { uX0: { value: null }, uD0: { value: null }, uX1: { value: null }, uD1: { value: null } });
    this.common = common;
    this.fftU = fftU;
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mEvolve);
    this.quad.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.quad);
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.prime(this.time ?? 0);
  }

  pass(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.cam);
  }

  setTime(t) {
    const c = this.common;
    c.uL.value.set(this.L[0], this.L[1], this.L[2]);
    c.uChop.value.set(this.chop[0], this.chop[1], this.chop[2]);
    c.uU.value = (((t % T_REP) + T_REP) % T_REP) / T_REP;
  }

  /** Inverse FFT of the work pair, in place; returns the target holding the result. */
  ifft(pair, mat) {
    let src = 0;
    const u = this.fftU;
    for (const horiz of [1, 0]) {
      for (let sub = 2; sub <= FFT_N; sub *= 2) {
        const tex = pair[src].textures;
        u.uIn0.value = tex[0];
        u.uIn1.value = tex[1] ?? tex[0];
        u.uSub.value = sub;
        u.uHoriz.value = horiz;
        this.pass(mat, pair[1 - src]);
        src = 1 - src;
      }
    }
    return pair[src];
  }

  withState(fn) {
    const r = this.renderer;
    const prev = r.getRenderTarget();
    const autoClear = r.autoClear;
    const shadow = r.shadowMap.autoUpdate;
    r.autoClear = false;
    r.shadowMap.autoUpdate = false;
    try {
      fn();
    } finally {
      r.setRenderTarget(prev);
      r.autoClear = autoClear;
      r.shadowMap.autoUpdate = shadow;
    }
  }

  /** The surface at time t into the CPU work pair; returns the target. */
  renderCpu(t) {
    this.setTime(t);
    this.pass(this.mEvolve1, this.cpuWork[0]);
    return this.ifft(this.cpuWork, this.mFFT1);
  }

  /** After a rebuild: copies for now and just after, waiting for them once. */
  prime(t) {
    if (!this.renderer) return;
    this.withState(() => {
      for (let n = 0; n < 2; n++) {
        const ts = (Math.floor(t / SNAP_DT) + n) * SNAP_DT;
        const rt = this.renderCpu(ts);
        const data = this.pool.pop() ?? new Float32Array(CPU_W * FFT_N * 4);
        this.renderer.readRenderTargetPixels(rt, 0, 0, CPU_W, FFT_N, data);
        this.snaps.push({ t: ts, data });
        this.nextSnap = ts + SNAP_DT;
      }
      this.renderSea(t);
    });
    this.pick(t);
  }

  renderSea(t) {
    this.setTime(t);
    this.pass(this.mEvolve, this.work[0]);
    const res = this.ifft(this.work, this.mFFT);
    this.mAssemble.uniforms.uZ0.value = res.textures[0];
    this.mAssemble.uniforms.uZ1.value = res.textures[1];
    this.pass(this.mAssemble, this.out);
  }

  /** The drawn sea at time t, and CPU copies a little ahead of it. */
  update(t, peakPeriod) {
    this.time = t;
    if (!this.renderer) return;
    this.withState(() => {
      this.renderSea(t);
      // Keep a copy of the squeeze every so often, for the foam.
      const every = (0.6 * peakPeriod) / (HIST_N - 1);
      if (t - this.histLast >= every || t < this.histLast) {
        const o = this.out.textures;
        const u = this.mHist.uniforms;
        u.uX0.value = o[0];
        u.uD0.value = o[1];
        u.uX1.value = o[2];
        u.uD1.value = o[3];
        const slot = this.histNext;
        this.pass(this.mHist, this.hist[slot]);
        this.histT[slot] = t;
        this.histNext = (slot + 1) % HIST_N;
        this.histLast = t;
      }
      // CPU copies. If time jumped (or the page was asleep), start afresh.
      if (this.nextSnap < t - 1 || this.nextSnap > t + 5) this.nextSnap = Math.ceil(t / SNAP_DT) * SNAP_DT;
      while (this.nextSnap <= t + SNAP_LEAD && this.inFlight < 4) {
        const ts = this.nextSnap;
        this.nextSnap += SNAP_DT;
        const rt = this.renderCpu(ts);
        const data = this.pool.pop() ?? new Float32Array(CPU_W * FFT_N * 4);
        const gen = this.generation;
        this.inFlight++;
        this.renderer
          .readRenderTargetPixelsAsync(rt, 0, 0, CPU_W, FFT_N, data)
          .then(() => {
            if (gen !== this.generation) return this.pool.push(data);
            const s = this.snaps;
            let at = s.length;
            while (at > 0 && s[at - 1].t > ts) at--;
            s.splice(at, 0, { t: ts, data });
            while (s.length > N_SNAPS) this.pool.push(s.shift().data);
          })
          .catch(() => this.pool.push(data))
          .finally(() => this.inFlight--);
      }
    });
    this.pick(t);
  }

  /** Choose the two CPU copies either side of time t. */
  pick(t) {
    const s = this.snaps;
    if (s.length === 0) {
      this.a = this.b = null;
      return;
    }
    let i = s.length - 1;
    while (i > 0 && s[i].t > t) i--;
    const A = s[i];
    const B = s[Math.min(i + 1, s.length - 1)];
    this.a = A.data;
    this.b = B.data;
    const span = B.t - A.t;
    this.f = span > 0 ? THREE.MathUtils.clamp((t - A.t) / span, 0, 1) : 0;
    this.invDt = span > 0 ? 1 / span : 0;
  }

  /**
   * Past copies of the squeeze for the water shader: the three nearest to
   * these look-back times. Returns how long ago each was taken.
   */
  history(t, lags, outTex, outAge) {
    for (let n = 0; n < lags.length; n++) {
      let best = 0;
      let err = Infinity;
      for (let s = 0; s < HIST_N; s++) {
        const e = Math.abs(t - this.histT[s] - lags[n]);
        if (e < err) {
          err = e;
          best = s;
        }
      }
      outTex[n] = this.hist ? this.hist[best].texture : null;
      outAge[n] = Math.max(t - this.histT[best], 0);
    }
  }

  /**
   * Displacement of the surface point that rests at (x0, z0), from the CPU
   * copies, with each band scaled by s0..s2 (harbour shelter). Into `out`
   * { x, y, z }; with `vel`, the velocity of that water instead, each band
   * fading with depth as e^-kd.
   */
  sample(x0, z0, s0, s1, s2, out, vel = false, depth = 0) {
    const A = this.a;
    const B = this.b;
    out.x = 0;
    out.y = 0;
    out.z = 0;
    if (!A) return out;
    const f = this.f;
    const L = this.L;
    for (let c = 0; c < NC; c++) {
      let sc = c === 0 ? s0 : c === 1 ? s1 : s2;
      // The copies hold the sideways motion scaled by the choppiness, which
      // sharpens the drawn crests; the water itself moves round orbits of the
      // wave's own size, so take the choppiness back out of its velocity
      // (the height, and so the vertical velocity, isn't scaled).
      let sh = sc;
      if (vel) {
        sc *= this.invDt * Math.exp(-this.kc[c] * depth);
        sh = this.chop[c] > 1e-3 ? sc / this.chop[c] : 0;
      }
      if (sc === 0) continue;
      let u = x0 / L[c];
      u = (u - Math.floor(u)) * FFT_N;
      let v = z0 / L[c];
      v = (v - Math.floor(v)) * FFT_N;
      const i0 = u | 0;
      const j0 = v | 0;
      const tx = u - i0;
      const tz = v - j0;
      const i1 = (i0 + 1) & (FFT_N - 1);
      const j1 = (j0 + 1) & (FFT_N - 1);
      const base = c * FFT_N;
      const p00 = (j0 * CPU_W + base + i0) * 4;
      const p10 = (j0 * CPU_W + base + i1) * 4;
      const p01 = (j1 * CPU_W + base + i0) * 4;
      const p11 = (j1 * CPU_W + base + i1) * 4;
      const w00 = (1 - tx) * (1 - tz);
      const w10 = tx * (1 - tz);
      const w01 = (1 - tx) * tz;
      const w11 = tx * tz;
      // Dx, Dz, h
      const ax = A[p00] * w00 + A[p10] * w10 + A[p01] * w01 + A[p11] * w11;
      const az = A[p00 + 1] * w00 + A[p10 + 1] * w10 + A[p01 + 1] * w01 + A[p11 + 1] * w11;
      const ay = A[p00 + 2] * w00 + A[p10 + 2] * w10 + A[p01 + 2] * w01 + A[p11 + 2] * w11;
      const bx = B[p00] * w00 + B[p10] * w10 + B[p01] * w01 + B[p11] * w11;
      const bz = B[p00 + 1] * w00 + B[p10 + 1] * w10 + B[p01 + 1] * w01 + B[p11 + 1] * w11;
      const by = B[p00 + 2] * w00 + B[p10 + 2] * w10 + B[p01 + 2] * w01 + B[p11 + 2] * w11;
      if (vel) {
        out.x += sh * (bx - ax);
        out.y += sc * (by - ay);
        out.z += sh * (bz - az);
      } else {
        out.x += sc * (ax + (bx - ax) * f);
        out.y += sc * (ay + (by - ay) * f);
        out.z += sc * (az + (bz - az) * f);
      }
    }
    return out;
  }
}
