import * as THREE from 'three';
import { deckHeight } from '../vessels/hull.js';

// ---------------------------------------------------------------------------
// Keep the sea out of the hulls. The water surface is one big sheet, so in a
// seaway it would show through decks and cockpit floors, or between the
// bulwarks, wherever a wave stands higher than the deck. A lid over the
// whole deck at the top of the gunwale (the bulwark top, or the deck edge
// where there is none), drawn after the boat but before the water, writes
// depth only: the boat stays visible, and any sea surface below the lid
// inside the hull is hidden. A wave that really climbs over the gunwale is
// above the lid, so it shows, and it pours onto the deck (deckwater.js).
// ---------------------------------------------------------------------------

/** Height of the gunwale (watertight edge) at station s, model coords. */
export function gunwaleHeight(h, s) {
  const b = h.bulwark ? h.bulwark(s) : 0;
  return h.deck(s) + (b > 0 ? b - 0.05 : 0);
}

export function addWaterMask(v) {
  const h = v.def.hull;
  const NS = Math.min(h.stations ?? 64, 96);
  const NX = Math.max(h.deckCols ?? 8, 8);
  const pos = [];
  const at = (s, f) => {
    s = Math.min(Math.max(s, 0), 1);
    const w = Math.max(h.halfWidth(s), 0) * f;
    return [w, Math.max(deckHeight(h, s, w), gunwaleHeight(h, s)) + 0.01, -h.L / 2 + s * h.L];
  };
  for (let i = 0; i < NS; i++) {
    const s0 = i / NS;
    const s1 = (i + 1) / NS;
    for (let j = 0; j < NX; j++) {
      const f0 = -1 + (2 * j) / NX;
      const f1 = -1 + (2 * (j + 1)) / NX;
      // Grow each cell a touch so neighbours overlap with no cracks.
      const a = at(s0 - 0.002, f0 - 0.01);
      const b = at(s0 - 0.002, f1 + 0.01);
      const c = at(s1 + 0.002, f0 - 0.01);
      const d = at(s1 + 0.002, f1 + 0.01);
      pos.push(...a, ...c, ...b, ...b, ...c, ...d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const lid = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide }));
  lid.renderOrder = 0.5; // after the boat (0) and the water on deck (0.45), before the sea (1)
  lid.userData.noMerge = true;
  lid.userData.waterMask = true;
  v.model.add(lid);
  return lid;
}
