import { encounter, bearingOf, angleTo, STATUS } from './colregs.js';

// ---------------------------------------------------------------------------
// AI traffic: ships and boats that sail the lanes round you and keep the
// Rules of the Road (sim/colregs.js).
//
// Cheap by design, so twenty of them cost less than one of the boats you
// drive. Each is a point that moves along its heading at its speed, with a
// rate of turn and a speed that lag their orders the way a ship's do (a
// container ship takes minutes to come round; a sportfisher seconds). No
// waves, no forces, no hull. Once a second (each on its own beat) a ship
// looks at everything within a few miles, works out the closest point of
// approach and who gives way, and picks a course and speed: the lane, an
// alteration to starboard, slowing down, or holding on as the stand-on
// ship. Ships only exist in a bubble round the player: they are launched
// out of sight on the lanes (or on short trips across open water, for small
// craft) and taken away once they are far behind.
//
// Plain numbers, no drawing (world/traffic-view.js draws them). The world
// comes in through `env`:
//   isClear(x, z, r)  open water at least r from any shore or pier
//   depth(x, z)       metres of water
// ---------------------------------------------------------------------------

const KT = 0.514444;
const D2R = Math.PI / 180;

/**
 * acc: m/s^2 of speed gained (lost a little faster). turnR: turning circle
 * radius in lengths at full rudder. status: under COLREGs (Rule 18).
 */
export const TRAFFIC_TYPES = {
  container: { label: 'Container ship', L: 300, B: 48, draft: 14, kts: [15, 19], acc: 0.012, turnR: 2.6 },
  bulk: { label: 'Bulk carrier', L: 225, B: 32, draft: 12, kts: [11, 14], acc: 0.012, turnR: 2.6 },
  tanker: { label: 'Tanker', L: 245, B: 42, draft: 14, kts: [12, 15], acc: 0.01, turnR: 2.8 },
  cruise: { label: 'Cruise ship', L: 295, B: 36, draft: 8.5, kts: [16, 20], acc: 0.02, turnR: 2.2 },
  cargo: { label: 'General cargo', L: 105, B: 17, draft: 6.5, kts: [10, 13], acc: 0.03, turnR: 2.5 },
  yacht: { label: 'Motor yacht', L: 36, B: 7.8, draft: 2.2, kts: [11, 16], acc: 0.3, turnR: 3 },
  sportfish: { label: 'Sportfisher', L: 14, B: 4.8, draft: 1.3, kts: [18, 26], acc: 1.0, turnR: 3 },
  sail: { label: 'Sailing yacht', L: 13, B: 4.2, draft: 2.1, kts: [5, 7], acc: 0.15, turnR: 3, status: 'sailing' },
  trawler: { label: 'Fishing boat', L: 22, B: 6.5, draft: 2.8, kts: [3, 4.5], acc: 0.2, turnR: 3, status: 'fishing' },
};

// Made-up names (no real ships).
const NAMES = {
  container: ['Atlantic Meridian', 'Gulfstream Express', 'Caribe Horizon', 'Northern Pioneer', 'Coral Trader', 'Blue Latitude', 'Seaboard Venture', 'Pacific Lark'],
  bulk: ['Iron Gannet', 'Cape Halcyon', 'Ocean Pelican', 'Star Bonito'],
  tanker: ['Gulf Sentinel', 'Torm Ridley', 'Marine Aurora', 'Key Petrel'],
  cruise: ['Island Majesty', 'Sea Rhapsody', 'Coral Serenade', 'Ocean Jubilee', 'Bahama Dawn', 'Tropic Allure'],
  cargo: ['Haitian Star', 'Lady Bimini', 'Antilles Trader', 'Caribbean Pride', 'Island Supplier', 'Abaco Freighter'],
  yacht: ['Sea Breeze', 'Blue Moon', 'Pegaso', 'Aquila', 'Lady M', 'Solstice', 'Serenity'],
  sportfish: ['Reel Deal', 'Knot Working', 'Bluewater', 'Hooked Up', 'Sea Hunter', 'Wahoo Too'],
  sail: ['Windsong', 'Second Wind', 'Halcyon', 'Tradewind', 'Odyssey'],
  trawler: ['Miss Lorraine', 'Captain Joe', 'Gulf Harvester', 'Sea Bounty'],
};

const SMALL_TRIPS = { sportfish: 3, yacht: 3, sail: 2, trawler: 1, cargo: 1 };

export const DENSITY = { off: 0, light: 6, normal: 12, busy: 20 };

/** The busy lanes are shared with you: these are its knobs. */
const BUBBLE = 16000; // ships live within this of you
const DESPAWN = 22000;
const SPAWN_MIN = 6500; // launched out of sight (and out of the haze)
const RESTRICTED = 3704; // restricted visibility: under two miles (Rules 6, 19, 35)
const SEED_MIN = 1500; // except when the sea is first filled

function pick(weights, rnd) {
  const list = Object.entries(weights);
  let total = 0;
  for (const [, w] of list) total += w;
  let r = rnd() * total;
  for (const [k, w] of list) if ((r -= w) <= 0) return k;
  return list[list.length - 1][0];
}

/** Safe passing distance between two hulls, metres (Rule 8: a safe distance). */
export function safeDistance(La, Lb) {
  return Math.min(1100, 150 + 1.5 * (La + Lb));
}

export class Traffic {
  /**
   * @param o { routes, env, inChannel(x, z), random }
   */
  constructor(o) {
    this.routes = o.routes ?? [];
    this.env = o.env;
    this.inChannel = o.inChannel ?? (() => false);
    this.rnd = o.random ?? Math.random;
    this.ships = [];
    this.events = []; // { kind: 'signal' | 'contact', ship, text, blasts, target }
    this.count = DENSITY.normal;
    this.time = 0;
    this._spawnT = 0;
    this._seeded = false;
    this._id = 0;
    this._e = {};
    this._own = {};
    this._tgt = {};
    for (const r of this.routes) {
      // Running distance along each lane, for launching ships on it.
      r.cum = [0];
      for (let i = 1; i < r.pts.length; i++) r.cum.push(r.cum[i - 1] + Math.hypot(r.pts[i].x - r.pts[i - 1].x, r.pts[i].z - r.pts[i - 1].z));
    }
  }

  setDensity(name) {
    this.count = DENSITY[name] ?? DENSITY.normal;
    if (!this.count) this.clear();
  }

  clear() {
    this.ships.length = 0;
    this._seeded = false;
    this._seedTries = 0;
  }

  // --- Ships -------------------------------------------------------------------

  /**
   * Put a ship on the water. o: { type, x, z, hdg, kts, path: [{x, z}...],
   * name, ignoreRules }. Without a path she holds her heading.
   */
  add(o) {
    const T = TRAFFIC_TYPES[o.type];
    const names = NAMES[o.type];
    const kts = o.kts ?? T.kts[0] + this.rnd() * (T.kts[1] - T.kts[0]);
    const ship = {
      id: ++this._id,
      type: o.type,
      T,
      name: o.name ?? names[Math.floor(this.rnd() * names.length)],
      // The fields the radar and charts read off the player's boats.
      def: { name: '', hull: { L: T.L, B: T.B } },
      pos: { x: o.x, z: o.z },
      vel: { x: 0, z: 0 },
      heading: o.hdg,
      speed: o.speed ?? kts * KT,
      rot: 0,
      cruise: kts * KT,
      cmdHdg: o.hdg,
      cmdSpeed: kts * KT,
      status: STATUS[T.status ?? 'power'],
      path: o.path ?? null,
      leg: 1,
      channelLegs: o.channelLegs ?? 0,
      avoid: null, // { hdg, speed, until, why }
      roles: new Map(), // target id -> the situation, once it is set (Rule 13(d))
      signals: new Map(), // target id -> when we last sounded to her
      think: this.rnd(), // each thinks on its own beat
      contact: 0,
      ignoreRules: !!o.ignoreRules,
      done: false,
      // For drawing: heave, pitch and roll on the waves (traffic-view.js).
      y: 0,
      pitch: 0,
      roll: 0,
    };
    ship.def.name = `${ship.name} (${T.label})`;
    this._setVel(ship);
    this.ships.push(ship);
    return ship;
  }

  _setVel(s) {
    s.vel.x = Math.sin(s.heading * D2R) * s.speed;
    s.vel.z = -Math.cos(s.heading * D2R) * s.speed;
  }

  /** A path along a lane from distance `at`, one way or the other, kept to starboard. */
  _lanePath(route, at, dir) {
    const pts = dir > 0 ? route.pts : [...route.pts].reverse();
    const cum = dir > 0 ? route.cum : route.cum.map((c) => route.cum[route.cum.length - 1] - c).reverse();
    const off = route.keepRight ?? 0;
    // Each point moved to starboard of the line through it.
    const path = pts.map((p, i) => {
      let nx = 0;
      let nz = 0;
      for (const j of [i - 1, i]) {
        const a = pts[j];
        const b = pts[j + 1];
        if (!a || !b) continue;
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        nx += -(b.z - a.z) / len; // starboard of a heading u is (-uz, ux)
        nz += (b.x - a.x) / len;
      }
      const n = Math.hypot(nx, nz) || 1;
      return { x: p.x + (nx / n) * off, z: p.z + (nz / n) * off };
    });
    let leg = 1;
    while (leg < path.length - 1 && cum[leg] < at) leg++;
    const a = path[leg - 1];
    const b = path[leg];
    const t = Math.min(Math.max((at - cum[leg - 1]) / (cum[leg] - cum[leg - 1]), 0), 1);
    const start = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
    // The narrow channel legs, counted from this end.
    const nLegs = pts.length - 1;
    const ch = route.channel ?? 0;
    const channelLegs = ch;
    const channelFrom = dir > 0 ? 0 : nLegs - ch;
    return { path, leg, start, hdg: bearingOf(b.x - a.x, b.z - a.z), channelLegs, channelFrom };
  }

  /** Launch a ship somewhere between rMin and rMax of (fx, fz). */
  spawn(fx, fz, rMin, rMax) {
    const s = this._spawn(fx, fz, rMin, rMax);
    // Not launched heading straight for you, close by, with no time to act.
    if (s && rMin < SPAWN_MIN) {
      const rx = fx - s.pos.x;
      const rz = fz - s.pos.z;
      const t = Math.max(0, (rx * s.vel.x + rz * s.vel.z) / Math.max(s.speed * s.speed, 1e-6));
      if (t < 15 * 60 && Math.hypot(rx - s.vel.x * t, rz - s.vel.z * t) < 1000) {
        this.ships.splice(this.ships.indexOf(s), 1);
        return null;
      }
    }
    return s;
  }

  _spawn(fx, fz, rMin, rMax) {
    const near = this.routes.filter((r) => r.pts.some((p, i) => i > 0 && segDist(r.pts[i - 1], p, fx, fz) < rMax));
    if (near.length && this.rnd() < 0.7) {
      // On a lane: a spot on it in the ring.
      let total = 0;
      for (const r of near) total += r.weight ?? 1;
      let k = this.rnd() * total;
      const route = near.find((r) => (k -= r.weight ?? 1) <= 0) ?? near[0];
      const spots = [];
      const len = route.cum[route.cum.length - 1];
      for (let at = 200; at < len - 200; at += 400) {
        const p = pointAt(route, at);
        const d = Math.hypot(p.x - fx, p.z - fz);
        if (d >= rMin && d <= rMax) spots.push(at);
      }
      if (!spots.length) return null;
      const at = spots[Math.floor(this.rnd() * spots.length)];
      const dir = route.oneWay ?? (this.rnd() < 0.5 ? 1 : -1);
      const type = pick(route.types, this.rnd);
      const lp = this._lanePath(route, dir > 0 ? at : route.cum[route.cum.length - 1] - at, dir);
      if (!this._roomAt(lp.start.x, lp.start.z, TRAFFIC_TYPES[type].L)) return null;
      const s = this.add({ type, x: lp.start.x, z: lp.start.z, hdg: lp.hdg, path: lp.path });
      s.leg = lp.leg;
      s.channelLegs = lp.channelLegs;
      s.channelFrom = lp.channelFrom;
      s.route = route.name;
      return s;
    }
    // A short trip across open water: mostly small craft.
    for (let tries = 0; tries < 5; tries++) {
      const type = pick(SMALL_TRIPS, this.rnd); // (few tries: each samples the coast along the run)
      const T = TRAFFIC_TYPES[type];
      const a = this.rnd() * Math.PI * 2;
      const r = rMin + this.rnd() * (rMax - rMin);
      const x = fx + Math.cos(a) * r;
      const z = fz + Math.sin(a) * r;
      const hdg = this.rnd() * 360;
      const dist = 4000 + this.rnd() * 8000;
      if (!this._clearRun(x, z, hdg, dist, T)) continue;
      if (!this._roomAt(x, z, T.L)) continue;
      const ex = x + Math.sin(hdg * D2R) * dist;
      const ez = z - Math.cos(hdg * D2R) * dist;
      const s = this.add({ type, x, z, hdg, path: [{ x, z }, { x: ex, z: ez }] });
      s.route = 'open water';
      return s;
    }
    return null;
  }

  _roomAt(x, z, L) {
    for (const s of this.ships) if (Math.hypot(s.pos.x - x, s.pos.z - z) < Math.max(800, 4 * Math.max(L, s.T.L))) return false;
    return true;
  }

  /** Deep, open water all the way along a run. */
  _clearRun(x, z, hdg, dist, T) {
    const sx = Math.sin(hdg * D2R);
    const sz = -Math.cos(hdg * D2R);
    const step = 250;
    for (let d = 0; d <= dist; d += step) {
      const px = x + sx * d;
      const pz = z + sz * d;
      if (!this.env.isClear(px, pz, Math.max(60, T.B * 4))) return false;
      if (this.env.depth && this.env.depth(px, pz) < T.draft + 3) return false;
    }
    return true;
  }

  // --- Each frame ---------------------------------------------------------------

  /**
   * @param dt     seconds
   * @param focus  { x, z } the player: ships live round here
   * @param others [{ id, x, z, vx, vz, hdg, status, L, name }] boats not in
   *               this list (yours): the AI keeps the rules toward them too
   */
  update(dt, focus, others = []) {
    this.time += dt;
    // Fill the sea, and keep it filled.
    if (focus && this.count > 0) {
      this._spawnT -= dt;
      if (!this._seeded) {
        // A few tries a frame, so filling the sea never stalls a frame.
        this._seedTries = (this._seedTries ?? 0) + 3;
        for (let i = 0; i < 3 && this.ships.length < this.count; i++) this.spawn(focus.x, focus.z, SEED_MIN, BUBBLE);
        if (this.ships.length >= this.count || this._seedTries >= this.count * 4) {
          this._seeded = true;
          this._seedTries = 0;
        }
      } else if (this._spawnT <= 0) {
        this._spawnT = 2;
        if (this.ships.length < this.count) this.spawn(focus.x, focus.z, SPAWN_MIN, BUBBLE);
      }
    }
    for (let i = this.ships.length - 1; i >= 0; i--) {
      const s = this.ships[i];
      const d = focus ? Math.hypot(s.pos.x - focus.x, s.pos.z - focus.z) : 0;
      // Gone: far astern of you, or in port out of your sight, or too many.
      if (d > DESPAWN || (s.done && d > 1500) || (this.ships.length > this.count && d > SPAWN_MIN)) {
        this.ships.splice(i, 1);
        continue;
      }
      s.think -= dt;
      if (s.think <= 0) {
        s.think += 1;
        this.decide(s, others);
      }
      this.move(s, dt);
    }
    this._separate();
  }

  /**
   * Fail-safe: two hulls touching (it should not happen) are pushed apart
   * and both stop for a while, as after a collision.
   */
  _separate() {
    const list = this.ships;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        const reach = (a.T.L + b.T.L) / 2;
        const dx = b.pos.x - a.pos.x;
        const dz = b.pos.z - a.pos.z;
        if (dx > reach || dx < -reach || dz > reach || dz < -reach) continue;
        const gap = capsuleGap(this.capsule(a, this._ca || (this._ca = {})), this.capsule(b, this._cb || (this._cb = {})));
        if (gap >= 0) continue;
        const d = Math.hypot(dx, dz) || 1;
        const push = -gap / 2 + 0.5;
        a.pos.x -= (dx / d) * push;
        a.pos.z -= (dz / d) * push;
        b.pos.x += (dx / d) * push;
        b.pos.z += (dz / d) * push;
        this.struck(a, b);
        this.struck(b, a);
      }
    }
  }

  /** Helm and engine answering their orders, then the ship moves. */
  move(s, dt) {
    const T = s.T;
    if (s.contact > 0) {
      s.contact -= dt;
      s.cmdSpeed = 0;
    }
    // Speed: slow to gain, a little quicker to lose.
    const dv = s.cmdSpeed - s.speed;
    const brake = s.cmdSpeed < s.speed * 0.4 ? 3 : 1.5; // ordered right down: full astern
    s.speed += Math.max(-T.acc * brake * dt, Math.min(T.acc * dt, dv));
    // Rate of turn: a P loop on heading, the rate lagging behind (the
    // longer the ship, the longer it takes to start and to stop a swing).
    const maxRot = Math.min(12, (Math.max(s.speed, 1.5) / (T.turnR * T.L)) / D2R);
    const Tr = Math.min(Math.max(T.L / 40, 1), 8);
    const err = angleTo(s.cmdHdg, s.heading);
    const want = Math.max(-maxRot, Math.min(maxRot, (err * 0.8) / Tr));
    s.rot += (want - s.rot) * Math.min(1, dt / Tr);
    s.heading = (s.heading + s.rot * dt + 360) % 360;
    this._setVel(s);
    s.pos.x += s.vel.x * dt;
    s.pos.z += s.vel.z * dt;
  }

  /** Where the lane wants her: a course to steer and a speed. */
  _navigate(s) {
    if (!s.path) return { hdg: s.cmdHdg, legHdg: s.cmdHdg, speed: s.cruise };
    const p = s.path;
    // Wheel over early enough to come round onto the next leg.
    while (s.leg < p.length) {
      const a = p[s.leg - 1];
      const b = p[s.leg];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const ux = (b.x - a.x) / len;
      const uz = (b.z - a.z) / len;
      const along = (s.pos.x - a.x) * ux + (s.pos.z - a.z) * uz;
      let lead = 30;
      const c = p[s.leg + 1];
      if (c) {
        const turn = Math.abs(angleTo(bearingOf(c.x - b.x, c.z - b.z), bearingOf(ux, uz)));
        lead = Math.max(30, s.T.turnR * s.T.L * Math.tan(Math.min(turn, 120) * D2R * 0.5));
      }
      if (along < len - lead) break;
      s.leg++;
    }
    if (s.leg >= p.length) {
      s.done = true;
      return { hdg: s.heading, legHdg: s.heading, speed: 0 };
    }
    const a = p[s.leg - 1];
    const b = p[s.leg];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const ux = (b.x - a.x) / len;
    const uz = (b.z - a.z) / len;
    // Line of sight: steer for a point some way ahead on the leg, which
    // brings her back onto it after she has been off it, closing it at no
    // more than 30 degrees (as a ship's track control does).
    const along = (s.pos.x - a.x) * ux + (s.pos.z - a.z) * uz;
    const cross = (s.pos.x - a.x) * -uz + (s.pos.z - a.z) * ux; // + to starboard of the track
    // In narrow water, back onto it more firmly.
    const ahead = s._narrow ? Math.max(1.5 * s.T.L, 200) : Math.max(4 * s.T.L, 400);
    const cut = s._narrow ? 50 : 30;
    const legHdg = bearingOf(ux, uz);
    const back = Math.max(-cut, Math.min(cut, Math.atan2(cross, ahead) / D2R));
    let speed = s.cruise;
    // Harbour speed in the channel, and slowing for the end of the lane.
    if (this._inChannelLeg(s)) speed = Math.min(speed, 10 * KT);
    if (s.leg === p.length - 1 && s.T.L > 60) speed = Math.min(speed, Math.max(3 * KT, (len - along) / 120));
    return { hdg: (legHdg - back + 360) % 360, legHdg, speed };
  }

  _inChannelLeg(s) {
    if (!s.channelLegs) return false;
    const leg = s.leg - 1;
    return leg >= (s.channelFrom ?? 0) && leg < (s.channelFrom ?? 0) + s.channelLegs;
  }

  /** Everything she has to keep the rules toward. */
  _targets(s, others) {
    const out = this._list || (this._list = []);
    out.length = 0;
    for (const o of this.ships) {
      if (o === s) continue;
      const t = o._t || (o._t = {});
      t.id = o.id;
      t.ship = o;
      t.x = o.pos.x;
      t.z = o.pos.z;
      t.vx = o.vel.x;
      t.vz = o.vel.z;
      t.hdg = o.heading;
      t.status = o.status;
      t.L = o.T.L;
      t.B = o.T.B;
      t.name = o.name;
      out.push(t);
    }
    for (const o of others) out.push(o);
    return out;
  }

  /** Once a second: the lane, then the rules. */
  decide(s, others) {
    // Narrow water. 'tight': a channel with land close by, no room to turn
    // away: keep to your own side and slow down. 'channel': a ship in the
    // outer channel or its approaches: only small alterations, so she does
    // not end up off the channel when it reaches the land.
    const area = this._inChannelLeg(s) || this.inChannel(s.pos.x, s.pos.z, 1500);
    s._narrow = area && !this.env.isClear(s.pos.x, s.pos.z, 2000) ? 'tight' : area && s.T.L >= 80 ? 'channel' : null;
    const nav = this._navigate(s);
    // Restricted visibility (fog, heavy rain): under two miles.
    const vis = this.env.visibility ? this.env.visibility(s.pos.x, s.pos.z) : Infinity;
    s._vis = vis;
    if (vis < RESTRICTED) {
      // Rule 6, 19(b): a safe speed for the visibility, but enough to steer.
      const safe = Math.max(s.cruise * Math.max(vis / RESTRICTED, 0.4), (s.T.L >= 80 ? 6 : 4) * KT);
      nav.speed = Math.min(nav.speed, safe);
      this._fogSignal(s);
    }
    if (s.done) {
      s.cmdSpeed = 0;
      s.avoid = null;
      return;
    }
    if (s.ignoreRules) {
      s.cmdHdg = nav.hdg;
      s.cmdSpeed = nav.speed;
      return;
    }
    const big = s.T.L >= 80;
    const scan = big ? 9000 : 4000;
    const horizon = big ? 12 * 60 : 3 * 60; // act this long before the CPA
    const emergency = big ? 4 * 60 : 45; // Rule 17(b): too close for her alone
    const own = this._own;
    own.x = s.pos.x;
    own.z = s.pos.z;
    own.status = s.status;
    // Risk judged on the lane course and speed: whether she can go back to
    // it is the same question as whether she still needs to keep clear.
    own.hdg = s.heading;
    own.vx = Math.sin(nav.hdg * D2R) * nav.speed;
    own.vz = -Math.cos(nav.hdg * D2R) * nav.speed;
    const ownInChannel = this._inChannelLeg(s);

    let giveWay = null; // the most urgent ship we must keep clear of
    let standOn = null; // the most urgent one that must keep clear of us
    const targets = this._targets(s, others);
    for (const t of targets) {
      const dx = t.x - s.pos.x;
      const dz = t.z - s.pos.z;
      if (Math.abs(dx) > scan || Math.abs(dz) > scan) continue;
      const e = encounter(own, t, this._e);
      const dSafe = this._dSafe(s, t);
      if (!(e.cpa < dSafe && e.tcpa > 0 && e.tcpa < horizon)) {
        if (e.tcpa < 0 && e.range > dSafe) s.roles.delete(t.id); // past and clear
        continue;
      }
      // The situation, as first seen, holds until she is past and clear.
      let sit = s.roles.get(t.id);
      if (!sit) {
        sit = { kind: e.kind, role: e.role };
        // Rule 19: not in sight of one another in restricted visibility,
        // there is no stand-on ship: each takes her own action.
        if (vis < RESTRICTED && e.range > vis) sit = { kind: 'restricted', role: 'both' };
        // Rule 9: in a narrow channel and its approaches a small boat must
        // not impede a ship that can only navigate inside it.
        else if (s.T.L < 40 && t.L > 80 && t.status === STATUS.power && this.inChannel(t.x, t.z, 1500)) sit = { kind: 'channel', role: 'give-way' };
        else if (s.T.L > 80 && t.L < 40 && s.status === STATUS.power && s._narrow && e.kind !== 'status') sit = { kind: 'channel', role: 'stand-on' };
        s.roles.set(t.id, sit);
      }
      const item = { t, e: { ...e }, dSafe, sit };
      if (sit.role === 'give-way' || sit.role === 'both') {
        if (!giveWay || e.tcpa < giveWay.e.tcpa) giveWay = item;
      } else if (!standOn || e.tcpa < standOn.e.tcpa) standOn = item;
    }

    if (giveWay) {
      this._keepClear(s, nav, giveWay, targets, horizon);
    } else if (s.avoid && (this.time < s.avoid.until || this._notPast(s, targets, nav))) {
      // Rule 8(d): hold the alteration until she is finally past and clear,
      // running parallel to the lane once she is far enough off it.
      const held = this.time - s.avoid.t0 > (s.T.L >= 80 ? 90 : 20);
      if (held && s.avoid.why !== 'last resort' && this._clears(s, nav.legHdg, s.avoid.speed, targets, horizon)) s.avoid.hdg = nav.legHdg;
    } else {
      if (s.avoid) s.avoid = null;
      s.cmdHdg = nav.hdg;
      s.cmdSpeed = nav.speed;
    }

    if (standOn && !giveWay) this._standOn(s, standOn, emergency);
    if (s.avoid) {
      s.cmdHdg = s.avoid.hdg;
      s.cmdSpeed = s.avoid.speed;
    }
    this._guard(s, nav);
  }

  /**
   * Last check before the order goes to the helm: is the next minute and
   * a half on this heading clear of the land? If not, the nearest heading
   * that is (the lane's own course first), and slow.
   */
  _guard(s, nav) {
    if (this._runClear(s, s.cmdHdg)) return;
    const tries = [nav.legHdg];
    for (let a = 10; a <= 90; a += 10) tries.push(s.cmdHdg + a, s.cmdHdg - a);
    for (const h of tries) {
      const hdg = (h + 360) % 360;
      if (!this._runClear(s, hdg)) continue;
      s.cmdHdg = hdg;
      if (s.avoid) s.avoid.hdg = hdg;
      return;
    }
    s.cmdSpeed = Math.min(s.cmdSpeed, 0.6);
  }

  _runClear(s, hdg) {
    const run = Math.max(2 * s.T.L, s.speed * 90, 150);
    const r = s.T.B / 2 + 10;
    const sx = Math.sin(hdg * D2R);
    const sz = -Math.cos(hdg * D2R);
    for (let i = 1; i <= 4; i++) {
      const d = (run * i) / 4;
      if (!this.env.isClear(s.pos.x + sx * d, s.pos.z + sz * d, r)) return false;
    }
    return true;
  }

  /**
   * Give way (Rules 8, 14, 15, 16): a bold alteration to starboard, early,
   * enough to pass at a safe distance; slowing down too if that is not
   * enough. Overtaking, or keeping clear of a ship that cannot manoeuvre,
   * she may go either side.
   */
  /** Passing distance: open water, or a channel, where ships pass close on their own sides. */
  _dSafe(s, t) {
    if (s._narrow && this.inChannel(t.x, t.z, 400)) return (s.T.B + (t.B ?? t.L / 6)) / 2 + 40;
    return safeDistance(s.T.L, t.L);
  }

  _keepClear(s, nav, item, targets, horizon) {
    const big = s.T.L >= 80;
    // Already altered and still good: hold it.
    if (s.avoid && this._clears(s, s.avoid.hdg, s.avoid.speed, targets, horizon)) {
      s.avoid.until = Math.max(s.avoid.until, this.time + 30);
      return;
    }
    const either = item.sit.kind === 'overtaking' || item.sit.kind === 'status' || item.sit.kind === 'channel';
    // Which way she may turn. Rule 19(d): with the other not in sight,
    // no turn to port for a ship forward of the beam (unless overtaking
    // her), and no turn toward a ship abeam or abaft the beam.
    let sides = either ? [1, -1] : [1];
    if (item.sit.kind === 'restricted') {
      const rel = item.e.rel;
      sides = item.e.kind === 'overtaking' ? [1, -1] : rel > 80 && rel < 180 ? [-1] : [1];
    }
    const min = big ? 30 : 25;
    const alts = [];
    if (s._narrow === 'tight') alts.push(0); // slow down on her own side of it
    else {
      // In a channel: edge over a little on her own side first (Rule 8:
      // substantial alterations only where there is sea room).
      const list = s._narrow ? [5, 10, 20, 30, 40] : [];
      if (!s._narrow) for (let a = min; a <= 90; a += 10) list.push(a);
      for (const a of list) for (const sg of sides) alts.push(sg * a);
    }
    // Altered from the lane's course (not from the steer back onto it).
    const base = nav.legHdg;
    for (const k of s._narrow ? [0.6, 0.35, 0.15] : [1, 0.6, 0.35]) {
      const spd = Math.max(nav.speed * k, Math.min(nav.speed, s._narrow ? 0.6 : 1.5));
      for (const a of alts) {
        const hdg = a === 0 ? nav.hdg : (base + a + 360) % 360;
        if (a !== 0 && !this._clearAhead(s, hdg)) continue;
        if (!this._clears(s, hdg, spd, targets, horizon)) continue;
        this._alter(s, hdg, spd, item, a);
        return;
      }
    }
    // Nothing clears everyone (or no room to turn, in a channel): hold
    // her lane, or turn hard to starboard if there is room, and take the
    // way off her (Rule 8(e)).
    const hard = (base + 60 * sides[0] + 360) % 360;
    const room = !s._narrow && this._clearAhead(s, hard);
    // With no room to turn, slow to her speed along our way (follow her,
    // or stop and wait if she is stopped or coming at us).
    const sx = Math.sin(nav.hdg * D2R);
    const sz = -Math.cos(nav.hdg * D2R);
    const along = item.t.vx * sx + item.t.vz * sz;
    const still = Math.hypot(item.t.vx, item.t.vz) < 0.5;
    const follow = still ? 0 : along > 0 ? Math.max(0, Math.min(nav.speed, along - 0.3)) : Math.min(nav.speed, 1.5);
    this._alter(s, room ? hard : nav.hdg, room ? 0.6 : follow, item, room ? 60 * sides[0] : 0);
  }

  _alter(s, hdg, speed, item, alt) {
    const turned = !s.avoid || Math.abs(angleTo(hdg, s.avoid.hdg)) > 5;
    s.avoid = { hdg, speed, until: this.time + (s.T.L >= 80 ? 120 : 30), why: item.sit.kind, from: item.t.name, id: item.t.id, t0: this.time };
    if (!turned) return;
    // Rule 34(a): in sight of one another, a ship altering course says so.
    if (item.e.range < Math.min(4000, s._vis ?? Infinity)) {
      if (alt > 0) this.signal(s, [1], 'one short blast: I am altering my course to starboard', item.t);
      else if (alt < 0) this.signal(s, [1, 1], 'two short blasts: I am altering my course to port', item.t);
      if (speed < s.speed * 0.5 && s.T.L >= 80) this.signal(s, [1, 1, 1], 'three short blasts: I am operating astern propulsion', item.t);
    }
  }

  /**
   * Stand on (Rule 17): keep course and speed. If the give-way ship is not
   * acting, sound five short blasts (Rule 34(d)); if she comes so close
   * that the give-way ship alone can no longer avoid a collision, act:
   * turn away from her (never to port for a ship on our port side) and
   * take the way off.
   */
  _standOn(s, item, emergency) {
    const own = this._own;
    own.x = s.pos.x;
    own.z = s.pos.z;
    own.hdg = s.heading;
    own.vx = s.vel.x;
    own.vz = s.vel.z;
    const e = encounter(own, item.t, this._e);
    if (e.tcpa <= 0) return;
    if (e.cpa < item.dSafe * 0.6 && e.tcpa < emergency * 1.5 && e.range < (s._vis ?? Infinity)) {
      this.signal(s, [1, 1, 1, 1, 1], 'five short blasts: I doubt you are taking enough action to avoid collision', item.t, 120);
    }
    if (e.cpa < item.dSafe * 0.4 && e.tcpa < emergency) {
      let turn = e.rel > 180 || e.rel < 22.5 ? 60 : -60; // she's to port (or ahead): starboard
      if (s._narrow === 'tight') turn = 0; // no room: take the way off her
      else if (s._narrow) turn /= 2;
      const hdg = (s.heading + turn + 360) % 360;
      const speed = Math.min(s.speed, s.cruise * 0.3);
      if (!s.avoid || s.avoid.why !== 'last resort') {
        s.avoid = { hdg: turn && this._clearAhead(s, hdg) ? hdg : s.heading, speed, until: this.time + 60, why: 'last resort', from: item.t.name, id: item.t.id, t0: this.time };
        if (!turn) this.signal(s, [1, 1, 1], 'three short blasts: I am operating astern propulsion', item.t);
        else if (turn > 0) this.signal(s, [1], 'one short blast: I am altering my course to starboard', item.t);
        else this.signal(s, [1, 1], 'two short blasts: I am altering my course to port', item.t);
      }
    }
  }

  /**
   * Not yet past and clear of the ship she is keeping out of the way of:
   * overtaking, until she is well abaft our beam; otherwise while the
   * range is still closing, or she is close.
   */
  _notPast(s, targets, nav) {
    const t = targets.find((o) => o.id === s.avoid.id);
    if (!t) return false;
    const rx = t.x - s.pos.x;
    const rz = t.z - s.pos.z;
    const range = Math.hypot(rx, rz);
    if (range < this._dSafe(s, t)) return true;
    if (s.avoid.why === 'overtaking') {
      const rel = (bearingOf(rx, rz) - nav.legHdg + 360) % 360;
      return !(rel > 112.5 && rel < 247.5);
    }
    return rx * (t.vx - s.vel.x) + rz * (t.vz - s.vel.z) < 0;
  }

  /** Would this course and speed pass everyone near at a safe distance? */
  _clears(s, hdg, speed, targets, horizon) {
    const vx = Math.sin(hdg * D2R) * speed;
    const vz = -Math.cos(hdg * D2R) * speed;
    for (const t of targets) {
      const rx = t.x - s.pos.x;
      const rz = t.z - s.pos.z;
      if (Math.abs(rx) > 9000 || Math.abs(rz) > 9000) continue;
      const wx = t.vx - vx;
      const wz = t.vz - vz;
      const ww = wx * wx + wz * wz;
      const tc = ww > 1e-6 ? -(rx * wx + rz * wz) / ww : 0;
      if (tc < 0 || tc > horizon * 1.5) continue;
      if (Math.hypot(rx + wx * tc, rz + wz * tc) < this._dSafe(s, t)) return false;
    }
    return true;
  }

  /** Open, deep water ahead on this heading for a few minutes' run. */
  _clearAhead(s, hdg) {
    const run = Math.max(1200, 6 * s.T.L, s.speed * 240);
    const sx = Math.sin(hdg * D2R);
    const sz = -Math.cos(hdg * D2R);
    for (let i = 1; i <= 5; i++) {
      const d = (run * i) / 5;
      const x = s.pos.x + sx * d;
      const z = s.pos.z + sz * d;
      if (!this.env.isClear(x, z, Math.max(40, s.T.B * 2))) return false;
      if (this.env.depth && this.env.depth(x, z) < s.T.draft + 2) return false;
    }
    return true;
  }

  /**
   * Rule 35: sound signals in restricted visibility, at intervals of not
   * more than two minutes. A prolonged blast is 4 to 6 seconds.
   */
  _fogSignal(s) {
    s.fogT = (s.fogT ?? this.rnd() * 110) - 1; // decide() runs once a second
    if (s.fogT > 0) return;
    s.fogT = 105 + this.rnd() * 10;
    let blasts;
    let text;
    if (s.status !== STATUS.power) {
      blasts = [5, 1, 1];
      text = 'one prolonged and two short blasts (sailing, fishing, or not under command)';
    } else if (s.speed > 0.3) {
      blasts = [5];
      text = 'one prolonged blast (a power-driven ship making way)';
    } else {
      blasts = [5, 5];
      text = 'two prolonged blasts (under way but stopped)';
    }
    this.events.push({ kind: 'fog', ship: s, blasts, text, target: null });
  }

  signal(s, blasts, text, target, every = 60) {
    const last = s.signals.get(target.id + text) ?? -1e9;
    if (this.time - last < every) return;
    s.signals.set(target.id + text, this.time);
    this.events.push({ kind: 'signal', ship: s, blasts, text, target });
  }

  /** Something hit her: engines stopped for a while. */
  struck(s, by) {
    if (s.contact > 0) {
      s.contact = Math.max(s.contact, 20);
      return;
    }
    s.contact = 45;
    s.speed = Math.min(s.speed, 1);
    this.events.push({ kind: 'contact', ship: s, target: by });
  }

  /** Her hull as a capsule for collision.js (bow to stern, half her beam). */
  capsule(s, out = { kind: 'ship' }) {
    const r = s.T.B / 2;
    const h = s.T.L / 2 - r;
    const sx = Math.sin(s.heading * D2R) * h;
    const sz = -Math.cos(s.heading * D2R) * h;
    out.ax = s.pos.x + sx;
    out.az = s.pos.z + sz;
    out.bx = s.pos.x - sx;
    out.bz = s.pos.z - sz;
    out.r = r;
    out.minX = Math.min(out.ax, out.bx) - r;
    out.maxX = Math.max(out.ax, out.bx) + r;
    out.minZ = Math.min(out.az, out.bz) - r;
    out.maxZ = Math.max(out.az, out.bz) + r;
    return out;
  }
}

/** Gap between two capsules, less their radii (negative: touching). */
function capsuleGap(a, b) {
  const pt = (px, pz, c) => segDist({ x: c.ax, z: c.az }, { x: c.bx, z: c.bz }, px, pz);
  const cr = (px, pz, qx, qz, rx, rz) => (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
  const hit = cr(a.ax, a.az, a.bx, a.bz, b.ax, b.az) * cr(a.ax, a.az, a.bx, a.bz, b.bx, b.bz) < 0 && cr(b.ax, b.az, b.bx, b.bz, a.ax, a.az) * cr(b.ax, b.az, b.bx, b.bz, a.bx, a.bz) < 0;
  const d = hit ? 0 : Math.min(pt(a.ax, a.az, b), pt(a.bx, a.bz, b), pt(b.ax, b.az, a), pt(b.bx, b.bz, a));
  return d - a.r - b.r;
}

function segDist(a, b, x, z) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  const t = len2 > 0 ? Math.min(Math.max(((x - a.x) * dx + (z - a.z) * dz) / len2, 0), 1) : 0;
  return Math.hypot(a.x + dx * t - x, a.z + dz * t - z);
}

function pointAt(route, at) {
  let i = 1;
  while (i < route.pts.length - 1 && route.cum[i] < at) i++;
  const a = route.pts[i - 1];
  const b = route.pts[i];
  const t = (at - route.cum[i - 1]) / (route.cum[i] - route.cum[i - 1]);
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
}
