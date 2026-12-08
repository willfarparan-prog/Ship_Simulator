import { Mission, KT, scale, bearing, angleDiff, fmtTime } from './mission.js';
import { tHeadPier } from './pier.js';
import { Line, fittings } from '../sim/lines.js';

// ---------------------------------------------------------------------------
// Docking: bring the superyacht alongside the T-head at Miami Beach Marina,
// starboard side to, and make her fast.
//
// The pier stands off the bay shore of South Beach (the coastline here is
// the game's, good to a few hundred metres, so the pier is placed on it
// rather than on the real marina's survey). A fresh east-southeasterly blows
// across Miami Beach and straight off the berth, so the yacht wants to blow
// away from the pier the moment she stops: the bow thruster and a touch of
// the engines hold her in while the crew get the lines ashore.
//
// Judged on: the berthing speed when she first touches the fenders (the
// figure a harbour master looks at), any hard contact, how long it took,
// how close to the marked berth she lies, and how hard the fenders were
// squeezed.
// ---------------------------------------------------------------------------

// Bay shore of South Beach (world/coast-data.js), and the way out over the water.
const SHORE = { x: -2363, z: -951 };
const ALONG = { x: 0.36486, z: 0.93106 }; // along the shore, toward the SSE
const OUT = { x: -0.93106, z: 0.36486 }; // off the shore, toward the WSW

const LINE = { breakingLoad: 1.8e5, stretch: 0.18, damping: 0.3 }; // 28 mm polyester
const HAUL = { rate: 0.25, hold: 20e3, min: 2 }; // crew on the capstans: snug against the fenders, not bar tight

export class DockingMission extends Mission {
  constructor() {
    super({
      id: 'dock-yacht',
      title: 'Alongside at Miami Beach Marina',
      boat: 'yacht',
      where: 'South Beach, Biscayne Bay side',
      blurb: '50 m superyacht · berth starboard side to on the T-head, 12 kt blowing off the pier',
      timeLimit: 20 * 60,
      par: 5 * 60,
      briefing: [
        'The owner is ashore for dinner on South Beach. Bring <b>Seraphine</b> in from the bay and lay her <b>starboard side to</b> on the outer face of the marina T-head, between the white berth marks, bow to the north-northwest.',
        'The wind is <b>12 kt from the east-southeast</b>, blowing straight off the berth: stop short of the pier and she will blow away from it. Come in at a shallow angle, use the <b>bow thruster</b> (Q / E) and the engines to walk her sideways, and touch the fenders as gently as you can.',
        'When she is lying against the fenders, stopped, press <b>L</b> and the crew put four lines ashore (head line, springs, stern line) and heave them snug. Hold her there until they are fast.',
        'Judged on: berthing speed (under 0.1 m/s is a pilot\'s landing), no hard contact, time (par 5 min), lying on the marks, and not crushing the fenders.',
      ],
    });
    this.pier = tHeadPier({ shore: SHORE, along: ALONG, out: OUT, reach: 60, headLength: 90 });
    this.berthHeading = bearing(-ALONG.x, -ALONG.z); // bow up the pier, toward the NNW
    this.lines = [];
  }

  start(world) {
    const v = (this.v = world.vessel(this.boat));
    world.weather({ windKts: 12, windFrom: 110, preset: 'Moderate' });
    // The berth: her centre when she lies against the fenders, mid-pier.
    this.berth = this.pier.onFace(0, v.def.hull.B / 2 + 0.9);
    this.pier.berth = { ...this.berth, length: v.def.hull.L };
    // The marina keeps a dredged basin off the T-head (world/channels.js).
    this.pier.basin = { kind: 'basin', x: this.berth.x, z: this.berth.z, r: 150, depth: 5 };
    world.addPier(this.pier);
    // Out in the bay, 450 m off and south of the pier, heading in.
    const p = this.pier.onFace(320, 430);
    const aim = this.pier.onFace(-20, 40);
    world.place(v, p.x, p.z, bearing(aim.x - p.x, aim.z - p.z));
    world.drive(this.boat);
    v.fenders = this.pier.fenders;
    this.marks = [
      { kind: 'berth', x: this.berth.x, z: this.berth.z, heading: this.berthHeading, length: v.def.hull.L, label: 'Berth' },
    ];
    this.setObjectives([
      { id: 'approach', text: 'Make your approach to the T-head', done: 'Approaching the berth' },
      { id: 'alongside', text: 'Come alongside starboard side to, on the marks, stopped', done: 'Alongside' },
      { id: 'lines', text: 'Press L to send the lines ashore', done: 'Lines ashore' },
      { id: 'secure', text: 'Hold her alongside while the crew make fast', done: 'All fast - finished with engines' },
    ]);
    this.contacts = 0;
    this.worstContact = 0;
    this._inContact = false;
    this._hold = 0;
    this.begin();
    world.flash(this.current.text);
  }

  /** Where the yacht lies relative to the berth: along the face (m), off it (m), heading error. */
  geometry() {
    const v = this.v;
    const dx = v.pos.x - this.pier.face.x;
    const dz = v.pos.z - this.pier.face.z;
    const along = dx * ALONG.x + dz * ALONG.z;
    const off = dx * OUT.x + dz * OUT.z;
    return { along, off, gap: off - this.v.def.hull.B / 2, hdgErr: angleDiff(v.heading, this.berthHeading) };
  }

  tick(dt, world) {
    if (!super.tick(dt)) return;
    const v = this.v;
    const g = this.geometry();

    // Hard contact with the pier (or anything): count each blow once.
    const hit = v.impact ?? 0;
    if (hit > 0.15 && !this._inContact) {
      this.contacts++;
      this.worstContact = Math.max(this.worstContact, hit);
      world.flash(`Contact! ${hit.toFixed(2)} m/s`);
    }
    this._inContact = hit > 0.1;
    if (hit > 1.0) return this.fail(`Heavy contact at ${(hit / KT).toFixed(1)} kt - she is holed`);
    // Landing on the fenders far too fast crushes them and dents her topsides.
    if (v.fender.maxHit > 0.75) return this.fail(`Landed on the pier at ${v.fender.maxHit.toFixed(2)} m/s - fenders crushed, hull damaged`);
    if (Math.abs(v.attitude.roll) > 60) return this.fail('Capsized');

    const id = this.current?.id;
    if (id === 'approach') {
      if (Math.hypot(v.pos.x - this.berth.x, v.pos.z - this.berth.z) < 150) this.advance(world);
    } else if (id === 'alongside') {
      const ok = Math.abs(g.along) < 8 && g.hdgErr < 10 && g.gap < 0.9 + 1.0 && v.sog < 0.25;
      this._hold = ok ? this._hold + dt : 0;
      if (this._hold > 2) this.advance(world);
    } else if (id === 'secure') {
      const live = this.lines.filter((l) => !l.parted);
      if (!live.length) return this.fail('Every line parted - she has blown off the berth');
      const fast = live.every((l) => !l.winch);
      const still = v.sog < 0.1 && g.gap < 2.5;
      this._hold = fast && still ? this._hold + dt : 0;
      if (this._hold > 5) {
        this.final = g;
        this.advance(world);
      }
    }
    for (const l of this.lines) {
      if (l.parted && !l._told) {
        l._told = true;
        world.flash(`${l.name} parted!`);
        this.note(`${fmtTime(this.time)}  ${l.name} parted`);
      }
    }
  }

  action(name, world) {
    if (name !== 'lines' || this.status !== 'running') return;
    const id = this.current?.id;
    if (this.lines.length) return world.flash('The lines are already ashore');
    if (id !== 'lines' && id !== 'alongside') return world.flash('Too far off to get a line ashore');
    const g = this.geometry();
    if (g.gap > 3 || Math.abs(g.along) > 25) return world.flash(`Too far off to get a line ashore (${g.gap.toFixed(1)} m)`);
    this.putLinesAshore(world);
    if (id === 'alongside') this.advance(world); // alongside done in passing
    this.advance(world);
  }

  putLinesAshore(world) {
    const v = this.v;
    const f = fittings(v);
    const fwd = { x: -ALONG.x, z: -ALONG.z }; // the yacht's bow points this way along the pier
    const world_ = (r) => r.clone().applyQuaternion(v.q).add(v.pos);
    const bollard = (p, ahead) => {
      // The bollard nearest the point `ahead` metres forward of p along the pier.
      const tx = p.x + fwd.x * ahead;
      const tz = p.z + fwd.z * ahead;
      return this.pier.bollards.reduce((a, b) => (Math.hypot(b.x - tx, b.z - tz) < Math.hypot(a.x - tx, a.z - tz) ? b : a));
    };
    const run = [
      ['Head line', f.fwdStbd, 10],
      ['Forward spring', f.fwdStbd, -14],
      ['Aft spring', f.aftStbd, 14],
      ['Stern line', f.aftStbd, -10],
    ];
    for (const [name, r, ahead] of run) {
      const b = bollard(world_(r), ahead);
      const line = new Line({ name, a: { body: v, r }, b: { x: b.x, y: b.y, z: b.z }, ...LINE });
      line.length = line.span() + 1.5; // a little slack as it goes over
      line.haul(HAUL.rate, HAUL);
      line.attach();
      world.addLine(line);
      this.lines.push(line);
    }
    world.flash('Lines ashore - crew heaving in');
  }

  readout() {
    if (!this.v || this.status !== 'running') return '';
    const v = this.v;
    const g = this.geometry();
    const id = this.current?.id;
    if (id === 'approach') return `Berth ${Math.round(Math.hypot(v.pos.x - this.berth.x, v.pos.z - this.berth.z))} m · ${(v.sog / KT).toFixed(1)} kt`;
    const side = `Off the fenders ${Math.max(0, g.gap - 0.9).toFixed(1)} m · ${g.along > 0 ? 'astern of' : 'ahead of'} the mark ${Math.abs(g.along).toFixed(1)} m · heading ${g.hdgErr.toFixed(0)}° out · ${v.sog.toFixed(2)} m/s`;
    if (id === 'secure') {
      const t = this.lines.map((l) => `${l.name.split(' ')[0]} ${l.parted ? 'PARTED' : l.winch ? 'heaving' : `${(l.tension / 1000).toFixed(0)} kN`}`).join(' · ');
      return `${side}<br>${t}`;
    }
    return side;
  }

  scoreItems() {
    const v = this.v;
    const hit = v.fender.maxHit;
    const g = this.final ?? this.geometry();
    const t = this.endTime;
    const contact = Math.max(0, 20 - this.contacts * 10 - this.worstContact * 20);
    const parted = this.lines.filter((l) => l.parted).length;
    return [
      { label: 'Berthing speed', detail: `${hit.toFixed(2)} m/s at the fenders`, points: scale(hit, 0.1, 0.45, 30), of: 30 },
      { label: 'Hard contact', detail: this.contacts ? `${this.contacts} (worst ${this.worstContact.toFixed(2)} m/s)` : 'none', points: contact, of: 20 },
      { label: 'Time', detail: `${fmtTime(t)} (par ${fmtTime(this.par)})`, points: scale(t, this.par, this.par * 3, 20), of: 20 },
      { label: 'On the marks', detail: `${Math.abs(g.along).toFixed(1)} m ${g.along > 0 ? 'astern' : 'ahead'}`, points: scale(Math.abs(g.along), 1.5, 8, 15), of: 15 },
      {
        label: 'Fenders and lines',
        detail: `squeezed ${(v.fender.peakSqueeze * 100).toFixed(0)} cm${parted ? ` · ${parted} line${parted > 1 ? 's' : ''} parted` : ''}`,
        points: Math.max(0, scale(v.fender.peakSqueeze, 0.4, 0.9, 15) - parted * 5),
        of: 15,
      },
    ];
  }

  stop(world) {
    for (const l of this.lines) {
      l.release();
      world.removeLine(l);
    }
    this.lines = [];
    if (this.v) this.v.fenders = null;
  }
}
