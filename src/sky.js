import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

// Physically based sky (Preetham) with clouds, plus a small cube map of the
// same sky that the water samples for reflections, ambient light and haze.

export const DEFAULT_SKY = {
  timeOfDay: 16.5, // hours
  clouds: 0.35,
  turbidity: 3,
};

export class SkySystem {
  constructor(renderer, scene) {
    this.renderer = renderer;
    this.params = { ...DEFAULT_SKY };

    this.sky = new Sky();
    this.sky.scale.setScalar(10000);
    scene.add(this.sky);

    // Copy used only for the reflection cube map: no sun disc (the water
    // draws its own sharp sun glitter).
    this.envSky = new Sky();
    this.envSky.scale.setScalar(100);
    this.envSky.material.uniforms.showSunDisc.value = 0;
    this.envScene = new THREE.Scene();
    this.envScene.add(this.envSky);

    this.cubeRT = new THREE.WebGLCubeRenderTarget(256, {
      type: THREE.HalfFloatType,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
    });
    this.cubeCam = new THREE.CubeCamera(1, 1000, this.cubeRT);
    this.envScene.add(this.cubeCam);

    // Average horizon colour, read back from the cube map so land and
    // buildings fade into the same haze as the water.
    this.horizonColor = new THREE.Color(0.5, 0.6, 0.7);
    this._hzRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.UnsignedByteType });
    this._hzPx = new Uint8Array(4);
    this._hzScene = new THREE.Scene();
    this._hzCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this._hzScene.add(
      new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2),
        new THREE.ShaderMaterial({
          uniforms: { uEnv: { value: this.cubeRT.texture } },
          vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
          fragmentShader: `
            uniform samplerCube uEnv;
            void main() {
              vec3 c = vec3(0.0);
              for (int i = 0; i < 12; i++) {
                float a = float(i) * 0.5236;
                c += textureLod(uEnv, normalize(vec3(cos(a), 0.04, sin(a))), 4.0).rgb;
              }
              gl_FragColor = vec4(sqrt(clamp(c / 12.0 / 16.0, 0.0, 1.0)), 1.0);
            }`,
          depthTest: false,
          depthWrite: false,
        }),
      ),
    );

    this.sunDir = new THREE.Vector3();
    this.sunColor = new THREE.Color();
    this.time = 0;
    this.face = 0; // next cube face to refresh
    this.wait = 0; // seconds until the next refresh pass

    this.setParams({});
  }

  get envMap() {
    return this.cubeRT.texture;
  }

  /**
   * soft: the sun or clouds moved a little (the clock, the weather): the
   * reflections catch up a face a frame instead of all at once.
   */
  setParams(changes, soft = false) {
    Object.assign(this.params, changes);
    const h = this.params.timeOfDay;

    // Simple sun path: rises in the east at 06:00, 65 deg high at noon,
    // sets in the west at 18:00.
    const elev = THREE.MathUtils.degToRad(65 * Math.sin((Math.PI * (h - 6)) / 12));
    const az = THREE.MathUtils.degToRad(90 + (h - 6) * 15);
    this.sunDir.set(Math.sin(az) * Math.cos(elev), Math.sin(elev), -Math.cos(az) * Math.cos(elev)).normalize();

    // Sunlight colour after passing through the atmosphere (air mass).
    const elevDeg = Math.max(THREE.MathUtils.radToDeg(elev), -2);
    const airMass = 1 / (Math.max(Math.sin(elev), 0) + 0.50572 * Math.pow(elevDeg + 6.07995, -1.6364));
    const fade = THREE.MathUtils.smoothstep(elevDeg, -2, 3);
    const intensity = 9 * fade;
    this.sunColor.setRGB(
      Math.exp(-airMass * 0.045) * intensity,
      Math.exp(-airMass * 0.11) * intensity,
      Math.exp(-airMass * 0.26) * intensity,
    );

    for (const s of [this.sky, this.envSky]) {
      const u = s.material.uniforms;
      u.sunPosition.value.copy(this.sunDir);
      u.turbidity.value = this.params.turbidity;
      u.rayleigh.value = 1.2;
      u.mieCoefficient.value = 0.004;
      u.mieDirectionalG.value = 0.8;
      u.cloudCoverage.value = this.params.clouds;
      u.cloudDensity.value = 0.5;
    }
    if (!soft) this.dirty = true;
  }

  update(dt, camera) {
    this.time += dt;
    this.sky.position.copy(camera.position);
    this.sky.material.uniforms.time.value = this.time;
    this.envSky.material.uniforms.time.value = this.time;

    const r = this.renderer;
    if (this.dirty) {
      // Sun or weather changed: redo the whole cube now. This also rebuilds
      // the image-based lighting the boats use (three does that once the
      // cube is marked as changed).
      this.cubeCam.update(r, this.envScene);
      this.dirty = false;
      this.face = 0;
      this.wait = 1;
      this.readHorizon();
      return;
    }
    // Clouds drift slowly, so refresh the reflections a face at a time, one
    // face per frame and a full pass every second or so. Spreading it out
    // keeps any single frame from stalling. The boats' lighting is left
    // alone for cloud drift, since rebuilding it takes dozens of passes.
    if (this.wait > 0) {
      this.wait -= dt;
      return;
    }
    const cams = this.cubeCam.children;
    const tex = this.cubeRT.texture;
    const prev = r.getRenderTarget();
    const prevFace = r.getActiveCubeFace();
    const prevMip = r.getActiveMipmapLevel();
    const last = this.face === 5;
    const keepPMREM = tex.needsPMREMUpdate;
    tex.mipmapsAutoUpdate = last; // build the mip chain once all six faces are new
    r.setRenderTarget(this.cubeRT, this.face, 0);
    r.render(this.envScene, cams[this.face]);
    r.setRenderTarget(prev, prevFace, prevMip);
    tex.mipmapsAutoUpdate = true;
    tex.needsPMREMUpdate = keepPMREM;
    this.face = (this.face + 1) % 6;
    if (last) {
      this.wait = 1;
      this.readHorizon();
    }
  }

  /** Average horizon colour, read back without stalling the GPU. */
  readHorizon() {
    const r = this.renderer;
    const prev = r.getRenderTarget();
    r.setRenderTarget(this._hzRT);
    r.render(this._hzScene, this._hzCam);
    r.setRenderTarget(prev);
    if (this._hzBusy) return;
    this._hzBusy = true;
    r.readRenderTargetPixelsAsync(this._hzRT, 0, 0, 1, 1, this._hzPx)
      .then(() => {
        const d = (v) => (v / 255) ** 2 * 16;
        this.horizonColor.setRGB(d(this._hzPx[0]), d(this._hzPx[1]), d(this._hzPx[2]));
      })
      .catch(() => {})
      .finally(() => {
        this._hzBusy = false;
      });
  }
}
