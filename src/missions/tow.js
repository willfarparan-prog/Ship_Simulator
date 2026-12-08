import { Mission, KT, scale, bearing, fmtTime } from './mission.js';
import { Line, fittings } from '../sim/lines.js';
import { Vector3 } from '../sim/math.js';
import { project } from '../world/geo.js';

// ---------------------------------------------------------------------------
// Tow: a 220 m container ship has lost her engine two miles off Bal Harbour
// (north Miami Beach) and is drifting in a fresh easterly toward the shoals
// inside the 12 m line, where she will go aground (11 m draft; the depths
// are the charted ones, world/channels.js). Get the tug's towline onto her
// bow and drag her out to the anchorage beyond the reef edge, then bring
// her up so she can let go her anchor.
//
// The tow is the sim's physics all the way: one tug of 70 t bollard pull
// against 66,000 t of ship and the wind on her stacks, a nylon towline that
// stretches and snatches (and parts past its breaking load), and a tug that
// is dragged over on her side if the line gets round abeam of her (girting)
// while she is going ahead: our tug heels hard and the line nears its
// breaking load before she would capsize, so here it shows as heel and a
// parted line rather than a rolled tug.
//
// Judged on: time, the most load the towline took, any contact with the
// ship, how far the tug heeled, and where the ship ends up anchored.
// ---------------------------------------------------------------------------

const SHIP = project(25.9, -80.087); // drifting in about 22 m, 850 m outside the 12 m line
const ANCHORAGE = { ...project(25.9, -80.0755), r: 350 }; // 30-90 m, over the reef edge
const TOWLINE = { breakingLoad: 2.0e6, stretch: 0.2, damping: 0.15 }; // ~200 t nylon hawser
const PAY_OUT = 110; // m of towline out once it is fast
const AGROUND = 350; // m from the shoreline: she is on the beach (the shoals stop her well before)
const ANCHOR_KT = 2; // slow enough to let go the anchor and let it bring her up

export class TowMission extends Mission {
  constructor() {
    super({
      id: 'tow-container',
      title: 'Dead ship off Bal Harbour',
      boat: 'tug',
      where: 'Atlantic, two miles off Bal Harbour',
      blurb: '32 m ASD tug · get a towline on a drifting container ship and tow her to the anchorage',
      timeLimit: 40 * 60,
      par: 18 * 60,
      briefing: [
        'The container ship <b>Atlantic Meridian</b> (220 m, 66,000 t) has lost her main engine two miles off Bal Harbour. With <b>22 kt from the east</b> on her side she is drifting toward the shoals: she draws 11 m, and inside the 12 m line she will go aground. You are the nearest tug.',
        'Close her, come up under her <b>bow</b> with the tug\'s stern toward her, and match her drift. When your towing hook is within 40 m of her bow press <b>L</b>: the deckhands pass the towline and pay out 110 m of it.',
        'Tow her out to the <b>anchorage</b> (the yellow ring on the chart). Inside it, at under 2 kt, she lets go her anchor; ease off while it brings her up, then press <b>L</b> to slip the tow. A dead ship has very little drag at low speed and carries her way a long time, so slow the tow well before you get there.',
        'Mind the towline: take the strain gently, don\'t let it snatch, and never let it get round abeam while you are going ahead (girting) - it heels the tug hard over and can part the line. You have one spare towline.',
      ],
    });
    this.anchorage = ANCHORAGE;
    this.towline = null;
    this.spares = 1;
  }

  start(world) {
    const tug = (this.v = world.vessel('tug'));
    const ship = (this.ship = world.vessel('container'));
    world.weather({ windKts: 22, windFrom: 95, preset: 'Moderate' });
    world.place(ship, SHIP.x, SHIP.z, 15);
    for (const e of ship.systems.engines) e.state = 'off';
    ship.throttleCmd = 0;
    ship.systems.order = 4; // telegraph at stop
    ship.disabled = true;
    // The tug comes out of Haulover Inlet, 800 m to the south-southeast.
    const tx = SHIP.x + 300;
    const tz = SHIP.z + 750;
    world.place(tug, tx, tz, bearing(SHIP.x - tx, SHIP.z - tz));
    world.drive('tug');
    // Towing hook on the tug's after deck (model coordinates, like the hull).
    const h = tug.def.hull;
    this.hook = new Vector3(0, h.deck((8.1 + h.L / 2) / h.L) + 1.4, 8.1).sub(tug.cg);
    this.bow = fittings(ship).bow;
    this.marks = [{ kind: 'circle', x: ANCHORAGE.x, z: ANCHORAGE.z, r: ANCHORAGE.r, label: 'Anchorage' }];
    this.setObjectives([
      { id: 'close', text: 'Close the disabled ship', done: 'Alongside the casualty' },
      { id: 'connect', text: 'Get under her bow and press L to pass the towline', done: 'Towline fast' },
      { id: 'tow', text: 'Tow her out to the anchorage', done: 'In the anchorage' },
      { id: 'anchor', text: 'Slow her to under 2 kt inside the anchorage to let go the anchor', done: 'Anchor let go' },
      { id: 'slip', text: 'Ease off while her anchor brings her up, then press L to slip the tow', done: 'Tow slipped - ship safely anchored' },
    ]);
    this.contacts = 0;
    this.worstContact = 0;
    this._inContact = false;
    this.maxHeel = 0;
    this.closestToBeach = Infinity;
    this.leastWater = Infinity; // under her keel, m
    this.peakLoad = 0;
    this.parted = 0;
    this._hold = 0;
    this.begin();
    world.flash(this.current.text);
  }

  hookWorld(out = new Vector3()) {
    return out.copy(this.hook).applyQuaternion(this.v.q).add(this.v.pos);
  }

  bowWorld(out = new Vector3()) {
    return out.copy(this.bow).applyQuaternion(this.ship.q).add(this.ship.pos);
  }

  tick(dt, world) {
    if (!super.tick(dt)) return;
    const tug = this.v;
    const ship = this.ship;

    const hit = tug.impact ?? 0;
    if (hit > 0.15 && !this._inContact) {
      this.contacts++;
      this.worstContact = Math.max(this.worstContact, hit);
      world.flash(`Contact! ${hit.toFixed(2)} m/s`);
    }
    this._inContact = hit > 0.1;
    if (hit > 1.5) return this.fail(`Heavy contact at ${(hit / KT).toFixed(1)} kt - the tug is holed`);
    const roll = Math.abs(tug.attitude.roll);
    this.maxHeel = Math.max(this.maxHeel, roll);
    if (roll > 60) return this.fail('The tug was rolled over (girted) by her own towline');
    const beach = world.distanceToCoast(ship.pos.x, ship.pos.z, 3000);
    this.closestToBeach = Math.min(this.closestToBeach, beach);
    if (beach < AGROUND) return this.fail('The ship has gone aground off Bal Harbour');
    this.leastWater = Math.min(this.leastWater, ship.shallow.ukc - ship.shallow.squat);
    if (ship.shallow.ground.touching) return this.fail(`The ship has gone aground on the shoals in ${ship.shallow.depth.toFixed(1)} m`);

    const tl = this.towline;
    if (tl) {
      this.peakLoad = Math.max(this.peakLoad, tl.load);
      if (tl.parted) {
        this.parted++;
        this.note(`${fmtTime(this.time)}  Towline parted at ${(tl.peak / 9.81e3).toFixed(0)} t`);
        world.removeLine(tl);
        tl.release();
        this.towline = null;
        if (this.spares <= 0) return this.fail('The towline parted and there is no spare left');
        this.spares--;
        world.flash('Towline parted! Pass the spare (L)');
        this.goBack('connect', world);
        return;
      }
    }

    const id = this.current?.id;
    const inside = Math.hypot(ship.pos.x - ANCHORAGE.x, ship.pos.z - ANCHORAGE.z) < ANCHORAGE.r;
    if (id === 'close') {
      if (tug.pos.distanceTo(ship.pos) < 300) this.advance(world);
    } else if (id === 'tow') {
      if (inside) this.advance(world);
    } else if (id === 'anchor') {
      this._hold = inside && ship.sog < ANCHOR_KT * KT ? this._hold + dt : 0;
      if (this._hold > 3) {
        ship.systems.toggleAnchor();
        world.flash('Let go! The anchor is down');
        this.advance(world);
      }
    }
  }

  action(name, world) {
    if (name !== 'lines' || this.status !== 'running') return;
    if (this.towline) {
      if (this.current?.id !== 'slip') return world.flash('Not yet - get her anchored in the anchorage first');
      if (this.ship.sog > 0.3 * KT) return world.flash(`She is still making ${(this.ship.sog / KT).toFixed(1)} kt - wait for the anchor to bring her up`);
      this.final = Math.hypot(this.ship.pos.x - ANCHORAGE.x, this.ship.pos.z - ANCHORAGE.z);
      this.slip(world);
      this.advance(world);
      return;
    }
    const tug = this.v;
    const ship = this.ship;
    const d = this.hookWorld().distanceTo(this.bowWorld());
    if (d > 40) return world.flash(`Too far from her bow to pass a line (${d.toFixed(0)} m, need 40 m)`);
    const rel = Math.hypot(tug.vel.x - ship.vel.x, tug.vel.z - ship.vel.z);
    if (rel > 2 * KT) return world.flash(`Match her speed first (${(rel / KT).toFixed(1)} kt apart)`);
    const line = new Line({ name: 'Towline', a: { body: tug, r: this.hook }, b: { body: ship, r: this.bow }, ...TOWLINE });
    line.length = line.span() + 3;
    line.haul(-1.5, { max: PAY_OUT });
    line.attach();
    world.addLine(line);
    this.towline = line;
    world.flash('Towline fast - paying out to 110 m');
    if (this.current?.id === 'close') this.advance(world);
    if (this.current?.id === 'connect') this.advance(world);
  }

  slip(world) {
    if (!this.towline) return;
    this.towline.release();
    world.removeLine(this.towline);
    this.towline = null;
  }

  readout() {
    if (!this.v || this.status !== 'running') return '';
    const tug = this.v;
    const ship = this.ship;
    const id = this.current?.id;
    const toAnch = Math.max(0, Math.hypot(ship.pos.x - ANCHORAGE.x, ship.pos.z - ANCHORAGE.z) - ANCHORAGE.r);
    const shipLine = `Ship ${(ship.sog / KT).toFixed(1)} kt`;
    const inside = toAnch <= 0;
    if (id === 'close') return `Casualty ${Math.round(tug.pos.distanceTo(ship.pos))} m · ${shipLine}`;
    if (id === 'connect') {
      const d = this.hookWorld().distanceTo(this.bowWorld());
      const rel = Math.hypot(tug.vel.x - ship.vel.x, tug.vel.z - ship.vel.z) / KT;
      return `Hook to her bow ${d.toFixed(0)} m · ${rel.toFixed(1)} kt apart · spare towlines ${this.spares}`;
    }
    const tl = this.towline;
    const load = tl ? `Towline ${(tl.tension / 9.81e3).toFixed(0)} t (${(tl.load * 100).toFixed(0)}% of break) · ${tl.length.toFixed(0)} m` : '';
    if (id === 'tow') return `${load}<br>Anchorage ${Math.round(toAnch)} m · ${shipLine}`;
    if (id === 'anchor') return `${load}<br>${shipLine} (under ${ANCHOR_KT} to anchor) · ${inside ? 'in the anchorage' : `anchorage ${Math.round(toAnch)} m`}`;
    if (id === 'slip') return `${load}<br>${shipLine} · anchor ${ship.systems.anchor.dragging ? 'dragging' : 'holding'} (slip under 0.3 kt)`;
    return '';
  }

  scoreItems() {
    const t = this.endTime;
    const contact = Math.max(0, 15 - this.contacts * 10 - this.worstContact * 10);
    return [
      { label: 'Time', detail: `${fmtTime(t)} (par ${fmtTime(this.par)})`, points: scale(t, this.par, this.timeLimit, 25), of: 25 },
      {
        label: 'Towline',
        detail: `peak ${(this.peakLoad * 100).toFixed(0)}% of breaking load${this.parted ? ` · parted ${this.parted}×` : ''}`,
        points: this.parted ? 0 : scale(this.peakLoad, 0.5, 1, 20),
        of: 20,
      },
      { label: 'Contact with the ship', detail: this.contacts ? `${this.contacts} (worst ${this.worstContact.toFixed(2)} m/s)` : 'none', points: contact, of: 15 },
      { label: 'Tug heel', detail: `${this.maxHeel.toFixed(0)}° at worst`, points: scale(this.maxHeel, 8, 30, 15), of: 15 },
      { label: 'Anchored', detail: `${Math.round(this.final ?? 0)} m from the centre`, points: scale(this.final ?? 0, 100, ANCHORAGE.r, 15), of: 15 },
      { label: 'Kept off the shoals', detail: `least water under her keel ${this.leastWater.toFixed(1)} m`, points: scale(this.leastWater, 8, 1, 10), of: 10 },
    ];
  }

  stop(world) {
    this.slip(world);
    if (this.ship) this.ship.disabled = false;
  }
}
