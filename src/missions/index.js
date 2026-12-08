import { DockingMission } from './docking.js';
import { TowMission } from './tow.js';

// ---------------------------------------------------------------------------
// The missions on offer, in the order the menu lists them. Each entry makes
// a fresh mission (a retry starts from scratch).
// ---------------------------------------------------------------------------

export const MISSIONS = [
  { id: 'dock-yacht', make: () => new DockingMission() },
  { id: 'tow-container', make: () => new TowMission() },
].map((m) => {
  const sample = m.make();
  return { ...m, title: sample.title, blurb: sample.blurb, boat: sample.boat, where: sample.where };
});
