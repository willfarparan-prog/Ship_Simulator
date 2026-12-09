import { drawChart } from './mapdraw.js';
import { TELEGRAPH, VHF_CHANNELS } from '../sim/systems.js';
import { unproject, formatLatLon, NM } from '../world/geo.js';
import { encounter, holdEncounter, describe, describeRestricted, STATUS } from '../sim/colregs.js';
import './bridge.css';

// ---------------------------------------------------------------------------
// The bridge console: the instruments and controls a skipper works from the
// helm, along the bottom of the screen in bridge view (B shows or hides it in
// any view). Everything on it is live and clickable, and has a key:
//
//   Engines    throttle lever (or the ship's engine telegraph), RPM per
//              engine, start/stop each engine, fuel and burn
//   Steering   rudder-angle indicator with helm orders (or the tug's
//              azimuth dial, or the outboards), a draggable wheel, bow
//              thruster, autopilot (HDG / NAV) with course set
//   Compass    gyro repeater with the course and COG marks, rate of turn
//   Radar      head-up radar with range rings, sea clutter, echoes of land,
//              boats and buoys and the nearest target's CPA; or the chart
//              (ECDIS, north up) with the vector of where you are heading
//   Nav data   speed through the water and over the ground, COG, the
//              current, depth sounder with a trace, wind (apparent and
//              true), GPS position, waypoint
//   Deck       navigation lights, horn and sound signals, anchor, VHF radio,
//              and the alarms
// ---------------------------------------------------------------------------

const KT = 0.514444;
const DEG = Math.PI / 180;
const RANGES = [0.25, 0.5, 0.75, 1.5, 3, 6, 12]; // nm
const RINGS = { 0.25: 0.05, 0.5: 0.1, 0.75: 0.25, 1.5: 0.5, 3: 1, 6: 2, 12: 4 }; // ring spacing, nm
const pad3 = (d) => String(Math.round(((d % 360) + 360) % 360) % 360).padStart(3, '0');
const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
}
function btn(label, title, onClick) {
  const b = el('button', 'bb', label);
  if (title) b.title = title;
  b.addEventListener('click', (e) => {
    onClick(e);
    b.blur();
  });
  return b;
}
/** A button that acts while it is held down. */
function holdBtn(label, title, down, up) {
  const b = el('button', 'bb', label);
  b.title = title;
  b.addEventListener('pointerdown', (e) => {
    b.setPointerCapture(e.pointerId);
    down();
  });
  const end = () => up();
  b.addEventListener('pointerup', end);
  b.addEventListener('pointercancel', end);
  return b;
}
function canvas(w, h, cls = 'bc') {
  const c = el('canvas', cls);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  c.width = w * dpr;
  c.height = h * dpr;
  c.style.width = `${w}px`;
  c.style.height = `${h}px`;
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { c, ctx, w, h, dpr };
}

// --- Horn ---------------------------------------------------------------------

export class Horn {
  constructor() {
    this.ctx = null;
    this.on = false;
  }
  start(f, vol = 0.22) {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
    }
    const a = this.ctx;
    if (a.state === 'suspended') a.resume();
    if (this.on) return;
    this.on = true;
    const g = a.createGain();
    g.gain.setValueAtTime(0, a.currentTime);
    g.gain.linearRampToValueAtTime(vol, a.currentTime + 0.08);
    const lp = a.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = f * 7;
    lp.Q.value = 2;
    // Two pipes a third apart, like a real chime whistle.
    this.osc = [f, f * 1.26].map((fr) => {
      const o = a.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = fr;
      o.connect(lp);
      o.start();
      return o;
    });
    lp.connect(g).connect(a.destination);
    this.gain = g;
  }
  stop() {
    if (!this.on || !this.ctx) return;
    this.on = false;
    const a = this.ctx;
    this.gain.gain.cancelScheduledValues(a.currentTime);
    this.gain.gain.setValueAtTime(this.gain.gain.value, a.currentTime);
    this.gain.gain.linearRampToValueAtTime(0, a.currentTime + 0.15);
    for (const o of this.osc) o.stop(a.currentTime + 0.2);
  }
}

// --- Gauges -----------------------------------------------------------------------

function face(ctx, cx, cy, r) {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = '#0b141c';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#3a4a58';
  ctx.stroke();
}
function needle(ctx, cx, cy, a, len, color, w = 2.5) {
  ctx.strokeStyle = color;
  ctx.lineWidth = w;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.sin(a) * len, cy - Math.cos(a) * len);
  ctx.stroke();
}
function text(ctx, s, x, y, size = 10, color = '#cfe3f1', align = 'center', weight = 600) {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(s, x, y);
}

/** Round RPM gauge. Ships read ahead and astern either side of zero. */
function rpmGauge(g, rpm, max, label, twoWay) {
  const { ctx, w, h } = g;
  ctx.clearRect(0, 0, w, h);
  const cx = w / 2;
  const cy = h / 2 + 4;
  const r = Math.min(w, h) / 2 - 6;
  face(ctx, cx, cy, r);
  const span = 240 * DEG;
  const a0 = -span / 2;
  const toA = (x) => (twoWay ? (x / max) * (span / 2) : a0 + (x / max) * span);
  // red line near the top
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#d0483a';
  ctx.beginPath();
  const top = toA(max * 0.92);
  ctx.arc(cx, cy, r - 5, top - Math.PI / 2, toA(max) - Math.PI / 2);
  ctx.stroke();
  if (twoWay) {
    ctx.beginPath();
    ctx.arc(cx, cy, r - 5, toA(-max) - Math.PI / 2, toA(-max * 0.92) - Math.PI / 2);
    ctx.stroke();
  }
  // ticks
  const n = 10;
  for (let i = 0; i <= n; i++) {
    const x = twoWay ? -max + (2 * max * i) / n : (max * i) / n;
    const a = toA(x);
    ctx.strokeStyle = '#8aa1b3';
    ctx.lineWidth = i % 2 ? 1 : 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.sin(a) * (r - 2), cy - Math.cos(a) * (r - 2));
    ctx.lineTo(cx + Math.sin(a) * (r - (i % 2 ? 6 : 9)), cy - Math.cos(a) * (r - (i % 2 ? 6 : 9)));
    ctx.stroke();
  }
  needle(ctx, cx, cy, toA(clamp(rpm, twoWay ? -max * 1.05 : 0, max * 1.05)), r - 8, '#ffb347');
  ctx.beginPath();
  ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
  ctx.fillStyle = '#ffb347';
  ctx.fill();
  text(ctx, label, cx, cy + r * 0.42, 9, '#8aa1b3');
  text(ctx, `${Math.round(rpm)}`, cx, cy + r * 0.7, 12, '#ffffff', 'center', 700);
}

// --- The console ---------------------------------------------------------------------

export class Bridge {
  constructor() {
    this.root = el('div', 'bridge');
    this.root.hidden = true;
    document.body.appendChild(this.root);
    this.horn = new Horn();
    this.show = { bridge: true, chase: false };
    this.radarMode = 'radar';
    this.rangeIdx = 3;
    this.sweep = 0;
    this.depthTrace = [];
    this.traceT = 0;
    this.textT = 0;
    this.drawT = 0;
    this.v = null;
    this.signal = null;
    this.held = new WeakMap(); // each target's meeting, as first judged
  }

  /** Is the console up for this camera mode? */
  visibleFor(mode) {
    return mode !== 'free' && !!this.show[mode];
  }
  toggle(mode) {
    if (mode === 'free') return;
    this.show[mode] = !this.show[mode];
  }

  // --- Build for a boat ------------------------------------------------------------

  build(v) {
    this.v = v;
    this.held = new WeakMap();
    const s = v.systems;
    const p = v.def.physics;
    this.root.innerHTML = '';
    this.depthTrace = [];
    const panel = (title, cls = '') => {
      const d = el('div', `bp ${cls}`);
      d.appendChild(el('div', 'bt', title));
      this.root.appendChild(d);
      return d;
    };

    // Engines.
    const eng = panel(s.telegraph ? 'Engine telegraph' : s.engines.length > 1 ? 'Engines' : 'Engine', 'b-eng');
    const engRow = el('div', 'brow');
    eng.appendChild(engRow);
    if (s.telegraph) {
      this.tele = canvas(118, 118);
      engRow.appendChild(this.tele.c);
      this.tele.c.style.cursor = 'pointer';
      this.tele.c.title = 'Click an order (W/S step the telegraph)';
      this.tele.c.addEventListener('click', (e) => {
        const r = this.tele.c.getBoundingClientRect();
        const k = 118 / r.width; // the console may be scaled down on small screens
        const a = Math.atan2((e.clientX - r.left) * k - 59, -((e.clientY - r.top) * k - 62)) / DEG;
        s.setOrder(Math.round(4 + a / 28));
      });
    } else {
      this.tele = null;
      const lever = el('div', 'lever');
      lever.title = 'Drag the lever (W/S); Z stops';
      const knob = el('div', 'knob');
      lever.append(el('div', 'lever-mid'), knob);
      engRow.appendChild(lever);
      this.knob = knob;
      const setFromY = (y) => {
        const r = lever.getBoundingClientRect();
        let t = 1 - 2 * ((y - r.top) / r.height);
        t = clamp(t, -1, 1);
        if (Math.abs(t) < 0.06) t = 0;
        v.throttleCmd = t;
      };
      lever.addEventListener('pointerdown', (e) => {
        lever.setPointerCapture(e.pointerId);
        setFromY(e.clientY);
      });
      lever.addEventListener('pointermove', (e) => {
        if (lever.hasPointerCapture(e.pointerId)) setFromY(e.clientY);
      });
    }
    const gauges = el('div', 'bcol');
    this.rpm = s.engines.map(() => {
      const g = canvas(s.engines.length > 1 || s.telegraph ? 74 : 92, s.engines.length > 1 || s.telegraph ? 74 : 92);
      gauges.appendChild(g.c);
      return g;
    });
    engRow.appendChild(gauges);
    const engBtns = el('div', 'bbtns');
    this.engBtns = s.engines.map((e, i) => {
      const b = btn('', `Click to start / stop the ${e.name.toLowerCase()} engine (I: all engines)`, () => s.toggleEngine(i));
      engBtns.appendChild(b);
      return b;
    });
    eng.appendChild(engBtns);
    this.engText = el('div', 'bdata');
    eng.appendChild(this.engText);

    // Steering.
    const st = panel(s.cfg.control === 'azimuth' ? 'Azimuth thrusters' : s.cfg.control === 'outboards' ? 'Steering · outboards' : 'Steering', 'b-steer');
    this.steerG = canvas(160, 70);
    st.appendChild(this.steerG.c);
    const wheel = el('div', 'wheel');
    wheel.title = 'Drag to steer (A/D); X midships';
    const wk = el('div', 'wheel-knob');
    wheel.append(el('div', 'wheel-mid'), wk);
    this.wheelKnob = wk;
    st.appendChild(wheel);
    const setSteer = (x) => {
      const r = wheel.getBoundingClientRect();
      let t = clamp(2 * ((x - r.left) / r.width) - 1, -1, 1);
      if (Math.abs(t) < 0.04) t = 0;
      v.steerCmd = t;
      if (s.ap.mode !== 'off') {
        s.ap.mode = 'off';
        s.flash('Autopilot off - hand steering');
      }
    };
    wheel.addEventListener('pointerdown', (e) => {
      wheel.setPointerCapture(e.pointerId);
      s.helmHeld = true;
      setSteer(e.clientX);
    });
    wheel.addEventListener('pointermove', (e) => {
      if (wheel.hasPointerCapture(e.pointerId)) setSteer(e.clientX);
    });
    const release = () => (s.helmHeld = false);
    wheel.addEventListener('pointerup', release);
    wheel.addEventListener('pointercancel', release);
    if (s.cfg.control === 'rudder') {
      const orders = el('div', 'bbtns tight');
      for (const d of [-20, -10, 0, 10, 20]) {
        orders.appendChild(
          btn(d === 0 ? 'Mid' : `${d < 0 ? 'P' : 'S'}${Math.abs(d)}`, d === 0 ? 'Midships (X)' : `Helm order ${Math.abs(d)}° ${d < 0 ? 'port' : 'starboard'}`, () => {
            v.steerCmd = d / p.maxSteer;
            if (s.ap.mode !== 'off') s.ap.mode = 'off';
          }),
        );
      }
      st.appendChild(orders);
    }
    if (s.cfg.bowThruster) {
      const bt = el('div', 'bbtns tight');
      bt.append(
        holdBtn('◀ Bow', 'Bow thruster: push the bow to port (hold, or Q)', () => (s.thrusterCmd = -1), () => (s.thrusterCmd = 0)),
        (this.thrText = el('span', 'bval wide', '0%')),
        holdBtn('Bow ▶', 'Bow thruster: push the bow to starboard (hold, or E)', () => (s.thrusterCmd = 1), () => (s.thrusterCmd = 0)),
      );
      st.appendChild(bt);
    } else this.thrText = null;
    const ap = el('div', 'bbtns tight');
    this.apBtns = ['off', 'hdg', 'nav'].map((m) => {
      const b = btn(m === 'off' ? 'AP off' : m.toUpperCase(), m === 'nav' ? 'Autopilot: steer for the waypoint, allowing for drift' : m === 'hdg' ? 'Autopilot: hold heading (T)' : 'Hand steering', () => s.setAutopilot(m, this.waypoint));
      ap.appendChild(b);
      return b;
    });
    ap.append(
      btn('◀', 'Course 1° to port ([); Shift: 10°', (e) => s.nudgeCourse(e.shiftKey ? -10 : -1)),
      (this.crsText = el('span', 'bval wide', '---')),
      btn('▶', 'Course 1° to starboard (]); Shift: 10°', (e) => s.nudgeCourse(e.shiftKey ? 10 : 1)),
    );
    st.appendChild(ap);

    // Compass and rate of turn.
    const cp = panel('Gyro compass', 'b-comp');
    this.comp = canvas(140, 140);
    cp.appendChild(this.comp.c);
    this.rotG = canvas(140, 30);
    cp.appendChild(this.rotG.c);

    // Radar / chart.
    const rd = panel('', 'b-radar');
    const head = rd.firstChild;
    head.innerHTML = '';
    const tabs = el('div', 'btabs');
    this.radarTab = btn('Radar', 'Radar, head up (C)', () => (this.radarMode = 'radar'));
    this.chartTab = btn('Chart', 'Electronic chart, north up (C)', () => (this.radarMode = 'chart'));
    tabs.append(this.radarTab, this.chartTab, btn('−', 'Shorter range (-)', () => (this.rangeIdx = Math.max(0, this.rangeIdx - 1))), (this.rangeText = el('span', 'bval', '')), btn('+', 'Longer range (=)', () => (this.rangeIdx = Math.min(RANGES.length - 1, this.rangeIdx + 1))));
    head.appendChild(tabs);
    this.radar = canvas(176, 176);
    rd.appendChild(this.radar.c);
    this.tgtText = el('div', 'bdata small');
    rd.appendChild(this.tgtText);

    // Nav data.
    const nd = panel('Navigation', 'b-nav');
    this.navText = el('div', 'bdata');
    nd.appendChild(this.navText);
    this.depthG = canvas(176, 40);
    nd.appendChild(this.depthG.c);
    this.windG = canvas(176, 58);
    nd.appendChild(this.windG.c);

    // Deck: lights, horn, anchor, radio, alarms.
    const dk = panel('Deck & comms', 'b-deck');
    const sw = el('div', 'bbtns');
    this.lightBtn = btn('', 'Navigation lights (N)', () => s.setLights(!s.lights));
    sw.appendChild(this.lightBtn);
    if (s.hasUnderwaterLights) {
      this.uwBtn = btn('', 'Underwater lights', () => s.setUnderwaterLights(!s.underwaterLights));
      sw.appendChild(this.uwBtn);
    } else this.uwBtn = null;
    this.anchorBtn = btn('', 'Let go / weigh anchor (G)', () => s.toggleAnchor());
    sw.appendChild(this.anchorBtn);
    dk.appendChild(sw);
    const hn = el('div', 'bbtns tight');
    hn.append(
      holdBtn('Horn', `Sound the ${s.cfg.horn.name} (hold, or H)`, () => this.horn.start(s.cfg.horn.f), () => this.horn.stop()),
      btn('•', 'One short blast: altering course to starboard', () => this.blasts([1])),
      btn('••', 'Two short blasts: altering course to port', () => this.blasts([1, 1])),
      btn('•••', 'Three short blasts: engines going astern', () => this.blasts([1, 1, 1])),
      btn('—', 'One prolonged blast: under way in fog / leaving a berth', () => this.blasts([5])),
    );
    dk.appendChild(hn);
    const vhf = el('div', 'vhf');
    this.vhfText = el('div', 'vhf-lcd');
    const vb = el('div', 'bbtns tight');
    vb.append(
      btn('CH−', 'Channel down', () => (s.radio.ch = (s.radio.ch + VHF_CHANNELS.length - 1) % VHF_CHANNELS.length)),
      btn('16', 'Straight to channel 16', () => (s.radio.ch = 0)),
      btn('CH+', 'Channel up', () => (s.radio.ch = (s.radio.ch + 1) % VHF_CHANNELS.length)),
      btn('H/L', 'Transmit power 25 W / 1 W', () => (s.radio.power = s.radio.power === 'hi' ? 'lo' : 'hi')),
      btn('DW', 'Dual watch with channel 16', () => (s.radio.dual = !s.radio.dual)),
    );
    vhf.append(this.vhfText, vb);
    dk.appendChild(vhf);
    this.alarmText = el('div', 'alarms');
    dk.appendChild(this.alarmText);
  }

  /** Sound a signal: lengths in seconds, 1 s gaps. */
  blasts(list) {
    const s = this.v.systems;
    let t = 0;
    const timers = [];
    for (const len of list) {
      timers.push(setTimeout(() => this.horn.start(s.cfg.horn.f), t * 1000));
      timers.push(setTimeout(() => this.horn.stop(), (t + len) * 1000));
      t += len + 1;
    }
  }

  // --- Keys -------------------------------------------------------------------------

  /** Returns true if the key was the console's. */
  key(e, down, mode) {
    const v = this.v;
    if (!v || mode === 'free') return false;
    const s = v.systems;
    const c = e.code;
    if (c === 'KeyH') {
      if (down) this.horn.start(s.cfg.horn.f);
      else this.horn.stop();
      return true;
    }
    if (c === 'KeyQ' || c === 'KeyE') {
      s.thrusterCmd = down ? (c === 'KeyQ' ? -1 : 1) : 0;
      return true;
    }
    if (!down || e.repeat) return false;
    switch (c) {
      case 'KeyB':
        this.toggle(mode);
        return true;
      case 'KeyC':
        this.radarMode = this.radarMode === 'radar' ? 'chart' : 'radar';
        return true;
      case 'Minus':
        this.rangeIdx = Math.max(0, this.rangeIdx - 1);
        return true;
      case 'Equal':
        this.rangeIdx = Math.min(RANGES.length - 1, this.rangeIdx + 1);
        return true;
      case 'KeyT':
        s.setAutopilot(s.ap.mode === 'off' ? 'hdg' : s.ap.mode === 'hdg' && this.waypoint ? 'nav' : 'off', this.waypoint);
        return true;
      case 'BracketLeft':
        s.nudgeCourse(e.shiftKey ? -10 : -1);
        return true;
      case 'BracketRight':
        s.nudgeCourse(e.shiftKey ? 10 : 1);
        return true;
      case 'KeyN':
        s.setLights(!s.lights);
        return true;
      case 'KeyG':
        s.toggleAnchor();
        return true;
      case 'KeyI':
        s.toggleAllEngines();
        return true;
      case 'KeyW':
      case 'KeyS':
        if (!s.telegraph) return false;
        s.stepOrder(c === 'KeyW' ? 1 : -1);
        return true;
      case 'KeyZ':
        if (!s.telegraph) return false;
        s.setOrder(4);
        return true;
    }
    return false;
  }

  // --- Every frame ---------------------------------------------------------------------

  update(dt, ctx) {
    const { vessel: v, mode } = ctx;
    this.waypoint = ctx.waypoint;
    const vis = this.visibleFor(mode);
    if (this.root.hidden === vis) this.root.hidden = !vis;
    if (v !== this.v) this.build(v);
    // The depth trace keeps running with the console hidden, and so does
    // judging the targets: a meeting is judged when it first becomes a risk.
    this.traceT += dt;
    if (this.traceT > 0.5) {
      this.traceT = 0;
      this.judgeTargets(ctx);
      this.depthTrace.push(v.systems.underKeel ?? 0);
      if (this.depthTrace.length > 120) this.depthTrace.shift();
    }
    if (!vis) return;
    this.sweep = (this.sweep + (dt * Math.PI * 2) / 2.5) % (Math.PI * 2);
    this.drawT += dt;
    if (this.drawT >= 1 / 30) {
      this.drawT = 0;
      this.drawGauges(ctx);
    }
    this.textT += dt;
    if (this.textT >= 0.15) {
      this.textT = 0;
      this.updateText(ctx);
    }
  }

  drawGauges(ctx) {
    const v = this.v;
    const s = v.systems;
    const p = v.def.physics;
    // RPM.
    s.engines.forEach((e, i) => {
      const twoWay = s.telegraph;
      const sign = twoWay && v.engine < 0 ? -1 : 1;
      rpmGauge(this.rpm[i], e.rpm * sign, s.cfg.maxRpm, s.engines.length > 1 ? `${e.name} RPM` : 'RPM', twoWay);
    });
    if (this.tele) this.drawTelegraph();
    else this.knob.style.top = `${(1 - (v.throttleCmd + 1) / 2) * 100}%`;
    this.wheelKnob.style.left = `${((v.steerCmd + 1) / 2) * 100}%`;
    this.drawSteering(p);
    this.drawCompass();
    this.drawRot();
    if (this.radarMode === 'radar') this.drawRadar(ctx);
    else this.drawChartView(ctx);
    this.drawDepth();
    this.drawWind(ctx);
  }

  drawTelegraph() {
    const { ctx, w } = this.tele;
    const s = this.v.systems;
    ctx.clearRect(0, 0, w, w);
    const cx = w / 2;
    const cy = 62;
    const r = 54;
    face(ctx, cx, cy, r);
    const angOf = (i) => (i - 4) * 28 * DEG;
    for (let i = 0; i < TELEGRAPH.length; i++) {
      const a0 = angOf(i) - 14 * DEG - Math.PI / 2;
      const a1 = a0 + 28 * DEG;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, r - 2, a0, a1);
      ctx.closePath();
      ctx.fillStyle = i === s.order ? 'rgba(255,179,71,0.35)' : i < 4 ? 'rgba(208,72,58,0.12)' : i > 4 ? 'rgba(62,224,122,0.1)' : 'rgba(255,255,255,0.08)';
      ctx.fill();
      ctx.strokeStyle = '#2a3846';
      ctx.lineWidth = 1;
      ctx.stroke();
      const a = angOf(i);
      const lbl = ['FULL', 'HALF', 'SLOW', 'D.S.', 'STOP', 'D.S.', 'SLOW', 'HALF', 'FULL', 'NAV'][i];
      ctx.save();
      ctx.translate(cx + Math.sin(a) * (r - 14), cy - Math.cos(a) * (r - 14));
      ctx.rotate(a);
      text(ctx, lbl, 0, 0, 7.5, i === s.order ? '#fff' : '#9fb3c2', 'center', 700);
      ctx.restore();
    }
    text(ctx, 'ASTERN', cx - 30, cy + 26, 8, '#e07a70', 'center', 700);
    text(ctx, 'AHEAD', cx + 30, cy + 26, 8, '#6fe39b', 'center', 700);
    // Answer pointer: where the engine actually is.
    const lv = this.v.engine;
    let k = 4;
    for (let i = 0; i < TELEGRAPH.length - 1; i++) {
      const a = TELEGRAPH[i][1];
      const b = TELEGRAPH[i + 1][1];
      if (lv >= a && lv <= b) k = i + (b > a ? (lv - a) / (b - a) : 0);
    }
    needle(ctx, cx, cy, angOf(k), r - 22, '#8fd3ff', 2);
    needle(ctx, cx, cy, angOf(s.order), r - 6, '#ffb347', 3.5);
    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#ffb347';
    ctx.fill();
  }

  drawSteering(p) {
    const { ctx, w, h } = this.steerG;
    const v = this.v;
    const s = v.systems;
    ctx.clearRect(0, 0, w, h);
    if (s.cfg.control === 'azimuth') {
      // Both pods, seen from above: where they push and how hard.
      for (const k of [-1, 1]) {
        const cx = w / 2 + k * 44;
        const cy = h / 2;
        const r = 36;
        face(ctx, cx, cy, r);
        for (let a = 0; a < 360; a += 30) {
          const t = a * DEG;
          ctx.strokeStyle = '#4a5c6c';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(cx + Math.sin(t) * (r - 2), cy - Math.cos(t) * (r - 2));
          ctx.lineTo(cx + Math.sin(t) * (r - 6), cy - Math.cos(t) * (r - 6));
          ctx.stroke();
        }
        // Arrow: which way the pods push the boat (up = ahead).
        const ang = v.engine >= 0 ? -v.steer : Math.PI - v.steer;
        const len = 8 + 24 * Math.abs(v.engine);
        needle(ctx, cx, cy, ang, len, v.engine >= 0 ? '#ffb347' : '#e07a70', 4);
        text(ctx, k < 0 ? 'P' : 'S', cx, cy + r - 9, 8, '#8aa1b3');
      }
      text(ctx, `${Math.abs(v.steer / DEG).toFixed(0)}° ${v.steer > 0.01 ? 'stbd' : v.steer < -0.01 ? 'port' : ''}`, w / 2, h / 2, 10, '#ffffff', 'center', 700);
      return;
    }
    // Rudder (or outboard) angle indicator: a half dial, port red, stbd green.
    const cx = w / 2;
    const cy = h - 10;
    const r = h - 18;
    const max = p.maxSteer;
    const toA = (d) => (d / max) * 70 * DEG;
    ctx.lineWidth = 9;
    ctx.strokeStyle = 'rgba(208,72,58,0.75)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI / 2 - 70 * DEG, -Math.PI / 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(62,224,122,0.7)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + 70 * DEG);
    ctx.stroke();
    for (let d = -max; d <= max + 0.1; d += max > 30 ? 5 : 4) {
      const a = toA(d);
      ctx.strokeStyle = '#0b141c';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.sin(a) * (r - 5), cy - Math.cos(a) * (r - 5));
      ctx.lineTo(cx + Math.sin(a) * (r + 5), cy - Math.cos(a) * (r + 5));
      ctx.stroke();
    }
    text(ctx, `${max}`, cx - Math.sin(70 * DEG) * (r + 4) - 8, cy - Math.cos(70 * DEG) * (r + 4), 8, '#e07a70');
    text(ctx, `${max}`, cx + Math.sin(70 * DEG) * (r + 4) + 8, cy - Math.cos(70 * DEG) * (r + 4), 8, '#6fe39b');
    // Order (triangle) and actual (needle).
    const order = v.steerCmd * max;
    const ao = toA(order);
    ctx.fillStyle = '#ffb347';
    ctx.beginPath();
    ctx.moveTo(cx + Math.sin(ao) * (r - 8), cy - Math.cos(ao) * (r - 8));
    ctx.lineTo(cx + Math.sin(ao - 0.06) * (r + 8), cy - Math.cos(ao - 0.06) * (r + 8));
    ctx.lineTo(cx + Math.sin(ao + 0.06) * (r + 8), cy - Math.cos(ao + 0.06) * (r + 8));
    ctx.fill();
    needle(ctx, cx, cy, toA(v.steer / DEG), r - 4, '#ffffff', 3);
    const d = v.steer / DEG;
    text(ctx, `${Math.abs(d).toFixed(0)}° ${d > 0.5 ? 'STBD' : d < -0.5 ? 'PORT' : 'MID'}`, cx, cy - r * 0.38, 12, '#ffffff', 'center', 700);
    text(ctx, s.cfg.control === 'outboards' ? 'DRIVES' : 'RUDDER', cx, cy - r * 0.12, 8, '#8aa1b3');
  }

  drawCompass() {
    const { ctx, w } = this.comp;
    const v = this.v;
    const s = v.systems;
    const hdg = v.heading;
    ctx.clearRect(0, 0, w, w);
    const cx = w / 2;
    const cy = w / 2;
    const r = w / 2 - 4;
    face(ctx, cx, cy, r);
    // Card: turns so the heading is at the lubber line (top).
    for (let d = 0; d < 360; d += 5) {
      const a = (d - hdg) * DEG;
      const big = d % 10 === 0;
      ctx.strokeStyle = big ? '#cfe3f1' : '#6c8294';
      ctx.lineWidth = big ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.sin(a) * (r - 2), cy - Math.cos(a) * (r - 2));
      ctx.lineTo(cx + Math.sin(a) * (r - (big ? 9 : 5)), cy - Math.cos(a) * (r - (big ? 9 : 5)));
      ctx.stroke();
      if (d % 30 === 0) {
        const lbl = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[d] ?? String(d / 10);
        text(ctx, lbl, cx + Math.sin(a) * (r - 18), cy - Math.cos(a) * (r - 18), d % 90 === 0 ? 12 : 9, d === 0 ? '#ff6b5a' : '#cfe3f1', 'center', 700);
      }
    }
    // COG (cyan) and autopilot course (magenta) marks on the rim.
    const mark = (deg, color) => {
      const a = (deg - hdg) * DEG;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(cx + Math.sin(a) * (r - 11), cy - Math.cos(a) * (r - 11));
      ctx.lineTo(cx + Math.sin(a - 0.07) * (r + 1), cy - Math.cos(a - 0.07) * (r + 1));
      ctx.lineTo(cx + Math.sin(a + 0.07) * (r + 1), cy - Math.cos(a + 0.07) * (r + 1));
      ctx.fill();
    };
    if (v.sog > 0.3) mark(v.cog, '#41d7ff');
    if (s.ap.mode !== 'off') mark(s.ap.course, '#ff4fa3');
    // Lubber line and ship.
    ctx.strokeStyle = '#ffb347';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r - 2);
    ctx.lineTo(cx, cy - r + 14);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 16);
    ctx.lineTo(cx + 7, cy + 10);
    ctx.lineTo(cx - 7, cy + 10);
    ctx.closePath();
    ctx.globalAlpha = 0.25;
    ctx.fill();
    ctx.globalAlpha = 1;
    text(ctx, `${pad3(hdg)}°`, cx, cy + 2, 20, '#ffffff', 'center', 800);
    text(ctx, 'HDG T', cx, cy + 19, 8, '#8aa1b3');
  }

  drawRot() {
    const { ctx, w, h } = this.rotG;
    const s = this.v.systems;
    const L = this.v.def.hull.L;
    const span = L > 100 ? 60 : L > 30 ? 150 : 300; // deg/min full scale
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0b141c';
    ctx.fillRect(4, 4, w - 8, 12);
    const x0 = w / 2;
    const k = clamp(s.rot / span, -1, 1) * (w / 2 - 6);
    ctx.fillStyle = s.rot < 0 ? '#d0483a' : '#3ee07a';
    ctx.fillRect(Math.min(x0, x0 + k), 5, Math.abs(k), 10);
    ctx.fillStyle = '#cfe3f1';
    ctx.fillRect(x0 - 0.5, 3, 1, 14);
    text(ctx, `ROT ${s.rot >= 0 ? '+' : ''}${s.rot.toFixed(0)}°/min`, x0, 24, 9, '#cfe3f1');
  }

  /** Common: world -> canvas transform for a scope centred on the boat. */
  scopeTransform(g, x, z, scale, rot) {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const k = scale * g.dpr;
    g.ctx.setTransform(k * c, -k * s, k * s, k * c, (g.dpr * g.w) / 2, (g.dpr * g.h) / 2);
    g.ctx.translate(-x, -z);
  }

  drawRadar(ctx) {
    const g = this.radar;
    const c = g.ctx;
    const v = this.v;
    const { w, h, dpr } = g;
    const R = w / 2 - 4;
    const rangeM = RANGES[this.rangeIdx] * NM;
    const scale = R / rangeM;
    const rot = v.heading * DEG; // head up
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    c.save();
    c.beginPath();
    c.arc(w / 2, h / 2, R, 0, Math.PI * 2);
    c.fillStyle = '#04130c';
    c.fill();
    c.clip();

    // Land echoes: the coast lights up; inland returns are weaker.
    const world = ctx.world;
    const x = v.pos.x;
    const z = v.pos.z;
    this.scopeTransform(g, x, z, scale, rot);
    const polys = world.land.polys.filter((p) => p.maxX > x - rangeM && p.minX < x + rangeM && p.maxZ > z - rangeM && p.minZ < z + rangeM);
    for (const p of polys) {
      const pts = p.pts;
      c.beginPath();
      c.moveTo(pts[0], pts[1]);
      for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
      c.closePath();
      c.fillStyle = 'rgba(214,170,40,0.45)';
      c.fill();
      c.strokeStyle = 'rgba(255,214,90,0.95)';
      c.lineWidth = 2.5 / scale;
      c.stroke();
    }
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const toS = (wx, wz) => {
      const dx = (wx - x) * scale;
      const dz = (wz - z) * scale;
      const cs = Math.cos(rot);
      const sn = Math.sin(rot);
      return [w / 2 + dx * cs + dz * sn, h / 2 - dx * sn + dz * cs];
    };
    // Sea clutter near the boat, more in a bigger sea.
    const hs = ctx.ocean.set.sigHeight;
    const clutterR = Math.min(R, (hs * 450) * scale);
    if (clutterR > 3) {
      c.fillStyle = 'rgba(255,214,90,0.55)';
      const n = Math.min(260, Math.round(hs * 70));
      for (let i = 0; i < n; i++) {
        const rr = clutterR * Math.sqrt(Math.random()) * (0.15 + 0.85 * Math.random());
        const a = Math.random() * Math.PI * 2;
        c.fillRect(w / 2 + Math.cos(a) * rr, h / 2 + Math.sin(a) * rr, 1.3, 1.3);
      }
    }
    // Rain: a squall paints a patch of speckle, which the eye may not see
    // at all in the murk (and which can hide a small boat inside it).
    for (const cell of world.rain ?? []) {
      const k = (cell.rain * cell.I) / 50;
      if (k < 0.05 || Math.hypot(cell.x - x, cell.z - z) > rangeM + cell.r * 2) continue;
      const [cx, cy] = toS(cell.x, cell.z);
      const rr = cell.r * 1.1 * scale;
      c.fillStyle = `rgba(255,214,90,${(0.2 + 0.35 * Math.min(k, 1)).toFixed(2)})`;
      const n = Math.min(450, Math.round(rr * rr * 0.07 * Math.min(k, 1.5)) + 8);
      for (let i = 0; i < n; i++) {
        const q = rr * 0.6 * Math.sqrt(-Math.log(Math.random() + 1e-6));
        const a = Math.random() * Math.PI * 2;
        c.fillRect(cx + Math.cos(a) * q, cy + Math.sin(a) * q, 1.6, 1.6);
      }
    }
    // Buoys and boats.
    for (const b of world.buoys ?? []) {
      if (Math.abs(b.x - x) > rangeM || Math.abs(b.z - z) > rangeM) continue;
      const [sx, sy] = toS(b.x, b.z);
      c.fillStyle = '#ffd65a';
      c.fillRect(sx - 1.5, sy - 1.5, 3, 3);
    }
    for (const o of world.traffic ? [...world.vessels, ...world.traffic] : world.vessels) {
      if (o === v) continue;
      if (Math.hypot(o.pos.x - x, o.pos.z - z) > rangeM * 1.05) continue;
      const [sx, sy] = toS(o.pos.x, o.pos.z);
      const len = Math.max(3, o.def.hull.L * scale);
      c.save();
      c.translate(sx, sy);
      c.rotate((o.heading - v.heading) * DEG);
      c.fillStyle = '#ffe27a';
      c.beginPath();
      c.ellipse(0, 0, Math.max(1.6, o.def.hull.B * scale), len / 2, 0, 0, Math.PI * 2);
      c.fill();
      c.restore();
      // Its course vector, 6 minutes ahead.
      const [ex, ey] = toS(o.pos.x + o.vel.x * 360, o.pos.z + o.vel.z * 360);
      c.strokeStyle = 'rgba(143,211,255,0.8)';
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(sx, sy);
      c.lineTo(ex, ey);
      c.stroke();
    }
    // Sweep with an afterglow.
    const a0 = this.sweep - Math.PI / 2;
    const grad = c.createConicGradient ? c.createConicGradient(a0 - 0.9, w / 2, h / 2) : null;
    if (grad) {
      grad.addColorStop(0, 'rgba(80,255,140,0)');
      grad.addColorStop(0.9 / (Math.PI * 2), 'rgba(80,255,140,0.22)');
      grad.addColorStop(0.9 / (Math.PI * 2) + 0.001, 'rgba(80,255,140,0)');
      grad.addColorStop(1, 'rgba(80,255,140,0)');
      c.fillStyle = grad;
      c.beginPath();
      c.moveTo(w / 2, h / 2);
      c.arc(w / 2, h / 2, R, a0 - 0.9, a0);
      c.closePath();
      c.fill();
    }
    // Range rings, heading line, bearing scale.
    c.strokeStyle = 'rgba(120,255,170,0.28)';
    c.lineWidth = 1;
    const ring = RINGS[RANGES[this.rangeIdx]];
    const nRings = Math.round(RANGES[this.rangeIdx] / ring);
    for (let i = 1; i <= nRings; i++) {
      c.beginPath();
      c.arc(w / 2, h / 2, (R * i) / nRings, 0, Math.PI * 2);
      c.stroke();
    }
    c.strokeStyle = 'rgba(255,255,255,0.8)';
    c.beginPath();
    c.moveTo(w / 2, h / 2);
    c.lineTo(w / 2, h / 2 - R);
    c.stroke();
    c.restore();
    c.strokeStyle = '#3a4a58';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(w / 2, h / 2, R, 0, Math.PI * 2);
    c.stroke();
    // North mark.
    const na = -rot;
    text(c, 'N', w / 2 + Math.sin(na) * (R - 8), h / 2 - Math.cos(na) * (R - 8), 9, '#ff6b5a', 'center', 800);
    text(c, `${RANGES[this.rangeIdx]} nm · rings ${ring}`, 6, h - 8, 9, '#8fe0a8', 'left');
    text(c, 'H UP', w - 6, 10, 9, '#8fe0a8', 'right');
  }

  /**
   * Draw the radar or the chart into another canvas ({ ctx, w, h, dpr }),
   * at the console's range: the cockpit's radar and chart screens use this.
   */
  renderScope(g, ctx, mode = 'radar', sweep = this.sweep) {
    if (!this.v) return;
    const own = this.radar;
    const ownSweep = this.sweep;
    this.radar = g;
    this.sweep = sweep;
    try {
      if (mode === 'chart') this.drawChartView(ctx);
      else this.drawRadar(ctx);
    } finally {
      this.radar = own;
      this.sweep = ownSweep;
    }
  }

  /** The radar's range and ring spacing, nautical miles. */
  scopeInfo() {
    const range = RANGES[this.rangeIdx];
    return { range, rings: RINGS[range] };
  }

  drawChartView(ctx) {
    const g = this.radar;
    const v = this.v;
    const { w, h, dpr } = g;
    const rangeM = RANGES[this.rangeIdx] * NM;
    const view = { x: v.pos.x, z: v.pos.z, scale: w / 2 / rangeM, rot: 0, ox: w / 2, oy: h / 2 };
    drawChart(g.ctx, view, ctx.world, { w, h, dpr, radius: rangeM * 1.5, footprints: true, arrow: 7 });
    const c = g.ctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Heading line and the 6-minute COG/SOG vector.
    const k = view.scale;
    const hx = Math.sin(v.heading * DEG);
    const hz = -Math.cos(v.heading * DEG);
    c.strokeStyle = 'rgba(255,255,255,0.7)';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(w / 2, h / 2);
    c.lineTo(w / 2 + hx * w, h / 2 + hz * w);
    c.stroke();
    c.strokeStyle = '#41d7ff';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(w / 2, h / 2);
    c.lineTo(w / 2 + v.vel.x * 360 * k, h / 2 + v.vel.z * 360 * k);
    c.stroke();
    // Anchor and its swing circle.
    const a = v.systems.anchor;
    if (a.state !== 'up') {
      const ax = w / 2 + (a.x - v.pos.x) * k;
      const ay = h / 2 + (a.z - v.pos.z) * k;
      const reach = Math.sqrt(Math.max(a.chain * a.chain - a.depth * a.depth, 1));
      c.strokeStyle = a.dragging ? '#ff6b5a' : 'rgba(255,255,255,0.6)';
      c.setLineDash([3, 3]);
      c.beginPath();
      c.arc(ax, ay, reach * k, 0, Math.PI * 2);
      c.stroke();
      c.setLineDash([]);
      text(c, '⚓', ax, ay, 11, '#ffffff');
    }
    text(c, `${RANGES[this.rangeIdx]} nm · N UP`, 6, h - 8, 9, '#cfe3f1', 'left');
  }

  drawDepth() {
    const { ctx, w, h } = this.depthG;
    const tr = this.depthTrace;
    const s = this.v.systems;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0b141c';
    ctx.fillRect(0, 0, w, h);
    const max = Math.max(10, ...tr.map((d) => Math.min(d, 200))) * 1.1;
    ctx.fillStyle = '#7a5a34';
    ctx.beginPath();
    ctx.moveTo(0, h);
    tr.forEach((d, i) => ctx.lineTo((i / 119) * w, (clamp(d, 0, max) / max) * h));
    ctx.lineTo(((tr.length - 1) / 119) * w, h);
    ctx.closePath();
    ctx.fill();
    const L = this.v.def.hull.L;
    const shoal = L > 100 ? 5 : L > 30 ? 2.5 : 1.2;
    ctx.strokeStyle = 'rgba(255,107,90,0.8)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(0, (shoal / max) * h);
    ctx.lineTo(w, (shoal / max) * h);
    ctx.stroke();
    ctx.setLineDash([]);
    const uk = s.underKeel ?? 0;
    text(ctx, `${uk >= 100 ? uk.toFixed(0) : uk.toFixed(1)} m under keel`, w - 4, 9, 10, uk < shoal ? '#ff6b5a' : '#ffffff', 'right', 700);
    text(ctx, 'DEPTH', 4, 9, 8, '#8aa1b3', 'left');
  }

  drawWind(ctx) {
    const { ctx: c, w, h } = this.windG;
    const v = this.v;
    c.clearRect(0, 0, w, h);
    const cx = 29;
    const cy = h / 2;
    const r = 26;
    face(c, cx, cy, r);
    // Boat outline.
    c.strokeStyle = '#6c8294';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(cx, cy - 12);
    c.quadraticCurveTo(cx + 7, cy - 2, cx + 5, cy + 11);
    c.lineTo(cx - 5, cy + 11);
    c.quadraticCurveTo(cx - 7, cy - 2, cx, cy - 12);
    c.stroke();
    // Apparent wind: windRel is the air's motion past the boat (body frame);
    // it comes from the opposite way.
    const aw = v.windRel;
    const aws = Math.hypot(aw.x, aw.z);
    const awa = Math.atan2(-aw.x, aw.z); // relative bearing it comes from, + = starboard
    if (aws > 0.2) {
      const tx = cx + Math.sin(awa) * (r - 3);
      const ty = cy - Math.cos(awa) * (r - 3);
      c.strokeStyle = '#ffb347';
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(tx, ty);
      c.lineTo(cx + Math.sin(awa) * 9, cy - Math.cos(awa) * 9);
      c.stroke();
    }
    const op = ctx.ocean.params;
    const awaDeg = wrap(awa / DEG);
    text(c, 'WIND', 64, 9, 8, '#8aa1b3', 'left');
    text(c, `App ${(aws / KT).toFixed(0)} kt ${Math.abs(awaDeg).toFixed(0)}° ${awaDeg > 1 ? 'stbd' : awaDeg < -1 ? 'port' : 'ahead'}`, 64, 24, 11, '#ffffff', 'left', 700);
    text(c, `True ${(op.windSpeed / KT).toFixed(0)} kt from ${pad3(op.windFrom)}°`, 64, 40, 10, '#cfe3f1', 'left');
  }

  updateText(ctx) {
    const v = this.v;
    const s = v.systems;
    const cfg = s.cfg;
    // Engines.
    s.engines.forEach((e, i) => {
      const b = this.engBtns[i];
      b.textContent = `${e.name} ${e.state === 'running' ? 'running' : e.state === 'starting' ? 'starting…' : 'stopped'}`;
      b.classList.toggle('on', e.state === 'running');
      b.classList.toggle('warn', e.state === 'starting');
    });
    const pct = (s.fuel / cfg.fuel.litres) * 100;
    const hrs = s.burn > 1 ? s.fuel / s.burn : Infinity;
    const lever = s.telegraph ? `<b>Order</b> ${TELEGRAPH[s.order][0]}` : `<b>Throttle</b> ${v.throttleCmd >= 0 ? 'Ahead' : 'Astern'} ${Math.abs(v.throttleCmd * 100).toFixed(0)}%${s.engines.length > 1 ? ' (both)' : ''}`;
    const big = cfg.fuel.litres > 1e6;
    this.engText.innerHTML =
      `${lever}<br>` +
      `<b>Fuel</b> ${pct.toFixed(0)}% · ${big ? `${((s.fuel * 0.86) / 1000).toFixed(0)} t` : `${Math.round(s.fuel).toLocaleString()} L`}<br>` +
      `<b>Burn</b> ${big ? `${((s.burn * 0.86 * 24) / 1000).toFixed(1)} t/day` : `${s.burn.toFixed(0)} L/h`}${Number.isFinite(hrs) ? ` · ${hrs > 48 ? `${(hrs / 24).toFixed(0)} days` : `${hrs.toFixed(1)} h`} left` : ''}`;
    // Steering.
    if (this.thrText) this.thrText.textContent = `${s.thruster > 0.02 ? 'S' : s.thruster < -0.02 ? 'P' : ''} ${Math.abs(s.thruster * 100).toFixed(0)}%`;
    this.apBtns.forEach((b, i) => b.classList.toggle('on', ['off', 'hdg', 'nav'][i] === s.ap.mode));
    this.crsText.textContent = s.ap.mode === 'off' ? 'CRS ---' : `CRS ${pad3(s.ap.course)}°`;
    // Radar tabs.
    this.radarTab.classList.toggle('on', this.radarMode === 'radar');
    this.chartTab.classList.toggle('on', this.radarMode === 'chart');
    this.rangeText.textContent = `${RANGES[this.rangeIdx]} nm`;
    this.tgtText.innerHTML = this.targetLine(ctx);

    // Nav data.
    const ll = unproject(v.pos.x, v.pos.z);
    const cur = v.current;
    const drift = Math.hypot(cur.x, cur.z) / KT;
    const set = ((Math.atan2(cur.x, -cur.z) / DEG) + 360) % 360;
    const wp = this.waypoint;
    let wpLine = '<b>WPT</b> none (set one on the map, M)';
    if (wp) {
      const dx = wp.x - v.pos.x;
      const dz = wp.z - v.pos.z;
      const nm = Math.hypot(dx, dz) / NM;
      const brg = ((Math.atan2(dx, -dz) / DEG) + 360) % 360;
      // Speed made good toward it.
      const vmg = (v.vel.x * dx + v.vel.z * dz) / Math.max(Math.hypot(dx, dz), 1) / KT;
      const eta = vmg > 0.5 ? nm / vmg : 0;
      wpLine = `<b>WPT</b> ${pad3(brg)}° · ${nm.toFixed(nm < 10 ? 2 : 1)} nm${eta ? ` · ETA ${eta >= 1 ? `${Math.floor(eta)}h${String(Math.round((eta % 1) * 60)).padStart(2, '0')}` : `${Math.round(eta * 60)} min`}` : ''}`;
    }
    this.navText.innerHTML =
      `<b>STW</b> ${(v.speed / KT).toFixed(1)} kt · <b>SOG</b> ${(v.sog / KT).toFixed(1)} kt<br>` +
      `<b>COG</b> ${pad3(v.cog)}° · <b>Set</b> ${drift > 0.05 ? `${pad3(set)}° ${drift.toFixed(1)} kt` : 'slack'}<br>` +
      `<b>GPS</b> ${formatLatLon(ll.lat, ll.lon)}<br>${wpLine}`;

    // Deck.
    this.lightBtn.textContent = `Nav lights ${s.lights ? 'ON' : 'off'}`;
    this.lightBtn.classList.toggle('on', s.lights);
    if (this.uwBtn) {
      this.uwBtn.textContent = `Underwater ${s.underwaterLights ? 'ON' : 'off'}`;
      this.uwBtn.classList.toggle('on', s.underwaterLights);
    }
    const a = s.anchor;
    this.anchorBtn.textContent = a.state === 'up' ? 'Let go anchor' : a.state === 'weighing' ? `Weighing… ${Math.max(0, a.chain).toFixed(0)} m` : `Weigh anchor (${a.chain.toFixed(0)} m out)`;
    this.anchorBtn.classList.toggle('on', a.state === 'down');
    this.anchorBtn.classList.toggle('warn', a.state === 'weighing' || a.dragging);
    const [ch, use] = VHF_CHANNELS[s.radio.ch];
    const wx = ch.startsWith('WX');
    const vhf =
      `<div class="vhf-top"><span class="vhf-ch">${ch}</span><span>${s.radio.power === 'hi' ? '25W' : '1W'}${s.radio.dual ? ' · DW 16' : ''}</span></div>` +
      `<div class="vhf-use">${wx ? `<marquee scrollamount="3">${s.weatherReport(ctx.ocean, ctx.sky)}</marquee>` : use}</div>`;
    // Rebuilt only on a change, so the weather report keeps scrolling.
    if (vhf !== this._vhf) {
      this._vhf = vhf;
      this.vhfText.innerHTML = vhf;
    }
    const msgs = [...s.alarms];
    if (s.messageT > 0 && s.message) msgs.unshift(s.message);
    this.alarmText.innerHTML = msgs.length ? msgs.map((m, i) => `<div class="${i === 0 && s.messageT > 0 && s.message === m ? 'msg' : 'alarm'}">${m}</div>`).join('') : '<div class="ok">No alarms</div>';
  }

  /** Every other boat and ship, with how she bears on you now. */
  meetings(ctx) {
    const v = this.v;
    const own = { x: v.pos.x, z: v.pos.z, hdg: v.heading, vx: v.vel.x, vz: v.vel.z, status: STATUS.power };
    const others = ctx.world.traffic ? [...ctx.world.vessels, ...ctx.world.traffic] : ctx.world.vessels;
    return others
      .filter((o) => o !== v)
      .map((o) => {
        const tgt = { x: o.pos.x, z: o.pos.z, hdg: o.heading, vx: o.vel.x, vz: o.vel.z, status: o.status ?? STATUS.power };
        return { o, own, tgt, e: encounter(own, tgt) };
      });
  }

  /** Keep each meeting as first judged (holdEncounter), once you can see her. */
  judgeTargets(ctx) {
    const vis = ctx.world.visibility ?? Infinity;
    for (const { o, own, tgt, e } of this.meetings(ctx)) {
      const unseen = vis < 3704 && e.range > vis;
      const held = unseen ? null : holdEncounter(this.held.get(o), own, tgt, e);
      if (held) this.held.set(o, held);
      else this.held.delete(o);
    }
  }

  /**
   * The target that matters most on the scope (the soonest closest
   * approach inside half a mile, else the nearest), with its CPA and what
   * the Rules of the Road ask of you (sim/colregs.js).
   */
  targetLine(ctx) {
    const range = RANGES[this.rangeIdx] * NM;
    let best = null;
    let bestE = null;
    let risky = false;
    for (const { o, e } of this.meetings(ctx)) {
      if (e.range > range) continue;
      const risk = e.cpa < 0.5 * NM && e.tcpa > 0 && e.tcpa < 1200;
      const better = !best || (risk && !risky) || (risk === risky && (risk ? e.tcpa < bestE.tcpa : e.range < bestE.range));
      if (better) {
        best = o;
        bestE = e;
        risky = risk;
      }
    }
    if (!best) return '<span class="dim">No targets in range</span>';
    const e = bestE;
    const cpa = e.cpa / NM;
    const danger = cpa < 0.25 && e.tcpa > 0 && e.tcpa < 1200;
    // Rule 19: in restricted visibility, with her not in sight, nobody stands on.
    const vis = ctx.world.visibility ?? Infinity;
    const unseen = vis < 3704 && e.range > vis;
    const first = this.held.get(best) ?? e; // who gives way, as first judged
    const rules = risky ? `<br><span class="${unseen || first.role === 'give-way' || first.role === 'both' ? 'bad' : 'dim'}">${unseen ? describeRestricted(e) : describe(first)}</span>` : '';
    return `<b>${best.def.name}</b> ${pad3(e.bearing)}° ${(e.range / NM).toFixed(2)} nm · <span class="${danger ? 'bad' : ''}">CPA ${cpa.toFixed(2)} nm${e.tcpa > 0 ? ` in ${(e.tcpa / 60).toFixed(0)} min` : ' (opening)'}</span>${rules}`;
  }
}

