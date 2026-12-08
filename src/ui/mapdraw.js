// ---------------------------------------------------------------------------
// Draws the chart: water, shallows along the coasts, land, buildings, buoys,
// boats, the waypoint and any mission marks. Shared by the minimap and the
// big map.
//
// view: { x, z }   world point shown at (ox, oy) on the canvas
//       scale      canvas pixels per metre
//       rot        bearing (radians) that points up; 0 = north up
// ---------------------------------------------------------------------------

export const MAP_COLORS = {
  water: '#1c3a50',
  shallow: 'rgba(86, 170, 196, 0.45)',
  florida: '#5d6b55',
  bahamas: '#6c7856',
  cuba: '#5f6c52',
  made: '#77786f',
  building: '#9aa595',
  red: '#ff4b3e',
  green: '#3ee07a',
  boat: '#66e0ff',
  traffic: '#c9d4de',
  player: '#ffffff',
  waypoint: '#ff4fa3',
  mission: '#ffd23f',
  grid: 'rgba(255,255,255,0.08)',
};
const MADE = new Set(['PortMiami', 'Government Cut south jetty']);

/** World point to canvas point for a view. */
export function toScreen(view, wx, wz, out = { x: 0, y: 0 }) {
  const dx = (wx - view.x) * view.scale;
  const dz = (wz - view.z) * view.scale;
  const c = Math.cos(view.rot);
  const s = Math.sin(view.rot);
  out.x = view.ox + dx * c + dz * s;
  out.y = view.oy - dx * s + dz * c;
  return out;
}

/** Canvas point back to world (inverse of toScreen). */
export function toWorld(view, sx, sy) {
  const px = sx - view.ox;
  const py = sy - view.oy;
  const c = Math.cos(view.rot);
  const s = Math.sin(view.rot);
  return { x: view.x + (px * c - py * s) / view.scale, z: view.z + (px * s + py * c) / view.scale };
}

function worldTransform(ctx, view, dpr) {
  const c = Math.cos(view.rot);
  const s = Math.sin(view.rot);
  const k = view.scale * dpr;
  // Same mapping as toScreen, as a canvas matrix.
  ctx.setTransform(k * c, -k * s, k * s, k * c, dpr * view.ox, dpr * view.oy);
  ctx.translate(-view.x, -view.z);
}

/**
 * @param world { land, buildings, buoys, vessels, active, waypoint }
 * @param opts  { w, h, dpr, radius (m visible), shallows, footprints }
 */
export function drawChart(ctx, view, world, opts) {
  const { w, h, dpr } = opts;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = MAP_COLORS.water;
  ctx.fillRect(0, 0, w, h);

  const R = opts.radius;
  const minX = view.x - R;
  const maxX = view.x + R;
  const minZ = view.z - R;
  const maxZ = view.z + R;
  const polys = world.land.polys.filter((p) => p.maxX > minX && p.minX < maxX && p.maxZ > minZ && p.minZ < maxZ);
  // Skip specks smaller than a pixel.
  const minArea = 1 / (view.scale * view.scale);
  const visible = polys.filter((p) => p.area > minArea);

  worldTransform(ctx, view, dpr);
  const path = (p) => {
    ctx.beginPath();
    const pts = p.pts;
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    ctx.closePath();
  };

  // Shallows: a light band along every shore (real depths come later).
  if (opts.shallows !== false) {
    ctx.strokeStyle = MAP_COLORS.shallow;
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(260, 6 / view.scale); // ~130 m off the beach, or 3 px
    for (const p of visible) {
      // Shore edges only: skip where the land runs on off the map.
      const pts = p.pts;
      const n = pts.length / 2;
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i <= n; i++) {
        const k = i % n;
        if (pen && !p.cut.has((i - 1 + n) % n)) ctx.lineTo(pts[2 * k], pts[2 * k + 1]);
        else ctx.moveTo(pts[2 * k], pts[2 * k + 1]);
        pen = true;
      }
      ctx.stroke();
    }
  }
  for (const p of visible) {
    path(p);
    ctx.fillStyle = MADE.has(p.name) ? MAP_COLORS.made : MAP_COLORS[p.region];
    ctx.fill();
  }

  // Building footprints, when zoomed in enough to see them.
  if (opts.footprints && view.scale > 0.05 && world.buildings) {
    ctx.fillStyle = MAP_COLORS.building;
    for (const [x, z, hw, hd, a] of world.buildings.footprints) {
      if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
      const c = Math.cos(a);
      const s = Math.sin(a);
      ctx.beginPath();
      ctx.moveTo(x + -hw * c - -hd * s, z + -hw * s + -hd * c);
      ctx.lineTo(x + hw * c - -hd * s, z + hw * s + -hd * c);
      ctx.lineTo(x + hw * c - hd * s, z + hw * s + hd * c);
      ctx.lineTo(x + -hw * c - hd * s, z + -hw * s + hd * c);
      ctx.fill();
    }
  }

  // Everything below is drawn at a fixed pixel size.
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const pt = { x: 0, y: 0 };

  if (world.buoys && view.scale > 0.02) {
    for (const b of world.buoys) {
      toScreen(view, b.x, b.z, pt);
      ctx.fillStyle = b.type === 'red' ? MAP_COLORS.red : b.type === 'green' ? MAP_COLORS.green : '#ffffff';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Mission marks: an area (a ring) or a berth (a bar along the pier face).
  for (const m of world.marks ?? []) {
    toScreen(view, m.x, m.z, pt);
    ctx.strokeStyle = MAP_COLORS.mission;
    ctx.fillStyle = MAP_COLORS.mission;
    ctx.lineWidth = 2;
    if (m.kind === 'circle') {
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, Math.max(6, m.r * view.scale), 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (m.kind === 'berth') {
      const a = (m.heading * Math.PI) / 180 - view.rot;
      const h = Math.max(5, (m.length / 2) * view.scale);
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(pt.x - Math.sin(a) * h, pt.y + Math.cos(a) * h);
      ctx.lineTo(pt.x + Math.sin(a) * h, pt.y - Math.cos(a) * h);
      ctx.stroke();
    }
    if (m.label && view.scale > 0.05) {
      ctx.font = '700 11px system-ui, sans-serif';
      ctx.fillText(m.label.toUpperCase(), pt.x + 8, pt.y - 8);
    }
  }

  if (world.waypoint) {
    const wp = toScreen(view, world.waypoint.x, world.waypoint.z, { x: 0, y: 0 });
    const me = toScreen(view, world.active.pos.x, world.active.pos.z, { x: 0, y: 0 });
    ctx.strokeStyle = MAP_COLORS.waypoint;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(me.x, me.y);
    ctx.lineTo(wp.x, wp.y);
    ctx.stroke();
    ctx.setLineDash([]);
    diamond(ctx, wp.x, wp.y, 7, MAP_COLORS.waypoint);
  }

  // AI traffic: grey marks sized to the ship (at least a dot), with a
  // short line for her course.
  for (const s of world.traffic ?? []) {
    toScreen(view, s.pos.x, s.pos.z, pt);
    const r = Math.max(2.5, Math.min(6, s.T.L * view.scale * 0.5));
    const a = (s.heading * Math.PI) / 180 - view.rot;
    if (view.scale * s.speed * 360 > 6) {
      ctx.strokeStyle = 'rgba(201,212,222,0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pt.x, pt.y);
      ctx.lineTo(pt.x + Math.sin(a) * view.scale * s.speed * 360, pt.y - Math.cos(a) * view.scale * s.speed * 360);
      ctx.stroke();
    }
    boatMark(ctx, pt.x, pt.y, a, r, MAP_COLORS.traffic);
  }
  for (const v of world.vessels) {
    if (v === world.active) continue;
    toScreen(view, v.pos.x, v.pos.z, pt);
    boatMark(ctx, pt.x, pt.y, (v.heading * Math.PI) / 180 - view.rot, 5, MAP_COLORS.boat);
  }
  if (world.active) {
    toScreen(view, world.active.pos.x, world.active.pos.z, pt);
    arrow(ctx, pt.x, pt.y, (world.active.heading * Math.PI) / 180 - view.rot, opts.arrow ?? 9);
  }
}

export function diamond(ctx, x, y, r, color) {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(0,0,0,0.6)';
  ctx.stroke();
}

function boatMark(ctx, x, y, a, r, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(a);
  ctx.beginPath();
  ctx.moveTo(0, -r * 1.3);
  ctx.lineTo(r * 0.75, r);
  ctx.lineTo(-r * 0.75, r);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

export function arrow(ctx, x, y, a, r) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(a);
  ctx.beginPath();
  ctx.moveTo(0, -r * 1.25);
  ctx.lineTo(r * 0.85, r);
  ctx.lineTo(0, r * 0.45);
  ctx.lineTo(-r * 0.85, r);
  ctx.closePath();
  ctx.fillStyle = MAP_COLORS.player;
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 4;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  ctx.stroke();
  ctx.restore();
}
