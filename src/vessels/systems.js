import * as THREE from 'three';

// ---------------------------------------------------------------------------
// The boat's own systems, the things a skipper works from the helm:
//
//   engines      started and stopped one by one; no thrust from a stopped
//                engine, and a twin-engine boat on one engine pulls to the
//                side of the dead one. RPM follows the throttle. They burn
//                fuel as the cube of the load, and stop when it runs out.
//   telegraph    ships take engine orders in steps (Dead slow ... Full,
//                Nav full) instead of a free throttle
//   bow thruster pushes the bow sideways; only works below about 5 kt
//   autopilot    holds a set heading, or steers for the waypoint allowing
//                for the drift of wind and current (NAV)
//   anchor       let go where it is shallow enough; the chain holds the bow
//                to it, the boat swings to wind and current, and it drags
//                if pulled too hard
//   lights       navigation lights on and off (and the yacht's underwater
//                lights)
//   horn         held, or the COLREG manoeuvring signals (1, 2, 3 short,
//                prolonged)
//   VHF          channel, power and dual watch; WX gives a weather report
//                made from the sim's own wind and sea
//
// The numbers are round figures for each type of boat.
// ---------------------------------------------------------------------------

const KT = 0.514444;
const G = 9.81;

export const SYSTEMS = {
  tug: {
    engines: ['Port', 'Stbd'],
    engineSep: 3.2,
    maxRpm: 1800,
    idleRpm: 600,
    startTime: 4,
    fuel: { litres: 120000, burnFull: 2 * 450 },
    control: 'azimuth',
    horn: { f: 180, name: 'air horn' },
    anchor: { maxDepth: 60, chain: 220 },
  },
  tanker: {
    engines: ['Main'],
    maxRpm: 105,
    idleRpm: 25,
    startTime: 8,
    fuel: { litres: 3.2e6, burnFull: 2200 },
    telegraph: true,
    control: 'rudder',
    horn: { f: 75, name: 'ship whistle' },
    anchor: { maxDepth: 100, chain: 330 },
  },
  container: {
    engines: ['Main'],
    maxRpm: 100,
    idleRpm: 25,
    startTime: 8,
    fuel: { litres: 3.6e6, burnFull: 4400 },
    telegraph: true,
    control: 'rudder',
    bowThruster: { force: 260e3, at: 0.07 },
    horn: { f: 85, name: 'ship whistle' },
    anchor: { maxDepth: 100, chain: 300 },
  },
  speedboat: {
    engines: ['Port', 'Stbd'],
    engineSep: 0.55,
    maxRpm: 6400,
    idleRpm: 650,
    startTime: 1.2,
    fuel: { litres: 1500, burnFull: 2 * 175 },
    control: 'outboards',
    horn: { f: 420, name: 'horn' },
    anchor: { maxDepth: 40, chain: 60 },
  },
  yacht: {
    engines: ['Port', 'Stbd'],
    engineSep: 1.6,
    maxRpm: 2300,
    idleRpm: 600,
    startTime: 3,
    fuel: { litres: 60000, burnFull: 2 * 380 },
    control: 'rudder',
    bowThruster: { force: 28e3, at: 0.1 },
    horn: { f: 260, name: 'horn' },
    anchor: { maxDepth: 80, chain: 150 },
  },
};

/** Engine orders on a ship's telegraph, as throttle fractions. */
export const TELEGRAPH = [
  ['Full astern', -0.7],
  ['Half astern', -0.45],
  ['Slow astern', -0.25],
  ['Dead slow astern', -0.12],
  ['Stop', 0],
  ['Dead slow ahead', 0.12],
  ['Slow ahead', 0.25],
  ['Half ahead', 0.45],
  ['Full ahead', 0.7],
  ['Nav full', 1],
];
const STOP = 4;

export const VHF_CHANNELS = [
  ['16', 'Distress, safety & calling'],
  ['13', 'Bridge to bridge (navigation)'],
  ['09', 'Boater calling'],
  ['12', 'Port operations'],
  ['14', 'Port operations'],
  ['22A', 'Coast Guard liaison'],
  ['68', 'Non-commercial working'],
  ['69', 'Non-commercial working'],
  ['72', 'Ship to ship'],
  ['WX1', 'NOAA weather'],
];

const _v = new THREE.Vector3();
const _b = new THREE.Vector3();
const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

export class Systems {
  constructor(vessel) {
    this.v = vessel;
    const cfg = SYSTEMS[vessel.def.id] ?? SYSTEMS.yacht;
    this.cfg = cfg;
    this.telegraph = !!cfg.telegraph;
    this.order = STOP; // telegraph step
    this.engines = cfg.engines.map((name, i) => ({
      name,
      x: cfg.engines.length > 1 ? (i === 0 ? -1 : 1) * cfg.engineSep : 0,
      state: 'running', // off | starting | running
      t: 0,
      rpm: cfg.idleRpm,
    }));
    this.fuel = cfg.fuel.litres; // litres aboard
    this.burn = 0; // litres per hour, now
    this.thrusterCmd = 0; // -1 (bow to port) .. 1 (bow to starboard)
    this.thruster = 0; // actual, lags the command
    this.ap = { mode: 'off', course: 0, alarm: '' }; // off | hdg | nav
    this.rot = 0; // rate of turn, degrees per minute
    this._lastHdg = null;
    this.helmHeld = false; // the wheel is being dragged on the console
    this.anchor = { state: 'up', x: 0, z: 0, chain: 0, depth: 0, dragging: false, t: 0 };
    this.depth = 200;
    this.radio = { ch: 0, power: 'hi', dual: false };
    this.alarms = [];

    // Navigation lights: this boat's own copies of the lamp materials, so
    // switching them off here leaves the other boats lit.
    this.lamps = [];
    this.underwaterLamps = [];
    vessel.model.traverse((o) => {
      if (!o.isMesh || !o.material || o.material.emissiveIntensity !== 3) return;
      o.material = o.material.clone();
      (o.material.emissive.getHex() === 0x3fd0ff ? this.underwaterLamps : this.lamps).push(o.material);
    });
    this.lights = true;
    this.underwaterLights = true;

    // Thruster position in body coordinates (from the CG).
    const h = vessel.def.hull;
    if (cfg.bowThruster) {
      this.thrusterZ = -h.L / 2 + cfg.bowThruster.at * h.L - vessel.cg.z;
      this.thrusterY = h.T * 0.4 - vessel.cg.y;
    }
    // Where the anchor chain leaves the bow (hawse pipe).
    this.bow = new THREE.Vector3(0, h.deck(0.03) - 0.5, -h.L / 2 + 0.03 * h.L).sub(vessel.cg);
  }

  // --- Engines --------------------------------------------------------------

  get running() {
    return this.engines.filter((e) => e.state === 'running').length;
  }

  /** Thrust available, 0..1, and where its line of push sits (x, m). */
  get power() {
    if (this.fuel <= 0) return 0;
    return this.running / this.engines.length;
  }
  get thrustX() {
    const on = this.engines.filter((e) => e.state === 'running');
    if (!on.length) return 0;
    return on.reduce((s, e) => s + e.x, 0) / on.length;
  }

  toggleEngine(i) {
    const e = this.engines[i];
    if (!e) return;
    if (e.state === 'off' && this.fuel > 0) {
      e.state = 'starting';
      e.t = 0;
    } else e.state = 'off';
  }
  toggleAllEngines() {
    const anyOn = this.engines.some((e) => e.state !== 'off');
    this.engines.forEach((e, i) => {
      if (anyOn ? e.state !== 'off' : e.state === 'off') this.toggleEngine(i);
    });
  }

  /** Ship's telegraph: one step up (+1) or down (-1). */
  stepOrder(d) {
    this.order = THREE.MathUtils.clamp(this.order + d, 0, TELEGRAPH.length - 1);
    this.v.throttleCmd = TELEGRAPH[this.order][1];
  }
  setOrder(i) {
    this.order = THREE.MathUtils.clamp(i, 0, TELEGRAPH.length - 1);
    this.v.throttleCmd = TELEGRAPH[this.order][1];
  }

  // --- Autopilot --------------------------------------------------------------

  setAutopilot(mode, waypoint) {
    if (mode === 'nav' && !waypoint) mode = 'hdg';
    this.ap.mode = mode;
    this.ap.alarm = '';
    if (mode === 'hdg') this.ap.course = Math.round(this.v.heading);
  }
  nudgeCourse(d) {
    if (this.ap.mode === 'off') this.setAutopilot('hdg');
    if (this.ap.mode === 'nav') this.ap.mode = 'hdg';
    this.ap.course = (((Math.round(this.ap.course) + d) % 360) + 360) % 360;
  }

  // --- Anchor -----------------------------------------------------------------

  toggleAnchor() {
    const a = this.anchor;
    if (a.state === 'up') {
      if (this.depth > this.cfg.anchor.maxDepth) {
        this.flash(`Too deep to anchor (${this.depth.toFixed(0)} m, max ${this.cfg.anchor.maxDepth} m)`);
        return;
      }
      const p = this.worldBow(_b);
      a.state = 'down';
      a.x = p.x;
      a.z = p.z;
      a.depth = this.depth;
      // Five times the depth of chain, as much as the locker holds.
      a.chain = Math.min(this.cfg.anchor.chain, Math.max(this.depth * 5, 15));
      a.dragging = false;
    } else if (a.state === 'down') {
      a.state = 'weighing';
    }
  }

  worldBow(out) {
    return out.copy(this.bow).applyQuaternion(this.v.q).add(this.v.pos);
  }

  /** Pull of the chain on the bow, world force added to F, torque to Tq. */
  anchorForce(F, Tq) {
    const a = this.anchor;
    if (a.state === 'up') return;
    const v = this.v;
    const r = _v.copy(this.bow).applyQuaternion(v.q);
    const bx = v.pos.x + r.x;
    const bz = v.pos.z + r.z;
    const dx = a.x - bx;
    const dz = a.z - bz;
    const d = Math.hypot(dx, dz);
    // Horizontal reach of the chain; it comes taut over the last tenth.
    const reach = Math.sqrt(Math.max(a.chain * a.chain - a.depth * a.depth, 1));
    const slack = reach * 0.85;
    if (d <= slack || d < 1e-3) return;
    const m = v.mass;
    const k = (m * 4 * Math.PI * Math.PI) / (40 * 40); // springs back over ~40 s, like a long catenary
    // Speed of the bow along the chain.
    const w = _b.copy(v.omega).applyQuaternion(v.q);
    const vx = v.vel.x + (w.y * r.z - w.z * r.y);
    const vz = v.vel.z + (w.x * r.y - w.y * r.x);
    const ux = dx / d;
    const uz = dz / d;
    const vAlong = vx * ux + vz * uz;
    // Once the chain is straight it hardly stretches at all.
    let f = k * (d - slack) + (d > reach ? 9 * k * (d - reach) : 0) - 2 * Math.sqrt(k * m) * 0.6 * vAlong;
    // The anchor holds about this much (weight of ship x 5%); pulled harder,
    // it drags: it slides along the bottom after the boat.
    const hold = m * G * 0.05;
    a.dragging = f > hold;
    if (a.dragging) {
      const pull = Math.min(slack + hold / k, reach + (hold - k * (reach - slack)) / (10 * k));
      a.x = bx + ux * pull;
      a.z = bz + uz * pull;
      f = hold;
    }
    f = Math.max(f, 0);
    const fx = ux * f;
    const fz = uz * f;
    F.x += fx;
    F.z += fz;
    // torque r x F
    Tq.x += r.y * fz;
    Tq.y += r.z * fx - r.x * fz;
    Tq.z += -r.y * fx;
  }

  // --- Lights, horn, radio ------------------------------------------------------

  setLights(on) {
    this.lights = on;
    for (const m of this.lamps) m.emissiveIntensity = on ? 3 : 0;
  }
  setUnderwaterLights(on) {
    this.underwaterLights = on;
    for (const m of this.underwaterLamps) m.emissiveIntensity = on ? 3 : 0;
  }

  flash(text) {
    this.message = text;
    this.messageT = 4;
  }

  /** The boat was picked up and put somewhere else: the anchor comes with it. */
  moved() {
    this.anchor.state = 'up';
    this.anchor.dragging = false;
    this._lastHdg = null;
  }

  reset() {
    for (const e of this.engines) {
      e.state = 'running';
      e.rpm = this.cfg.idleRpm;
    }
    this.fuel = this.cfg.fuel.litres;
    this.order = STOP;
    this.thrusterCmd = this.thruster = 0;
    this.ap.mode = 'off';
    this.anchor.state = 'up';
    this._lastHdg = null;
  }

  // --- Every frame ----------------------------------------------------------------

  update(dt, ctx) {
    const v = this.v;
    const cfg = this.cfg;
    const h = v.def.hull;

    // Engines: cranking, then running at a speed set by the throttle.
    for (const e of this.engines) {
      if (e.state === 'starting') {
        e.t += dt;
        e.rpm = cfg.idleRpm * 0.25 * (0.8 + 0.2 * Math.sin(e.t * 30));
        if (e.t >= cfg.startTime) e.state = 'running';
      }
      const target = e.state === 'running' ? cfg.idleRpm + (cfg.maxRpm - cfg.idleRpm) * Math.abs(v.engine) : e.state === 'off' ? 0 : e.rpm;
      e.rpm += (target - e.rpm) * Math.min(1, dt * 2.5);
    }
    if (this.fuel <= 0) {
      for (const e of this.engines) if (e.state !== 'off') e.state = 'off';
    }
    // Fuel: propeller law (load ~ rpm^3), plus a little at idle.
    const load = Math.abs(v.engine);
    this.burn = cfg.fuel.burnFull * (this.running / this.engines.length) * (0.04 + 0.96 * load ** 3);
    this.fuel = Math.max(0, this.fuel - (this.burn * dt) / 3600);

    // Bow thruster spins up over a couple of seconds.
    if (cfg.bowThruster) this.thruster += THREE.MathUtils.clamp(this.thrusterCmd - this.thruster, -dt * 0.6, dt * 0.6);

    // Rate of turn (deg/min), smoothed.
    const hdg = v.heading;
    if (this._lastHdg !== null && dt > 0) {
      const r = (wrap(hdg - this._lastHdg) / dt) * 60;
      this.rot += (r - this.rot) * Math.min(1, dt * 2);
    }
    this._lastHdg = hdg;

    // Depth under the transducer.
    this.depth = ctx.ocean.seabedAt(v.pos.x, v.pos.z, this._sb || (this._sb = {})).depth;
    this.underKeel = this.depth - h.T;

    // Autopilot.
    const ap = this.ap;
    if (ap.mode === 'nav') {
      const wp = ctx.waypoint;
      if (!wp) ap.mode = 'hdg';
      else {
        const dx = wp.x - v.pos.x;
        const dz = wp.z - v.pos.z;
        const dist = Math.hypot(dx, dz);
        const brg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
        // Allow for drift: steer so the course over the ground is the bearing.
        const drift = v.sog > 1 ? wrap(hdg - v.cog) : 0;
        ap.drift = ap.drift === undefined ? drift : ap.drift + (drift - ap.drift) * Math.min(1, dt * 0.3);
        ap.course = (brg + ap.drift + 360) % 360;
        if (dist < Math.max(180, h.L * 2)) {
          ap.mode = 'hdg';
          ap.course = Math.round(brg);
          this.flash('Waypoint reached - holding heading');
        }
      }
    }
    if (ap.mode !== 'off') {
      const err = wrap(ap.course - hdg);
      const p = v.def.physics;
      // Slow ships need a long look ahead (counter-rudder), small boats little.
      const td = THREE.MathUtils.clamp(h.L / 7, 1.5, 32);
      const kp = h.L > 100 ? 1.2 : 1.6;
      const limit = Math.min(p.maxSteer, h.L > 100 ? 20 : 25);
      const rudder = THREE.MathUtils.clamp(kp * err - td * (this.rot / 60) * kp, -limit, limit);
      v.steerCmd = rudder / p.maxSteer;
      ap.alarm = Math.abs(err) > 20 && Math.abs(this.rot) < 20 ? 'Off course' : '';
    }

    // Anchor: chain comes in at about 0.3 m/s.
    const a = this.anchor;
    if (a.state === 'weighing') {
      a.chain -= dt * 0.3 * (h.L > 100 ? 1 : 2);
      if (a.chain <= a.depth) a.state = 'up';
    }

    if (this.messageT > 0) this.messageT -= dt;

    // Alarms.
    const al = [];
    const shoal = h.L > 100 ? 5 : h.L > 30 ? 2.5 : 1.2;
    if (this.underKeel < shoal) al.push(`Shallow: ${this.underKeel.toFixed(1)} m under keel`);
    if (this.running < this.engines.length) al.push(this.running ? 'Engine stopped' : 'All engines stopped');
    if (this.fuel / cfg.fuel.litres < 0.1) al.push(this.fuel <= 0 ? 'Out of fuel' : 'Low fuel');
    if (a.state === 'down' && a.dragging) al.push('Anchor dragging');
    if (v.deckWater.tonnes > 0.5) al.push(`Water on deck ${v.deckWater.tonnes.toFixed(1)} t`);
    if (ap.alarm) al.push(`Autopilot: ${ap.alarm}`);
    if (Math.abs(v.attitude.roll) > 25) al.push('Heavy roll');
    this.alarms = al;
  }

  /** Short words for the weather channel, from what the sim is doing. */
  weatherReport(ocean, sky) {
    const p = ocean.params;
    const kts = p.windSpeed / KT;
    const from = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(p.windFrom / 45) % 8];
    const hs = ocean.set.sigHeight;
    const ft = hs * 3.28;
    const adv = kts >= 34 ? 'Gale warning in effect. ' : kts >= 22 ? 'Small craft advisory in effect. ' : kts >= 18 ? 'Small craft should exercise caution. ' : '';
    return `${adv}Coastal waters from Jupiter Inlet to Ocean Reef, and the Straits of Florida: ${from} winds ${Math.round(kts / 5) * 5} knots. Seas ${Math.max(1, Math.round(ft))} feet. Gulf Stream: north 3 to 4 knots in the core.`;
  }
}

/** Thruster force for the physics (body frame), or nothing. */
export function thrusterForce(sys, u, FB, TB) {
  const bt = sys.cfg.bowThruster;
  if (!bt || Math.abs(sys.thruster) < 0.01) return; // electric, from the generators
  // Tunnel thrusters lose grip as the boat gathers way.
  const eff = THREE.MathUtils.clamp(1 - Math.abs(u) / (5 * KT), 0, 1);
  const fx = sys.thruster * bt.force * eff;
  FB.x += fx;
  TB.y += sys.thrusterZ * fx;
  TB.z += -sys.thrusterY * fx;
}

