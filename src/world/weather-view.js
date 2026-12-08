import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Drawing the weather (sim/weather.js decides it):
//
//   the veil    fog, haze and rain between you and everything a few
//               kilometres off: a sphere round the camera whose opacity is
//               the light lost along each line of sight (the path through a
//               layer of fog or rain, longer toward the horizon). A copy
//               sits in the sky's reflection scene, so the water and the
//               boats' reflections go grey in the fog too.
//   rain        streaks falling past the camera, slanting with the wind,
//               as many as the rain is heavy
//   shafts      the grey curtain of rain under each squall cell, seen from
//               outside it: you watch it come
//
// Cheap: one sphere, one line set (a few thousand streaks drawn on the
// GPU from a fixed buffer), a cylinder per squall in view.
// ---------------------------------------------------------------------------

const VEIL_RANGE = 4500; // m: the veil stands in for everything beyond this
const CLEAR_VIS = 30000; // m: the clear-air haze the sky and water already draw

const veilVS = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const veilFS = /* glsl */ `
  uniform vec3 uColor;
  uniform float uSigma;  // extinction (1/m), above the clear air's
  uniform float uLayer;  // depth of the fog or rain layer (m)
  varying vec3 vDir;
  void main() {
    vec3 d = normalize(vDir);
    float path = d.y > 0.0 ? min(${VEIL_RANGE.toFixed(1)}, uLayer / max(d.y, 1e-3)) : ${VEIL_RANGE.toFixed(1)};
    float a = 1.0 - exp(-uSigma * path);
    gl_FragColor = vec4(uColor, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const rainVS = /* glsl */ `
  attribute vec3 aSeed;
  attribute float aEnd;
  uniform vec3 uCam;
  uniform vec3 uBox;
  uniform vec3 uVel;
  uniform float uTime;
  uniform float uLen;
  varying float vEnd;
  void main() {
    vec3 p = aSeed * uBox + uVel * uTime;
    p = mod(p - uCam + 0.5 * uBox, uBox) - 0.5 * uBox + uCam;
    p -= uVel * uLen * aEnd;
    vEnd = aEnd;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }`;
const rainFS = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vEnd;
  void main() {
    gl_FragColor = vec4(uColor, uOpacity * (1.0 - 0.85 * vEnd));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const shaftVS = /* glsl */ `
  varying vec3 vN;
  varying vec3 vV;
  varying float vH;
  varying float vAng;
  void main() {
    vAng = atan(position.z, position.x);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vN = normalize(mat3(modelMatrix) * normal);
    vV = normalize(cameraPosition - wp.xyz);
    vH = uv.y;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }`;
const shaftFS = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec3 vN;
  varying vec3 vV;
  varying float vH;
  varying float vAng;
  void main() {
    // Thickest through the middle of the curtain, soft at its edges and
    // where it meets the cloud, in uneven streaks of heavier rain.
    float through = pow(abs(dot(normalize(vN), normalize(vV))), 0.6);
    float streak = 0.72 + 0.16 * sin(vAng * 23.0 + vH * 2.0) + 0.12 * sin(vAng * 57.0 - vH * 5.0);
    float a = uOpacity * through * streak * (1.0 - smoothstep(0.6, 1.0, vH));
    gl_FragColor = vec4(uColor, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export class WeatherView {
  /**
   * @param scene    the main scene
   * @param envScene the sky's reflection scene (sky.envScene)
   */
  constructor(scene, envScene) {
    this.uniforms = {
      uColor: { value: new THREE.Color(0.5, 0.5, 0.5) },
      uSigma: { value: 0 },
      uLayer: { value: 300 },
    };
    const veilMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: veilVS,
      fragmentShader: veilFS,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      fog: false,
    });
    this.veil = new THREE.Mesh(new THREE.SphereGeometry(VEIL_RANGE, 32, 16), veilMat);
    this.veil.frustumCulled = false;
    this.veil.renderOrder = 1.5; // after the sky, before lights
    scene.add(this.veil);
    // The reflection copy, inside the small sky box the cube camera sees.
    this.envVeil = new THREE.Mesh(new THREE.SphereGeometry(45, 32, 16), veilMat);
    this.envVeil.frustumCulled = false;
    envScene?.add(this.envVeil);

    // Rain streaks.
    const N = 7000;
    const seed = new Float32Array(N * 2 * 3);
    const end = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) {
      const s = [Math.random(), Math.random(), Math.random()];
      for (let k = 0; k < 2; k++) {
        seed.set(s, (i * 2 + k) * 3);
        end[i * 2 + k] = k;
      }
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 2 * 3), 3));
    rg.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
    rg.setAttribute('aEnd', new THREE.BufferAttribute(end, 1));
    this.rainN = N;
    this.rainU = {
      uCam: { value: new THREE.Vector3() },
      uBox: { value: new THREE.Vector3(70, 40, 70) },
      uVel: { value: new THREE.Vector3(0, -9, 0) },
      uTime: { value: 0 },
      uLen: { value: 0.03 },
      uColor: { value: new THREE.Color(0.7, 0.72, 0.75) },
      uOpacity: { value: 0.3 },
    };
    this.rain = new THREE.LineSegments(
      rg,
      new THREE.ShaderMaterial({ uniforms: this.rainU, vertexShader: rainVS, fragmentShader: rainFS, transparent: true, depthWrite: false, fog: false }),
    );
    this.rain.frustumCulled = false;
    this.rain.renderOrder = 3;
    this.rain.visible = false;
    scene.add(this.rain);

    // Rain shafts under the squalls.
    this.shaftGeo = new THREE.CylinderGeometry(1, 1, 1, 32, 1, true);
    this.shaftGeo.translate(0, 0.5, 0);
    this.shafts = [];
    this.shaftGroup = new THREE.Group();
    scene.add(this.shaftGroup);
    this._c = new THREE.Color();
  }

  /**
   * @param o { origin, camera, local (weather where you are), cells,
   *            light (0 night .. 1 full day), dt }
   */
  update(o) {
    const { origin, camera, local, cells, light } = o;
    const u = this.uniforms;
    // Extinction beyond the clear air's, split into fog (a shallow layer)
    // and rain (falling from cloud a kilometre or more up).
    const sFog = local.fogVis < 1e8 ? 3 / local.fogVis : 0;
    const sAll = Math.max(0, 3 / local.visibility - 3 / CLEAR_VIS);
    const sRain = Math.max(0, sAll - sFog);
    u.uSigma.value = sAll;
    u.uLayer.value = sAll > 0 ? (Math.min(sFog, sAll) * 250 + sRain * 1500) / sAll : 300;
    // Fog is white in daylight, darker under rain cloud, all but black at night.
    const dark = 1 - 0.35 * local.clouds - 0.25 * Math.min(local.rain / 30, 1);
    u.uColor.value.setRGB(3.0, 3.15, 3.35).multiplyScalar(light * dark + 0.012);
    this.veil.position.copy(camera.position);
    this.veil.visible = sAll > 1e-6;
    this.envVeil.visible = this.veil.visible;

    // Rain past the camera.
    const R = local.rain;
    this.rain.visible = R > 0.3;
    if (this.rain.visible) {
      const ru = this.rainU;
      ru.uCam.value.copy(camera.position);
      ru.uTime.value = (ru.uTime.value + o.dt) % 600;
      // Falling at 6-9 m/s, blown along by the wind.
      const th = (local.windFrom * Math.PI) / 180;
      const w = Math.min(local.windSpeed, 25) * 0.8;
      ru.uVel.value.set(-Math.sin(th) * w, -(6 + Math.min(R, 50) / 15), Math.cos(th) * w);
      const n = Math.round(this.rainN * Math.min(1, 0.08 + R / 40));
      this.rain.geometry.setDrawRange(0, n * 2);
      ru.uOpacity.value = 0.12 + 0.18 * Math.min(R / 30, 1);
      ru.uColor.value.setRGB(0.7, 0.72, 0.76).multiplyScalar(0.25 + 1.6 * light);
    }

    // Shafts: one per squall in view, faded out when you are under it.
    const cx = origin.x + camera.position.x;
    const cz = origin.z + camera.position.z;
    let n = 0;
    for (const c of cells) {
      if (c.I < 0.05) continue;
      const d = Math.hypot(c.x - cx, c.z - cz);
      if (d > 30000) continue;
      const inside = 1 - THREE.MathUtils.smoothstep(d, c.r * 0.7, c.r * 1.4);
      // Seen through the air between you and its near edge.
      const through = Math.exp(-sAll * Math.max(d - c.r, 0));
      const a = Math.min(0.95, 0.55 + c.rain / 60) * c.I * (1 - inside) * through;
      if (a < 0.02) continue;
      let m = this.shafts[n];
      if (!m) {
        m = new THREE.Mesh(
          this.shaftGeo,
          new THREE.ShaderMaterial({
            uniforms: { uColor: { value: new THREE.Color() }, uOpacity: { value: 0 } },
            vertexShader: shaftVS,
            fragmentShader: shaftFS,
            transparent: true,
            depthWrite: false,
            fog: false,
          }),
        );
        m.frustumCulled = false;
        m.renderOrder = 1.6; // over the veil: it fades itself for its own distance
        this.shafts.push(m);
        this.shaftGroup.add(m);
      }
      m.visible = true;
      m.position.set(c.x - origin.x, -2, c.z - origin.z);
      m.scale.set(c.r * 0.9, 1400, c.r * 0.9);
      m.material.uniforms.uOpacity.value = a;
      // Dark grey under the cloud, against a brighter horizon.
      m.material.uniforms.uColor.value.setRGB(0.4, 0.44, 0.5).multiplyScalar(light + 0.01);
      n++;
    }
    for (let i = n; i < this.shafts.length; i++) this.shafts[i].visible = false;
  }
}

/**
 * How much of the sunlight falls on things (0 at night .. 1), for the fog
 * and rain colours: from the sun's height, darker under cloud.
 */
export function daylightFor(sunY, clouds) {
  const sun = THREE.MathUtils.smoothstep(sunY, -0.12, 0.35);
  return sun * (1 - 0.45 * clouds * clouds);
}
