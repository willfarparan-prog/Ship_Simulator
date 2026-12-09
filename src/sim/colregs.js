// ---------------------------------------------------------------------------
// COLREGs: the International Regulations for Preventing Collisions at Sea,
// the part of them a ship's officer works through for each echo on the
// radar. Plain numbers, no drawing: the AI traffic uses it to decide what to
// do, and the bridge uses it to tell you what the rules ask of you.
//
//   Rule 7   risk of collision: the closest point of approach (CPA) and the
//            time to it (TCPA), from the two ships' courses and speeds
//   Rule 13  overtaking: coming up from more than 22.5 degrees abaft the
//            other's beam (inside her sternlight's arc); the overtaking ship
//            keeps out of the way
//   Rule 14  head-on: reciprocal or nearly reciprocal courses; both alter
//            to starboard
//   Rule 15  crossing: the ship that has the other on her own starboard side
//            keeps out of the way
//   Rule 16  the give-way ship acts early and substantially
//   Rule 17  the stand-on ship keeps her course and speed, and acts only
//            when the give-way ship is plainly not doing so
//   Rule 18  a power-driven ship keeps out of the way of a ship not under
//            command, restricted in her ability to manoeuvre (a tug and
//            tow), fishing, or sailing; everyone keeps clear of a ship at
//            anchor
//
// Conventions as the rest of the sim: x east, z south, headings in degrees
// true, velocities in m/s.
// ---------------------------------------------------------------------------

const D2R = Math.PI / 180;
const NM = 1852;

/** Bearing (degrees true) of the vector (dx, dz). */
export const bearingOf = (dx, dz) => ((Math.atan2(dx, -dz) / D2R) + 360) % 360;

/** a - b, wrapped to -180..180. */
export const angleTo = (a, b) => ((((a - b) % 360) + 540) % 360) - 180;

/**
 * Closest point of approach between own ship (x, z, vx, vz) and a target.
 * Returns { range, bearing, cpa, tcpa } in metres, degrees true, metres and
 * seconds (tcpa < 0: the closest point is behind us, the range is opening).
 */
export function cpa(ox, oz, ovx, ovz, tx, tz, tvx, tvz, out = {}) {
  const rx = tx - ox;
  const rz = tz - oz;
  const vx = tvx - ovx;
  const vz = tvz - ovz;
  const vv = vx * vx + vz * vz;
  const t = vv > 1e-6 ? -(rx * vx + rz * vz) / vv : 0;
  const tc = Math.max(t, 0);
  out.range = Math.hypot(rx, rz);
  out.bearing = bearingOf(rx, rz);
  out.cpa = Math.hypot(rx + vx * tc, rz + vz * tc);
  out.tcpa = t;
  return out;
}

/**
 * Status that changes who gives way (Rule 18). Higher stands on against
 * lower; equal status falls to Rules 13-15.
 */
export const STATUS = {
  power: 0, // power-driven, under way
  sailing: 1,
  fishing: 2, // engaged in fishing: nets or lines out
  ram: 3, // restricted in her ability to manoeuvre (towing, dredging...)
  nuc: 4, // not under command (broken down, a dead ship)
  anchored: 5, // at anchor or aground: everyone keeps clear
};

/**
 * The encounter between own ship and a target, from own ship's side.
 *   own, tgt: { x, z, hdg, vx, vz, status }
 * Returns { kind, role, rel, aspect, cpa, tcpa, range, bearing }:
 *   kind   'head-on' | 'crossing' | 'overtaking' | 'overtaken' | 'status' | 'none'
 *   role   'give-way' | 'stand-on' | 'both' (head-on: both alter) | 'none'
 *   rel    the target's bearing relative to own bow (0..360, 90 = starboard beam)
 *   aspect own ship's bearing relative to the target's bow
 */
export function encounter(own, tgt, out = {}) {
  cpa(own.x, own.z, own.vx, own.vz, tgt.x, tgt.z, tgt.vx, tgt.vz, out);
  const rel = (out.bearing - own.hdg + 360) % 360;
  const aspect = (out.bearing + 180 - tgt.hdg + 720) % 360;
  out.rel = rel;
  out.aspect = aspect;
  const os = own.status ?? STATUS.power;
  const ts = tgt.status ?? STATUS.power;
  const ownSpeed = Math.hypot(own.vx, own.vz);
  const tgtSpeed = Math.hypot(tgt.vx, tgt.vz);

  // Rule 18: a difference in status decides it, whatever the geometry.
  // (A target lying stopped counts as unable to keep out of the way.)
  const tgtLevel = ts === STATUS.power && tgtSpeed < 0.3 ? STATUS.nuc : ts;
  const ownLevel = os === STATUS.power && ownSpeed < 0.3 ? STATUS.nuc : os;
  if (tgtLevel !== ownLevel) {
    out.kind = 'status';
    out.role = tgtLevel > ownLevel ? 'give-way' : 'stand-on';
    return out;
  }
  // Rule 13: overtaking. We are coming up from abaft her beam (more than
  // 22.5 degrees), and faster than she is.
  const abaft = (a) => a > 112.5 && a < 247.5;
  if (abaft(aspect) && ownSpeed > tgtSpeed + 0.2) {
    out.kind = 'overtaking';
    out.role = 'give-way';
    return out;
  }
  if (abaft(rel) && tgtSpeed > ownSpeed + 0.2) {
    out.kind = 'overtaken';
    out.role = 'stand-on';
    return out;
  }
  // Rule 14: head-on. Each sees the other ahead or nearly ahead (her masts
  // in line, or both sidelights), on reciprocal courses.
  const ahead = (a) => a < 8 || a > 352;
  if (ahead(rel) && ahead(aspect) && Math.abs(angleTo(own.hdg, tgt.hdg + 180)) < 15) {
    out.kind = 'head-on';
    out.role = 'both';
    return out;
  }
  // Rule 15: crossing. She is on our starboard side: we give way.
  out.kind = 'crossing';
  out.role = rel < 180 ? 'give-way' : 'stand-on';
  return out;
}

/**
 * Who gives way is settled when risk of collision first arises, and holds as
 * the bearing changes (as Rule 13(d) has it for overtaking): a ship drawing
 * across your bow does not swap your duties. Returns what to keep for this
 * target, { kind, role, rel, state }, or null for nothing.
 *   held  what was kept for her last time (or null)
 *   e     encounter(own, tgt) now
 * Judged afresh once she is past or the risk has plainly gone, and when
 * either of you stops or gets under way (which changes the rule, Rule 18).
 */
export function holdEncounter(held, own, tgt, e) {
  if (e.tcpa <= 0 || e.tcpa > 1500 || e.cpa > 0.75 * NM) return null;
  const stopped = (s) => Math.hypot(s.vx, s.vz) < 0.3;
  const state = (stopped(own) ? 1 : 0) + (stopped(tgt) ? 2 : 0);
  if (held && held.state === state) return held;
  // Risk begins closer than it ends, so it does not flicker at the edge.
  if (e.cpa >= 0.5 * NM || e.tcpa >= 1200) return null;
  return { kind: e.kind, role: e.role, rel: e.rel, state };
}

/** A short phrase for the bridge: "crossing from starboard - give way (Rule 15)". */
export function describe(e) {
  const side = e.rel < 180 ? 'starboard' : 'port';
  switch (e.kind) {
    case 'head-on':
      return 'head-on - both alter to starboard (Rule 14)';
    case 'overtaking':
      return 'you are overtaking - keep clear (Rule 13)';
    case 'overtaken':
      return 'being overtaken - stand on (Rules 13, 17)';
    case 'crossing':
      return e.role === 'give-way' ? `crossing from ${side} - give way (Rule 15)` : `crossing from ${side} - stand on (Rule 17)`;
    case 'status':
      return e.role === 'give-way' ? 'she cannot manoeuvre - keep clear (Rule 18)' : 'she must keep clear of you (Rule 18)';
    default:
      return '';
  }
}

/**
 * Rule 19, for a target not in sight in restricted visibility: there is
 * no stand-on ship; each avoids close quarters by her own action.
 */
export function describeRestricted(e) {
  const forward = e.rel < 80 || e.rel > 280;
  if (e.kind === 'overtaking') return 'not in sight - you are overtaking: keep well clear (Rule 19)';
  return forward
    ? 'not in sight - no stand-on ship: act early, not to port for her (Rule 19)'
    : 'not in sight - no stand-on ship: act early, not toward her (Rule 19)';
}
