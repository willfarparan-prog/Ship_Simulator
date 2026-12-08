import { Mission, KT, scale, fmtTime, bearing } from './mission.js';
import { project } from '../world/geo.js';

// ---------------------------------------------------------------------------
// Tutorial: first time at the helm, in the go-fast, off Miami Beach in a
// light breeze. One thing at a time: open the throttle, steer for the sea
// buoy, change the view, open her up to 20 kt, run in through the channel
// buoys, slow down before the jetties, stop. Each step says the key and the
// gamepad control for it.
//
// IALA region B (the Americas): coming in from sea, red buoys are on your
// starboard (right) hand: "red right returning".
// ---------------------------------------------------------------------------

const LAT = 25.7628; // Miami Harbor channel centreline (world/places.js)
const SEA_BUOY = project(LAT, -80.078);
const START = { x: SEA_BUOY.x + 1300, z: SEA_BUOY.z + 350 };
// The pairs of channel buoys, from seaward in.
const GATES = [-80.088, -80.096, -80.104, -80.112].map((lon) => project(LAT, lon));
const HALF = 78; // the buoys are about 78 m either side of the line
const INSIDE = project(LAT, -80.1135); // past the last pair
const JETTIES = project(LAT, -80.118); // slow down before here

export class TutorialMission extends Mission {
  constructor() {
    super({
      id: 'tutorial',
      title: 'First time at the helm',
      boat: 'speedboat',
      where: 'Off Miami Beach, at the Government Cut sea buoy',
      blurb: 'Go-fast · learn the throttle, the wheel and the views, then run in through the channel buoys',
      timeLimit: 12 * 60,
      par: 5 * 60,
      briefing: [
        'You have the go-fast: a 12.5 m offshore powerboat with twin outboards, 70 kt flat out. She is lying stopped a mile off Miami Beach in a <b>light breeze</b>. We\'ll take her in to Government Cut, one thing at a time.',
        '<b>Throttle</b>: hold <kbd>W</kbd> to open it, <kbd>S</kbd> to close it and go astern. On a gamepad, the right trigger opens it and the left closes it. <kbd>Z</kbd> (or <b>B</b>) is all stop.',
        '<b>Steering</b>: <kbd>A</kbd> and <kbd>D</kbd> turn the wheel to port and starboard; on a gamepad, the left stick. A small boat answers quickly: small movements.',
        '<b>Views</b>: <kbd>V</kbd> (or <b>Y</b>) goes from the chase camera to the helm seat and to a free camera. Drag the mouse, or the right stick, to look round.',
        'A planing boat with the throttle closed carries her way a long time: to stop, give her a <b>touch astern</b> and come back to neutral.',
        'Coming in from sea in the Americas the <b>red buoys stay on your right</b> ("red right returning") and the green on your left. Keep between them.',
      ],
    });
  }

  start(world) {
    const v = (this.v = world.vessel('speedboat'));
    world.weather({ windKts: 8, windFrom: 100, preset: 'Calm' });
    world.place(v, START.x, START.z, 0);
    world.drive('speedboat');
    this.cam0 = world.cameraMode ?? 'chase';
    this.marks = [{ kind: 'circle', x: SEA_BUOY.x, z: SEA_BUOY.z, r: 150, label: 'Sea buoy' }];
    this.setObjectives([
      { id: 'throttle', text: 'Open the throttle: hold W (gamepad: right trigger)', done: 'Throttle open' },
      { id: 'buoy', text: 'Steer for the sea buoy, to the west: A / D (left stick)', done: 'At the sea buoy' },
      { id: 'camera', text: 'Change the view: V (gamepad: Y)', done: 'Changed the view' },
      { id: 'speed', text: 'Open her up to 20 kt toward the channel', done: 'Up to 20 kt' },
      { id: 'channel', text: 'Run in between the buoys: red on your right', done: 'Through the channel buoys' },
      { id: 'slow', text: 'Slow to under 5 kt before the jetties: S (left trigger)', done: 'Slowed for the jetties' },
      { id: 'stop', text: 'Take the way off her: a touch astern (S), then all stop (Z / gamepad B)', done: 'Stopped - well done' },
    ]);
    this.gates = GATES.map(() => null); // metres off the line when passed
    this.bumps = 0;
    this._bumping = false;
    this.fastAtJetties = null; // speed passing the jetty line, if not slowed yet
    this.topSpeed = 0;
    this.begin();
    world.flash(this.current.text);
  }

  tick(dt, world) {
    if (!super.tick(dt)) return;
    const v = this.v;
    this.topSpeed = Math.max(this.topSpeed, v.speed);
    if (v.shallow?.ground.touching && v.sog > 3 * KT) return this.fail('Ran aground');
    // Knocks: counted, a hard one ends it.
    const hit = v.impact > 0.3;
    if (hit && !this._bumping) this.bumps++;
    this._bumping = hit;
    if (v.impact > 2.5) return this.fail('Hit something hard');
    // The channel buoys: where she crosses each pair's line.
    this.gates.forEach((g, i) => {
      if (g !== null || this.step < 1) return;
      if (v.pos.x < GATES[i].x) this.gates[i] = Math.abs(v.pos.z - GATES[i].z);
    });
    if (this.fastAtJetties === null && v.pos.x < JETTIES.x && this.step <= 5) {
      this.fastAtJetties = v.speed;
      world.flash(`Too fast past the jetties (${(v.speed / KT).toFixed(0)} kt): slow down`);
    }
    switch (this.current?.id) {
      case 'throttle':
        if (v.throttleCmd > 0.3) this.advance(world);
        break;
      case 'buoy':
        if (Math.hypot(v.pos.x - SEA_BUOY.x, v.pos.z - SEA_BUOY.z) < 150) this.advance(world);
        break;
      case 'camera':
        if (world.cameraMode && world.cameraMode !== this.cam0) this.advance(world);
        break;
      case 'speed':
        if (v.speed > 20 * KT) this.advance(world);
        break;
      case 'channel':
        if (v.pos.x < INSIDE.x) this.advance(world);
        break;
      case 'slow':
        if (v.speed < 5 * KT) this.advance(world);
        break;
      case 'stop':
        if (Math.abs(v.throttleCmd) < 0.1 && Math.abs(v.speed) < 1 * KT) this.advance(world);
        break;
    }
  }

  readout() {
    if (!this.v || this.status !== 'running') return '';
    const v = this.v;
    const kts = `${(v.speed / KT).toFixed(1)} kt · throttle ${Math.round(v.throttleCmd * 100)}%`;
    const id = this.current?.id;
    if (id === 'buoy') {
      const d = Math.hypot(v.pos.x - SEA_BUOY.x, v.pos.z - SEA_BUOY.z);
      const brg = bearing(SEA_BUOY.x - v.pos.x, SEA_BUOY.z - v.pos.z);
      return `Sea buoy ${Math.round(d)} m, bearing ${String(Math.round(brg) % 360).padStart(3, '0')}° · heading ${String(Math.round(v.heading)).padStart(3, '0')}° · ${kts}`;
    }
    if (id === 'channel') {
      const made = this.gates.filter((g) => g !== null && g < HALF).length;
      const passed = this.gates.filter((g) => g !== null).length;
      const off = v.pos.z - SEA_BUOY.z; // + south of the line
      const side = Math.abs(off) < 15 ? 'on the line' : `${Math.round(Math.abs(off))} m ${off > 0 ? 'south (green side)' : 'north (red side)'}`;
      return `Buoys ${made}/${passed} passed inside · ${side} · ${kts}`;
    }
    return kts;
  }

  scoreItems() {
    const t = this.endTime;
    const made = this.gates.filter((g) => g !== null && g < HALF).length;
    const fast = this.fastAtJetties;
    return [
      { label: 'Time', detail: `${fmtTime(t)} (par ${fmtTime(this.par)})`, points: scale(t, this.par, this.timeLimit, 30), of: 30 },
      { label: 'Inside the channel', detail: `${made} of ${GATES.length} pairs of buoys`, points: made * 10, of: 40 },
      {
        label: 'Speed at the jetties',
        detail: fast === null ? 'slowed down in time' : `${(fast / KT).toFixed(0)} kt`,
        points: fast === null ? 15 : scale(fast, 5 * KT, 25 * KT, 15),
        of: 15,
      },
      { label: 'No bumps', detail: this.bumps ? `${this.bumps}` : 'none', points: Math.max(0, 15 - this.bumps * 8), of: 15 },
    ];
  }

  stop() {}
}
