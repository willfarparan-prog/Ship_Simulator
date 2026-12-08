// ---------------------------------------------------------------------------
// Career: you start with the go-fast and earn the rest of the fleet by doing
// the jobs. Progress is read from the missions you have completed (their
// best scores, kept by ui/missions.js), so it can never disagree with them.
//
//   tutorial        "First time at the helm" (go-fast)  -> the tug, the tow
//   tow-container   the dead ship off Bal Harbour (tug) -> the superyacht, docking
//   dock-yacht      alongside at the marina (superyacht) -> the tanker
//   5 stars in all                                      -> the container ship
//
// A later job counts for the earlier ones (progress from before the career
// existed carries over). Free play unlocks everything (for trying boats out); it doesn't touch the
// career's progress, and switching it off takes you back to where you were.
//
// Plain JavaScript (no three.js, no DOM): the headless scripts can test it.
// ---------------------------------------------------------------------------

const KEY = 'ship-sim.career';
const BESTS = 'ship-sim.missions';

const store = () => (typeof localStorage === 'undefined' ? null : localStorage);
function read(key, fallback) {
  try {
    return JSON.parse(store()?.getItem(key) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
}
function write(key, value) {
  try {
    store()?.setItem(key, JSON.stringify(value));
  } catch {
    // Private browsing: progress lasts for this visit.
  }
}

/** How each boat and mission is earned. `need` is checked against progress. */
export const UNLOCKS = {
  boats: {
    speedboat: { need: null, how: 'Yours from the start' },
    tug: { need: { mission: ['tutorial', 'tow-container', 'dock-yacht'] }, how: 'Finish the tutorial' },
    yacht: { need: { mission: ['tow-container', 'dock-yacht'] }, how: 'Tow the dead ship to the anchorage' },
    tanker: { need: { mission: ['dock-yacht'] }, how: 'Berth the superyacht at the marina' },
    container: { need: { stars: 5 }, how: 'Earn 5 stars in all' },
  },
  missions: {
    tutorial: { need: null, how: '' },
    'tow-container': { need: { mission: ['tutorial', 'tow-container'] }, how: 'Finish the tutorial first' },
    'dock-yacht': { need: { mission: ['tow-container', 'dock-yacht'] }, how: 'Complete the tow first' },
  },
};

export class Career {
  constructor() {
    const saved = read(KEY, {});
    this.freePlay = !!saved.freePlay;
    // What the player has already been told is unlocked (for the toasts).
    this.seen = new Set(saved.seen ?? []);
  }

  save() {
    write(KEY, { freePlay: this.freePlay, seen: [...this.seen] });
  }

  /** Mission bests: { id: { score, stars } }. */
  bests() {
    return read(BESTS, {});
  }

  stars() {
    return Object.values(this.bests()).reduce((n, b) => n + (b?.stars ?? 0), 0);
  }

  met(need, bests = this.bests()) {
    if (!need) return true;
    // Any one of the missions (a later one counts for the earlier).
    if (need.mission) return need.mission.some((id) => !!bests[id]);
    if (need.stars) return Object.values(bests).reduce((n, b) => n + (b?.stars ?? 0), 0) >= need.stars;
    return false;
  }

  boatUnlocked(id) {
    if (this.freePlay) return true;
    const u = UNLOCKS.boats[id];
    return !u || this.met(u.need);
  }

  missionUnlocked(id) {
    if (this.freePlay) return true;
    const u = UNLOCKS.missions[id];
    return !u || this.met(u.need);
  }

  setFreePlay(on) {
    this.freePlay = on;
    this.save();
  }

  /**
   * Everything earned and not yet announced, as { kind, id } (call after a
   * debrief). Marks them seen.
   */
  newlyUnlocked() {
    const out = [];
    const bests = this.bests();
    for (const kind of ['boats', 'missions']) {
      for (const [id, u] of Object.entries(UNLOCKS[kind])) {
        const key = `${kind}:${id}`;
        if (!u.need || this.seen.has(key) || !this.met(u.need, bests)) continue;
        this.seen.add(key);
        out.push({ kind, id });
      }
    }
    if (out.length) this.save();
    return out;
  }

  /** Forget everything: mission bests and the career. */
  resetProgress() {
    write(BESTS, {});
    this.seen.clear();
    this.freePlay = false;
    this.save();
  }
}
