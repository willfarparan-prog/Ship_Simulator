import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Wake simulation: a patch of water that follows the boat you are driving
// and is simulated on the GPU, so the hull makes real waves.
//
// The water height obeys a linear deep-water wave equation (the "iWave"
// scheme): each step, h_next = h*A - h_prev*B - C * (K * h), where K is a
// 9x9 convolution that stands in for the vertical-derivative operator. That
// operator is what makes deep water dispersive (long waves travel faster than
// short ones), and dispersion is what makes a ship's wake the classic V
// with feathered diverging and transverse waves. The kernel below was fitted
// to the deep-water law w^2 = g|k| and checked to be positive for every
// wavenumber, so the scheme stays stable.
//
// The hull presses on the water like a moving patch of pressure, shaped
// like its waterplane and as strong as it floats deep. The pressure goes into
// the wave operator itself (the surface feels it as if it were already that
// much lower), so a boat at rest just sits in a dip, and a moving one sheds
// the bow waves and the V-shaped wake behind it. Pushing the height directly
// instead lets slow, long swells build up without limit.
//
// A second channel carries foam: churned up along the hull, by breaking
// slopes and by the propeller wash, then drifting and fading over time.
//
// Texture channels: R = height now, G = height last step, B = foam,
// A = the hull's pressure footprint (m).
// ---------------------------------------------------------------------------

// The fitted 9x9 kernel, kept for reference (the shader uses the split form
// below).
export const KERNEL = new Float32Array([-0.008904,-0.004287,-0.005749,-0.014025,-0.00736,-0.014025,-0.005749,-0.004287,-0.008904,-0.004287,0.000144,-0.009585,0.024582,0.001221,0.024582,-0.009585,0.000144,-0.004287,-0.005749,-0.009585,0.015494,-0.090477,-0.094172,-0.090477,0.015494,-0.009585,-0.005749,-0.014025,0.024582,-0.090477,-0.04314,0.118756,-0.04314,-0.090477,0.024582,-0.014025,-0.00736,0.001221,-0.094172,0.118756,0.869741,0.118756,-0.094172,0.001221,-0.00736,-0.014025,0.024582,-0.090477,-0.04314,0.118756,-0.04314,-0.090477,0.024582,-0.014025,-0.005749,-0.009585,0.015494,-0.090477,-0.094172,-0.090477,0.015494,-0.009585,-0.005749,-0.004287,0.000144,-0.009585,0.024582,0.001221,0.024582,-0.009585,0.000144,-0.004287,-0.008904,-0.004287,-0.005749,-0.014025,-0.00736,-0.014025,-0.005749,-0.004287,-0.008904]);

// The same kernel split into four separable terms, K = sum_k COL_k * ROW_k^T
// (its four largest eigenvectors; it is symmetric). A row pass then a column
// pass of 9 taps each replace the 81-tap sum, about four times cheaper. The
// split is accurate to 0.0004 and still positive for every wavenumber.
// Laid out per tap (-4..4) as vec4s over the four terms.
const ROW = new Float32Array([-0.01008,-0.092214,0.032509,0.544111,0.01125,0.088965,-0.232731,0.433868,-0.128747,-0.380466,0.524389,0.092127,0.136552,-0.580599,-0.371707,-0.077879,0.963898,0.058861,0.251514,0.047929,0.136552,-0.580599,-0.371707,-0.077879,-0.128747,-0.380466,0.524389,0.092127,0.01125,0.088965,-0.232731,0.433868,-0.01008,-0.092214,0.032509,0.544111]);
const COL = new Float32Array([-0.009361,0.021107,0.003962,-0.012637,0.010448,-0.020363,-0.028366,-0.010077,-0.119571,0.087084,0.063914,-0.00214,0.12682,0.132891,-0.045304,0.001809,0.895199,-0.013472,0.030655,-0.001113,0.12682,0.132891,-0.045304,0.001809,-0.119571,0.087084,0.063914,-0.00214,0.010448,-0.020363,-0.028366,-0.010077,-0.009361,0.021107,0.003962,-0.012637]);
const vec4s = (a) => Array.from({ length: a.length / 4 }, (_, i) => new THREE.Vector4(a[i * 4], a[i * 4 + 1], a[i * 4 + 2], a[i * 4 + 3]));

// Row pass: the surface (plus the hull's pressure) run through the four row
// filters, one per channel. Reads the state already shifted with the patch.
const rowShader = /* glsl */ `
  precision highp float;
  uniform sampler2D uState;
  uniform ivec2 uShift;
  uniform float uN;
  uniform float uGain;
  uniform vec4 uRow[9];
  void main() {
    ivec2 c = ivec2(gl_FragCoord.xy) + uShift;
    vec4 acc = vec4(0.0);
    if (c.y >= 0 && c.y < int(uN)) {
      for (int i = -4; i <= 4; i++) {
        int x = c.x + i;
        if (x < 0 || x >= int(uN)) continue;
        vec4 q = texelFetch(uState, ivec2(x, c.y), 0);
        acc += uRow[i + 4] * (q.r + uGain * q.a);
      }
    }
    gl_FragColor = acc;
  }
`;

const vertexShader = /* glsl */ `
  void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const simShader = /* glsl */ `
  precision highp float;
  uniform sampler2D uState;
  uniform ivec2 uShift;          // texels the domain moved this step
  uniform float uN;              // texels across
  uniform float uCell;           // metres per texel
  uniform sampler2D uRows;       // the row pass
  uniform vec4 uCol[9];
  uniform vec3 uCoef;            // A, B, C of the update
  uniform float uDt;
  uniform float uTime;
  uniform float uFoamDecay;
  // The hull now and one step ago (metres from the domain centre, x/z).
  uniform vec2 uPosNow, uPosPrev, uFwdNow, uFwdPrev;
  uniform float uDepthNow, uDepthPrev;
  uniform float uHalfL, uHalfB;
  uniform float uGain;
  uniform float uSpeed;          // forward speed, m/s
  uniform float uThrust;         // engine, -1..1
  uniform vec4 uSplash[8];       // white water thrown down by the bow: x, z (from the centre), radius, amount
  uniform int uSplashN;

  vec4 S(ivec2 c) {
    if (c.x < 0 || c.y < 0 || c.x >= int(uN) || c.y >= int(uN)) return vec4(0.0);
    return texelFetch(uState, c, 0);
  }

  float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  // Depth of the hull below the surface at p, and where p is relative to it:
  // t along the hull (+1 bow, -1 stern), v across (m).
  float hull(vec2 p, vec2 pos, vec2 fwd, float depth, out float t, out float v) {
    vec2 d = p - pos;
    t = dot(d, fwd) / uHalfL;
    v = dot(d, vec2(-fwd.y, fwd.x));
    if (abs(t) >= 1.0) return 0.0;
    // Fine entry at the bow, full body and a square transom at the stern.
    float hw = t > 0.0 ? uHalfB * sqrt(1.0 - t * t) : uHalfB * pow(1.0 - pow(-t, 8.0), 0.125);
    hw = max(hw, 1.2 * uCell);
    float across = clamp(1.0 - (v / hw) * (v / hw), 0.0, 1.0);
    float ends = smoothstep(1.0, 0.85, t) * smoothstep(-1.0, -0.97, t);
    return depth * smoothstep(0.0, 1.0, across) * ends;
  }

  void main() {
    ivec2 c = ivec2(gl_FragCoord.xy);
    ivec2 src = c + uShift;
    vec4 s = S(src);

    // Wave step.
    float conv = 0.0;
    for (int j = -4; j <= 4; j++) {
      int y = c.y + j;
      if (y < 0 || y >= int(uN)) continue;
      conv += dot(uCol[j + 4], texelFetch(uRows, ivec2(c.x, y), 0));
    }
    // The last term is a faint pull back to sea level, so nothing can drift.
    float h = s.r * uCoef.x - s.g * uCoef.y - uCoef.z * conv - 2e-4 * s.r;

    // The hull moving through the water.
    vec2 p = (vec2(c) + 0.5 - 0.5 * uN) * uCell;
    float t, v;
    float fN = hull(p, uPosNow, uFwdNow, uDepthNow, t, v);
    float delta = fN - s.a; // how much the footprint changed here
    float rel = fN / max(uDepthNow, 1e-3);
    float hOld = s.r;

    // Soak up waves near the edges of the patch so nothing bounces back.
    vec2 e = abs(vec2(c) + 0.5 - 0.5 * uN) / (0.5 * uN);
    float edge = smoothstep(0.8, 1.0, max(e.x, e.y));
    h *= 1.0 - 0.06 * edge;
    hOld *= 1.0 - 0.06 * edge;

    // --- Foam ---
    vec4 sx0 = S(src - ivec2(1, 0)), sx1 = S(src + ivec2(1, 0));
    vec4 sz0 = S(src - ivec2(0, 1)), sz1 = S(src + ivec2(0, 1));
    float spread = 0.25 * (sx0.b + sx1.b + sz0.b + sz1.b);
    float foam = mix(s.b, spread, 0.05) * uFoamDecay;
    // Steep, breaking slopes: only where a wave is near its limit (a slope
    // of ~0.45) does its crest spill, and then only along the crest itself.
    float slope = length(vec2(sx1.r - sx0.r, sz1.r - sz0.r)) / (2.0 * uCell);
    float crestHere = smoothstep(0.0, 0.3, s.r) ; // the high part of the wave
    foam += smoothstep(0.42, 0.75, slope) * crestHere * uDt * 2.0;
    // Churn where the hull cuts the surface, most of all at the bow.
    float skin = rel > 0.0 ? 1.0 - smoothstep(0.05, 0.6, rel) : 0.0;
    float bow = smoothstep(-0.3, 0.8, t);
    foam += skin * smoothstep(0.4, 4.0, uSpeed) * uDt * (0.3 + 2.0 * bow);
    // The hull heaving in and out of the water churns it too, but a boat
    // pitching in a seaway is not a blender: cap it.
    foam += min(abs(delta) * uGain * 0.3, uDt * 1.5);
    // Propeller wash: a widening, turbulent strip behind the transom.
    float behind = -1.0 - t; // hull half-lengths behind the stern
    float washLen = 0.6 + 0.08 * uSpeed;
    float washW = uHalfB * (0.45 + 0.35 * behind);
    float wash = step(0.0, behind) * (1.0 - smoothstep(0.0, washLen, behind)) * (1.0 - smoothstep(0.6 * washW, washW, abs(v)));
    float churn = abs(uThrust);
    foam += wash * churn * uDt * 2.0;
    // Where the bow has slammed into a wave and thrown water down onto the sea.
    for (int i = 0; i < 8; i++) {
      if (i >= uSplashN) break;
      vec4 sp = uSplash[i];
      float d = length(p - sp.xy) / max(sp.z, 0.5);
      foam += sp.w * (1.0 - smoothstep(0.3, 1.0, d)) * (0.6 + 0.4 * hash(vec2(c) + sp.xy));
    }
    // Turbulence breaks up passing waves and roughens the surface a little.
    h *= 1.0 - 0.02 * wash * churn;
    h += wash * churn * (hash(vec2(c) + fract(uTime) * 97.0) - 0.5) * 0.015 * clamp(uHalfB / 6.0, 0.3, 1.5);

    gl_FragColor = vec4(clamp(h, -4.0, 4.0), hOld, clamp(foam, 0.0, 1.0), fN);
  }
`;

// Bubbles: a second, slower layer of the wake. The propeller (and, a
// little, the hull) beats air into the water; the bubble cloud under the
// surface is what turns a ship's track that milky turquoise, long after the
// white surface foam has broken up. R = the bubble cloud (lasts tens of
// seconds and spreads wide), G = fresh churn: the boiling, upwelling water
// right behind the screws (gone in a few seconds).
const aerShader = /* glsl */ `
  precision highp float;
  uniform sampler2D uAer;
  uniform ivec2 uShift;
  uniform float uN;
  uniform float uCell;
  uniform float uDt;
  uniform vec2 uPosNow, uFwdNow;
  uniform float uHalfL, uHalfB;
  uniform float uSpeed;
  uniform float uThrust;
  uniform float uPropT;          // the screws, along the hull (-1 = transom)
  uniform vec2 uAerDecay;        // per step: bubble cloud, fresh churn

  vec4 A(ivec2 c) {
    if (c.x < 0 || c.y < 0 || c.x >= int(uN) || c.y >= int(uN)) return vec4(0.0);
    return texelFetch(uAer, c, 0);
  }

  void main() {
    ivec2 c = ivec2(gl_FragCoord.xy);
    ivec2 src = c + uShift;
    vec4 s = A(src);
    vec4 nb = 0.25 * (A(src - ivec2(1, 0)) + A(src + ivec2(1, 0)) + A(src - ivec2(0, 1)) + A(src + ivec2(0, 1)));
    // The cloud spreads out sideways as it rises and fades.
    float cloud = mix(s.r, nb.r, 0.1) * uAerDecay.x;
    float churn = mix(s.g, nb.g, 0.15) * uAerDecay.y;

    vec2 p = (vec2(c) + 0.5 - 0.5 * uN) * uCell;
    vec2 d = p - uPosNow;
    float t = dot(d, uFwdNow) / uHalfL;
    float v = dot(d, vec2(-uFwdNow.y, uFwdNow.x));

    // The screw race: a jet that widens as it leaves the propeller (about 1
    // in 5), aft when going ahead and forward when going astern.
    float dir = uThrust >= 0.0 ? 1.0 : -1.0;
    float x = (uPropT - t) * dir * uHalfL; // metres down the jet
    float th = abs(uThrust);
    float jetLen = uHalfB * (3.0 + 5.0 * th) + 1.5 * uSpeed;
    float w = uHalfB * 0.4 + 0.2 * max(x, 0.0);
    float jet = smoothstep(-0.6 * uHalfB, 0.2 * uHalfB, x) * exp(-max(x, 0.0) / jetLen) * exp(-2.0 * (v / w) * (v / w));
    cloud += jet * th * uDt * 1.6;
    churn += jet * th * (1.0 - smoothstep(0.0, jetLen * 0.6, x)) * uDt * 5.0;

    // Water dragged and broken along the hull leaves a fainter cloud.
    float hw = uHalfB * sqrt(max(1.0 - t * t, 0.0));
    float side = (1.0 - smoothstep(0.0, 1.5 + 0.3 * uHalfB, abs(abs(v) - hw))) * step(abs(t), 1.0);
    cloud += side * smoothstep(1.0, 6.0, uSpeed) * uDt * 0.25 * (0.3 + smoothstep(0.2, 0.9, t));

    gl_FragColor = vec4(clamp(cloud, 0.0, 1.0), clamp(churn, 0.0, 1.0), 0.0, 1.0);
  }
`;

// Copy of the surface for the CPU, so boats can float on the wake: every 2x2
// block of cells averaged, four of those packed side by side into each
// texel's RGBA. The hull's own pressure dip is added back (h + gain * f): what
// is left is the moving waves, which is what another hull would feel.
const fieldShader = /* glsl */ `
  precision highp float;
  uniform sampler2D uState;
  uniform float uGain;
  void main() {
    ivec2 o = ivec2(gl_FragCoord.xy);
    vec4 r;
    for (int k = 0; k < 4; k++) {
      ivec2 f = ivec2((o.x * 4 + k) * 2, o.y * 2);
      vec4 a = texelFetch(uState, f, 0);
      vec4 b = texelFetch(uState, f + ivec2(1, 0), 0);
      vec4 c = texelFetch(uState, f + ivec2(0, 1), 0);
      vec4 d = texelFetch(uState, f + ivec2(1, 1), 0);
      // As the sea is drawn (ocean.js): only the hull's edge pressure.
      vec4 e = min(vec4(a.a, b.a, c.a, d.a), vec4(0.6));
      r[k] = 0.25 * (a.r + b.r + c.r + d.r + uGain * (e.x + e.y + e.z + e.w));
    }
    gl_FragColor = r;
  }
`;

// Half-float to float, by table.
const HALF = new Float32Array(65536);
for (let h = 0; h < 65536; h++) {
  const sgn = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  HALF[h] = e === 0 ? sgn * 2 ** -14 * (f / 1024) : e === 31 ? 0 : sgn * 2 ** (e - 15) * (1 + f / 1024);
}

const _f = new THREE.Vector3();

/** Patch size for a boat: room for a long wake behind it. */
function extentFor(def) {
  const L = def.hull.L;
  return THREE.MathUtils.clamp(L * 7, 360, 1700);
}

export class WakeSim {
  constructor(renderer, size = 512) {
    this.renderer = renderer;
    this.N = size;
    const opts = {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.rt = [new THREE.WebGLRenderTarget(size, size, opts), new THREE.WebGLRenderTarget(size, size, opts)];
    this.cur = 0;
    this.step = 1 / 30;
    this.acc = 0;
    this.time = 0;
    this.vessel = null;
    this.extent = 400;
    this.center = { x: 0, z: 0 }; // world metres
    this.last = null; // the hull pose at the last simulated step
    // How hard the hull presses, as a share of its draft. The full draft
    // makes waves several times too big (a slender hull slips through rather
    // than shoving all that water aside), so it is scaled down.
    this.gain = 0.35;

    this.uniforms = {
      uState: { value: null },
      uShift: { value: new THREE.Vector2() },
      uN: { value: size },
      uCell: { value: 1 },
      uRows: { value: null },
      uCol: { value: vec4s(COL) },
      uCoef: { value: new THREE.Vector3() },
      uDt: { value: this.step },
      uTime: { value: 0 },
      uFoamDecay: { value: 1 },
      uPosNow: { value: new THREE.Vector2() },
      uPosPrev: { value: new THREE.Vector2() },
      uFwdNow: { value: new THREE.Vector2() },
      uFwdPrev: { value: new THREE.Vector2() },
      uDepthNow: { value: 1 },
      uDepthPrev: { value: 1 },
      uHalfL: { value: 10 },
      uHalfB: { value: 3 },
      uGain: { value: 0.6 },
      uSpeed: { value: 0 },
      uThrust: { value: 0 },
      uSplash: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
      uSplashN: { value: 0 },
    };
    this.splashes = []; // queued by splash(), laid down at the next step
    // ivec2 uniform: three uploads a Vector2 to an ivec2 as integers.
    this.material = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader, fragmentShader: simShader, depthTest: false, depthWrite: false });
    this.scene = new THREE.Scene();
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    this.rows = new THREE.WebGLRenderTarget(size, size, { ...opts, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    // The bubble layer (see aerShader), stepped with the waves.
    this.aerRT = [new THREE.WebGLRenderTarget(size, size, opts), new THREE.WebGLRenderTarget(size, size, opts)];
    this.aerCur = 0;
    this.aerUniforms = {
      uAer: { value: null },
      uShift: this.uniforms.uShift,
      uN: this.uniforms.uN,
      uCell: this.uniforms.uCell,
      uDt: this.uniforms.uDt,
      uPosNow: this.uniforms.uPosNow,
      uFwdNow: this.uniforms.uFwdNow,
      uHalfL: this.uniforms.uHalfL,
      uHalfB: this.uniforms.uHalfB,
      uSpeed: this.uniforms.uSpeed,
      uThrust: this.uniforms.uThrust,
      uPropT: { value: -1 },
      uAerDecay: { value: new THREE.Vector2(1, 1) },
    };
    this.aerScene = new THREE.Scene();
    const aerQuad = new THREE.Mesh(this.quad.geometry, new THREE.ShaderMaterial({ uniforms: this.aerUniforms, vertexShader, fragmentShader: aerShader, depthTest: false, depthWrite: false }));
    aerQuad.frustumCulled = false;
    this.aerScene.add(aerQuad);
    this.anchor = { x: 0, z: 0 }; // world point the foam patterns are laid from
    this.rowUniforms = {
      uState: { value: null },
      uShift: this.uniforms.uShift,
      uN: this.uniforms.uN,
      uGain: this.uniforms.uGain,
      uRow: { value: vec4s(ROW) },
    };
    this.rowScene = new THREE.Scene();
    const rowQuad = new THREE.Mesh(this.quad.geometry, new THREE.ShaderMaterial({ uniforms: this.rowUniforms, vertexShader, fragmentShader: rowShader, depthTest: false, depthWrite: false }));
    rowQuad.frustumCulled = false;
    this.rowScene.add(rowQuad);
    this.uniforms.uRows.value = this.rows.texture;

    // CPU copy of the surface (see fieldShader), refreshed ~10 times a second
    // and read back without stalling. Half the sim's resolution.
    this.M = size / 2;
    this.fieldRT = new THREE.WebGLRenderTarget(this.M / 4, this.M, { ...opts, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.fieldUniforms = { uState: { value: null }, uGain: this.uniforms.uGain };
    this.fieldScene = new THREE.Scene();
    const fieldQuad = new THREE.Mesh(this.quad.geometry, new THREE.ShaderMaterial({ uniforms: this.fieldUniforms, vertexShader, fragmentShader: fieldShader, depthTest: false, depthWrite: false }));
    fieldQuad.frustumCulled = false;
    this.fieldScene.add(fieldQuad);
    this.fieldRaw = new Uint16Array(this.M * this.M);
    this.field = new Float32Array(this.M * this.M);
    this.fieldMeta = null; // { cx, cz, extent } the copy was taken with
    this.fieldAge = 0;
    this.fieldBusy = false;
    this.generation = 0; // bumped on reset, so late copies are dropped
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  get texture() {
    return this.rt[this.cur].texture;
  }

  /** The bubble layer: R = bubble cloud, G = fresh churn. */
  get aerTexture() {
    return this.aerRT[this.aerCur].texture;
  }

  get cell() {
    return this.extent / this.N;
  }

  /** The hull's pose in world metres. */
  pose(v) {
    _f.set(0, 0, -1).applyQuaternion(v.q);
    const fl = Math.hypot(_f.x, _f.z) || 1;
    // How deep it sits now: planing boats rise, so they push less water.
    const wet = THREE.MathUtils.clamp(v.wetFrac / Math.max(v.wetFrac0, 1e-3), 0.25, 1.3);
    return { x: v.pos.x, z: v.pos.z, fx: _f.x / fl, fz: _f.z / fl, depth: v.def.hull.T * wet };
  }

  reset(v) {
    this.vessel = v;
    this.extent = extentFor(v.def);
    const cell = this.cell;
    this.center.x = Math.round(v.pos.x / cell) * cell;
    this.center.z = Math.round(v.pos.z / cell) * cell;
    this.last = this.pose(v);
    this.generation++;
    this.fieldMeta = null;
    const r = this.renderer;
    const prev = r.getRenderTarget();
    const clear = r.getClearColor(new THREE.Color());
    const alpha = r.getClearAlpha();
    r.setClearColor(0x000000, 0);
    for (const t of [...this.rt, ...this.aerRT]) {
      r.setRenderTarget(t);
      r.clear(true, false, false);
    }
    r.setClearColor(clear, alpha);
    r.setRenderTarget(prev);

    const g = 9.81;
    const alphaDamp = 0.04; // gentle energy loss, per second
    const dt = this.step;
    const d = 1 + alphaDamp * dt;
    this.uniforms.uCoef.value.set((2 - alphaDamp * dt) / d, 1 / d, (g * dt * dt) / (cell * d));
    this.uniforms.uCell.value = cell;
    this.uniforms.uHalfL.value = v.def.hull.L / 2;
    this.uniforms.uHalfB.value = v.def.hull.B / 2;
    // Foam lasts longer behind big ships.
    const life = THREE.MathUtils.clamp(v.def.hull.L * 0.2, 8, 30);
    this.uniforms.uFoamDecay.value = Math.exp(-dt / life);
    // Bubbles rise out slower still; the fresh boil is gone in seconds.
    const aerLife = THREE.MathUtils.clamp(v.def.hull.L * 0.35, 12, 45);
    this.aerUniforms.uAerDecay.value.set(Math.exp(-dt / aerLife), Math.exp(-dt / 2.5));
    const pr = v.propR;
    this.aerUniforms.uPropT.value = THREE.MathUtils.clamp(-(pr?.z ?? v.def.hull.L / 2) / (v.def.hull.L / 2), -1.1, -0.3);
    this.anchor.x = this.center.x;
    this.anchor.z = this.center.z;
  }

  update(dt, v) {
    // A new boat, or one that jumped (reset, or moved by hand): start afresh.
    if (v !== this.vessel || (this.last && Math.hypot(v.pos.x - this.last.x, v.pos.z - this.last.z) > this.extent * 0.2)) this.reset(v);
    this.acc += dt;
    const steps = Math.min(Math.floor(this.acc / this.step), 4);
    this.acc -= steps * this.step;
    if (this.acc > this.step) this.acc = 0; // fell behind: drop time rather than spiral
    if (!steps) return;
    const now = this.pose(v);
    const from = this.last;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const p = {
        x: from.x + (now.x - from.x) * t,
        z: from.z + (now.z - from.z) * t,
        fx: from.fx + (now.fx - from.fx) * t,
        fz: from.fz + (now.fz - from.fz) * t,
        depth: from.depth + (now.depth - from.depth) * t,
      };
      const fl = Math.hypot(p.fx, p.fz) || 1;
      p.fx /= fl;
      p.fz /= fl;
      this.simStep(p, this.last, v);
      this.last = p;
    }
    this.fieldAge += dt;
    if (this.fieldAge >= 0.1 && !this.fieldBusy) this.readField();
  }

  /**
   * Lay white water on the sea around world (x, z), radius r (m), amount
   * 0..1 of full cover, at the next step. The biggest eight per step count.
   */
  splash(x, z, r, amount) {
    if (amount <= 0.01) return;
    const list = this.splashes;
    if (list.length < 8) list.push({ x, z, r, amount });
    else {
      let lo = 0;
      for (let i = 1; i < 8; i++) if (list[i].amount < list[lo].amount) lo = i;
      if (list[lo].amount < amount) list[lo] = { x, z, r, amount };
    }
  }

  /** Start copying the surface to the CPU (arrives a frame or two later). */
  readField() {
    const r = this.renderer;
    this.fieldAge = 0;
    this.fieldUniforms.uState.value = this.rt[this.cur].texture;
    const prev = r.getRenderTarget();
    r.setRenderTarget(this.fieldRT);
    r.render(this.fieldScene, this.camera);
    r.setRenderTarget(prev);
    const meta = { cx: this.center.x, cz: this.center.z, extent: this.extent };
    const gen = this.generation;
    this.fieldBusy = true;
    r.readRenderTargetPixelsAsync(this.fieldRT, 0, 0, this.M / 4, this.M, this.fieldRaw)
      .then(() => {
        if (gen !== this.generation) return;
        const raw = this.fieldRaw;
        const out = this.field;
        for (let i = 0; i < raw.length; i++) out[i] = HALF[raw[i]];
        this.fieldMeta = meta;
      })
      .catch(() => {})
      .finally(() => {
        this.fieldBusy = false;
      });
  }

  /**
   * Height of the simulated waves at world (x, z), in metres, from the last
   * CPU copy. Zero outside the patch, fading out near its edges like the
   * drawn surface.
   */
  sample(x, z) {
    const m = this.fieldMeta;
    if (!m) return 0;
    const u = (x - m.cx) / m.extent;
    const v = (z - m.cz) / m.extent;
    const e = Math.max(Math.abs(u), Math.abs(v));
    if (e >= 0.5) return 0;
    const M = this.M;
    const fx = Math.min(Math.max((u + 0.5) * M - 0.5, 0), M - 1.001);
    const fz = Math.min(Math.max((v + 0.5) * M - 0.5, 0), M - 1.001);
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const f = this.field;
    const a = f[j * M + i];
    const b = f[j * M + i + 1];
    const c = f[(j + 1) * M + i];
    const d = f[(j + 1) * M + i + 1];
    const h = (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
    const t = Math.min(Math.max((e - 0.4) / 0.1, 0), 1);
    return h * (1 - t * t * (3 - 2 * t));
  }

  simStep(p, prev, v) {
    const u = this.uniforms;
    const cell = this.cell;
    // Keep the boat near the middle, shifting by whole texels.
    let sx = 0;
    let sz = 0;
    const lim = this.extent * 0.12;
    if (Math.abs(p.x - this.center.x) > lim || Math.abs(p.z - this.center.z) > lim) {
      sx = Math.round((p.x - this.center.x) / cell);
      sz = Math.round((p.z - this.center.z) / cell);
      this.center.x += sx * cell;
      this.center.z += sz * cell;
    }
    u.uShift.value.set(sx, sz);
    u.uPosNow.value.set(p.x - this.center.x, p.z - this.center.z);
    u.uPosPrev.value.set(prev.x - this.center.x, prev.z - this.center.z);
    u.uFwdNow.value.set(p.fx, p.fz);
    u.uFwdPrev.value.set(prev.fx, prev.fz);
    u.uDepthNow.value = p.depth;
    u.uDepthPrev.value = prev.depth;
    u.uSpeed.value = Math.abs(v.speed);
    u.uThrust.value = v.engine * THREE.MathUtils.clamp(v.propWater + 1, 0, 1);
    // A planing hull rides up on top of the water and pushes far less of it
    // aside than its weight at rest would suggest.
    const plane = v.def.physics.planing ? THREE.MathUtils.smoothstep(Math.abs(v.speed), 6, 16) : 0;
    u.uGain.value = this.gain * (1 - 0.7 * plane);
    // White water queued since the last step.
    const n = Math.min(this.splashes.length, 8);
    for (let i = 0; i < n; i++) {
      const q = this.splashes[i];
      u.uSplash.value[i].set(q.x - this.center.x, q.z - this.center.z, q.r, q.amount);
    }
    u.uSplashN.value = n;
    this.splashes.length = 0;
    this.time += this.step;
    u.uTime.value = this.time;
    u.uState.value = this.rt[this.cur].texture;
    this.rowUniforms.uState.value = u.uState.value;

    const r = this.renderer;
    const prevRT = r.getRenderTarget();
    r.setRenderTarget(this.rows);
    r.render(this.rowScene, this.camera);
    const next = 1 - this.cur;
    r.setRenderTarget(this.rt[next]);
    r.render(this.scene, this.camera);
    this.aerUniforms.uAer.value = this.aerRT[this.aerCur].texture;
    this.aerCur = 1 - this.aerCur;
    r.setRenderTarget(this.aerRT[this.aerCur]);
    r.render(this.aerScene, this.camera);
    r.setRenderTarget(prevRT);
    this.cur = next;
  }
}
