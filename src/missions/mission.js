// ---------------------------------------------------------------------------
// Missions: a job to do with one boat, judged the way a pilot or a tug
// master would be.
//
// A mission sets the scene (weather, where the boats are, any pier), then
// runs a list of objectives one after another. Each physics tick it checks
// the current one; when the last is done the mission is complete, and if
// anything goes badly wrong it fails. At the end it hands back a debrief:
// the time, a score out of 100 made of a few marked items, and a grade.
//
// Missions don't draw and don't know about the screen: they talk to the
// game through a `world` it gives them (the same calls work headless, see
// scripts/missions.mjs):
//
//   world.vessel(id)                the boat with that fleet id
//   world.drive(id)                 hand the player that boat
//   world.place(v, x, z, heading)   put a boat there, stopped
//   world.weather({ windKts, windFrom, preset })
//   world.distanceToCoast(x, z, r)  metres, up to r
//   world.addPier(pier)             make a pier solid, fendered and seen
//   world.addLine(line) / removeLine(line)   show a rope
//   world.flash(text)               a message for the player
//
// The marks it puts on the chart (`marks`: circles, berths) are drawn by the
// map and the minimap.
// ---------------------------------------------------------------------------

export const KT = 0.514444;

export class Mission {
  constructor(info) {
    Object.assign(this, info); // id, title, boat, where, blurb, briefing, timeLimit
    this.objectives = [];
    this.step = 0;
    this.time = 0;
    this.status = 'ready'; // ready | running | complete | failed
    this.reason = '';
    this.marks = [];
    this.log = [];
  }

  /** Objectives: [{ id, text }], done in order. */
  setObjectives(list) {
    this.objectives = list.map((o) => ({ ...o, state: 'pending' }));
    this.step = 0;
    if (this.objectives[0]) this.objectives[0].state = 'active';
  }

  get current() {
    return this.objectives[this.step] ?? null;
  }

  /** Current objective done: on to the next (or complete). */
  advance(world) {
    const o = this.current;
    if (!o) return;
    o.state = 'done';
    o.at = this.time;
    this.note(`${fmtTime(this.time)}  ${o.done ?? o.text}`);
    this.step++;
    if (this.current) {
      this.current.state = 'active';
      world?.flash(this.current.text);
    } else this.finish('complete');
  }

  /** Back to an earlier objective (a towline parted...). */
  goBack(id, world) {
    const i = this.objectives.findIndex((o) => o.id === id);
    if (i < 0) return;
    for (let k = i; k < this.objectives.length; k++) this.objectives[k].state = 'pending';
    this.step = i;
    this.objectives[i].state = 'active';
    world?.flash(this.objectives[i].text);
  }

  fail(reason) {
    if (this.status !== 'running') return;
    if (this.current) this.current.state = 'failed';
    this.reason = reason;
    this.note(`${fmtTime(this.time)}  ${reason}`);
    this.finish('failed');
  }

  finish(status) {
    this.status = status;
    this.endTime = this.time;
  }

  note(text) {
    this.log.push(text);
  }

  /** Start: subclasses set the scene, then call this. */
  begin() {
    this.status = 'running';
    this.time = 0;
  }

  /** One physics tick. Subclasses check their objectives after this. */
  tick(dt) {
    if (this.status !== 'running') return false;
    this.time += dt;
    if (this.timeLimit && this.time > this.timeLimit) {
      this.fail(`Out of time (${Math.round(this.timeLimit / 60)} min)`);
      return false;
    }
    return true;
  }

  /** A key the player pressed for the mission ('lines'). */
  action() {}

  /** A live reading for the current objective, for the objectives panel. */
  readout() {
    return '';
  }

  /**
   * The debrief: { status, reason, time, score, grade, items: [{ label,
   * detail, points, of }] }. Items are scored only for a completed mission.
   */
  debrief() {
    const items = this.status === 'complete' ? this.scoreItems() : [];
    const score = Math.round(items.reduce((s, i) => s + i.points, 0));
    return {
      status: this.status,
      reason: this.reason,
      time: this.endTime ?? this.time,
      score,
      grade: this.status === 'complete' ? grade(score) : 'Failed',
      stars: this.status === 'complete' ? (score >= 90 ? 3 : score >= 70 ? 2 : 1) : 0,
      items,
      log: this.log,
    };
  }

  scoreItems() {
    return [];
  }
}

export function grade(score) {
  if (score >= 90) return 'Excellent';
  if (score >= 75) return 'Good';
  if (score >= 55) return 'Fair';
  return 'Poor';
}

export function fmtTime(s) {
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

/** Points on a straight scale: full at or below `good`, none at or past `bad`. */
export function scale(value, good, bad, points) {
  const f = (value - bad) / (good - bad);
  return points * Math.min(1, Math.max(0, f));
}

/** Compass heading (deg) of a direction (x east, z south). */
export function bearing(x, z) {
  return (((Math.atan2(x, -z) * 180) / Math.PI) % 360 + 360) % 360;
}

/** Smallest difference between two headings, degrees. */
export function angleDiff(a, b) {
  return Math.abs((((a - b) % 360) + 540) % 360 - 180);
}
