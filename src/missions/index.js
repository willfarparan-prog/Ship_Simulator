import { DockingMission } from './docking.js';
import { TowMission } from './tow.js';
import { TutorialMission } from './tutorial.js';

// ---------------------------------------------------------------------------
// The missions on offer, in the order the menu lists them. Each entry makes
// a fresh mission (a retry starts from scratch).
// ---------------------------------------------------------------------------

export const MISSIONS = [
  { id: 'tutorial', make: () => new TutorialMission() },
  { id: 'tow-container', make: () => new TowMission() },
  { id: 'dock-yacht', make: () => new DockingMission() },
].map((m) => {
  const sample = m.make();
  return { ...m, title: sample.title, blurb: sample.blurb, boat: sample.boat, where: sample.where };
});
