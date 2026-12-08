import * as THREE from 'three';
import { buildHull, paintLivery } from './hull.js';
import { mergeByMaterial } from './parts.js';
import { Wake } from './wake.js';
import { DeckWaterView } from './deckwater.js';
import { VesselSim } from '../sim/vessel-sim.js';
import { Cockpit } from '../cockpit/cockpit.js';

// ---------------------------------------------------------------------------
// A boat as the game shows it: the physics of sim/vessel-sim.js (which this
// extends, so v.pos, v.q, v.speed, v.systems... are the simulation's), plus
// everything drawn: the hull and superstructure model, the deck water, the
// wake ribbon, nav lights, and the moving parts (radar, drives, propellers).
//
// Physics runs at a fixed tick (TICK in sim/vessel-sim.js) while frames come
// whenever the screen asks for them. Between ticks the boat is drawn part
// way from the previous tick's pose to the latest one, so motion stays
// smooth at any frame rate:
//   physicsPose()      before ticking: put the true pose back
//   (ticks)            each tick: savePrevPose() first, then tick()
//   renderPose(alpha)  after ticking: keep the true pose aside and set
//                      pos/q to the blend everything draws from this frame
// So while a frame is drawn, v.pos and v.q are where the boat is shown, and
// the bow wave, spray and camera line up with the hull exactly.
// ---------------------------------------------------------------------------

const _box = new THREE.Box3();
const _r = new THREE.Vector3();
const _f = new THREE.Vector3();

/**
 * Build a boat's model (model coords: keel baseline) and measure its outline
 * above the keel, which the physics needs for the wind. The reference runs
 * (scripts/reference.mjs) use this too, so both see the same boat.
 */
export function buildModel(def) {
  const hull = def.hull;
  const model = new THREE.Group();
  const geo = buildHull(hull);
  const shellMat = new THREE.MeshStandardMaterial({
    vertexColors: !hull.livery,
    map: hull.livery ? paintLivery(hull) : null,
    roughness: hull.roughness ?? 0.5,
    metalness: 0.1,
    side: THREE.DoubleSide,
  });
  const deckMat = new THREE.MeshStandardMaterial({ color: def.deckColor, roughness: def.deckRoughness ?? 0.85, side: THREE.DoubleSide });
  const shell = new THREE.Mesh(geo.shell, shellMat);
  const deck = new THREE.Mesh(geo.deck, deckMat);
  shell.userData.noMerge = deck.userData.noMerge = true;
  model.add(shell, deck);
  model.userData.shell = shell;
  const extras = def.build(model, hull) ?? {};
  mergeByMaterial(model);
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = !o.userData.noShadow && !o.material.transparent;
    o.receiveShadow = !o.userData.noShadow;
  });
  model.updateMatrixWorld(true);
  _box.setFromObject(model);
  const profile = { top: _box.max.y, minZ: _box.min.z, maxZ: _box.max.z };
  return { model, extras, profile };
}

export class Vessel extends VesselSim {
  constructor(def, ocean) {
    const { model, extras, profile } = buildModel(def);
    super(def, ocean, profile);

    this.body = new THREE.Group(); // physics frame, placed in the scene
    this.model = model;
    this.body.add(model);
    model.position.copy(this.cg).negate();
    this.spinners = extras.spinners ?? []; // radar antennas
    this.steerers = extras.steerers ?? []; // outboards / drives that swing with the helm
    this.props = extras.props ?? []; // propellers that turn with the engine
    this.eye = new THREE.Vector3(...def.eye); // model coords (for the bridge camera)

    // Navigation lights: this boat's own copies of the lamp materials, so
    // switching them off on one boat leaves the others lit.
    this.lamps = [];
    this.underwaterLamps = [];
    model.traverse((o) => {
      if (!o.isMesh || !o.material || o.material.emissiveIntensity !== 3) return;
      o.material = o.material.clone();
      (o.material.emissive.getHex() === 0x3fd0ff ? this.underwaterLamps : this.lamps).push(o.material);
    });
    this.systems.hasUnderwaterLights = this.underwaterLamps.length > 0;
    this._lights = null;

    this.wake = new Wake(def.wake);
    this.deckWaterView = new DeckWaterView(this.deckWater, this, model);
    // Working helm: consoles, live instruments, moving controls (built after
    // the outline was measured, so it doesn't change the physics). May move
    // the eye point to the helm seat.
    this.cockpit = new Cockpit(this);

    // Poses for drawing between ticks (see above).
    this.prevPos = new THREE.Vector3();
    this.prevQ = new THREE.Quaternion();
    this.simPos = new THREE.Vector3();
    this.simQ = new THREE.Quaternion();
    this._posed = false;
  }

  place(x, z, headingDeg) {
    super.place(x, z, headingDeg);
    // Moved by hand: no blend from where it was.
    this.prevPos.copy(this.pos);
    this.prevQ.copy(this.q);
    this._posed = false;
  }

  // --- Fixed-tick pose handling ------------------------------------------------

  /** Before the frame's ticks: back to the true (simulated) pose. */
  physicsPose() {
    if (!this._posed) return;
    this.pos.copy(this.simPos);
    this.q.copy(this.simQ);
    this._posed = false;
  }

  /** At the start of each tick: remember where the boat was. */
  savePrevPose() {
    this.prevPos.copy(this.pos);
    this.prevQ.copy(this.q);
  }

  /** After the ticks: draw the boat alpha (0..1) of the way into the tick. */
  renderPose(alpha) {
    this.simPos.copy(this.pos);
    this.simQ.copy(this.q);
    this.pos.lerpVectors(this.prevPos, this.simPos, alpha);
    this.q.slerpQuaternions(this.prevQ, this.simQ, alpha);
    this._posed = true;
  }

  // --- Drawing ------------------------------------------------------------------

  /** Moving parts: radar antennas, steering drives, propellers; lights. */
  animate(dt) {
    for (const s of this.spinners) s.rotation.y += dt * 2.6;
    for (const s of this.steerers) s.rotation.y = this.steer;
    for (const p of this.props) p.rotation.z += dt * this.engine * 40;
    const sys = this.systems;
    const key = `${sys.lights}${sys.underwaterLights}`;
    if (key !== this._lights) {
      this._lights = key;
      for (const m of this.lamps) m.emissiveIntensity = sys.lights ? 3 : 0;
      for (const m of this.underwaterLamps) m.emissiveIntensity = sys.underwaterLights ? 3 : 0;
    }
    this.deckWaterView.update();
  }

  /** Put the model in render space (true position minus the floating origin). */
  syncRender(origin) {
    this.body.position.set(this.pos.x - origin.x, this.pos.y, this.pos.z - origin.z);
    this.body.quaternion.copy(this.q);
  }

  updateWake(dt, origin, light, near) {
    _r.copy(this.propR).applyQuaternion(this.q).add(this.pos);
    _f.set(0, 0, -1).applyQuaternion(this.q);
    this.wake.update(dt, this.ocean, origin, _r, _f, this.speed, this.propWater > -0.3, light, near);
  }
}
