import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Drawing of the water shipped on deck. The water itself (how much, where it
// lies, how it pours in and drains) is simulated in sim/deck-water.js; this
// lays one small flat quad per deck cell at the simulated level over the wet
// part of the deck. The deck hides the edges where the cells dip below it.
// ---------------------------------------------------------------------------

const _m = new THREE.Matrix4();

export class DeckWaterView {
  /** sim: the DeckWaterSim; v: the vessel (pose, cg); model: its model group. */
  constructor(sim, v, model) {
    this.sim = sim;
    this.v = v;
    const cells = sim.cells;
    const pos = new Float32Array(cells.length * 4 * 3);
    const idx = [];
    for (let c = 0; c < cells.length; c++) {
      const b = c * 4;
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    const nrm = new Float32Array(pos.length);
    for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    this.mesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({ color: 0x4f9aa0, roughness: 0.12, metalness: 0, side: THREE.DoubleSide }),
    );
    this.mesh.renderOrder = 0.45; // before the lid that keeps the sea out (mask.js)
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.userData.noMerge = true;
    this.mesh.userData.noShadow = true;
    model.add(this.mesh);
  }

  /** Move the cells to the water level, for the pose the boat is drawn at. */
  update() {
    const sim = this.sim;
    const L = sim.level;
    if (!(sim.volume > 0) || !Number.isFinite(L)) {
      this.mesh.visible = false;
      return;
    }
    const v = this.v;
    const cg = v.cg;
    _m.makeRotationFromQuaternion(v.q);
    const e = _m.elements;
    // Solve for the model height that lands at world height L.
    const e5 = Math.abs(e[5]) > 0.2 ? e[5] : 0.2;
    const pos = this.mesh.geometry.attributes.position.array;
    let k = 0;
    for (const c of sim.cells) {
      const wy = v.pos.y + e[1] * (c.x - cg.x) + e[5] * (c.floor - cg.y) + e[9] * (c.z - cg.z);
      const wet = L > wy - 0.02;
      for (const q of c.corners) {
        pos[k++] = q.x;
        // Never below the deck: there the hull narrows under the deck edge,
        // and a corner that low would poke out through the topsides.
        const y = cg.y + (L - v.pos.y - e[1] * (q.x - cg.x) - e[9] * (q.z - cg.z)) / e5;
        pos[k++] = wet ? Math.max(y, q.floor - 0.02) : q.floor - 0.3;
        pos[k++] = q.z;
      }
    }
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.visible = true;
  }
}
