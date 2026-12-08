import { drawChart, toScreen, toWorld, arrow, MAP_COLORS } from './mapdraw.js';
import { OPTIONS, PRESETS, matchPreset } from './settings.js';
import { project, unproject, formatLatLon, NM } from '../world/geo.js';
import { PLACES } from '../world/places.js';
import { PAD_ACTIONS } from './gamepad.js';

// ---------------------------------------------------------------------------
// Pause menu (Esc). Tabs:
//   Map       the whole chart; drag to pan, scroll or +/- to zoom, click to
//             set a waypoint (click it again to clear). Drag any boat to
//             move it there, and the handle on your boat's bow to turn it.
//   Weather   fixed or changing, the day's story, the clock and the forecast
//             (ui/weather-page.js draws the page through o.renderWeather)
//   Graphics  draw distance, resolution, shadows and water effects
//   Missions  the tutorial, docking and towing jobs, with a briefing and
//             a score (ui/missions.js draws the page through o.renderMissions)
//   Career    the boats earned, free play, saved games (ui/career-page.js
//             through o.renderCareer)
//   Controls  the keys, gamepads and wheels
// The sim stands still while it is open.
// ---------------------------------------------------------------------------

const LABELS = {
  drawKm: (v) => `${v} km`,
  resolution: (v) => (v === 'auto' ? 'Auto' : `${v}%`),
  shadows: (v) => v[0].toUpperCase() + v.slice(1),
  preset: (v) => v[0].toUpperCase() + v.slice(1),
  traffic: (v) => v[0].toUpperCase() + v.slice(1),
  volume: (v) => (v === '0' ? 'Off' : `${v}%`),
};

const TOGGLES = [
  ['wakeSim', 'Boat wake simulation', 'Waves your boat makes, simulated round it'],
  ['bowWaves', 'Bow waves', 'Water piling up along the hull'],
  ['spray', 'Spray', 'Spray thrown off the bow and wake'],
  ['underwater', 'See-through water', 'Hulls seen under the surface in clear water'],
  ['buildings', 'Buildings', ''],
  ['minimap', 'Minimap', ''],
];

const KEYS = [
  ['W / S', 'Throttle up / down (ships: one telegraph order)'],
  ['A / D', 'Steer port / starboard (takes over from the autopilot)'],
  ['X', 'Centre the wheel'],
  ['Z', 'All stop'],
  ['R', 'Right the boat (refuels, restarts engines)'],
  ['B', 'Bridge console on / off'],
  ['I', 'Start / stop engines'],
  ['Q / E', 'Bow thruster port / starboard (hold)'],
  ['T', 'Autopilot: off → heading → waypoint'],
  ['[ / ]', 'Autopilot course −1° / +1° (Shift: 10°)'],
  ['H', 'Horn (hold)'],
  ['N', 'Navigation lights'],
  ['G', 'Let go / weigh anchor'],
  ['L', 'Mission: send the lines ashore / pass or slip the towline'],
  ['C · − / =', 'Radar / chart · range'],
  ['1 – 5', 'Tug · tanker · container ship · go-fast · superyacht (those you have earned)'],
  ['V', 'Camera: chase / bridge / free'],
  ['Drag · scroll', 'Look round · zoom'],
  ['M', 'Map'],
  ['Esc', 'Pause menu'],
  ['Enter', 'Briefing or debrief: the main button'],
];

export class Menu {
  /**
   * @param o { getWorld(): world for drawChart, settings, onSettings(s),
   *            onWaypoint(wp | null), onOpenChange(open),
   *            onMoveBoat(vessel, x, z, heading), renderMissions(el) }
   */
  constructor(o) {
    this.o = o;
    this.settings = o.settings;
    this.isOpen = false;
    this.tab = 'map';
    this.mapView = null;

    const el = (this.el = document.createElement('div'));
    el.className = 'menu';
    el.hidden = true;
    el.innerHTML = `
      <div class="menu-top">
        <div class="menu-title">Paused</div>
        <nav class="menu-tabs">
          <button data-tab="map">Map</button>
          <button data-tab="missions">Missions</button>
          <button data-tab="career">Career</button>
          <button data-tab="weather">Weather</button>
          <button data-tab="graphics">Graphics</button>
          <button data-tab="controls">Controls</button>
        </nav>
        <button class="menu-resume">Resume <kbd>Esc</kbd></button>
      </div>
      <section class="menu-page" data-page="map">
        <canvas class="menu-map"></canvas>
        <div class="map-info"></div>
        <div class="map-tools">
          <button data-act="zoomin" title="Zoom in">+</button>
          <button data-act="zoomout" title="Zoom out">−</button>
          <button data-act="centre">Centre on boat</button>
          <button data-act="fit">Whole map</button>
          <button data-act="clear">Clear waypoint</button>
        </div>
        <div class="map-hint">Drag a boat to move it · drag the handle on your bow to turn it · click to set a waypoint · drag to pan · scroll to zoom</div>
      </section>
      <section class="menu-page" data-page="missions"><div class="missions"></div></section>
      <section class="menu-page" data-page="career"><div class="career-page"></div></section>
      <section class="menu-page" data-page="weather"><div class="weather-page"></div></section>
      <section class="menu-page" data-page="graphics">
        <div class="settings"></div>
        <p class="settings-note">Draw distance and resolution make the biggest difference on a laptop.
        Auto resolution lowers the pixel count only when frames start running late.</p>
      </section>
      <section class="menu-page" data-page="controls">
        <div class="pads"></div>
        <table class="keys">${KEYS.map(([k, d]) => `<tr><td><kbd>${k}</kbd></td><td>${d}</td></tr>`).join('')}</table>
      </section>`;
    document.body.appendChild(el);

    el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => this.show(b.dataset.tab)));
    el.querySelector('.menu-resume').addEventListener('click', () => this.close());
    this.buildSettings();
    this.setupMap();
  }

  toggle(tab) {
    if (this.isOpen && (!tab || tab === this.tab)) this.close();
    else this.open(tab);
  }

  open(tab = this.tab) {
    this.isOpen = true;
    this.el.hidden = false;
    this.o.onOpenChange?.(true);
    this.show(tab);
  }

  close() {
    this.o.gamepad?.cancelLearn();
    this.isOpen = false;
    this.el.hidden = true;
    this.o.onOpenChange?.(false);
  }

  show(tab) {
    this.tab = tab;
    this.el.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    this.el.querySelectorAll('[data-page]').forEach((p) => (p.hidden = p.dataset.page !== tab));
    if (tab === 'missions') this.o.renderMissions?.(this.el.querySelector('.missions'));
    if (tab === 'weather') this.o.renderWeather?.(this.el.querySelector('.weather-page'));
    if (tab === 'controls') this.renderPads();
    if (tab === 'career') this.o.renderCareer?.(this.el.querySelector('.career-page'));
    if (tab === 'map') {
      this.resizeMap();
      if (!this.mapView) this.fit();
      this.drawMap();
    }
  }

  // --- Gamepads and wheels ---------------------------------------------------------

  renderPads() {
    const gp = this.o.gamepad;
    const box = this.el.querySelector('.pads');
    if (!gp) return;
    const pads = gp.pads();
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    if (!pads.length) {
      box.innerHTML = `<div class="pad-none">No gamepad or wheel found. Plug one in and press a button on it.</div>`;
      return;
    }
    box.innerHTML = pads
      .map((p) => {
        const b = gp.bound(p);
        const learned = [b?.steer && 'wheel', b?.throttle && 'throttle lever', b?.buttons && `${Object.keys(b.buttons).length} buttons`].filter(Boolean).join(', ');
        return `
        <div class="pad" data-pad="${p.index}">
          <div class="pad-name">${esc(p.id.replace(/\s*\(.*\)\s*$/, '') || 'Controller')}</div>
          <div class="pad-sub">${p.mapping === 'standard' ? 'Standard layout: left stick steers, triggers throttle, A horn, B all stop, X autopilot, Y camera, bumpers thruster, d-pad course and throttle, Start pause.' : 'Layout not known to the browser: teach it the wheel, the lever and the buttons.'}${learned ? ` <b>Taught:</b> ${learned}.` : ''}</div>
          <div class="pad-tools">
            <button data-learn="steer">Teach wheel</button>
            <button data-learn="throttle">Teach throttle lever</button>
            <select data-btn>${PAD_ACTIONS.map(([c, n]) => `<option value="${c}">${n}</option>`).join('')}</select>
            <button data-learn="button">Teach button</button>
            ${b ? '<button data-forget>Forget</button>' : ''}
          </div>
          <div class="pad-status"></div>
        </div>`;
      })
      .join('');
    box.querySelectorAll('.pad').forEach((el) => {
      const index = Number(el.dataset.pad);
      const pad = pads.find((p) => p.index === index);
      const status = el.querySelector('.pad-status');
      el.querySelectorAll('[data-learn]').forEach((btn) =>
        btn.addEventListener('click', async () => {
          let what = btn.dataset.learn;
          if (what === 'button') what = `button:${el.querySelector('[data-btn]').value}`;
          status.textContent =
            what === 'steer'
              ? 'Turn the wheel (or push the stick) fully to starboard and hold it…'
              : what === 'throttle'
                ? 'Push the lever (or pedal) fully ahead and hold it…'
                : 'Press the button…';
          const got = await gp.learn(index, what);
          status.textContent = got ? `Got it: ${got}.` : 'Nothing moved: try again.';
          if (got) setTimeout(() => this.isOpen && this.tab === 'controls' && this.renderPads(), 900);
        }),
      );
      el.querySelector('[data-forget]')?.addEventListener('click', () => {
        gp.forget(pad.id);
        this.renderPads();
      });
    });
  }

  // --- Graphics ------------------------------------------------------------------

  buildSettings() {
    const box = this.el.querySelector('.settings');
    const row = (key, title, values) => `
      <div class="set-row" data-key="${key}">
        <div class="set-name">${title}</div>
        <div class="seg">${values.map((v) => `<button data-v="${v}">${LABELS[key] ? LABELS[key](v) : v}</button>`).join('')}</div>
      </div>`;
    box.innerHTML =
      row('preset', 'Quality', OPTIONS.preset.filter((p) => p !== 'custom')) +
      row('drawKm', 'Draw distance', OPTIONS.drawKm) +
      row('resolution', 'Resolution', OPTIONS.resolution) +
      row('shadows', 'Shadows', OPTIONS.shadows) +
      row('traffic', 'AI traffic<small>Ships and boats keeping the Rules of the Road</small>', OPTIONS.traffic) +
      row('volume', 'Sound<small>Engines, water, wind and the VHF</small>', OPTIONS.volume) +
      TOGGLES.map(
        ([key, title, sub]) => `
        <div class="set-row" data-key="${key}">
          <div class="set-name">${title}${sub ? `<small>${sub}</small>` : ''}</div>
          <div class="seg"><button data-v="true">On</button><button data-v="false">Off</button></div>
        </div>`,
      ).join('');
    box.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b) return;
      const key = b.closest('[data-key]').dataset.key;
      let v = b.dataset.v;
      if (key === 'drawKm') v = Number(v);
      if (v === 'true' || v === 'false') v = v === 'true';
      if (key === 'preset') Object.assign(this.settings, PRESETS[v]);
      else this.settings[key] = v;
      this.settings.preset = matchPreset(this.settings);
      this.syncSettings();
      this.o.onSettings(this.settings);
    });
    this.syncSettings();
  }

  syncSettings() {
    this.el.querySelectorAll('.settings [data-key]').forEach((r) => {
      const cur = String(this.settings[r.dataset.key]);
      r.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === cur));
    });
  }

  // --- Map -------------------------------------------------------------------------

  setupMap() {
    const c = (this.mapCanvas = this.el.querySelector('.menu-map'));
    this.info = this.el.querySelector('.map-info');
    // Graticule every half degree, as polylines in world metres.
    this.graticule = [];
    for (let lat = 23; lat <= 27.5; lat += 0.5) {
      const line = [];
      for (let lon = -81; lon <= -75.4; lon += 0.1) line.push(project(lat, lon));
      this.graticule.push({ line, label: `${lat.toFixed(1)}°N`, lat });
    }
    for (let lon = -81; lon <= -75.5; lon += 0.5) {
      const line = [];
      for (let lat = 22.9; lat <= 27.7; lat += 0.1) line.push(project(lat, lon));
      this.graticule.push({ line, label: `${Math.abs(lon).toFixed(1)}°W`, lon });
    }

    let drag = null;
    c.addEventListener('pointerdown', (e) => {
      const r = c.getBoundingClientRect();
      const grab = this.grabAt(e.clientX - r.left, e.clientY - r.top);
      drag = { x: e.clientX, y: e.clientY, vx: this.mapView.x, vz: this.mapView.z, moved: false, grab };
      if (grab) this.ghost = { v: grab.v, x: grab.v.pos.x, z: grab.v.pos.z, heading: Math.round(grab.v.heading) % 360 };
      c.setPointerCapture(e.pointerId);
      this.setCursor(drag);
    });
    c.addEventListener('pointermove', (e) => {
      const r = c.getBoundingClientRect();
      this.hover = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (drag) {
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (Math.hypot(dx, dy) > 4) drag.moved = true;
        if (drag.moved && drag.grab) {
          const w = toWorld(this.mapView, this.hover.x, this.hover.y);
          const g = this.ghost;
          if (drag.grab.kind === 'boat') {
            g.x = w.x;
            g.z = w.z;
          } else {
            g.heading = Math.round(((Math.atan2(w.x - g.x, -(w.z - g.z)) * 180) / Math.PI + 360) % 360);
          }
        } else if (drag.moved) {
          this.mapView.x = drag.vx - dx / this.mapView.scale;
          this.mapView.z = drag.vz - dy / this.mapView.scale;
        }
      }
      this.setCursor(drag);
      this.drawMap();
    });
    const end = (e, cancel) => {
      if (!drag) return;
      if (drag.grab) {
        const g = this.ghost;
        if (drag.moved && !cancel) this.o.onMoveBoat?.(g.v, g.x, g.z, g.heading);
        this.ghost = null;
      } else if (!drag.moved && !cancel) this.clickMap(e);
      drag = null;
      this.setCursor(null);
      this.drawMap();
    };
    c.addEventListener('pointerup', (e) => end(e, false));
    c.addEventListener('pointercancel', (e) => end(e, true));
    c.addEventListener('pointerleave', () => {
      this.hover = null;
      this.drawMap();
    });
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const r = c.getBoundingClientRect();
        const sx = e.clientX - r.left;
        const sy = e.clientY - r.top;
        const v = this.mapView;
        const before = toWorld(v, sx, sy);
        v.scale = Math.min(2, Math.max(4e-4, v.scale * Math.exp(-e.deltaY * 0.0015)));
        const after = toWorld(v, sx, sy);
        v.x += before.x - after.x;
        v.z += before.z - after.z;
        this.drawMap();
      },
      { passive: false },
    );
    this.el.querySelector('.map-tools').addEventListener('click', (e) => {
      const act = e.target.dataset.act;
      if (act === 'zoomin' || act === 'zoomout') {
        const v = this.mapView;
        v.scale = Math.min(2, Math.max(4e-4, v.scale * (act === 'zoomin' ? 2 : 0.5)));
      } else if (act === 'centre') {
        const a = this.o.getWorld().active;
        Object.assign(this.mapView, { x: a.pos.x, z: a.pos.z, scale: Math.max(this.mapView.scale, 0.02) });
      } else if (act === 'fit') this.fit();
      else if (act === 'clear') this.o.onWaypoint(null);
      this.drawMap();
    });
    window.addEventListener('resize', () => {
      if (this.isOpen && this.tab === 'map') {
        this.resizeMap();
        this.drawMap();
      }
    });
  }

  /** Your boat's turning handle, in canvas pixels. */
  handleAt(v, heading = v.heading) {
    const p = toScreen(this.mapView, v.pos.x, v.pos.z);
    const a = (heading * Math.PI) / 180;
    return { x: p.x + Math.sin(a) * HANDLE, y: p.y - Math.cos(a) * HANDLE, bx: p.x, by: p.y };
  }

  /** The boat (or your boat's turning handle) under a canvas point, if any. */
  grabAt(sx, sy) {
    const world = this.o.getWorld();
    const a = world.active;
    const h = this.handleAt(a);
    if (Math.hypot(h.x - sx, h.y - sy) < 10) return { kind: 'turn', v: a };
    // Your own boat first, then the nearest of the others.
    let best = null;
    let bestD = 14;
    for (const v of [a, ...world.vessels.filter((o) => o !== a)]) {
      const p = toScreen(this.mapView, v.pos.x, v.pos.z);
      const d = Math.hypot(p.x - sx, p.y - sy);
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    return best ? { kind: 'boat', v: best } : null;
  }

  setCursor(drag) {
    let cur = 'crosshair';
    if (drag?.grab) cur = 'grabbing';
    else if (drag?.moved) cur = 'move';
    else if (this.hover && this.grabAt(this.hover.x, this.hover.y)) cur = 'grab';
    this.mapCanvas.style.cursor = cur;
  }

  resizeMap() {
    const c = this.mapCanvas;
    const r = c.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.mw = Math.max(1, r.width);
    this.mh = Math.max(1, r.height);
    c.width = Math.round(this.mw * this.dpr);
    c.height = Math.round(this.mh * this.dpr);
    if (this.mapView) {
      this.mapView.ox = this.mw / 2;
      this.mapView.oy = this.mh / 2;
    }
  }

  fit() {
    const polys = this.o.getWorld().land.polys;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of polys) {
      minX = Math.min(minX, p.minX);
      maxX = Math.max(maxX, p.maxX);
      minZ = Math.min(minZ, p.minZ);
      maxZ = Math.max(maxZ, p.maxZ);
    }
    const scale = Math.min(this.mw / (maxX - minX), this.mh / (maxZ - minZ)) * 0.95;
    this.mapView = { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2, scale, rot: 0, ox: this.mw / 2, oy: this.mh / 2 };
  }

  clickMap(e) {
    const r = this.mapCanvas.getBoundingClientRect();
    const sx = e.clientX - r.left;
    const sy = e.clientY - r.top;
    const world = this.o.getWorld();
    if (world.waypoint) {
      const p = toScreen(this.mapView, world.waypoint.x, world.waypoint.z);
      if (Math.hypot(p.x - sx, p.y - sy) < 14) {
        this.o.onWaypoint(null);
        this.drawMap();
        return;
      }
    }
    const w = toWorld(this.mapView, sx, sy);
    this.o.onWaypoint({ x: w.x, z: w.z });
    this.drawMap();
  }

  drawMap() {
    if (!this.isOpen || this.tab !== 'map' || !this.mapView) return;
    const ctx = this.mapCanvas.getContext('2d');
    const v = this.mapView;
    const world = this.o.getWorld();
    const w = this.mw;
    const h = this.mh;
    drawChart(ctx, v, world, { w, h, dpr: this.dpr, radius: Math.hypot(w, h) / v.scale, footprints: true, arrow: 10 });

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // Graticule.
    ctx.strokeStyle = MAP_COLORS.grid;
    ctx.lineWidth = 1;
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.font = '600 10px system-ui, sans-serif';
    const pt = { x: 0, y: 0 };
    for (const g of this.graticule) {
      ctx.beginPath();
      g.line.forEach((p, i) => {
        toScreen(v, p.x, p.z, pt);
        if (i) ctx.lineTo(pt.x, pt.y);
        else ctx.moveTo(pt.x, pt.y);
      });
      ctx.stroke();
      if (g.lat !== undefined) {
        toScreen(v, g.line[0].x, g.line[0].z, pt);
        ctx.textAlign = 'left';
        ctx.fillText(g.label, 6, Math.min(h - 6, Math.max(12, pt.y - 3)));
      } else {
        toScreen(v, g.line.at(-1).x, g.line.at(-1).z, pt);
        ctx.textAlign = 'center';
        ctx.fillText(g.label, pt.x, 14);
      }
    }

    // Place names.
    ctx.textBaseline = 'middle';
    for (const p of PLACES) {
      if (p.kind === 'town' && v.scale < 0.0012) continue;
      toScreen(v, p.x, p.z, pt);
      if (pt.x < -50 || pt.x > w + 50 || pt.y < -20 || pt.y > h + 20) continue;
      if (p.kind === 'water') {
        ctx.font = 'italic 500 12px Georgia, serif';
        ctx.fillStyle = 'rgba(160,210,230,0.55)';
        ctx.textAlign = 'center';
        ctx.fillText(p.name, pt.x, pt.y);
      } else {
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, p.kind === 'city' ? 3 : 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = `${p.kind === 'city' ? '700 13px' : '600 11px'} system-ui, sans-serif`;
        ctx.textAlign = 'left';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,0.55)';
        ctx.strokeText(p.name, pt.x + 6, pt.y);
        ctx.fillText(p.name, pt.x + 6, pt.y);
      }
    }
    ctx.textBaseline = 'alphabetic';

    // Scale bar.
    const target = 120 / v.scale / NM;
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100];
    const nm = steps.reduce((b, s) => (s <= target ? s : b), steps[0]);
    const px = nm * NM * v.scale;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(16, h - 18);
    ctx.lineTo(16 + px, h - 18);
    ctx.moveTo(16, h - 23);
    ctx.lineTo(16, h - 13);
    ctx.moveTo(16 + px, h - 23);
    ctx.lineTo(16 + px, h - 13);
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`${nm} nm  (${((nm * NM) / 1000).toFixed(nm < 1 ? 2 : 1)} km)`, 16, h - 28);

    // Your boat's turning handle, and the boat being dragged.
    const a = world.active;
    const g = this.ghost;
    if (!g || g.v !== a) {
      const hd = this.handleAt(a);
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(hd.bx, hd.by);
      ctx.lineTo(hd.x, hd.y);
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(hd.x, hd.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
    if (g) {
      const from = toScreen(v, g.v.pos.x, g.v.pos.z);
      const to = toScreen(v, g.x, g.z);
      const onLand = world.land.isLand(g.x, g.z);
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.85;
      arrow(ctx, to.x, to.y, (g.heading * Math.PI) / 180, 11);
      ctx.globalAlpha = 1;
      if (g.v === a) {
        const hr = (g.heading * Math.PI) / 180;
        ctx.strokeStyle = 'rgba(255,255,255,0.7)';
        ctx.beginPath();
        ctx.moveTo(to.x, to.y);
        ctx.lineTo(to.x + Math.sin(hr) * HANDLE, to.y - Math.cos(hr) * HANDLE);
        ctx.stroke();
      }
      ctx.font = '700 12px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      const label = `${g.v.def.name} · ${String(g.heading).padStart(3, '0')}°${onLand ? ' · on land, will go to nearest water' : ''}`;
      ctx.strokeText(label, to.x + 14, to.y + 4);
      ctx.fillStyle = onLand ? '#ff8a8a' : '#fff';
      ctx.fillText(label, to.x + 14, to.y + 4);
    }

    // Cursor readout: position, and range and bearing from the boat.
    let html = '';
    if (this.hover) {
      const p = toWorld(v, this.hover.x, this.hover.y);
      const ll = unproject(p.x, p.z);
      html += `<div>${formatLatLon(ll.lat, ll.lon, 3)}</div>${rangeBearing(a.pos, p, 'From boat')}`;
      const over = !g && this.grabAt(this.hover.x, this.hover.y);
      if (over) html += `<div><b>${over.v.def.name}</b> ${over.kind === 'turn' ? 'drag to turn' : 'drag to move'}</div>`;
    }
    if (world.waypoint) html += rangeBearing(a.pos, world.waypoint, 'Waypoint');
    this.info.innerHTML = html || '<div class="dim">Hover the map for position, range and bearing</div>';
  }
}

const HANDLE = 30; // px from your boat to its turning handle

export function rangeBearing(from, to, label) {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const d = Math.hypot(dx, dz) / NM;
  const brg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
  return `<div><b>${label}</b> ${d < 10 ? d.toFixed(2) : d.toFixed(1)} nm · ${String(Math.round(brg) % 360).padStart(3, '0')}°</div>`;
}
