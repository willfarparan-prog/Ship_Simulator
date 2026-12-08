import * as THREE from 'three';

// ---------------------------------------------------------------------------
// The night sky: stars, and a moon that lights the sea. The sky shader
// (sky.js) goes dark once the sun is down; this puts the stars in it as
// twilight ends, behind any cloud or fog, and a waxing gibbous moon that
// rises in the afternoon, is highest about 21:00 and sets about 03:00.
// main.js uses moonDir and moonLight for the moonlight and the moon's
// glitter path on the water.
// ---------------------------------------------------------------------------

const R = 4800; // inside the sky box (half-size 5000), beyond the fog veil

const starVS = /* glsl */ `
  attribute float aMag;
  uniform float uBright;
  uniform float uTime;
  varying float vA;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    // Brighter stars are bigger dots; low ones dim and twinkle in the haze.
    float h = normalize(position).y;
    float tw = 1.0 + 0.25 * sin(uTime * (3.0 + aMag * 4.0) + position.x) * (1.0 - h);
    vA = uBright * aMag * smoothstep(-0.02, 0.15, h) * tw;
    gl_PointSize = 1.2 + 2.3 * aMag;
  }`;
const starFS = /* glsl */ `
  varying float vA;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float a = vA * smoothstep(0.5, 0.15, length(c));
    gl_FragColor = vec4(vec3(2.2, 2.25, 2.4), a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const moonFS = /* glsl */ `
  uniform float uBright;
  uniform vec3 uSunLocal; // the sun's direction in the disc's frame (phase)
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    vec3 n = vec3(p, sqrt(1.0 - r2));
    float lit = smoothstep(-0.05, 0.12, dot(n, uSunLocal));
    // A few darker seas on the face.
    float mare = 0.82 + 0.18 * smoothstep(0.2, 0.6, length(p - vec2(-0.25, 0.2))) * smoothstep(0.15, 0.5, length(p - vec2(0.3, -0.15)));
    float edge = smoothstep(1.0, 0.9, r2);
    gl_FragColor = vec4(vec3(5.0, 5.1, 5.3) * lit * mare, uBright * edge * max(lit, 0.04));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export class NightSky {
  constructor(scene) {
    // Stars: a fixed random sky, brightness spread like real magnitudes
    // (many faint, a few bright).
    const N = 2200;
    const pos = new Float32Array(N * 3);
    const mag = new Float32Array(N);
    let s = 12345;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < N; i++) {
      const y = rnd() * 1.05 - 0.05;
      const a = rnd() * Math.PI * 2;
      const rr = Math.sqrt(1 - y * y);
      pos.set([Math.cos(a) * rr * R, y * R, Math.sin(a) * rr * R], i * 3);
      mag[i] = Math.pow(rnd(), 6) * 0.9 + 0.1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aMag', new THREE.BufferAttribute(mag, 1));
    this.starU = { uBright: { value: 0 }, uTime: { value: 0 } };
    this.stars = new THREE.Points(
      g,
      new THREE.ShaderMaterial({ uniforms: this.starU, vertexShader: starVS, fragmentShader: starFS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }),
    );
    this.stars.frustumCulled = false;
    this.stars.renderOrder = 1.2;
    scene.add(this.stars);

    // The moon: a disc about twice its true size (half a degree is only a
    // few pixels), lit on the side toward the sun.
    this.moonU = { uBright: { value: 0 }, uSunLocal: { value: new THREE.Vector3(1, 0, 0) } };
    this.moon = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShaderMaterial({
        uniforms: this.moonU,
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: moonFS,
        transparent: true,
        depthWrite: false,
        fog: false,
      }),
    );
    this.moon.frustumCulled = false;
    this.moon.renderOrder = 1.3;
    scene.add(this.moon);

    this.moonDir = new THREE.Vector3(0, -1, 0);
    this.moonLight = 0; // 0..1: how much moonlight reaches the sea
    this.dark = 0; // 0 day .. 1 full night
    this._m = new THREE.Matrix4();
    this._v = new THREE.Vector3();
  }

  /**
   * @param hour   time of day (0..24)
   * @param sunDir the sun's direction (sky.sunDir)
   * @param clouds 0..1
   * @param camera the camera (the sky stays centred on it)
   */
  update(dt, hour, sunDir, clouds, camera) {
    // Moon: the sun's path, about 9 hours behind it.
    const mh = hour - 9;
    const elev = THREE.MathUtils.degToRad(58 * Math.sin((Math.PI * (mh - 6)) / 12));
    const az = THREE.MathUtils.degToRad(90 + (mh - 6) * 15);
    this.moonDir.set(Math.sin(az) * Math.cos(elev), Math.sin(elev), -Math.cos(az) * Math.cos(elev)).normalize();

    this.dark = THREE.MathUtils.smoothstep(-sunDir.y, -0.02, 0.2); // civil to nautical twilight
    const clear = 1 - THREE.MathUtils.smoothstep(clouds, 0.35, 0.95);
    this.starU.uBright.value = this.dark * clear;
    this.starU.uTime.value += dt;
    this.stars.position.copy(camera.position);
    this.stars.visible = this.starU.uBright.value > 0.01;

    const up = THREE.MathUtils.smoothstep(this.moonDir.y, -0.02, 0.15);
    this.moonLight = up * (1 - 0.8 * clouds * clouds);
    const show = up * (1 - THREE.MathUtils.smoothstep(clouds, 0.6, 1)) * (0.35 + 0.65 * this.dark);
    this.moonU.uBright.value = show;
    this.moon.visible = show > 0.01;
    if (this.moon.visible) {
      const d = R * 0.97;
      this.moon.position.copy(camera.position).addScaledVector(this.moonDir, d);
      this.moon.lookAt(camera.position);
      const size = d * THREE.MathUtils.degToRad(1.0);
      this.moon.scale.set(size, size, 1);
      this.moon.updateMatrixWorld();
      // The sun's direction in the disc's own frame, for the phase.
      this._m.extractRotation(this.moon.matrixWorld).invert();
      this.moonU.uSunLocal.value.copy(sunDir).applyMatrix4(this._m).normalize();
    }
  }
}
