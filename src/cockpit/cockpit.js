import * as THREE from 'three';
import { mat, mergeByMaterial, rbox, box, cyl, sphere, add, GLOSS, CHROME, STEEL, RUBBER, SEAT } from '../vessels/parts.js';
import { unproject } from '../world/geo.js';
import { LAYOUTS } from './layouts.js';
import { FACES } from './draw.js';

// ---------------------------------------------------------------------------
// The helm of each boat as a working 3D cockpit: consoles, screens and dials
// that show the boat's real state, and controls that move with the helm and
// the throttles. Layouts per boat are in cockpit/layouts.js, the faces of
// the instruments in cockpit/draw.js.
//
// The cockpit is drawing only: it reads the simulation (v, v.systems) and
// never changes it. It is built after the boat's model is measured, so it
// doesn't change the boat's outline for the wind or the reference runs.
//
// Screens are canvases redrawn on a budget: only the boat being driven, each
// at its own rate (dials ~20 Hz, radar and chart a few Hz), and much slower
// when the camera isn't on the bridge.
// ---------------------------------------------------------------------------

const KT = 0.514444;
const DEG = Math.PI / 180;

/**
 * What turns the moving controls: each is one part turning about one of its
 * own axes by gain x one of these readings (the Unreal port has the same list).
 */
export const SIGNALS = {
  steer: (d) => d.steerFrac, // the wheel's place, -1 port .. 1 starboard
  order: (d) => d.order - 4, // telegraph steps from Stop
  throttle: (d) => d.thrCmd,
  thruster: (d) => d.thruster,
  az0: (d) => d.az[0] ?? 0, // thrust direction, degrees off the bow
  az1: (d) => d.az[1] ?? 0,
  power: (d) => Math.abs(d.engine),
};

/**
 * One display or dial face: a canvas on a plane, facing +z (aft) in its parent.
 * face: [name, ...args], a face from draw.js's FACES.
 */
export class Screen {
  constructor(w, h, { px = 512, hz = 10, face, lit = false, glow = 1 }) {
    this.W = px;
    this.H = Math.max(8, Math.round((px * h) / w));
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.W;
    this.canvas.height = this.H;
    this.ctx = this.canvas.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 8;
    // Drawn at their own brightness (backlit displays and dials), dimmed at
    // night the way their night modes are.
    this.lit = lit;
    this.glow = glow;
    this.mat = new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false, fog: false });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), this.mat);
    this.mesh.userData.noMerge = true;
    this.mesh.userData.noShadow = true;
    this.hz = hz;
    this.t = Math.random() / hz;
    this.face = face;
    const [name, ...args] = face;
    const fn = FACES[name];
    if (!fn) throw new Error(`no instrument face ${name}`);
    this.draw = (c, W, H, d, env) => fn(c, W, H, d, env, ...args);
  }

  render(d, env) {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.draw(this.ctx, this.W, this.H, d, env, this);
    this.tex.needsUpdate = true;
  }

  /** Dimmer at night; dials (lit) a little less bright than displays by day. */
  setDaylight(day) {
    this.mat.color.setScalar((this.lit ? 0.4 + 0.38 * day : 0.42 + 0.5 * day) * this.glow);
  }
}

export class Cockpit {
  constructor(v) {
    this.v = v;
    this.group = new THREE.Group();
    this.group.name = 'cockpit';
    this.static = new THREE.Group(); // merged into a few meshes after building
    this.group.add(this.static);
    this.screens = [];
    this.rigs = []; // { node, axis, signal, gain }
    this.pitch = -0.05; // default look in the bridge view (radians, - = down)
    this.t = 0;
    this.sweep = 0;
    this.daylight = -1;
    this.d = {
      t: 0, hdg: 0, cog: 0, sog: 0, stw: 0, rot: 0, rudder: 0, rudderCmd: 0, maxRudder: 35,
      engine: 0, thrCmd: 0, rpm: [], maxRpm: 1, twoWay: false, engNames: [], engState: [],
      order: 4, telegraph: false, depth: 0, ukc: 0, aws: 0, awa: 0, tws: 0, twd: 0,
      ap: { mode: 'off', course: 0 }, fuel: 1, burn: 0, thruster: 0, ch: 0, lat: 0, lon: 0,
      hours: 12, clock: '', alarms: [], az: [], night: false, hs: 0, lights: true,
      oilPsi: 0, waterF: 0, volts: 12.6, radarRange: '', radarRings: '', steerFrac: 0,
    };
    // Off-screen canvases for the radar picture and the chart, shared by the screens.
    this.scope = offscreen(176, 176, 3);
    this.chart = offscreen(300, 220, 2);
    this.scopeT = 0;
    this.chartT = 0;

    const build = LAYOUTS[v.def.id];
    if (!build) return;
    build(this, v);
    if (this.eye) v.eye.set(...this.eye);
    mergeByMaterial(this.static);
    this.group.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = false;
      o.receiveShadow = !o.userData.noShadow;
    });
    v.model.add(this.group);
  }

  // --- Building blocks for the layouts --------------------------------------------

  /** A group placed at (x, y, z) and tilted back by `tilt` (radians from upright), turned by ry. */
  frame(x, y, z, tilt = 0, ry = 0, parent = this.static) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.order = 'YXZ';
    g.rotation.set(-tilt, ry, 0);
    parent.add(g);
    return g;
  }

  /** A screen or dial face of w x h metres at (x, y) on a frame, with a bezel behind it. */
  screen(parent, w, h, x, y, opts) {
    const s = new Screen(w, h, opts);
    s.mesh.position.set(x, y, (opts.inset ?? 0) + 0.002);
    parent.add(s.mesh);
    if (opts.bezel !== false) {
      const b = opts.bezel ?? 0.025;
      rbox(parent, w + 2 * b, h + 2 * b, opts.depth ?? 0.04, Math.min(0.012, b), opts.bezelColor ?? 0x0c0d0e, x, y - h / 2 - b, -(opts.depth ?? 0.04) / 2 + 0.001, GLOSS);
    }
    this.screens.push(s);
    return s;
  }

  /** A part that turns about its own `axis` ('x', 'y' or 'z') by gain x SIGNALS[signal](d) radians. */
  rig(node, axis, signal, gain) {
    if (!SIGNALS[signal]) throw new Error(`no signal ${signal}`);
    node.userData.noMerge = true;
    this.rigs.push({ node, axis, signal, gain });
  }

  /** A console cabinet from a side profile [[z, y], ...] (any order round the outline), w wide at x. */
  cabinet(pts, w, x, color, opts = GLOSS, bevel = 0.012) {
    const shape = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(-z, y)));
    const depth = Math.max(w - 2 * bevel, 0.01);
    const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 4 });
    geo.rotateY(Math.PI / 2);
    geo.translate(x - depth / 2, 0, 0);
    geo.computeVertexNormals();
    return add(this.static, geo, color.isMaterial ? color : mat(color, opts));
  }

  /** The frame lying on a sloped console face from p0 (lower, aft) to p1 (upper, fore), [z, y] each; lifted clear of the cabinet's bevel. */
  slope(p0, p1, x = 0, lift = 0.016) {
    const dz = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const L = Math.hypot(dz, dy);
    const tilt = Math.atan2(-dz, dy);
    // Out of the face: (0, sin t, cos t).
    const nz = Math.cos(tilt);
    const ny = Math.sin(tilt);
    const f = this.frame(x, (p0[1] + p1[1]) / 2 + ny * lift, (p0[0] + p1[0]) / 2 + nz * lift, tilt);
    f.userData.len = L;
    return f;
  }

  // --- Controls -----------------------------------------------------------------------

  /** A steering wheel facing the helmsman; turns with the helm. */
  wheel(parent, { x, y, z, r = 0.2, tilt = 0.5, style = 'ship', turns = 0.1 }) {
    const base = new THREE.Group();
    base.position.set(x, y, z);
    base.rotation.x = -tilt;
    parent.add(base);
    const spin = new THREE.Group();
    spin.userData.noMerge = true;
    base.add(spin);
    // A spoke from the hub out to the rim at angle a (0 = straight up).
    const spoke = (w, t, color, opts, a) => {
      const geo = new THREE.BoxGeometry(w, r, t);
      geo.translate(0, r / 2, 0);
      add(spin, geo, mat(color, opts), { rz: a });
    };
    if (style === 'sport') {
      // Three-spoke sport wheel: leather rim, brushed spokes, chrome hub.
      add(spin, new THREE.TorusGeometry(r, r * 0.11, 10, 40), mat(0x111111, { roughness: 0.6 }));
      for (const a of [Math.PI / 2, -Math.PI / 2, Math.PI]) spoke(r * 0.16, r * 0.05, 0xb9bcc0, STEEL, a);
      cyl(spin, r * 0.24, r * 0.3, 0xd8d8d8, 0, 0, r * 0.05, 'z', CHROME, 20);
    } else if (style === 'yacht') {
      // Wood rim on a stainless spider.
      add(spin, new THREE.TorusGeometry(r, r * 0.08, 10, 44), mat(0x5a3218, GLOSS));
      for (let k = 0; k < 6; k++) spoke(r * 0.05, r * 0.05, 0xd8d8d8, CHROME, (k * Math.PI) / 3);
      cyl(spin, r * 0.2, r * 0.25, 0xd8d8d8, 0, 0, r * 0.05, 'z', CHROME, 20);
    } else {
      // Ship's steering stand: small black wheel with a knob (follow-up steering).
      add(spin, new THREE.TorusGeometry(r, r * 0.1, 10, 40), mat(0x161616, { roughness: 0.5 }));
      for (let k = 0; k < 4; k++) spoke(r * 0.09, r * 0.06, 0x2a2a2a, STEEL, (k * Math.PI) / 2 + Math.PI / 4);
      cyl(spin, r * 0.25, r * 0.2, 0x202020, 0, 0, 0, 'z', STEEL, 20);
      sphere(spin, r * 0.13, 0xd04020, 0, r, r * 0.05, GLOSS, 10); // top-dead-centre mark
    }
    cyl(base, r * 0.12, r * 0.6, 0x1a1a1a, 0, 0, -r * 0.3, 'z', STEEL, 12); // shaft
    // Clockwise (as the helmsman sees it) for starboard.
    this.rig(spin, 'z', 'steer', -turns * Math.PI * 2);
    return spin;
  }

  /** A throttle or engine lever on a frame (pivot at its foot), leaning forward by gain x SIGNALS[signal]. */
  lever(parent, { x, y = 0, z = 0, len = 0.2, knob = 0x111111, r = 0.012, color = 0xd8d8d8, signal, gain, ball = true, knobR }) {
    const piv = new THREE.Group();
    piv.position.set(x, y, z);
    piv.userData.noMerge = true;
    parent.add(piv);
    cyl(piv, r, len, color, 0, len / 2, 0, 'y', CHROME, 10);
    if (ball) sphere(piv, knobR ?? r * 3, knob, 0, len, 0, GLOSS, 12);
    else rbox(piv, knobR ?? 0.08, 0.035, 0.05, 0.012, knob, 0, len - 0.01, 0, GLOSS);
    this.rig(piv, 'x', signal, -gain);
    return piv;
  }

  /** Azimuth control head (Schottel style): the head turns to the thrust direction, the lever sets power. */
  azimuthHead(parent, { x, y, z, i }) {
    cyl(parent, 0.085, 0.04, 0x2b2f33, x, y + 0.02, z, 'y', STEEL, 24);
    const head = new THREE.Group();
    head.position.set(x, y + 0.04, z);
    head.scale.setScalar(0.75);
    head.userData.noMerge = true;
    parent.add(head);
    lathe(head, [[0, 0], [0.1, 0], [0.1, 0.03], [0.075, 0.07], [0, 0.075]], 0x3a3f44, STEEL);
    // A lit ring with a pointer so the direction reads at a glance.
    add(head, new THREE.TorusGeometry(0.102, 0.006, 6, 32), new THREE.MeshStandardMaterial({ color: 0x113322, emissive: 0x2fbf4a, emissiveIntensity: 0.8 }), { y: 0.032, rx: Math.PI / 2 });
    box(head, 0.02, 0.01, 0.06, 0xffb000, 0, 0.072, -0.07, { emissive: 0xffb000, emissiveIntensity: 0.6 });
    const arm = new THREE.Group();
    arm.position.y = 0.07;
    head.add(arm);
    cyl(arm, 0.014, 0.2, 0xd0d0d0, 0, 0.1, 0, 'y', CHROME, 10);
    sphere(arm, 0.035, 0x151515, 0, 0.2, 0, GLOSS, 12);
    this.rig(head, 'y', `az${i}`, -DEG);
    this.rig(arm, 'x', 'power', -0.7);
  }

  /** A helm chair on a pedestal (ships, tug) or a bucket bolster. */
  chair(x, floor, z, { seat = 0.75, color = 0x23272b, width = 0.6, ry = 0 } = {}) {
    const g = this.frame(x, floor, z, 0, ry);
    cyl(g, 0.25, 0.04, 0x1a1a1a, 0, 0.02, 0, 'y', STEEL, 20);
    cyl(g, 0.05, seat - 0.1, 0x3a3a3a, 0, (seat - 0.1) / 2 + 0.04, 0, 'y', CHROME, 12);
    rbox(g, width, 0.12, 0.55, 0.05, color, 0, seat - 0.08, 0, SEAT);
    const back = rbox(g, width * 0.95, 0.7, 0.12, 0.05, color, 0, seat, 0.27, SEAT);
    back.rotation.x = 0.12;
    for (const s of [-1, 1]) rbox(g, 0.07, 0.05, 0.42, 0.02, 0x1a1a1a, s * (width / 2 + 0.02), seat + 0.2, 0.02, SEAT);
    return g;
  }

  // --- Running -------------------------------------------------------------------

  /**
   * env: { ocean, sky, world, bridge, inside (camera on the bridge), daylight }
   * Call for the boat being driven only.
   */
  update(dt, env) {
    if (!this.screens.length && !this.rigs.length) return;
    this.t += dt;
    this.bridge = env.bridge;
    const d = this.sample(dt, env);
    for (const r of this.rigs) r.node.rotation[r.axis] = r.gain * SIGNALS[r.signal](d);

    const day = Math.round(env.daylight * 20) / 20;
    if (day !== this.daylight) {
      this.daylight = day;
      for (const s of this.screens) s.setDaylight(day);
    }

    // Radar and chart pictures first; the screens that show them copy them in.
    const slow = env.inside ? 1 : 0.15;
    this.sweep = (this.sweep + (dt * Math.PI * 2) / 2.5) % (Math.PI * 2);
    this.scopeT -= dt;
    this.chartT -= dt;
    if (this.needsScope && this.scopeT <= 0 && env.bridge) {
      this.scopeT = 1 / (12 * slow);
      env.bridge.renderScope(this.scope, env, 'radar', this.sweep);
      this.scopeFresh = true;
    }
    if (this.needsChart && this.chartT <= 0 && env.bridge) {
      this.chartT = 1 / (3 * slow);
      env.bridge.renderScope(this.chart, env, 'chart');
    }
    let budget = env.inside ? 10 : 2;
    for (const s of this.screens) {
      s.t -= dt;
      if (s.t > 0 || budget <= 0) continue;
      s.t += 1 / (s.hz * slow);
      if (s.t < 0) s.t = 0;
      s.render(d, this);
      budget--;
    }
  }

  /** Take everything the instruments show from the sim, once a frame. */
  sample(dt, env) {
    const v = this.v;
    const s = v.systems;
    const p = v.def.physics;
    const d = this.d;
    d.t = this.t;
    d.hdg = v.heading;
    d.cog = v.cog;
    d.sog = v.sog / KT;
    d.stw = v.speed / KT;
    d.rot = s.rot;
    d.maxRudder = p.maxSteer;
    d.rudder = v.steer / DEG;
    d.rudderCmd = v.steerCmd * p.maxSteer;
    d.steerFrac = v.steerCmd;
    d.engine = v.engine;
    d.thrCmd = v.throttleCmd;
    d.twoWay = s.telegraph;
    d.maxRpm = s.cfg.maxRpm;
    d.rpm.length = d.engNames.length = d.engState.length = 0;
    for (const e of s.engines) {
      d.rpm.push(e.rpm * (s.telegraph && v.engine < 0 ? -1 : 1));
      d.engNames.push(e.name);
      d.engState.push(e.state);
    }
    d.order = s.order;
    d.telegraph = s.telegraph;
    d.depth = s.depth;
    d.ukc = s.underKeel ?? s.depth;
    const aw = v.windRel;
    d.aws = Math.hypot(aw.x, aw.z) / KT;
    d.awa = Math.atan2(-aw.x, aw.z) / DEG;
    d.tws = env.ocean.params.windSpeed / KT;
    d.twd = env.ocean.params.windFrom;
    d.hs = env.ocean.set?.sigHeight ?? 0;
    d.ap = s.ap;
    d.fuel = s.fuel / s.cfg.fuel.litres;
    d.burn = s.burn;
    d.thruster = s.thruster;
    d.ch = s.radio.ch;
    d.lights = s.lights;
    d.underwaterLights = s.underwaterLights;
    const ll = unproject(v.pos.x, v.pos.z);
    d.lat = ll.lat;
    d.lon = ll.lon;
    d.hours = env.sky?.params.timeOfDay ?? 12;
    const hh = Math.floor(d.hours);
    const mm = Math.floor((d.hours - hh) * 60);
    const ss = Math.floor(((d.hours - hh) * 60 - mm) * 60);
    d.clock = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
    d.alarms = s.alarms;
    d.night = env.daylight < 0.35;
    // Thrust direction of each azimuth unit / outdrive, degrees off the bow.
    const az = (-v.steer / DEG + (v.engine < -0.02 ? 180 : 0) + 360) % 360;
    d.az.length = 0;
    for (let k = 0; k < s.engines.length; k++) d.az.push(az > 180 ? az - 360 : az);
    // Engine sensors that the sim doesn't model, from how hard they run.
    const running = s.engines.some((e) => e.state === 'running');
    const load = Math.abs(v.engine);
    d.oilPsi = running ? 28 + 50 * load : 0;
    d.waterF = running ? Math.min(165, (d.waterF || 75) + dt * 4) : Math.max(75, (d.waterF || 75) - dt * 0.5);
    d.volts = running ? 14.2 : 12.5;
    if (env.bridge) {
      const r = env.bridge.scopeInfo();
      d.radarRange = `${r.range} NM`;
      d.radarRings = String(r.rings);
    }
    return d;
  }
}

function offscreen(w, h, dpr) {
  const c = document.createElement('canvas');
  c.width = w * dpr;
  c.height = h * dpr;
  return { c, ctx: c.getContext('2d'), w, h, dpr };
}

function lathe(g, profile, color, opts) {
  const geo = new THREE.LatheGeometry(profile.map(([r, h]) => new THREE.Vector2(r, h)), 24);
  return add(g, geo, mat(color, opts));
}

export { RUBBER };
