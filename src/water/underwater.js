import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Seeing the hulls through the water.
//
// The sea is drawn as an opaque surface, so whatever is under it (the
// bottom of a hull, its rudder and propellers) would vanish at the
// waterline. Each frame this draws just the boats (layer 1) into a half-size
// picture with its depth. The water shader (ocean.js) then looks up what
// lies behind each water pixel: where a hull is there, it works out how far
// the light runs through the water to it and back, and lets the hull show
// through, losing red first, then green, then blue, exactly as the sea bed
// does. So in the clear water on the Bahamas banks you can see a keel
// metres down, while in Biscayne Bay it is gone within a metre or two.
// ---------------------------------------------------------------------------

export const HULL_LAYER = 1;

export class UnderwaterView {
  constructor() {
    const depth = new THREE.DepthTexture(1, 1);
    depth.type = THREE.UnsignedIntType;
    this.rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthTexture: depth, depthBuffer: true });
    this.rt.texture.minFilter = this.rt.texture.magFilter = THREE.LinearFilter;
    this.enabled = true;
    this.lightsTagged = false;
    this._size = new THREE.Vector2();
    this._clear = new THREE.Color();
  }

  /** Put a boat's meshes (not its depth-only water masks) on the hull layer. */
  add(object) {
    object.traverse((o) => {
      if (o.isMesh && !o.userData.waterMask) o.layers.enable(HULL_LAYER);
    });
  }

  render(renderer, scene, camera, ocean) {
    const u = ocean.uniforms;
    if (!this.enabled) {
      u.uUnderOn.value = 0;
      return;
    }
    if (!this.lightsTagged) {
      scene.traverse((o) => o.isLight && o.layers.enable(HULL_LAYER));
      this.lightsTagged = true;
    }
    renderer.getDrawingBufferSize(this._size);
    const w = Math.max(1, Math.round(this._size.x / 2));
    const h = Math.max(1, Math.round(this._size.y / 2));
    if (this.rt.width !== w || this.rt.height !== h) this.rt.setSize(w, h);

    const mask = camera.layers.mask;
    const bg = scene.background;
    const fog = scene.fog;
    const autoShadow = renderer.shadowMap.autoUpdate;
    const alpha = renderer.getClearAlpha();
    renderer.getClearColor(this._clear);

    camera.layers.set(HULL_LAYER);
    scene.background = null;
    scene.fog = null;
    renderer.shadowMap.autoUpdate = false; // reuse the last frame's shadows
    renderer.setRenderTarget(this.rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);

    renderer.setClearColor(this._clear, alpha);
    renderer.shadowMap.autoUpdate = autoShadow;
    scene.background = bg;
    scene.fog = fog;
    camera.layers.mask = mask;

    u.uUnderOn.value = 1;
    u.uUnder.value = this.rt.texture;
    u.uUnderDepth.value = this.rt.depthTexture;
    u.uScreen.value.copy(this._size);
    u.uCamNear.value = camera.near;
    u.uCamFar.value = camera.far;
  }
}
