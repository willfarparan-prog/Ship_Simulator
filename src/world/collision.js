import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Collisions in the water plane.
//
// Every obstacle is a capsule: a line segment (x/z) with a radius. Quay
// walls, breakwaters, the shoreline, piers and pontoons are all built from
// them. Boats test a ring of points around their waterline against the
// capsules and get pushed out with an impulse that includes spin, so a
// glancing blow swings the bow and a hard hit rocks the hull.
// Boats also collide with each other: each hull is a capsule too.
// ---------------------------------------------------------------------------

export function segment(ax, az, bx, bz, r, kind = 'solid') {
  return {
    ax, az, bx, bz, r, kind,
    minX: Math.min(ax, bx) - r,
    maxX: Math.max(ax, bx) + r,
    minZ: Math.min(az, bz) - r,
    maxZ: Math.max(az, bz) + r,
  };
}

/** Add capsules along a polyline [[x, z], ...]. */
export function polyline(list, pts, r, kind) {
  for (let i = 0; i < pts.length - 1; i++) list.push(segment(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], r, kind));
}

function closest(ob, x, z, out) {
  const dx = ob.bx - ob.ax;
  const dz = ob.bz - ob.az;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 0 ? ((x - ob.ax) * dx + (z - ob.az) * dz) / len2 : 0;
  t = Math.min(Math.max(t, 0), 1);
  out.x = ob.ax + dx * t;
  out.z = ob.az + dz * t;
  return out;
}

const _r = new THREE.Vector3();
const _w = new THREE.Vector3();
const _rn = new THREE.Vector3();
const _J = new THREE.Vector3();
const _qi = new THREE.Quaternion();
const _c = { x: 0, z: 0 };
const _n = new THREE.Vector3();

/** Inverse effective mass of a body at offset r along direction n. */
function invMass(v, r, n) {
  _rn.crossVectors(r, n).applyQuaternion(_qi.copy(v.q).invert());
  _rn.set(_rn.x / v.I.x, _rn.y / v.I.y, _rn.z / v.I.z).applyQuaternion(v.q);
  return 1 / v.mass + n.dot(_w.crossVectors(_rn, r));
}

function pointVelocity(v, r, out) {
  _w.copy(v.omega).applyQuaternion(v.q);
  return out.crossVectors(_w, r).add(v.vel);
}

function applyImpulse(v, r, J) {
  v.vel.addScaledVector(J, 1 / v.mass);
  _rn.crossVectors(r, J).applyQuaternion(_qi.copy(v.q).invert());
  v.omega.x += _rn.x / v.I.x;
  v.omega.y += _rn.y / v.I.y;
  v.omega.z += _rn.z / v.I.z;
}

const RESTITUTION = 0.15;
const FRICTION = 0.3;
const _vp = new THREE.Vector3();
const _vb = new THREE.Vector3();
const _t = new THREE.Vector3();

/**
 * Resolve contact between a boat and a fixed obstacle, or another boat
 * (`other`, with its own contact point rOther). Returns closing speed (m/s).
 */
function resolve(v, r, n, pen, other, rOther) {
  // Push apart (split between two boats by mass).
  const share = other ? other.mass / (v.mass + other.mass) : 1;
  v.pos.x += n.x * pen * share;
  v.pos.z += n.z * pen * share;
  if (other) {
    other.pos.x -= n.x * pen * (1 - share);
    other.pos.z -= n.z * pen * (1 - share);
  }

  pointVelocity(v, r, _vp);
  if (other) _vp.sub(pointVelocity(other, rOther, _vb));
  const vn = _vp.dot(n);
  if (vn >= 0) return 0;

  let k = invMass(v, r, n);
  if (other) k += invMass(other, rOther, n);
  const j = (-(1 + RESTITUTION) * vn) / k;

  // Friction along the contact.
  _t.copy(_vp).addScaledVector(n, -vn);
  _t.y = 0;
  const vt = _t.length();
  let jt = 0;
  if (vt > 1e-4) {
    _t.multiplyScalar(1 / vt);
    let kt = invMass(v, r, _t);
    if (other) kt += invMass(other, rOther, _t);
    jt = Math.min(FRICTION * j, vt / kt);
  }

  _J.copy(n).multiplyScalar(j).addScaledVector(_t, -jt);
  applyImpulse(v, r, _J);
  if (other) applyImpulse(other, rOther, _J.negate());
  return -vn;
}

/** Boat against the fixed world. */
export function collideStatic(v, obstacles) {
  const R = v.radius;
  let impact = 0;
  for (const ob of obstacles) {
    if (v.pos.x < ob.minX - R || v.pos.x > ob.maxX + R || v.pos.z < ob.minZ - R || v.pos.z > ob.maxZ + R) continue;
    for (const p of v.contactPoints) {
      _r.copy(p).applyQuaternion(v.q);
      const wx = v.pos.x + _r.x;
      const wz = v.pos.z + _r.z;
      closest(ob, wx, wz, _c);
      const dx = wx - _c.x;
      const dz = wz - _c.z;
      const d = Math.hypot(dx, dz);
      if (d >= ob.r) continue;
      if (d > 1e-6) _n.set(dx / d, 0, dz / d);
      else _n.set(-(ob.bz - ob.az), 0, ob.bx - ob.ax).normalize();
      impact = Math.max(impact, resolve(v, _r, _n, ob.r - d));
    }
  }
  return impact;
}

const _ra = new THREE.Vector3();
const _rb = new THREE.Vector3();

/** Boat against boat: each hull's waterline points against the other's centreline capsule. */
export function collidePair(a, b) {
  const dx = a.pos.x - b.pos.x;
  const dz = a.pos.z - b.pos.z;
  if (Math.hypot(dx, dz) > a.radius + b.radius) return 0;
  let impact = 0;
  for (const [p, q] of [[a, b], [b, a]]) {
    const cap = q.capsule();
    for (const pt of p.contactPoints) {
      _ra.copy(pt).applyQuaternion(p.q);
      const wx = p.pos.x + _ra.x;
      const wz = p.pos.z + _ra.z;
      closest(cap, wx, wz, _c);
      const ex = wx - _c.x;
      const ez = wz - _c.z;
      const d = Math.hypot(ex, ez);
      if (d >= cap.r) continue;
      if (d > 1e-6) _n.set(ex / d, 0, ez / d);
      else continue;
      // Contact point on q, relative to q's centre of gravity.
      _rb.set(_c.x - q.pos.x + _n.x * cap.r, _ra.y + p.pos.y - q.pos.y, _c.z - q.pos.z + _n.z * cap.r);
      impact = Math.max(impact, resolve(p, _ra, _n, cap.r - d, q, _rb));
    }
  }
  return impact;
}
