// ---------------------------------------------------------------------------
// Save and load: three slots in the browser's storage. A save keeps every
// boat as it was (where she is, how she lies, her way through the water,
// the helm and throttle, engines, fuel, anchor, lights, autopilot, radio),
// which boat you were driving, the camera and the waypoint.
//
// Not kept: the weather (it changes on its own), the AI traffic (it is
// made afresh round you) and missions (a mission is started from its
// briefing; you can't save in the middle of one).
//
// Plain JavaScript (no three.js, no DOM).
// ---------------------------------------------------------------------------

export const SLOTS = 3;
const KEY = (slot) => `ship-sim.save.${slot}`;
const VERSION = 1;

const arr = (v) => [v.x, v.y, v.z];
const arr4 = (q) => [q.x, q.y, q.z, q.w];

function vesselState(v) {
  const s = v.systems;
  return {
    id: v.def.id,
    pos: arr(v.pos),
    q: arr4(v.q),
    vel: arr(v.vel),
    omega: arr(v.omega),
    throttleCmd: v.throttleCmd,
    engine: v.engine,
    steerCmd: v.steerCmd,
    steer: v.steer,
    sys: {
      order: s.order,
      fuel: s.fuel,
      engines: s.engines.map((e) => ({ state: e.state, rpm: e.rpm, t: e.t })),
      anchor: { ...s.anchor },
      lights: s.lights,
      underwaterLights: s.underwaterLights,
      ap: { mode: s.ap.mode, course: s.ap.course },
      radio: { ...s.radio },
    },
  };
}

/** Everything a save keeps, as plain data. */
export function snapshot({ vessels, active, cameraMode, waypoint, where }) {
  return {
    version: VERSION,
    savedAt: Date.now(),
    meta: { boat: active.def.name, where },
    active: active.def.id,
    cameraMode,
    waypoint: waypoint ? { ...waypoint } : null,
    vessels: vessels.map(vesselState),
  };
}

/**
 * Put the boats back as the save had them. `place(v, x, z, heading)` sets a
 * boat down cleanly (resets her internals) before the saved motion goes on.
 * Returns { activeId, cameraMode, waypoint }.
 */
export function restore(snap, { vessels, place }) {
  for (const sv of snap.vessels) {
    const v = vessels.find((b) => b.def.id === sv.id);
    if (!v) continue;
    const [qx, qy, qz, qw] = sv.q;
    // Heading from the quaternion (bow is -z in the body frame).
    const fx = -2 * (qx * qz + qw * qy);
    const fz = -(1 - 2 * (qx * qx + qy * qy));
    const heading = ((Math.atan2(fx, -fz) * 180) / Math.PI + 360) % 360;
    place(v, sv.pos[0], sv.pos[2], heading);
    v.pos.set(...sv.pos);
    v.q.set(qx, qy, qz, qw);
    v.vel.set(...sv.vel);
    v.omega.set(...sv.omega);
    v.throttleCmd = sv.throttleCmd;
    v.engine = sv.engine;
    v.steerCmd = sv.steerCmd;
    v.steer = sv.steer;
    const s = v.systems;
    const ss = sv.sys;
    s.order = ss.order;
    s.fuel = ss.fuel;
    ss.engines.forEach((e, i) => s.engines[i] && Object.assign(s.engines[i], e));
    Object.assign(s.anchor, ss.anchor);
    s.lights = ss.lights;
    s.underwaterLights = ss.underwaterLights;
    s.ap.mode = ss.ap.mode;
    s.ap.course = ss.ap.course;
    Object.assign(s.radio, ss.radio);
    v.impact = 0;
  }
  return { activeId: snap.active, cameraMode: snap.cameraMode, waypoint: snap.waypoint };
}

export function writeSave(slot, snap) {
  try {
    localStorage.setItem(KEY(slot), JSON.stringify(snap));
    return true;
  } catch {
    return false;
  }
}

export function readSave(slot) {
  try {
    const s = JSON.parse(localStorage.getItem(KEY(slot)) ?? 'null');
    return s?.version === VERSION ? s : null;
  } catch {
    return null;
  }
}

export function deleteSave(slot) {
  try {
    localStorage.removeItem(KEY(slot));
  } catch {
    // nothing to do
  }
}

/** The slots, each { slot, save } (save null when empty). */
export function listSaves() {
  return Array.from({ length: SLOTS }, (_, i) => ({ slot: i + 1, save: readSave(i + 1) }));
}
