import { Vector3, Quaternion, Euler, MathUtils } from './math.js';
import { buildPillars, buildHousePillars, waterlinePoints, inHouse, openRails } from './hull-shape.js';
import { DeckWaterSim } from './deck-water.js';
import { Systems, thrusterForce } from './systems.js';
import { Stabilisers } from './stabilisers.js';
import { fenderForce, berthingRecord } from './fenders.js';
import { Shallow } from './shallow.js';

// ---------------------------------------------------------------------------
// Rigid-body boat on the sea: the simulation only, nothing drawn. The model,
// wake ribbon and moving parts are in vessels/vessel.js, which extends this.
//
// Buoyancy: a grid of vertical "pillars" under the hull. Each step every
// pillar is checked against the water height at its spot; the submerged
// part pushes up with rho * g * area * depth at that point. Because each
// pillar pushes where it is, heave, pitch and roll come out naturally,
// including how the boat rides the shape of each wave.
//
// Hydrodynamics (body frame): quadratic surge drag sized from top speed,
// sway drag + hull lift that keeps the boat tracking, yaw damping sized so
// the turning circle is realistic, extra roll/pitch damping. All of it acts
// on the boat's speed through the water, and the water moves: the Gulf
// Stream current, and the orbits of the passing waves (forward on a crest,
// back in a trough), averaged along the hull so a long ship feels only the
// long waves. The waves also push the hull as they go by (the Froude-Krylov
// force: the pressure that accelerates the water accelerates the hull too),
// which is what makes a small boat surge and surf down a wave face. Heave
// damping works against the rise and fall of the surface, not of the earth.
//
// Wind pushes on the hull and superstructure above the water, with gusts,
// so a high-sided ship crabs and weathercocks.
//
// Propulsion: either a fixed propeller + rudder (ships), or a steerable
// thrust unit (tug azimuth thrusters, speedboat outdrives).
//
// Time: the game calls tick() at a fixed rate (TICK, 60 per second). Each
// tick samples the water once and integrates in SUBSTEPS equal steps, so the
// same inputs always give the same motion, whatever the frame rate.
//
// The sea is any object with this interface (see sim/README.md):
//   time                         seconds
//   params                       { windSpeed (m/s), windFrom (deg) }
//   sampleHeight(x, z, parts)    surface height (m); parts.wake = the part
//                                of it that is the simulated wake
//   orbitalVelocity(x, z, depth, out)  wave orbital velocity -> out.x, out.z
//   currentAt(x, z, out)         surface current -> out.x, out.z (m/s)
//   seabedAt(x, z, out)          out.depth (m)
//
// Body frame: x starboard, y up, z aft (bow toward -Z). Origin at the
// centre of gravity. World frame: x east, y up, z south, metres.
// ---------------------------------------------------------------------------

export const TICK = 1 / 60; // s, one physics tick
export const SUBSTEPS = 4; // integration steps per tick (240 Hz)

const RHO = 1025;
const G = 9.81;
const KT = 0.514444;

const _v = new Vector3();
const _r = new Vector3();
const _parts = { wake: 0 };
const _f = new Vector3();
const _t = new Vector3();
const _w = new Vector3();
const _b = new Vector3();
const _qInv = new Quaternion();
const _dq = new Quaternion();
const _o = { x: 0, y: 0, z: 0 };
const _c = { x: 0, z: 0 };
const RHO_AIR = 1.225;
const ABOVE_DECK = 30; // m, see the pillars' len

export class VesselSim {
  /**
   * def: the vessel definition (hull, physics, id); sea: see above;
   * profile: the boat's outline above the keel, in model coordinates
   * ({ top, minZ, maxZ }, metres), which sets how much the wind gets hold of.
   */
  constructor(def, sea, profile) {
    this.def = def;
    this.ocean = sea;
    const hull = def.hull;
    const p = def.physics;

    // --- Mass properties from the hull itself ------------------------------
    const pillars = buildPillars(hull, p.pillarsLong, p.pillarsAcross);
    let vol = 0;
    let mz = 0;
    let area = 0;
    for (const pl of pillars) {
      const d = MathUtils.clamp(hull.T - pl.y, 0, pl.top - pl.y);
      vol += pl.area * d;
      mz += pl.area * d * pl.z;
      area += pl.area;
    }
    this.mass = RHO * vol; // floats at its design draft
    const lcb = mz / vol; // centre of buoyancy along the hull
    this.cg = new Vector3(0, p.KG, lcb + (p.trimAft ?? 0));

    // Windage: the area above the water, side-on and head-on.
    const wl = hull.T - p.KG; // waterline height in the body frame
    const above = Math.max(profile.top - hull.T, 0.5);
    const wnd = p.windage ?? {};
    this.windSide = hull.L * above * 0.5 * (wnd.side ?? 1);
    this.windFront = hull.B * above * 0.7 * (wnd.front ?? 1);
    this.windCE = new Vector3(0, wl + above * 0.35, ((profile.minZ + profile.maxZ) / 2 - this.cg.z) * 0.6 + (wnd.ceZ ?? 0));
    // Points along the hull where the water's motion is sampled.
    this.flowPoints = [0.12, 0.31, 0.5, 0.69, 0.88].map((sf) => new Vector3(0, wl - hull.T * 0.5, -hull.L / 2 + sf * hull.L - this.cg.z));

    const m = this.mass;
    this.I = new Vector3(
      m * (p.kPitch * hull.L) ** 2, // about x (pitch)
      m * (p.kYaw * hull.L) ** 2, // about y (yaw)
      m * (p.kRoll * hull.B) ** 2, // about z (roll)
    );
    this.totalArea = area;

    // Collision shape: points around the waterline, and a centreline capsule.
    this.contactPoints = waterlinePoints(hull, Math.max(8, Math.round(hull.L / 12))).map((pt) =>
      new Vector3(pt.x, pt.y, pt.z).sub(this.cg),
    );
    this.radius = hull.L / 2 + hull.B;
    this._cap = { ax: 0, az: 0, bx: 0, bz: 0, r: hull.B / 2 };

    // Pillars relative to the centre of gravity, with critical-ish damping.
    // Deckhouse columns come last; they only reach the water once the deck
    // is under, and don't count in the hull's wetted area.
    this.pillars = [...pillars, ...buildHousePillars(hull)].map((pl) => {
      const mi = (m * pl.area) / area;
      return {
        r: new Vector3(pl.x, pl.y, pl.z).sub(this.cg),
        area: pl.area,
        // How far up the column the sea pushes. Above the deck too: there
        // the sea outside presses on the bottom while the water on deck
        // presses down on the deck (deck-water.js); the two cancel when the
        // deck is awash, and the boat loses buoyancy only to water standing
        // on deck higher than the sea outside. Under a deckhouse the house
        // columns take over at the deck; where the deck has only open rails
        // the sea runs straight across it, so the hull floats only to the deck.
        len: pl.house || inHouse(hull, pl.x, pl.z) || openRails(hull, (pl.z + hull.L / 2) / hull.L) ? pl.top - pl.y : pl.top - pl.y + ABOVE_DECK,
        damp: 2 * (p.heaveDamping ?? 0.35) * Math.sqrt(RHO * G * pl.area * mi),
        water: 0,
        vy: 0, // how fast the surface here is rising (m/s)
        wakeAvg: 0, // running average of the wake here (see sampleWater)
        house: !!pl.house,
      };
    });

    const toBody = (v) => new Vector3(...v).sub(this.cg);
    this.propR = toBody(p.prop);
    this.rudderR = toBody(p.rudder ?? p.prop);
    // Centre of lateral resistance. Below G on ships (they heel outward in a
    // turn); planing hulls carry it near G, so they bank into turns instead.
    this.clr = new Vector3(0, (p.clrY ?? hull.T * 0.5) - p.KG, 0);

    // Resistance and manoeuvring coefficients.
    this.vMax = p.topSpeedKts * KT;
    this.T0 = p.bollardPull; // N
    this.kU = (0.5 * this.T0) / this.vMax ** 2; // thrust falls to ~half at top speed
    this.kV = 0.5 * RHO * 0.9 * hull.L * hull.T * (p.swayDrag ?? 1);
    this.cV = 0.5 * RHO * hull.L * hull.T * (p.hullLift ?? 1);
    this.cR = 0.017 * RHO * hull.T * hull.L ** 3 * (p.yawDamping ?? 1);
    this.kR2 = (RHO * hull.T * hull.L ** 4) / 64;
    this.rudderArea = p.rudderArea ?? 0;

    // --- State -------------------------------------------------------------
    this.pos = new Vector3(); // world (true) position of the CG
    this.vel = new Vector3();
    this.q = new Quaternion();
    this.omega = new Vector3(); // body frame
    this.throttleCmd = 0; // -1..1
    this.engine = 0; // actual, lags the command
    this.steerCmd = 0; // -1..1
    this.steer = 0; // actual angle (rad)
    this.propWater = 0;
    this.propWakeAvg = 0;
    this.ownWake = false; // true for the boat the wake simulation follows
    this.wetFrac = 1;
    this.wetFrac0 = 1;
    this.speed = 0; // forward speed through the water, m/s
    this.sog = 0; // speed over the ground, m/s
    this.cog = 0; // course over the ground, degrees
    this.waterVel = new Vector3(); // world: current + wave orbits along the hull
    this.current = new Vector3(); // world: the current alone
    this.waterAcc = new Vector3(); // world: wave orbit acceleration
    this._orb = new Vector3();
    this._orbOk = false;
    this.windRel = new Vector3(); // apparent wind, body frame (m/s, toward)
    this.gust = 1;


    this.deckWater = new DeckWaterSim(this);
    this.stabilisers = new Stabilisers(this); // bilge keels, fin stabilisers
    this.systems = new Systems(this); // engines, autopilot, anchor, lights...
    // Ropes made fast on board (sim/lines.js), and the fenders of any pier
    // it may come alongside (sim/fenders.js), with a record of the berthing.
    this.lines = [];
    this.fenders = null;
    this.fender = berthingRecord();
    // Shallow water, banks, other hulls close by, the sea bed (shallow.js).
    // neighbours: the other hulls that can pull on this one (set by the game).
    this.neighbours = [];
    this.shallow = new Shallow(this);
  }


  place(x, z, headingDeg) {
    const h = this.ocean.sampleHeight(x, z);
    this.pos.set(x, h - this.def.hull.T + this.def.physics.KG, z);
    this.q.setFromAxisAngle(new Vector3(0, 1, 0), -MathUtils.degToRad(headingDeg));
    // Start out drifting with the current, as if it had always been there.
    this.ocean.currentAt(x, z, _c);
    this.vel.set(_c.x, 0, _c.z);
    this.omega.set(0, 0, 0);
    this._orbOk = false;
    for (const pl of this.pillars) pl.vy = 0;
    this.deckWater?.reset();
    if (this.stabilisers) this.stabilisers.angle = 0;
    this.systems?.moved();
    // Picked up and put down elsewhere: any lines are let go.
    if (this.lines) for (const ln of [...this.lines]) ln.release();
    if (this.fender) this.fender = berthingRecord();
    this.shallow?.reset();
    this.sampleWater();
    this.wetFrac0 = this.wettedFraction();
  }

  /** Right the boat where it is (after a capsize, or to start fresh). */
  reset() {
    const hdg = this.heading;
    this.throttleCmd = 0;
    this.engine = 0;
    this.steerCmd = 0;
    this.steer = 0;
    this.systems.reset();
    this.place(this.pos.x, this.pos.z, hdg);
  }

  /** Centreline from bow to stern in world x/z, with half the beam as radius. */
  capsule() {
    const L = this.def.hull.L;
    const r = this._cap.r;
    _v.set(0, 0, -(L / 2 - r) - this.cg.z).applyQuaternion(this.q);
    this._cap.ax = this.pos.x + _v.x;
    this._cap.az = this.pos.z + _v.z;
    _v.set(0, 0, L / 2 - r - this.cg.z).applyQuaternion(this.q);
    this._cap.bx = this.pos.x + _v.x;
    this._cap.bz = this.pos.z + _v.z;
    return this._cap;
  }

  get heading() {
    _v.set(0, 0, -1).applyQuaternion(this.q);
    return ((MathUtils.radToDeg(Math.atan2(_v.x, -_v.z)) % 360) + 360) % 360;
  }

  /** Roll (+ = starboard down) and pitch (+ = bow up), degrees. */
  get attitude() {
    const e = new Euler().setFromQuaternion(this.q, 'YXZ');
    return { pitch: MathUtils.radToDeg(e.x), roll: -MathUtils.radToDeg(e.z) };
  }

  sampleWater(dt = 0) {
    // Every hull floats on the simulated wake as well as the sea. The boat
    // making that wake (ownWake) carries its own wave pattern along with it:
    // that part is steady as seen from the hull, so it is taken out with a
    // slow running average per point, leaving the waves it runs into, such
    // as its old wake when it turns back across it. (Read back from the GPU,
    // the boat's own pattern also arrives a little late, so it would push
    // the hull from the wrong place.)
    const blend = this.ownWake && dt > 0 ? 1 - Math.exp(-dt / 1.5) : 1;
    for (const pl of this.pillars) {
      _r.copy(pl.r).applyQuaternion(this.q).add(this.pos);
      const prev = pl.water;
      pl.water = this.ocean.sampleHeight(_r.x, _r.z, _parts);
      pl.wakeAvg = this.ownWake ? pl.wakeAvg + (_parts.wake - pl.wakeAvg) * blend : 0;
      pl.water -= pl.wakeAvg;
      pl.vy = dt > 0 ? MathUtils.clamp((pl.water - prev) / dt, -5, 5) : 0;
    }
    _r.copy(this.propR).applyQuaternion(this.q).add(this.pos);
    this.propWater = this.ocean.sampleHeight(_r.x, _r.z, _parts) - _r.y;
    this.propWakeAvg = this.ownWake ? this.propWakeAvg + (_parts.wake - this.propWakeAvg) * blend : 0;
    this.propWater -= this.propWakeAvg;
  }

  wettedFraction() {
    let wet = 0;
    for (const pl of this.pillars) {
      if (pl.house) continue;
      _r.copy(pl.r).applyQuaternion(this.q).add(this.pos);
      if (pl.water > _r.y) wet += pl.area;
    }
    return wet / this.totalArea;
  }

  /** One fixed physics tick: the boat's systems, then the motion. */
  tick(dt, ctx) {
    this.systems.update(dt, ctx); // engines, autopilot, anchor...
    this.step(dt);
  }

  step(dt) {
    const p = this.def.physics;
    // Engine and steering gear lag behind the helm.
    // (a stopped engine winds down to nothing whatever the lever says).
    const er = dt / (p.engineLag ?? 2);
    const cmd = this.systems.power > 0 ? this.throttleCmd : 0;
    this.engine += MathUtils.clamp(cmd - this.engine, -er, er);
    const target = this.steerCmd * MathUtils.degToRad(p.maxSteer);
    const sr = MathUtils.degToRad(p.steerRate) * dt;
    this.steer += MathUtils.clamp(target - this.steer, -sr, sr);

    // Water heights change slowly compared to the physics step: sample once.
    this.sampleWater(dt);
    this.sampleFlow(dt);
    this.shallow.update(dt);
    this.deckWater.update(dt);
    this.stabilisers.update(dt);
    // Winches on the lines (each line once: by the boat at its first end).
    for (const ln of this.lines) if ((ln.a.body ?? ln.b.body) === this) ln.update(dt);
    const n = Math.max(1, Math.round(dt / (TICK / SUBSTEPS)));
    const h = dt / n;
    for (let i = 0; i < n; i++) this.substep(h);

    _v.copy(this.vel).sub(this.waterVel).applyQuaternion(_qInv.copy(this.q).invert());
    this.speed = -_v.z;
    this.sog = Math.hypot(this.vel.x, this.vel.z);
    if (this.sog > 0.05) this.cog = ((MathUtils.radToDeg(Math.atan2(this.vel.x, -this.vel.z)) % 360) + 360) % 360;
    else this.cog = this.heading;
  }

  /** The water's own motion along the hull: current plus wave orbits. */
  sampleFlow(dt) {
    const orb = _w.set(0, 0, 0);
    for (const fp of this.flowPoints) {
      _r.copy(fp).applyQuaternion(this.q).add(this.pos);
      this.ocean.orbitalVelocity(_r.x, _r.z, this.def.hull.T * 0.5, _o);
      orb.x += _o.x;
      orb.z += _o.z;
    }
    orb.multiplyScalar(1 / this.flowPoints.length);
    if (this._orbOk && dt > 0) {
      this.waterAcc.set((orb.x - this._orb.x) / dt, 0, (orb.z - this._orb.z) / dt);
      this.waterAcc.clampLength(0, 8);
    } else this.waterAcc.set(0, 0, 0);
    this._orb.copy(orb);
    this._orbOk = dt > 0;
    this.ocean.currentAt(this.pos.x, this.pos.z, _c);
    this.current.set(_c.x, 0, _c.z);
    this.waterVel.set(orb.x + _c.x, 0, orb.z + _c.z);
    // Gusts: two slow beats, about +-15%.
    const t = this.ocean.time;
    this.gust = 1 + 0.1 * Math.sin(t * 0.31 + this.mass * 1e-3) + 0.06 * Math.sin(t * 1.13 + 2.1);
  }

  substep(h) {
    const p = this.def.physics;
    const m = this.mass;
    const q = this.q;
    _qInv.copy(q).invert();

    const F = new Vector3(0, -m * G, 0); // world force at CG
    const Tq = new Vector3(); // world torque about CG
    const omegaW = _w.copy(this.omega).applyQuaternion(q);

    const vB = _v.copy(this.vel).sub(this.waterVel).applyQuaternion(_qInv);
    const u = -vB.z; // forward speed through the water
    const sv = vB.x; // sideways speed through the water

    // --- Buoyancy -----------------------------------------------------------
    let wetArea = 0;
    let wetVol = 0;
    const B = _b.set(0, 0, 0); // centre of the displaced water (world, from G) x volume
    for (const pl of this.pillars) {
      _r.copy(pl.r).applyQuaternion(q);
      const depth = pl.water - (this.pos.y + _r.y);
      if (depth <= 0) continue;
      const d = Math.min(depth, pl.len);
      if (!pl.house) wetArea += pl.area;
      wetVol += pl.area * d;
      // vertical velocity of this point (v + omega x r), against the surface's
      const vy = this.vel.y + (omegaW.z * _r.x - omegaW.x * _r.z) - pl.vy;
      let fy = RHO * G * pl.area * d - pl.damp * vy * Math.min(d / this.def.hull.T, 1);
      if (p.planing && u > 0) fy += 0.5 * RHO * pl.area * p.planing * u * u * Math.min(d / 0.25, 1);
      // Push at the centre of the submerged part, measured up the hull's own
      // vertical, so heeling shifts buoyancy like a real hull (KB + BM).
      _r.copy(pl.r);
      _r.y += d * 0.5;
      _r.applyQuaternion(q);
      B.addScaledVector(_r, pl.area * d);
      F.y += fy;
      Tq.x += -_r.z * fy;
      Tq.z += _r.x * fy;
    }
    this.wetFrac = wetArea / this.totalArea;
    const wet = MathUtils.clamp(this.wetFrac / this.wetFrac0, 0, 1);
    // Water shipped on deck weighs the boat down where it lies.
    const dw = this.deckWater;
    if (dw.volume > 0) {
      const fy = -RHO * G * dw.volume;
      _r.copy(dw.centroid).applyQuaternion(q);
      F.y += fy;
      Tq.x += -_r.z * fy;
      Tq.z += _r.x * fy;
    }
    // Passing waves push the hull with the pressure that drives the water,
    // at the centre of the water it displaces, which lies below G. Its
    // moment there heels the hull against the tilt of the wave surface, so
    // a beam sea rolls the boat with rho g V GM x slope, not rho g V BM x
    // slope as the pillars alone would.
    if (wetVol > 0) {
      const fx = RHO * wetVol * this.waterAcc.x;
      const fz = RHO * wetVol * this.waterAcc.z;
      B.multiplyScalar(1 / wetVol);
      F.x += fx;
      F.z += fz;
      Tq.x += B.y * fz;
      Tq.y += B.z * fx - B.x * fz;
      Tq.z += -B.y * fx;
    }

    // --- Hydrodynamic forces in the body frame ------------------------------
    const FB = _f.set(0, 0, 0);
    const TB = _t.set(0, 0, 0);
    // Shallow water: more resistance, more sway and yaw damping (shallow.js).
    const sh = this.shallow;
    const dragScale = (p.planing ? 0.3 + 0.7 * wet : wet) * sh.drag;
    FB.z += this.kU * u * Math.abs(u) * dragScale;

    const fs = -(this.kV * sv * Math.abs(sv) + this.cV * Math.abs(u) * sv) * wet * sh.sway;
    FB.x += fs;
    TB.z += -this.clr.y * fs;

    const r = this.omega.y;
    TB.y += -(this.cR * Math.abs(u) * r + this.kR2 * r * Math.abs(r)) * wet * sh.sway;
    TB.x += -this.I.x * (p.pitchDamping ?? 0.15) * this.omega.x * wet;
    TB.z += -this.I.z * (p.rollDamping ?? 0.15) * this.omega.z * wet;
    TB.z += this.stabilisers.rollMoment(Math.max(u, 0), this.omega.z) * wet;

    // --- Wind -----------------------------------------------------------------
    const op = this.ocean.params;
    const wa = MathUtils.degToRad(op.windFrom);
    const U = op.windSpeed * this.gust;
    // Apparent wind (the air's velocity past the boat), in the body frame.
    const aw = this.windRel.set(-U * Math.sin(wa) - this.vel.x, 0, U * Math.cos(wa) - this.vel.z).applyQuaternion(_qInv);
    const fwx = 0.5 * RHO_AIR * 0.9 * this.windSide * aw.x * Math.abs(aw.x);
    const fwz = 0.5 * RHO_AIR * 0.7 * this.windFront * aw.z * Math.abs(aw.z);
    const ce = this.windCE;
    FB.x += fwx;
    FB.z += fwz;
    TB.y += ce.z * fwx;
    TB.z += -ce.y * fwx;
    TB.x += ce.y * fwz;

    // --- Propulsion ---------------------------------------------------------
    if (this.propWater > 0) {
      const lvl = this.engine;
      const sys = this.systems;
      const thrust = (lvl >= 0 ? lvl * this.T0 * (1 - 0.5 * Math.max(u, 0) / this.vMax) : lvl * this.T0 * 0.6) * sys.power;
      // Twin screws with one engine stopped push off the centreline.
      TB.y += sys.thrustX * thrust;
      const pr = this.propR;
      if (p.steering === 'vector') {
        // Azimuth thruster / outdrive: thrust points where the unit points.
        const fx = -Math.sin(this.steer) * thrust;
        const fz = -Math.cos(this.steer) * thrust;
        FB.x += fx;
        FB.z += fz;
        TB.x += pr.y * fz;
        TB.y += pr.z * fx - pr.x * fz;
        TB.z += -pr.y * fx;
      } else {
        FB.z += -thrust;
        TB.x += pr.y * -thrust;
        // Rudder in the propeller wash: works at speed and with a kick ahead.
        const flow = Math.max(u, 0) ** 2 + (Math.max(thrust, 0) * 2) / (RHO * Math.max(this.rudderArea, 1));
        const lift = 0.5 * RHO * this.rudderArea * 1.3 * Math.sin(2 * this.steer) * flow;
        const rr = this.rudderR;
        FB.x += -lift;
        TB.y += rr.z * -lift;
        TB.z += -rr.y * -lift;
      }
    }

    // Bow thruster, and the anchor chain pulling at the bow.
    thrusterForce(this.systems, u, FB, TB);
    this.systems.anchorForce(F, Tq);
    // Mooring lines and towlines, and fenders it is lying against.
    for (let i = 0; i < this.lines.length; i++) this.lines[i].force(this, F, Tq);
    fenderForce(this, this.fenders, F, Tq);
    // Banks, squat, other hulls, and the sea bed if she is on it.
    sh.apply(F, Tq, FB, TB);

    // Body-frame force/torque -> world.
    F.add(FB.applyQuaternion(q));
    Tq.add(TB.applyQuaternion(q));

    // --- Integrate (semi-implicit Euler) ------------------------------------
    // Linear, with added mass per body axis.
    const Fb = F.applyQuaternion(_qInv);
    Fb.x /= m * 1.6;
    Fb.y /= m * 1.0;
    Fb.z /= m * 1.08;
    this.vel.addScaledVector(Fb.applyQuaternion(q), h);
    this.pos.addScaledVector(this.vel, h);

    // Angular, in the body frame.
    const tB = Tq.applyQuaternion(_qInv);
    const w = this.omega;
    const I = this.I;
    const gx = w.y * I.z * w.z - w.z * I.y * w.y;
    const gy = w.z * I.x * w.x - w.x * I.z * w.z;
    const gz = w.x * I.y * w.y - w.y * I.x * w.x;
    w.x += ((tB.x - gx) / I.x) * h;
    w.y += ((tB.y - gy) / I.y) * h;
    w.z += ((tB.z - gz) / I.z) * h;

    const ang = w.length() * h;
    if (ang > 1e-9) {
      _dq.setFromAxisAngle(_r.copy(w).normalize(), ang);
      q.multiply(_dq).normalize();
    }
  }
}
