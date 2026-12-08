// ---------------------------------------------------------------------------
// Missions, run headless with a robot at the helm.
//
//   npm run missions                  every mission
//   npm run missions -- tow-container one of them (--trace for a log)
//
// Each mission is played on the test sea (flat water, the mission's own
// wind) against the game's real coastline and charted depths (the GEBCO sea
// bed with the dredged channels), with the same collisions as the game. The robot skips the open-water legs (it puts the boat at the
// pier or under the ship's bow, as a player would arrive) and then does the
// part the mission is about: coming alongside and making fast, or passing
// the towline and towing. It prints each debrief and fails if a mission
// cannot be finished, so a change to the physics that breaks a mission
// shows up here.
// ---------------------------------------------------------------------------

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Node's fetch has no file: URLs, and the sea-bed loader asks for one.
const netFetch = globalThis.fetch;
globalThis.fetch = async (u, ...rest) => {
  if (!String(u).startsWith('file:')) return netFetch(u, ...rest);
  const b = await readFile(fileURLToPath(String(u)));
  return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
};

const ctx2d = new Proxy(function () {}, {
  get: (t, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => ctx2d),
  set: () => true,
  apply: () => ctx2d,
});
const fakeCanvas = () => ({ width: 0, height: 0, style: {}, getContext: () => ctx2d, addEventListener() {} });
globalThis.document ??= { createElement: fakeCanvas, createElementNS: fakeCanvas };

const THREE = await import('three');
const { FLEET } = await import('../src/vessels/fleet.js');
const { buildModel } = await import('../src/vessels/vessel.js');
const { VesselSim, TICK } = await import('../src/sim/vessel-sim.js');
const { TestSea } = await import('../src/sim/test-sea.js');
const { Land } = await import('../src/world/land.js');
const { collideStatic, collidePair } = await import('../src/world/collision.js');
const { MISSIONS } = await import('../src/missions/index.js');
const { KT, bearing, fmtTime } = await import('../src/missions/mission.js');
const { loadBathymetry, seabedDepth } = await import('../src/water/bathy.js');
const { chartedDepth } = await import('../src/world/channels.js');

const args = process.argv.slice(2);
const trace = args.includes('--trace');
const only = args.find((a) => !a.startsWith('--'));
const land = new Land(new THREE.Scene());
const bathy = await loadBathymetry();

function setup(entry) {
  const basins = [];
  const sea = new TestSea({ depth: chartedDepth({ seabed: (x, z) => seabedDepth(bathy, x, z), land, extra: () => basins }) });
  const boats = {};
  for (const def of FLEET) boats[def.id] = new VesselSim(def, sea, buildModel(def).profile);
  for (const v of Object.values(boats)) v.impact = 0;
  const piers = [];
  const world = {
    vessel: (id) => boats[id],
    drive: () => {},
    cameraMode: 'chase',
    place(v, x, z, heading) {
      v.throttleCmd = v.engine = v.steerCmd = v.steer = 0;
      v.place(x, z, heading);
      v.impact = 0;
    },
    weather({ windKts, windFrom }) {
      sea.params.windSpeed = windKts * KT;
      sea.params.windFrom = windFrom;
    },
    distanceToCoast: (x, z, r) => land.distanceToCoast(x, z, r),
    addPier(p) {
      piers.push(p);
      if (p.basin) basins.push(p.basin);
    },
    addLine: () => {},
    removeLine: () => {},
    flash: (text) => trace && console.log(`   [${fmtTime(mission.time)}] ${text.replace(/<[^>]+>/g, '')}`),
  };
  const mission = entry.make();
  mission.start(world);
  const active = Object.values(boats).filter((v) => v === mission.v || v === mission.ship);
  for (const v of active) v.neighbours = active;
  const ctx = { ocean: sea, waypoint: null };
  /** One tick of the game: boats, collisions, the mission. */
  const tick = () => {
    sea.time += TICK;
    for (const v of active) {
      v.tick(TICK, ctx);
      const obs = [...land.obstaclesNear(v.pos.x, v.pos.z, v.radius + 10), ...piers.flatMap((p) => p.obstacles)];
      v.impact = Math.max(v.impact * Math.exp(-TICK * 1.5), collideStatic(v, obs));
    }
    for (let i = 0; i < active.length; i++)
      for (let j = i + 1; j < active.length; j++) {
        const hit = collidePair(active[i], active[j]);
        if (hit) active[i].impact = active[j].impact = Math.max(active[i].impact, hit);
      }
    mission.tick(TICK, world);
  };
  return { mission, world, boats, tick, sea };
}

/** Steer v toward a compass heading (P control on the wheel). */
function holdHeading(v, hdg, gain = 20) {
  const err = ((v.heading - hdg + 540) % 360) - 180;
  v.steerCmd = Math.max(-1, Math.min(1, -err / gain));
}

const ROBOTS = {
  // A learner who does what the tutorial says: throttle, steer for the
  // buoy, change view, open up, run the channel on the line, slow, stop.
  tutorial({ mission, world, tick }) {
    const v = mission.v;
    const buoy = mission.marks[0];
    for (let i = 0; i < 12 * 60 / TICK && mission.status === 'running'; i++) {
      const id = mission.current?.id;
      if (id === 'throttle') v.throttleCmd = 0.4;
      if (id === 'buoy') holdHeading(v, bearing(buoy.x - v.pos.x, buoy.z - v.pos.z), 40);
      if (id === 'camera') world.cameraMode = 'bridge';
      if (id === 'speed' || id === 'channel') {
        v.throttleCmd = 0.5;
        // On the channel line: aim at a point 300 m ahead on it.
        holdHeading(v, bearing(-300, buoy.z - v.pos.z), 40);
      }
      if (id === 'slow' || id === 'stop') {
        // A touch astern to take the way off, then neutral.
        v.throttleCmd = v.speed > (id === 'stop' ? 0.6 : 5.5) * KT ? -0.3 : 0;
        v.steerCmd = 0;
      }
      tick();
    }
  },

  // Arrive off the berth, drift in sideways onto the fenders, send the
  // lines, wait for the crew to make fast.
  'dock-yacht'({ mission, world, tick }) {
    const v = mission.v;
    const pier = mission.pier;
    // Arriving: 100 m off the berth.
    let p = pier.onFace(30, 100);
    world.place(v, p.x, p.z, mission.berthHeading);
    for (let i = 0; i < 2 / TICK; i++) tick();
    // On the berth, 1.2 m off the fenders, closing at 0.12 m/s.
    const out = { x: pier.face.nx, z: pier.face.nz };
    p = pier.onFace(0.5, v.def.hull.B / 2 + 0.9 + 1.2);
    world.place(v, p.x, p.z, mission.berthHeading);
    v.vel.x -= out.x * 0.12;
    v.vel.z -= out.z * 0.12;
    let sent = false;
    for (let i = 0; i < 300 / TICK && mission.status === 'running'; i++) {
      if (!sent && (v.fender.touching || mission.current?.id === 'lines')) {
        mission.action('lines', world);
        sent = true;
      }
      tick();
    }
  },

  // Come up under the bow, pass the line, tow east, ease off in the anchorage.
  'tow-container'({ mission, world, tick }) {
    const tug = mission.v;
    const ship = mission.ship;
    // Let her drift a minute so she is moving, then arrive under her bow.
    for (let i = 0; i < 60 / TICK; i++) tick();
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(ship.q);
    const bow = mission.bowWorld();
    const hdg = ship.heading;
    const hookAft = -mission.hook.z; // hook is this far aft of the tug's CG
    world.place(tug, bow.x + fwd.x * (25 - hookAft), bow.z + fwd.z * (25 - hookAft), hdg);
    tug.vel.copy(ship.vel);
    tick();
    mission.action('lines', world);
    // Tow: take the strain gently, then tow along a fixed line to the
    // anchorage, slowing her so she stops near its middle.
    const tow = bearing(mission.anchorage.x - ship.pos.x, mission.anchorage.z - ship.pos.z);
    const ux = Math.sin((tow * Math.PI) / 180);
    const uz = -Math.cos((tow * Math.PI) / 180);
    let t = 0;
    let thr = 0;
    for (let i = 0; i < 40 * 60 / TICK && mission.status === 'running'; i++) {
      const id = mission.current?.id;
      const tl = mission.towline;
      // Distance still to go, along the tow line, to the anchorage centre.
      const togo = (mission.anchorage.x - ship.pos.x) * ux + (mission.anchorage.z - ship.pos.z) * uz;
      const dA = Math.hypot(mission.anchorage.x - ship.pos.x, mission.anchorage.z - ship.pos.z);
      if ((id === 'tow' || id === 'anchor') && tl) {
        holdHeading(tug, tow);
        if (tl.winch) thr = 0.12; // paying out: just keep ahead of her
        else {
          t += TICK;
          // The speed she can still lose by herself before the middle: a
          // dead ship has little drag at low speed, about 0.0005 m/s^2 of
          // slowing here with the head wind, so she must come in slowly.
          const want = Math.min(6 * KT, 0.85 + Math.sqrt(2 * 0.0005 * Math.max(togo, 0)));
          const T = tl.tension / 9.81e3;
          const keep = Math.max(0, Math.min(1, 0.12 + (0.5 - T) / 30)); // the line just clear of the water
          if (tl.span() < tl.length) thr = Math.min(thr, 0.2); // take up the slack slowly: no snatch
          thr = ship.sog < want ? Math.min(1, thr + TICK / 60) : keep;
        }
        tug.throttleCmd = thr;
      }
      if (id === 'slip') {
        // Anchor down: stop pulling and get out of her way (she is still
        // carrying her way), then slip once she is brought up.
        tug.throttleCmd = 0.15;
        holdHeading(tug, tow + 70);
        if (ship.sog < 0.25 * KT) mission.action('lines', world);
      }
      if (trace && tl && tl.peak > (tl._seen ?? 0) + 2e5) {
        tl._seen = tl.peak;
        console.log(`     t ${fmtTime(mission.time)} towline peak now ${(tl.peak / 9.81e3).toFixed(0)} t (length ${tl.length.toFixed(0)} m, tug ${(tug.sog / KT).toFixed(1)} kt, ship ${(ship.sog / KT).toFixed(1)} kt)`);
      }
      if (trace && i % (20 / TICK) === 0 && id !== 'close' && dA < 900) {
        const tl = mission.towline;
        console.log(`     t ${fmtTime(mission.time)} dA ${dA.toFixed(0)} ship ${(ship.sog / KT).toFixed(1)} kt hdg ${ship.heading.toFixed(0)} | tug ${(tug.sog / KT).toFixed(1)} kt hdg ${tug.heading.toFixed(0)} roll ${tug.attitude.roll.toFixed(1)} | gap ${tug.pos.distanceTo(ship.pos).toFixed(0)} m | T ${tl ? (tl.tension / 9.81e3).toFixed(0) : '-'} t`);
      }
      tick();
    }
  },
};

let bad = 0;
for (const entry of MISSIONS) {
  if (only && entry.id !== only) continue;
  const s = setup(entry);
  console.log(`== ${s.mission.title} (${entry.id})`);
  const t0 = performance.now();
  ROBOTS[entry.id](s);
  const d = s.mission.debrief();
  if (trace) for (const l of d.log) console.log(`   ${l}`);
  console.log(`   ${d.status.toUpperCase()}${d.reason ? `: ${d.reason}` : ''} in ${fmtTime(d.time)} · ${d.score}/100 ${d.grade} ${'★'.repeat(d.stars)}`);
  for (const i of d.items) console.log(`     ${i.label.padEnd(22)} ${i.points.toFixed(0).padStart(3)}/${i.of}  ${i.detail}`);
  console.log(`   (${((performance.now() - t0) / 1000).toFixed(1)} s to run)`);
  if (d.status !== 'complete') bad++;
}
process.exit(bad ? 1 : 0);
