import { drawChart, toScreen, MAP_COLORS, diamond } from './mapdraw.js';

// ---------------------------------------------------------------------------
// Minimap, bottom-left: turns with the camera so ahead is always up, zooms out
// as you speed up, and shows the coast, shallows, buildings, buoys, other
// boats, the waypoint and a north marker on the rim. The strip below names
// where you are and how far the waypoint is.
// ---------------------------------------------------------------------------

const W = 300;
const H = 190;
const STRIP = 26;

export class Minimap {
  constructor(parent = document.body) {
    this.el = document.createElement('div');
    this.el.className = 'minimap';
    this.canvas = document.createElement('canvas');
    this.strip = document.createElement('div');
    this.strip.className = 'minimap-strip';
    this.el.append(this.canvas, this.strip);
    parent.appendChild(this.el);
    this.dpr = 0;
    this.radius = 600; // m from centre to the top edge
    this.tick = 0;
    this.lastStrip = '';
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (dpr === this.dpr) return;
    this.dpr = dpr;
    this.canvas.width = W * dpr;
    this.canvas.height = H * dpr;
    this.canvas.style.width = `${W}px`;
    this.canvas.style.height = `${H}px`;
    this.ctx = this.canvas.getContext('2d');
  }

  set visible(v) {
    this.el.style.display = v ? '' : 'none';
  }

  /**
   * @param s { world, bearing (camera, radians), speed (m/s), zone, waypointText }
   */
  update(dt, s) {
    // Draw at ~30 fps; the map moves slowly.
    this.tick ^= 1;
    if (this.tick) return;
    this.resize();
    const target = 550 + Math.min(s.speed, 40) * 38;
    this.radius += (target - this.radius) * Math.min(1, dt * 2 * 2);
    const ctx = this.ctx;
    const a = s.world.active;
    const oy = H * 0.6;
    const view = { x: a.pos.x, z: a.pos.z, scale: oy / this.radius, rot: s.bearing, ox: W / 2, oy };
    drawChart(ctx, view, s.world, {
      w: W,
      h: H,
      dpr: this.dpr,
      radius: Math.hypot(W, H) / view.scale,
      footprints: true,
      arrow: 8,
    });

    // Waypoint off the edge: pin it to the rim.
    if (s.world.waypoint) {
      const p = toScreen(view, s.world.waypoint.x, s.world.waypoint.z);
      if (p.x < 8 || p.x > W - 8 || p.y < 8 || p.y > H - 8) {
        const e = rimPoint(W / 2, oy, p.x, p.y, 9);
        diamond(ctx, e.x, e.y, 6, MAP_COLORS.waypoint);
      }
    }

    // North marker on the rim.
    const n = rimPoint(W / 2, oy, W / 2 + Math.sin(-s.bearing) * 1000, oy - Math.cos(-s.bearing) * 1000, 11);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.beginPath();
    ctx.arc(n.x, n.y, 9, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(10,16,22,0.85)';
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = '700 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', n.x, n.y + 0.5);

    // Scale: 1 nautical mile tick, bottom-right.
    const nm = 1852 * view.scale;
    const unit = nm > 120 ? 0.25 : nm > 60 ? 0.5 : nm > 20 ? 1 : 5;
    const len = unit * nm;
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(W - 12 - len, H - 10);
    ctx.lineTo(W - 12, H - 10);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = '600 9px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${unit} nm`, W - 12, H - 18);

    const text = `<span>${s.zone}</span>${s.waypointText ? `<span class="wp">${s.waypointText}</span>` : ''}`;
    if (text !== this.lastStrip) {
      this.strip.innerHTML = text;
      this.lastStrip = text;
    }
  }
}

/** Where the ray from (cx, cy) toward (x, y) leaves the map, inset by m. */
function rimPoint(cx, cy, x, y, m) {
  const dx = x - cx;
  const dy = y - cy;
  let t = Infinity;
  if (dx > 0) t = Math.min(t, (W - m - cx) / dx);
  if (dx < 0) t = Math.min(t, (m - cx) / dx);
  if (dy > 0) t = Math.min(t, (H - m - cy) / dy);
  if (dy < 0) t = Math.min(t, (m - cy) / dy);
  return { x: cx + dx * t, y: cy + dy * t };
}
