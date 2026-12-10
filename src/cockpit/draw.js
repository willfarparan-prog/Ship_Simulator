// ---------------------------------------------------------------------------
// Faces of the cockpit instruments, drawn on canvases that become textures
// (cockpit/screen.js). Each function draws one instrument from the data
// snapshot `d` the cockpit takes once a frame (cockpit/cockpit.js):
//
//   d.hdg d.cog        degrees true          d.sog d.stw   knots
//   d.rot              degrees per minute    d.rudder      degrees, + = starboard
//   d.rudderCmd        degrees ordered       d.maxRudder   degrees
//   d.rpm[]            per engine, - = astern (ships)      d.maxRpm
//   d.engine d.thrCmd  -1..1                 d.order       telegraph step
//   d.depth d.ukc      metres                d.aws d.tws   knots
//   d.awa              degrees off the bow, + = starboard  d.twd   from
//   d.ap               { mode, course }      d.fuel        0..1
//   d.lat d.lon d.hours                      d.alarms[]    text
//   d.az[]             thrust direction per azimuth unit, degrees off the bow
//
// The look of each follows the real kit fitted to boats like ours: Anschütz /
// Kongsberg style analog repeaters and conning pages on the ships, Furuno
// style radar and ECDIS, Schottel style azimuth indicators on the tug, Garmin
// and Mercury VesselView pages and white-faced Livorsi style gauges on the
// go-fast, a Böning style glass bridge on the yacht.
// ---------------------------------------------------------------------------

import { TELEGRAPH, VHF_CHANNELS } from '../sim/systems.js';
import { formatLatLon } from '../world/geo.js';

const DEG = Math.PI / 180;
export const SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif';
export const MONO = 'Menlo, "SF Mono", Consolas, "Courier New", monospace';

export const pad3 = (n) => String(Math.round(((n % 360) + 360) % 360) % 360).padStart(3, '0');
const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function txt(c, s, x, y, size, color = '#fff', align = 'center', weight = 600, font = SANS) {
  c.fillStyle = color;
  c.font = `${weight} ${size}px ${font}`;
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.fillText(s, x, y);
}

function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.roundRect ? c.roundRect(x, y, w, h, r) : c.rect(x, y, w, h);
}

function box(c, x, y, w, h, fill, stroke, r = 4) {
  roundRect(c, x, y, w, h, r);
  if (fill) {
    c.fillStyle = fill;
    c.fill();
  }
  if (stroke) {
    c.strokeStyle = stroke;
    c.lineWidth = 1.5;
    c.stroke();
  }
}

// --- Seven-segment digits (LED and LCD repeaters) -----------------------------------

const SEGS = { 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg', '-': 'g', ' ': '', E: 'adefg', r: 'eg', o: 'cdeg', F: 'aefg', P: 'abefg', S: 'acdfg', t: 'defg', b: 'cdefg', d: 'bcdeg', A: 'abcefg', H: 'bcefg', L: 'def', n: 'ceg', U: 'bcdef' };

function segPath(c, k, w, h, t) {
  const g = t * 0.25; // gap at the joints
  const hz = (x0, x1, y) => {
    c.moveTo(x0 + g, y);
    c.lineTo(x0 + g + t / 2, y - t / 2);
    c.lineTo(x1 - g - t / 2, y - t / 2);
    c.lineTo(x1 - g, y);
    c.lineTo(x1 - g - t / 2, y + t / 2);
    c.lineTo(x0 + g + t / 2, y + t / 2);
    c.closePath();
  };
  const vt = (x, y0, y1) => {
    c.moveTo(x, y0 + g);
    c.lineTo(x + t / 2, y0 + g + t / 2);
    c.lineTo(x + t / 2, y1 - g - t / 2);
    c.lineTo(x, y1 - g);
    c.lineTo(x - t / 2, y1 - g - t / 2);
    c.lineTo(x - t / 2, y0 + g + t / 2);
    c.closePath();
  };
  const m = h / 2;
  if (k === 'a') hz(0, w, t / 2);
  if (k === 'g') hz(0, w, m);
  if (k === 'd') hz(0, w, h - t / 2);
  if (k === 'f') vt(t / 2, 0, m);
  if (k === 'b') vt(w - t / 2, 0, m);
  if (k === 'e') vt(t / 2, m, h);
  if (k === 'c') vt(w - t / 2, m, h);
}

/** Seven-segment text; (x, y) is the right (or left) end of the baseline's middle. */
export function seg7(c, str, x, y, h, on, off = null, align = 'right') {
  const w = h * 0.52;
  const t = h * 0.13;
  const adv = w + h * 0.2;
  const chars = [];
  for (const ch of String(str)) {
    if (ch === '.' || ch === ':') {
      if (chars.length) chars[chars.length - 1].dot = ch;
    } else chars.push({ ch });
  }
  const width = chars.length * adv - h * 0.2;
  let x0 = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x;
  c.save();
  c.translate(x0, y - h / 2);
  c.transform(1, 0, -0.07, 1, 0, 0);
  for (const { ch, dot } of chars) {
    const lit = SEGS[ch] ?? '';
    for (const k of 'abcdefg') {
      const isOn = lit.includes(k);
      if (!isOn && !off) continue;
      c.beginPath();
      segPath(c, k, w, h, t);
      c.fillStyle = isOn ? on : off;
      c.fill();
    }
    if (dot) {
      c.fillStyle = on;
      if (dot === '.') c.fillRect(w + h * 0.04, h - t, t, t);
      else {
        c.fillRect(w + h * 0.04, h * 0.28, t, t);
        c.fillRect(w + h * 0.04, h * 0.66, t, t);
      }
    }
    c.translate(adv, 0);
  }
  c.restore();
  return width;
}

// --- Analog dials ---------------------------------------------------------------

/**
 * A round gauge. Angles are degrees clockwise from 12 o'clock.
 * o: { value, min, max, a0, a1, major, minor, labels (step), fmt, zones:
 *      [[from, to, color]], face, ink, needle, bezel ('chrome'|'black'|'none'),
 *      title, units, cx, cy, R, hub, needleLen, labelR, labelSize }
 */
export function dial(c, S, o) {
  const cx = o.cx ?? S / 2;
  const cy = o.cy ?? S / 2;
  const R = o.R ?? S * 0.46;
  const ink = o.ink ?? '#f4f4f4';
  const ang = (v) => (o.a0 + ((clamp(v, o.min - (o.max - o.min) * 0.02, o.max + (o.max - o.min) * 0.02) - o.min) / (o.max - o.min)) * (o.a1 - o.a0)) * DEG;
  if (!o.noFace) {
    if (o.bezel === 'chrome') {
      const gr = c.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
      gr.addColorStop(0, '#f6f6f6');
      gr.addColorStop(0.45, '#8d8d8d');
      gr.addColorStop(0.55, '#d9d9d9');
      gr.addColorStop(1, '#5a5a5a');
      c.beginPath();
      c.arc(cx, cy, R * 1.07, 0, Math.PI * 2);
      c.fillStyle = gr;
      c.fill();
    } else if (o.bezel !== 'none') {
      c.beginPath();
      c.arc(cx, cy, R * 1.06, 0, Math.PI * 2);
      c.fillStyle = '#1b1d1f';
      c.fill();
    }
    c.beginPath();
    c.arc(cx, cy, R, 0, Math.PI * 2);
    if (o.faceGrad) {
      const fg = c.createRadialGradient(cx, cy - R * 0.3, R * 0.1, cx, cy, R);
      fg.addColorStop(0, o.faceGrad[0]);
      fg.addColorStop(1, o.faceGrad[1]);
      c.fillStyle = fg;
    } else c.fillStyle = o.face ?? '#0b0c0d';
    c.fill();
  }
  // Coloured arcs.
  for (const [from, to, col, wid] of o.zones ?? []) {
    c.beginPath();
    c.arc(cx, cy, R * 0.86, ang(from) - Math.PI / 2, ang(to) - Math.PI / 2);
    c.strokeStyle = col;
    c.lineWidth = R * (wid ?? 0.07);
    c.stroke();
  }
  // Ticks.
  const tick = (v, len, wid) => {
    const a = ang(v);
    const s = Math.sin(a);
    const k = -Math.cos(a);
    c.beginPath();
    c.moveTo(cx + s * R * 0.92, cy + k * R * 0.92);
    c.lineTo(cx + s * R * (0.92 - len), cy + k * R * (0.92 - len));
    c.lineWidth = wid;
    c.strokeStyle = ink;
    c.stroke();
  };
  if (o.minor) for (let v = o.min; v <= o.max + 1e-6; v += o.minor) tick(v, 0.07, R * 0.012);
  if (o.major) for (let v = o.min; v <= o.max + 1e-6; v += o.major) tick(v, 0.15, R * 0.028);
  if (o.labels) {
    const lr = R * (o.labelR ?? 0.64);
    for (let v = o.min; v <= o.max + 1e-6; v += o.labels) {
      const a = ang(v);
      txt(c, o.fmt ? o.fmt(v) : String(v), cx + Math.sin(a) * lr, cy - Math.cos(a) * lr, R * (o.labelSize ?? 0.17), ink, 'center', 700);
    }
  }
  if (o.title) txt(c, o.title, cx, cy + R * (o.titleY ?? 0.38), R * 0.11, o.titleInk ?? ink, 'center', 600);
  if (o.units) txt(c, o.units, cx, cy - R * 0.32, R * 0.1, o.titleInk ?? ink, 'center', 500);
  if (o.digital !== undefined) {
    box(c, cx - R * 0.3, cy + R * 0.5, R * 0.6, R * 0.2, '#050505', null, 2);
    txt(c, o.digital, cx, cy + R * 0.6, R * 0.15, o.digitalInk ?? '#ffb000', 'center', 700, MONO);
  }
  // Needle and hub.
  const a = ang(o.value);
  const L = R * (o.needleLen ?? 0.86);
  c.save();
  c.translate(cx, cy);
  c.rotate(a);
  c.shadowColor = 'rgba(0,0,0,0.5)';
  c.shadowBlur = R * 0.04;
  c.shadowOffsetY = R * 0.02;
  c.beginPath();
  c.moveTo(-R * 0.03, R * 0.14);
  c.lineTo(-R * 0.012, -L);
  c.lineTo(R * 0.012, -L);
  c.lineTo(R * 0.03, R * 0.14);
  c.closePath();
  c.fillStyle = o.needle ?? '#ff4a1c';
  c.fill();
  c.restore();
  c.beginPath();
  c.arc(cx, cy, R * (o.hub ?? 0.09), 0, Math.PI * 2);
  c.fillStyle = o.hubColor ?? '#1a1a1a';
  c.fill();
  // Glass glare.
  if (!o.noFace) {
    c.save();
    c.beginPath();
    c.arc(cx, cy, R, 0, Math.PI * 2);
    c.clip();
    const gl = c.createLinearGradient(cx - R, cy - R, cx + R * 0.2, cy + R * 0.2);
    gl.addColorStop(0, 'rgba(255,255,255,0.13)');
    gl.addColorStop(0.5, 'rgba(255,255,255,0.03)');
    gl.addColorStop(0.5, 'rgba(255,255,255,0)');
    c.fillStyle = gl;
    c.fillRect(cx - R, cy - R, 2 * R, 2 * R);
    c.restore();
  }
}

/** Square ship-type repeater housing: dark grey bezel with a label plate. */
function shipBezel(c, W, H, label) {
  c.fillStyle = '#26292c';
  c.fillRect(0, 0, W, H);
  c.fillStyle = '#121416';
  c.fillRect(W * 0.04, H * 0.04, W * 0.92, H * 0.92);
  if (label) txt(c, label, W / 2, H * 0.92, H * 0.045, '#9aa3ab', 'center', 600);
}

// --- Ship analog repeaters ---------------------------------------------------------

/** Rudder angle indicator: half-dial over the top, port red, starboard green. */
export function rudderIndicator(c, W, H, d) {
  shipBezel(c, W, H, 'RUDDER ANGLE');
  const max = Math.ceil(d.maxRudder / 5) * 5;
  dial(c, W, {
    noFace: true,
    cx: W / 2,
    cy: H * 0.74,
    R: W * 0.42,
    min: -max,
    max,
    a0: -80,
    a1: 80,
    value: d.rudder,
    major: 10,
    minor: 5,
    labels: 10,
    fmt: (v) => String(Math.abs(v)),
    zones: [
      [-max, -0.5, '#e8352b', 0.09],
      [0.5, max, '#2fbf4a', 0.09],
    ],
    needle: '#f2f2f2',
    labelSize: 0.13,
  });
  txt(c, 'PORT', W * 0.2, H * 0.83, H * 0.05, '#e8352b', 'center', 700);
  txt(c, 'STBD', W * 0.8, H * 0.83, H * 0.05, '#2fbf4a', 'center', 700);
  // Ordered angle: a small yellow mark.
  const a = (-80 + ((clamp(d.rudderCmd, -max, max) + max) / (2 * max)) * 160) * DEG;
  const R = W * 0.42;
  c.fillStyle = '#ffd21f';
  c.beginPath();
  c.arc(W / 2 + Math.sin(a) * R * 0.98, H * 0.74 - Math.cos(a) * R * 0.98, W * 0.018, 0, Math.PI * 2);
  c.fill();
}

/** Rate of turn: half-dial, degrees a minute to port and starboard. */
export function rotIndicator(c, W, H, d, max = 60) {
  shipBezel(c, W, H, 'RATE OF TURN °/min');
  dial(c, W, {
    noFace: true,
    cx: W / 2,
    cy: H * 0.74,
    R: W * 0.42,
    min: -max,
    max,
    a0: -80,
    a1: 80,
    value: d.rot,
    major: max / 3,
    minor: max / 12,
    labels: max / 3,
    fmt: (v) => String(Math.abs(Math.round(v))),
    zones: [
      [-max, -0.5, '#e8352b', 0.09],
      [0.5, max, '#2fbf4a', 0.09],
    ],
    needle: '#f2f2f2',
    labelSize: 0.13,
  });
  txt(c, 'PORT', W * 0.2, H * 0.83, H * 0.05, '#e8352b', 'center', 700);
  txt(c, 'STBD', W * 0.8, H * 0.83, H * 0.05, '#2fbf4a', 'center', 700);
}

/** Shaft RPM; ships read ahead and astern either side of zero at the top. */
export function rpmIndicator(c, W, H, d, i = 0, label = 'RPM') {
  shipBezel(c, W, H, label);
  const twoWay = d.twoWay;
  const max = d.maxRpm;
  const step = max > 1000 ? 500 : max > 150 ? 50 : 20;
  dial(c, W, {
    noFace: true,
    cx: W / 2,
    cy: H * 0.5,
    R: W * 0.4,
    min: twoWay ? -Math.ceil(max / step) * step : 0,
    max: Math.ceil(max / step) * step,
    a0: twoWay ? -135 : -135,
    a1: 135,
    value: d.rpm[i] ?? 0,
    major: step,
    minor: step / 5,
    labels: step * (max > 1000 ? 1 : 1),
    fmt: (v) => String(Math.abs(max > 1000 ? v / 100 : v)),
    zones: twoWay ? [[-Math.ceil(max / step) * step, -1, '#e8352b', 0.05], [1, Math.ceil(max / step) * step, '#2fbf4a', 0.05]] : [[max * 0.95, Math.ceil(max / step) * step, '#e8352b', 0.06]],
    needle: '#f2f2f2',
    labelSize: 0.12,
    digital: String(Math.round(d.rpm[i] ?? 0)),
    title: twoWay ? 'ASTERN  ·  AHEAD' : max > 1000 ? '× 100' : '',
    titleY: twoWay ? 0.3 : -0.42,
  });
}

/** Gyro compass repeater: the card turns under a fixed lubber line. */
export function compassRepeater(c, W, H, d, label = 'GYRO') {
  shipBezel(c, W, H, label);
  const cx = W / 2;
  const cy = H * 0.47;
  const R = W * 0.4;
  c.beginPath();
  c.arc(cx, cy, R, 0, Math.PI * 2);
  c.fillStyle = '#0b0c0d';
  c.fill();
  c.save();
  c.translate(cx, cy);
  c.rotate(-d.hdg * DEG);
  for (let a = 0; a < 360; a += 1) {
    const len = a % 10 === 0 ? 0.14 : a % 5 === 0 ? 0.09 : 0.045;
    c.save();
    c.rotate(a * DEG);
    c.fillStyle = '#e9e9e9';
    c.fillRect(-R * (a % 10 ? 0.005 : 0.009), -R * 0.98, R * (a % 10 ? 0.01 : 0.018), R * len);
    if (a % 30 === 0) {
      const lbl = a % 90 === 0 ? 'NESW'[a / 90] : String(a);
      txt(c, lbl, 0, -R * 0.7, R * (a % 90 === 0 ? 0.17 : 0.12), a === 0 ? '#ff5040' : '#e9e9e9', 'center', 700);
    }
    c.restore();
  }
  c.restore();
  // Lubber line and ship's head.
  c.fillStyle = '#ffb000';
  c.beginPath();
  c.moveTo(cx, cy - R * 1.02);
  c.lineTo(cx - R * 0.06, cy - R * 1.13);
  c.lineTo(cx + R * 0.06, cy - R * 1.13);
  c.closePath();
  c.fill();
  c.fillRect(cx - R * 0.008, cy - R * 0.98, R * 0.016, R * 0.3);
  box(c, cx - R * 0.33, cy - R * 0.18, R * 0.66, R * 0.36, '#050505', '#333', 3);
  seg7(c, d.hdg.toFixed(1), cx + R * 0.26, cy, R * 0.22, '#ffb000', 'rgba(255,176,0,0.08)');
}

/** Apparent wind: a rose relative to the bow, with true wind in figures. */
export function windIndicator(c, W, H, d) {
  shipBezel(c, W, H, 'WIND');
  const cx = W / 2;
  const cy = H * 0.47;
  const R = W * 0.4;
  c.beginPath();
  c.arc(cx, cy, R, 0, Math.PI * 2);
  c.fillStyle = '#0b0c0d';
  c.fill();
  for (const [a0, a1, col] of [[-60, -20, '#e8352b'], [20, 60, '#2fbf4a']]) {
    c.beginPath();
    c.arc(cx, cy, R * 0.88, (a0 - 90) * DEG, (a1 - 90) * DEG);
    c.strokeStyle = col;
    c.lineWidth = R * 0.08;
    c.stroke();
  }
  for (let a = 0; a < 360; a += 10) {
    c.save();
    c.translate(cx, cy);
    c.rotate(a * DEG);
    c.fillStyle = '#ddd';
    c.fillRect(-R * 0.007, -R * 0.98, R * 0.014, R * (a % 30 === 0 ? 0.14 : 0.07));
    c.restore();
    if (a % 30 === 0) {
      const v = a > 180 ? 360 - a : a;
      txt(c, String(v), cx + Math.sin(a * DEG) * R * 0.7, cy - Math.cos(a * DEG) * R * 0.7, R * 0.11, '#ddd', 'center', 600);
    }
  }
  // Boat outline.
  c.strokeStyle = '#7d8a95';
  c.lineWidth = R * 0.03;
  c.beginPath();
  c.moveTo(cx, cy - R * 0.4);
  c.quadraticCurveTo(cx + R * 0.2, cy - R * 0.05, cx + R * 0.14, cy + R * 0.35);
  c.lineTo(cx - R * 0.14, cy + R * 0.35);
  c.quadraticCurveTo(cx - R * 0.2, cy - R * 0.05, cx, cy - R * 0.4);
  c.stroke();
  if (d.aws > 0.3) {
    c.save();
    c.translate(cx, cy);
    c.rotate(d.awa * DEG);
    c.fillStyle = '#ffb000';
    c.beginPath();
    c.moveTo(0, -R * 0.5);
    c.lineTo(-R * 0.07, -R * 0.95);
    c.lineTo(R * 0.07, -R * 0.95);
    c.closePath();
    c.fill();
    c.restore();
  }
  txt(c, `AWS ${d.aws.toFixed(0)} kn`, cx, cy + R * 0.58, R * 0.11, '#ffb000', 'center', 700);
}

/** Speed log: one-way dial with a digital readout. */
export function speedIndicator(c, W, H, d, max = 20) {
  shipBezel(c, W, H, 'SPEED  kn');
  const step = max > 40 ? 10 : max > 20 ? 5 : 2;
  dial(c, W, {
    noFace: true,
    cx: W / 2,
    cy: H * 0.5,
    R: W * 0.4,
    min: -step,
    max,
    a0: -135,
    a1: 135,
    value: d.stw,
    major: step,
    minor: step / 2,
    labels: step,
    needle: '#f2f2f2',
    labelSize: 0.12,
    digital: d.stw.toFixed(1),
    title: 'LOG · STW',
    titleY: -0.42,
  });
}

/** Analog ship's clock from the sim's time of day. */
export function clockFace(c, W, H, d) {
  shipBezel(c, W, H, 'SHIP TIME');
  const cx = W / 2;
  const cy = H * 0.47;
  const R = W * 0.4;
  c.beginPath();
  c.arc(cx, cy, R, 0, Math.PI * 2);
  c.fillStyle = '#f2f0ea';
  c.fill();
  for (let k = 0; k < 60; k++) {
    c.save();
    c.translate(cx, cy);
    c.rotate((k * 6) * DEG);
    c.fillStyle = '#111';
    c.fillRect(-R * 0.01, -R * 0.96, R * 0.02, R * (k % 5 ? 0.06 : 0.14));
    c.restore();
  }
  for (let k = 1; k <= 12; k++) txt(c, String(k), cx + Math.sin(k * 30 * DEG) * R * 0.7, cy - Math.cos(k * 30 * DEG) * R * 0.7, R * 0.17, '#111', 'center', 700);
  const h = d.hours;
  const hand = (a, len, w, col) => {
    c.save();
    c.translate(cx, cy);
    c.rotate(a);
    c.fillStyle = col;
    c.fillRect(-w / 2, -len, w, len + R * 0.1);
    c.restore();
  };
  hand(((h % 12) / 12) * Math.PI * 2, R * 0.5, R * 0.06, '#111');
  hand((h % 1) * Math.PI * 2, R * 0.82, R * 0.035, '#111');
  hand(((h * 60) % 1) * Math.PI * 2, R * 0.85, R * 0.012, '#c22');
}

/** Azimuth thruster indicator (Schottel style): thrust direction and power. */
export function azimuthIndicator(c, W, H, d, i, label) {
  shipBezel(c, W, H, label);
  const cx = W / 2;
  const cy = H * 0.46;
  const R = W * 0.4;
  c.beginPath();
  c.arc(cx, cy, R, 0, Math.PI * 2);
  c.fillStyle = '#0b0c0d';
  c.fill();
  for (let a = 0; a < 360; a += 5) {
    c.save();
    c.translate(cx, cy);
    c.rotate(a * DEG);
    c.fillStyle = '#ddd';
    c.fillRect(-R * 0.007, -R * 0.98, R * 0.014, R * (a % 45 === 0 ? 0.16 : a % 15 === 0 ? 0.1 : 0.05));
    c.restore();
  }
  for (const a of [0, 90, 180, 270]) txt(c, String(a), cx + Math.sin(a * DEG) * R * 0.7, cy - Math.cos(a * DEG) * R * 0.7, R * 0.12, '#ddd', 'center', 700);
  // Hull plan, bow up.
  c.fillStyle = '#2d3a44';
  c.beginPath();
  c.moveTo(cx, cy - R * 0.45);
  c.quadraticCurveTo(cx + R * 0.24, cy - R * 0.2, cx + R * 0.2, cy + R * 0.38);
  c.lineTo(cx - R * 0.2, cy + R * 0.38);
  c.quadraticCurveTo(cx - R * 0.24, cy - R * 0.2, cx, cy - R * 0.45);
  c.fill();
  // Thrust arrow, length with power.
  const p = Math.abs(d.engine);
  const L = R * (0.3 + 0.55 * p);
  c.save();
  c.translate(cx, cy);
  c.rotate((d.az[i] ?? 0) * DEG);
  c.fillStyle = '#ffb000';
  c.fillRect(-R * 0.035, -L + R * 0.12, R * 0.07, L - R * 0.12);
  c.beginPath();
  c.moveTo(0, -L - R * 0.04);
  c.lineTo(-R * 0.11, -L + R * 0.16);
  c.lineTo(R * 0.11, -L + R * 0.16);
  c.closePath();
  c.fill();
  c.restore();
  c.beginPath();
  c.arc(cx, cy, R * 0.07, 0, Math.PI * 2);
  c.fillStyle = '#ddd';
  c.fill();
  // RPM bar under it.
  const bx = W * 0.15;
  const by = H * 0.85;
  const bw = W * 0.7;
  box(c, bx, by - H * 0.02, bw, H * 0.04, '#050505', '#444', 2);
  c.fillStyle = '#2fbf4a';
  c.fillRect(bx + 2, by - H * 0.015, (bw - 4) * clamp(Math.abs(d.rpm[i] ?? 0) / d.maxRpm, 0, 1), H * 0.03);
}

// --- Digital repeaters and LCD panels ----------------------------------------------

/** Overhead digital repeater: a label and big LED figures. */
export function digitalRepeater(c, W, H, label, value, units, color = '#ff3b1f') {
  c.fillStyle = '#1c1e20';
  c.fillRect(0, 0, W, H);
  c.fillStyle = '#050505';
  c.fillRect(W * 0.03, H * 0.08, W * 0.94, H * 0.84);
  txt(c, label, W * 0.07, H * 0.24, H * 0.13, '#9aa3ab', 'left', 700);
  if (units) txt(c, units, W * 0.93, H * 0.24, H * 0.12, '#9aa3ab', 'right', 600);
  seg7(c, value, W * 0.92, H * 0.6, H * 0.46, color, 'rgba(255,60,30,0.06)');
}

/** Small backlit LCD (autopilot, VHF): dark figures on a lit green-grey glass. */
function lcd(c, x, y, w, h, night) {
  const g = c.createLinearGradient(x, y, x, y + h);
  if (night) {
    g.addColorStop(0, '#3a1a08');
    g.addColorStop(1, '#2a1205');
  } else {
    g.addColorStop(0, '#b9c6a8');
    g.addColorStop(1, '#9fae8c');
  }
  box(c, x, y, w, h, g, '#111', 3);
}

/** Autopilot control unit (Anschütz / Simrad style). */
export function autopilotPanel(c, W, H, d) {
  c.fillStyle = '#202326';
  c.fillRect(0, 0, W, H);
  txt(c, 'AUTOPILOT', W * 0.05, H * 0.1, H * 0.07, '#c9d0d6', 'left', 700);
  const ink = d.night ? '#ff9b3d' : '#141a10';
  lcd(c, W * 0.05, H * 0.18, W * 0.9, H * 0.5, d.night);
  const mode = d.ap.mode === 'off' ? 'STBY' : d.ap.mode === 'hdg' ? 'AUTO' : 'NAV';
  txt(c, mode, W * 0.09, H * 0.27, H * 0.08, ink, 'left', 800);
  txt(c, 'HDG', W * 0.09, H * 0.43, H * 0.06, ink, 'left', 700);
  seg7(c, d.hdg.toFixed(0).padStart(3, '0'), W * 0.5, H * 0.47, H * 0.17, ink);
  txt(c, d.ap.mode === 'off' ? 'MAN' : 'SET', W * 0.56, H * 0.43, H * 0.06, ink, 'left', 700);
  seg7(c, d.ap.mode === 'off' ? '---' : pad3(d.ap.course), W * 0.92, H * 0.47, H * 0.17, ink);
  txt(c, `RUD ${Math.abs(d.rudder).toFixed(0)}° ${d.rudder > 0.5 ? 'S' : d.rudder < -0.5 ? 'P' : ''}`, W * 0.09, H * 0.6, H * 0.06, ink, 'left', 700);
  // Buttons.
  const labels = ['STBY', 'AUTO', 'NAV', '◀ 1', '1 ▶'];
  const lit = { STBY: d.ap.mode === 'off', AUTO: d.ap.mode === 'hdg', NAV: d.ap.mode === 'nav' };
  labels.forEach((l, k) => {
    const bx = W * (0.05 + k * 0.184);
    box(c, bx, H * 0.75, W * 0.165, H * 0.18, '#34383c', '#111', 4);
    txt(c, l, bx + W * 0.0825, H * 0.84, H * 0.065, lit[l] ? '#ffb000' : '#d7dde2', 'center', 700);
  });
}

/** Fixed VHF with DSC (Sailor / Icom style). */
export function vhfPanel(c, W, H, d) {
  c.fillStyle = '#1b1d20';
  c.fillRect(0, 0, W, H);
  const ink = d.night ? '#ff9b3d' : '#141a10';
  lcd(c, W * 0.25, H * 0.12, W * 0.5, H * 0.66, d.night);
  const ch = VHF_CHANNELS[d.ch] ?? VHF_CHANNELS[0];
  seg7(c, ch[0].replace('A', ''), W * 0.6, H * 0.42, H * 0.36, ink);
  if (ch[0].endsWith('A')) txt(c, 'A', W * 0.63, H * 0.55, H * 0.12, ink, 'left', 800);
  txt(c, 'HI', W * 0.29, H * 0.25, H * 0.1, ink, 'left', 800);
  txt(c, 'DSC', W * 0.29, H * 0.68, H * 0.09, ink, 'left', 700);
  txt(c, ch[1].toUpperCase().slice(0, 22), W * 0.71, H * 0.68, H * 0.07, ink, 'right', 600);
  // Knobs and the red distress button.
  for (const x of [0.11, 0.88]) {
    c.beginPath();
    c.arc(W * x, H * 0.45, H * 0.17, 0, Math.PI * 2);
    c.fillStyle = '#0c0c0c';
    c.fill();
    c.strokeStyle = '#444';
    c.lineWidth = 2;
    c.stroke();
  }
  box(c, W * 0.82, H * 0.76, W * 0.13, H * 0.16, '#b3140d', '#300', 3);
  txt(c, 'DISTRESS', W * 0.885, H * 0.84, H * 0.06, '#fff', 'center', 800);
  txt(c, 'VHF  DSC', W * 0.5, H * 0.88, H * 0.08, '#aab3bb', 'center', 700);
}

/** Alarm panel: a grid of lit tiles; active ones flash red. */
export function alarmPanel(c, W, H, d, tiles) {
  c.fillStyle = '#1e2124';
  c.fillRect(0, 0, W, H);
  const cols = Math.ceil(tiles.length / 2);
  const tw = W / cols;
  const th = H / 2;
  const flash = Math.floor(d.t * 2) % 2 === 0;
  tiles.forEach(([label, test], k) => {
    const x = (k % cols) * tw;
    const y = Math.floor(k / cols) * th;
    const on = test(d);
    box(c, x + tw * 0.06, y + th * 0.1, tw * 0.88, th * 0.8, on ? (flash ? '#d0261b' : '#6a1712') : '#2a2d30', '#0c0c0c', 3);
    txt(c, label, x + tw / 2, y + th / 2, th * 0.22, on ? '#fff' : '#7f878e', 'center', 700);
  });
}

/** Rocker switch panel with lit labels (the go-fast's dash). */
export function switchPanel(c, W, H, d, sw) {
  const g = c.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#2a2c2f');
  g.addColorStop(1, '#141517');
  c.fillStyle = g;
  c.fillRect(0, 0, W, H);
  const n = sw.length;
  const tw = W / n;
  sw.forEach(([label, test], k) => {
    const x = k * tw + tw * 0.15;
    const on = test(d);
    box(c, x, H * 0.12, tw * 0.7, H * 0.6, '#0a0a0a', '#3a3a3a', 4);
    box(c, x + tw * 0.08, on ? H * 0.16 : H * 0.42, tw * 0.54, H * 0.26, on ? '#3fd0ff' : '#1d1f21', null, 2);
    txt(c, label, k * tw + tw / 2, H * 0.86, H * 0.13, on ? '#bfefff' : '#8c949b', 'center', 700);
  });
}

// --- Screens -------------------------------------------------------------------------

function panelField(c, x, y, w, h, label, value, unit, color = '#e8f3ff') {
  box(c, x, y, w, h, '#0d1720', '#24384a', 3);
  txt(c, label, x + w * 0.05, y + h * 0.27, h * 0.22, '#7fa6c4', 'left', 600);
  txt(c, value, x + w * 0.95 - (unit ? w * 0.18 : 0), y + h * 0.66, h * 0.4, color, 'right', 700, MONO);
  if (unit) txt(c, unit, x + w * 0.95, y + h * 0.7, h * 0.2, '#7fa6c4', 'right', 600);
}

/** Radar (Furuno FAR style): the PPI from the bridge's radar, data on the right. */
export function radarScreen(c, W, H, d, scope) {
  c.fillStyle = '#000308';
  c.fillRect(0, 0, W, H);
  const S = H * 0.94;
  if (scope) c.drawImage(scope, (H - S) / 2, (H - S) / 2, S, S);
  const x = H + 8;
  const w = W - x - 8;
  const fh = H * 0.085;
  txt(c, 'X-BAND  TX', x, fh * 0.45, fh * 0.3, '#5ee08a', 'left', 700);
  txt(c, d.radarRange, x + w, fh * 0.45, fh * 0.3, '#e8f3ff', 'right', 700);
  const rows = [
    ['HDG', d.hdg.toFixed(1), '°T'],
    ['SPD', d.stw.toFixed(1), 'kn'],
    ['COG', d.cog.toFixed(1), '°T'],
    ['SOG', d.sog.toFixed(1), 'kn'],
    ['RINGS', d.radarRings, 'NM'],
    ['MODE', 'H UP RM', ''],
  ];
  rows.forEach(([l, v, u], k) => panelField(c, x, fh * (1 + k * 1.08), w, fh, l, v, u));
  const y0 = fh * 7.7;
  for (const [k, l] of ['GAIN', 'SEA', 'RAIN'].entries()) {
    const y = y0 + k * fh * 0.62;
    txt(c, l, x, y, fh * 0.26, '#7fa6c4', 'left', 600);
    box(c, x + w * 0.3, y - fh * 0.12, w * 0.68, fh * 0.24, '#0d1720', '#24384a', 2);
    c.fillStyle = '#5ee08a';
    c.fillRect(x + w * 0.3 + 2, y - fh * 0.08, (w * 0.68 - 4) * [0.72, 0.35 + d.hs * 0.06, 0.2][k], fh * 0.16);
  }
  txt(c, formatLatLon(d.lat, d.lon, 3), x, H - fh * 0.9, fh * 0.26, '#e8f3ff', 'left', 600, MONO);
  txt(c, d.clock, x, H - fh * 0.45, fh * 0.26, '#e8f3ff', 'left', 600, MONO);
}

/** ECDIS / chart plotter: the chart, with own-ship data alongside. */
export function chartScreen(c, W, H, d, chart, style = 'ecdis') {
  c.fillStyle = '#0b1218';
  c.fillRect(0, 0, W, H);
  if (style === 'garmin') {
    // Garmin: the chart fills the screen under a strip of data boxes.
    const top = H * 0.16;
    if (chart) c.drawImage(chart, 0, top, W, H - top);
    const cells = [
      ['SOG', `${d.sog.toFixed(1)}`, 'kn'],
      ['COG', `${pad3(d.cog)}`, '°T'],
      ['DEPTH', `${d.depth > 99 ? '---' : d.depth.toFixed(1)}`, 'm'],
      ['WATER', '26.4', '°C'],
    ];
    const cw = W / cells.length;
    cells.forEach(([l, v, u], k) => {
      c.fillStyle = k % 2 ? '#0f1114' : '#141619';
      c.fillRect(k * cw, 0, cw, top);
      txt(c, l, k * cw + 8, top * 0.27, top * 0.2, '#9fb0bd', 'left', 600);
      txt(c, v, k * cw + cw - 26, top * 0.64, top * 0.42, '#ffffff', 'right', 700);
      txt(c, u, k * cw + cw - 6, top * 0.7, top * 0.18, '#9fb0bd', 'right', 600);
    });
    return;
  }
  const side = W * 0.26;
  if (chart) c.drawImage(chart, 0, 0, W - side, H);
  const x = W - side + 6;
  const w = side - 12;
  const fh = H * 0.095;
  txt(c, 'ECDIS', x, fh * 0.45, fh * 0.32, '#e8f3ff', 'left', 800);
  txt(c, 'N UP  TM', x + w, fh * 0.45, fh * 0.26, '#7fa6c4', 'right', 600);
  const rows = [
    ['HDG', d.hdg.toFixed(1), '°'],
    ['COG', d.cog.toFixed(1), '°'],
    ['SOG', d.sog.toFixed(1), 'kn'],
    ['DEPTH', d.depth > 999 ? '---' : d.depth.toFixed(1), 'm'],
    ['ROT', d.rot.toFixed(0), '°/m'],
  ];
  rows.forEach(([l, v, u], k) => panelField(c, x, fh * (1 + k * 1.06), w, fh, l, v, u));
  const ll = formatLatLon(d.lat, d.lon, 3).split(' ');
  txt(c, ll[0] ?? '', x, H - fh * 1.55, fh * 0.26, '#e8f3ff', 'left', 600, MONO);
  txt(c, ll[1] ?? '', x, H - fh * 1.15, fh * 0.26, '#e8f3ff', 'left', 600, MONO);
  txt(c, `${d.clock} LT`, x, H - fh * 0.6, fh * 0.26, '#e8f3ff', 'left', 600, MONO);
}

/** Conning display (Kongsberg / Böning style): everything the helmsman needs. */
export function conningScreen(c, W, H, d) {
  c.fillStyle = '#0a1117';
  c.fillRect(0, 0, W, H);
  const u = H / 20;
  txt(c, 'CONNING', u * 0.6, u * 0.8, u * 0.7, '#e8f3ff', 'left', 800);
  txt(c, d.clock, W - u * 0.6, u * 0.8, u * 0.7, '#e8f3ff', 'right', 600, MONO);
  // Heading tape.
  const ty = u * 1.8;
  const th = u * 2.4;
  box(c, u * 0.5, ty, W - u, th, '#0d1720', '#24384a', 3);
  c.save();
  c.beginPath();
  c.rect(u * 0.5, ty, W - u, th);
  c.clip();
  const ppd = (W - u) / 60;
  for (let a = Math.floor(d.hdg - 32); a <= d.hdg + 32; a++) {
    const x = W / 2 + (a - d.hdg) * ppd;
    const big = a % 10 === 0;
    c.fillStyle = '#cfe3f1';
    c.fillRect(x - 1, ty + th - (big ? th * 0.4 : a % 5 === 0 ? th * 0.25 : th * 0.13), 2, th);
    if (big) txt(c, pad3(a), x, ty + th * 0.3, u * 0.6, '#cfe3f1', 'center', 700);
  }
  c.restore();
  c.fillStyle = '#ffb000';
  c.beginPath();
  c.moveTo(W / 2, ty + th * 0.55);
  c.lineTo(W / 2 - u * 0.35, ty + th);
  c.lineTo(W / 2 + u * 0.35, ty + th);
  c.closePath();
  c.fill();
  // Big figures.
  const fy = u * 4.8;
  const cells = [
    ['HEADING', `${d.hdg.toFixed(1)}°`],
    ['STW', `${d.stw.toFixed(1)} kn`],
    ['SOG', `${d.sog.toFixed(1)} kn`],
    ['COG', `${d.cog.toFixed(1)}°`],
  ];
  const cw = (W - u) / 4;
  cells.forEach(([l, v], k) => {
    box(c, u * 0.5 + k * cw + 3, fy, cw - 6, u * 3, '#0d1720', '#24384a', 3);
    txt(c, l, u * 0.5 + k * cw + cw / 2, fy + u * 0.6, u * 0.55, '#7fa6c4', 'center', 600);
    txt(c, v, u * 0.5 + k * cw + cw / 2, fy + u * 1.9, u * 1.2, '#e8f3ff', 'center', 700, MONO);
  });
  // Rudder and ROT bars.
  const bar = (y, label, val, max, col) => {
    const x0 = u * 3.2;
    const bw = W - x0 - u * 0.7;
    txt(c, label, u * 0.6, y + u * 0.6, u * 0.55, '#7fa6c4', 'left', 600);
    box(c, x0, y, bw, u * 1.2, '#0d1720', '#24384a', 2);
    const f = clamp(val / max, -1, 1);
    c.fillStyle = f < 0 ? '#e8352b' : '#2fbf4a';
    const mid = x0 + bw / 2;
    c.fillRect(Math.min(mid, mid + (f * bw) / 2), y + 2, Math.abs((f * bw) / 2), u * 1.2 - 4);
    c.fillStyle = '#cfe3f1';
    c.fillRect(mid - 1, y, 2, u * 1.2);
    txt(c, col, x0 + bw - u * 0.3, y + u * 0.6, u * 0.5, '#e8f3ff', 'right', 700, MONO);
  };
  bar(u * 8.3, 'RUDDER', d.rudder, d.maxRudder, `${Math.abs(d.rudder).toFixed(1)}° ${d.rudder > 0.5 ? 'S' : d.rudder < -0.5 ? 'P' : ''}`);
  bar(u * 9.9, 'ROT', d.rot, 60, `${Math.abs(d.rot).toFixed(0)}°/m ${d.rot > 0.5 ? 'S' : d.rot < -0.5 ? 'P' : ''}`);
  // Propulsion.
  const py = u * 11.7;
  d.rpm.forEach((r, k) => {
    const n = d.rpm.length;
    const pw = (W - u) / n;
    const x = u * 0.5 + k * pw + 3;
    box(c, x, py, pw - 6, u * 2.6, '#0d1720', '#24384a', 3);
    txt(c, n > 1 ? `${d.engNames[k]} RPM` : 'SHAFT RPM', x + u * 0.3, py + u * 0.55, u * 0.5, '#7fa6c4', 'left', 600);
    txt(c, Math.round(r).toString(), x + pw - u * 0.9, py + u * 1.6, u * 1.1, '#e8f3ff', 'right', 700, MONO);
    if (d.telegraph && k === 0) txt(c, TELEGRAPH[d.order][0].toUpperCase(), x + u * 0.3, py + u * 2.1, u * 0.5, '#ffb000', 'left', 700);
  });
  // Bottom row: wind, depth, autopilot, position.
  const by = u * 14.8;
  const bw = (W - u) / 4;
  const bottom = [
    ['WIND', `${d.tws.toFixed(0)} kn ${pad3(d.twd)}°`],
    ['DEPTH', d.depth > 999 ? '---' : `${d.depth.toFixed(1)} m`],
    ['AUTOPILOT', d.ap.mode === 'off' ? 'HAND' : `${d.ap.mode === 'nav' ? 'NAV' : 'AUTO'} ${pad3(d.ap.course)}°`],
    ['UKC', d.ukc > 999 ? '---' : `${d.ukc.toFixed(1)} m`],
  ];
  bottom.forEach(([l, v], k) => {
    box(c, u * 0.5 + k * bw + 3, by, bw - 6, u * 2.4, '#0d1720', '#24384a', 3);
    txt(c, l, u * 0.5 + k * bw + bw / 2, by + u * 0.55, u * 0.5, '#7fa6c4', 'center', 600);
    txt(c, v, u * 0.5 + k * bw + bw / 2, by + u * 1.55, u * 0.75, l === 'UKC' && d.ukc < 3 ? '#ff5040' : '#e8f3ff', 'center', 700, MONO);
  });
  const ll = formatLatLon(d.lat, d.lon, 4);
  txt(c, ll, W / 2, H - u * 1.2, u * 0.6, '#cfe3f1', 'center', 600, MONO);
  if (d.alarms.length) {
    box(c, u * 0.5, H - u * 0.95, W - u, u * 0.85, Math.floor(d.t * 2) % 2 ? '#6a1712' : '#d0261b', null, 2);
    txt(c, d.alarms[0].toUpperCase(), W / 2, H - u * 0.52, u * 0.5, '#fff', 'center', 700);
  }
}

/** Engine page in the style of Mercury VesselView on the go-fast's MFD. */
export function engineScreen(c, W, H, d, title = 'VESSELVIEW') {
  c.fillStyle = '#060708';
  c.fillRect(0, 0, W, H);
  const u = H / 20;
  // Two tachometer arcs.
  d.rpm.forEach((r, k) => {
    const cx = W * (k === 0 ? 0.25 : 0.75);
    const cy = H * 0.42;
    const R = H * 0.3;
    c.lineCap = 'butt';
    c.beginPath();
    c.arc(cx, cy, R, 0.75 * Math.PI, 2.25 * Math.PI);
    c.strokeStyle = '#26292c';
    c.lineWidth = R * 0.16;
    c.stroke();
    const f = clamp(Math.abs(r) / d.maxRpm, 0, 1);
    c.beginPath();
    c.arc(cx, cy, R, 0.75 * Math.PI, 0.75 * Math.PI + f * 1.5 * Math.PI);
    c.strokeStyle = f > 0.94 ? '#e8352b' : '#f4f4f4';
    c.stroke();
    c.beginPath();
    c.arc(cx, cy, R, 0.75 * Math.PI + 0.94 * 1.5 * Math.PI, 2.25 * Math.PI);
    c.strokeStyle = '#e8352b';
    c.lineWidth = R * 0.04;
    c.stroke();
    txt(c, Math.round(Math.abs(r)).toString(), cx, cy, R * 0.42, '#fff', 'center', 700);
    txt(c, 'RPM', cx, cy + R * 0.38, R * 0.14, '#9aa3ab', 'center', 600);
    txt(c, d.engNames[k].toUpperCase(), cx, cy - R * 0.45, R * 0.15, '#9aa3ab', 'center', 700);
    const st = d.engState[k];
    txt(c, st === 'running' ? (d.engine >= 0 ? 'F' : 'R') : st === 'starting' ? 'CRANK' : 'OFF', cx, cy + R * 0.75, R * 0.2, st === 'running' ? '#5ee08a' : '#ffb000', 'center', 800);
  });
  // Speed in the middle, mph like the boat's own dash.
  txt(c, (d.sog * 1.15078).toFixed(0), W / 2, H * 0.36, u * 2.6, '#fff', 'center', 800);
  txt(c, 'MPH', W / 2, H * 0.48, u * 0.7, '#9aa3ab', 'center', 600);
  // Bottom strip: fuel, trim, temps, oil, volts.
  const by = H * 0.76;
  const items = [
    ['FUEL', `${Math.round(d.fuel * 100)}%`],
    ['FUEL FLOW', `${(d.burn / 3.785).toFixed(0)} gph`],
    ['OIL', `${d.oilPsi.toFixed(0)} psi`],
    ['TEMP', `${d.waterF.toFixed(0)}°F`],
    ['BATT', `${d.volts.toFixed(1)} V`],
  ];
  const iw = W / items.length;
  items.forEach(([l, v], k) => {
    box(c, k * iw + 4, by, iw - 8, H * 0.2, '#111316', '#2a2d30', 4);
    txt(c, l, k * iw + iw / 2, by + H * 0.05, u * 0.65, '#9aa3ab', 'center', 600);
    txt(c, v, k * iw + iw / 2, by + H * 0.13, u * 1.1, '#fff', 'center', 700);
  });
  txt(c, title, W / 2, u * 0.8, u * 0.6, '#5f676e', 'center', 700);
}

/** Echo sounder: the depth under the keel over the last minute. */
export function echoScreen(c, W, H, d, trace) {
  c.fillStyle = '#04101c';
  c.fillRect(0, 0, W, H);
  const u = H / 12;
  txt(c, 'ECHO SOUNDER', u * 0.4, u * 0.6, u * 0.5, '#cfe3f1', 'left', 700);
  txt(c, d.depth > 999 ? '---' : `${d.depth.toFixed(1)} m`, W - u * 0.4, u * 0.7, u * 0.8, '#ffffff', 'right', 800, MONO);
  const top = u * 1.4;
  const hgt = H - top - u * 0.3;
  const vals = trace.length ? trace : [d.ukc];
  const max = Math.max(10, ...vals.map((x) => Math.min(x, 200))) * 1.15;
  c.beginPath();
  c.moveTo(0, H);
  vals.forEach((v, k) => c.lineTo((k / Math.max(1, vals.length - 1)) * W, top + (Math.min(v, 200) / max) * hgt));
  c.lineTo(W, H);
  c.closePath();
  const g = c.createLinearGradient(0, top, 0, H);
  g.addColorStop(0, '#ff6a1f');
  g.addColorStop(0.15, '#c22d1f');
  g.addColorStop(1, '#3a0d10');
  c.fillStyle = g;
  c.fill();
  for (let k = 1; k < 4; k++) {
    c.fillStyle = 'rgba(207,227,241,0.2)';
    c.fillRect(0, top + (k / 4) * hgt, W, 1);
    txt(c, `${((max * k) / 4).toFixed(0)}`, W - 4, top + (k / 4) * hgt - u * 0.25, u * 0.38, '#cfe3f1', 'right', 500);
  }
}

/**
 * Engine order plate under a fore-and-aft telegraph lever, seen from above
 * with ahead at the top. pos[k] gives each order's place along the plate
 * (-1 bottom .. 1 top) so the labels sit where the lever's knob stops.
 */
export function telegraphPlate(c, W, H, d, pos) {
  c.fillStyle = '#16181a';
  c.fillRect(0, 0, W, H);
  c.fillStyle = '#050505';
  c.fillRect(W * 0.44, H * 0.03, W * 0.12, H * 0.94); // the lever's slot
  TELEGRAPH.forEach(([name], k) => {
    const y = H / 2 - pos[k] * H * 0.46;
    const on = k === d.order;
    const col = k < 4 ? '#e8352b' : k > 4 ? '#2fbf4a' : '#f2f2f2';
    const words = name.replace(' astern', '').replace(' ahead', '').toUpperCase();
    box(c, W * 0.6, y - H * 0.035, W * 0.37, H * 0.07, on ? col : '#26292c', '#000', 2);
    txt(c, words, W * 0.785, y, H * 0.036, on ? '#000' : col, 'center', 800);
    c.fillStyle = col;
    c.fillRect(W * 0.3, y - 1, W * 0.12, 2);
  });
  txt(c, 'AHEAD', W * 0.2, H * 0.1, H * 0.04, '#5ee08a', 'center', 800);
  txt(c, 'ASTERN', W * 0.2, H * 0.9, H * 0.04, '#ff6b5a', 'center', 800);
}

/** A display that is switched on but shows a logo page (an unused screen). */
export function standbyScreen(c, W, H, d, title) {
  const g = c.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#0d1720');
  g.addColorStop(1, '#05090d');
  c.fillStyle = g;
  c.fillRect(0, 0, W, H);
  txt(c, title, W / 2, H / 2, H * 0.08, '#4d6a80', 'center', 700);
}

export { wrap180 };

// --- Faces by name -------------------------------------------------------------------

/** White-faced, chrome-ringed go-fast gauges (Livorsi style). */
const LIVORSI = { face: '#f4f2ec', ink: '#111111', needle: '#d8231c', bezel: 'chrome', hubColor: '#222' };
const FUEL_MARK = (v) => (v === 0 ? 'E' : v === 1 ? 'F' : '½');
const GO_FAST = {
  tach0: (d) => tach(d, 0),
  tach1: (d) => tach(d, 1),
  mph: (d) => ({ value: d.sog * 1.15078, min: 0, max: 100, a0: -130, a1: 130, major: 10, minor: 5, labels: 20, title: 'MPH', labelSize: 0.15 }),
  fuel: (d) => ({ value: d.fuel, min: 0, max: 1, a0: -60, a1: 60, major: 0.25, labels: 0.5, fmt: FUEL_MARK, title: 'FUEL', zones: [[0, 0.12, '#d8231c', 0.12]], labelSize: 0.22, titleY: 0.5 }),
  oil: (d) => ({ value: d.oilPsi, min: 0, max: 100, a0: -60, a1: 60, major: 25, labels: 50, title: 'OIL PSI', labelSize: 0.22, titleY: 0.5 }),
  temp: (d) => ({ value: d.waterF, min: 100, max: 250, a0: -60, a1: 60, major: 50, labels: 150, title: 'TEMP °F', zones: [[220, 250, '#d8231c', 0.12]], labelSize: 0.22, titleY: 0.5 }),
  volts: (d) => ({ value: d.volts, min: 8, max: 18, a0: -60, a1: 60, major: 2, labels: 4, title: 'VOLTS', labelSize: 0.22, titleY: 0.5 }),
};
function tach(d, i) {
  return { value: Math.abs(d.rpm[i] ?? 0) / 1000, min: 0, max: 7, a0: -130, a1: 130, major: 1, minor: 0.5, labels: 1, zones: [[6.2, 7, '#d8231c', 0.08]], title: `${i ? 'STBD' : 'PORT'} RPM×1000` };
}
export function goFastGauge(c, W, H, d, which) {
  dial(c, W, { ...LIVORSI, ...GO_FAST[which](d) });
}

/** The ships' alarm panel tiles. */
const SHIP_ALARMS = [
  ['ME STOP', (d) => d.engState[0] !== 'running'],
  ['LOW FUEL', (d) => d.fuel < 0.1],
  ['SHALLOW', (d) => d.alarms.some((a) => a.startsWith('Shallow'))],
  ['OFF COURSE', (d) => d.alarms.some((a) => a.includes('Off course'))],
  ['NAV LTS', (d) => !d.lights],
  ['HEAVY ROLL', (d) => d.alarms.includes('Heavy roll')],
  ['ANCHOR', (d) => d.alarms.includes('Anchor dragging')],
  ['BNWAS', () => false],
];

/** The go-fast's rocker switches. */
const GO_FAST_SWITCHES = [
  ['NAV', (d) => d.lights],
  ['ANCHOR', () => false],
  ['BILGE', (d) => d.fuel >= 0 && d.alarms.some((a) => a.startsWith('Water'))],
  ['BLOWER', (d) => d.engState.some((s) => s === 'starting')],
  ['HORN', () => false],
  ['U/W LTS', (d) => d.underwaterLights],
  ['WIPER', () => false],
  ['TABS', () => true],
];

/** The tug's overhead LED repeaters. */
const REPEATERS = {
  hdg: ['HEADING', (d) => d.hdg.toFixed(1), '°'],
  stw: ['SPEED', (d) => d.stw.toFixed(1), 'KN'],
  depth: ['DEPTH', (d) => (d.depth > 999 ? '---' : d.depth.toFixed(1)), 'M'],
  tws: ['WIND', (d) => d.tws.toFixed(0), 'KN'],
};

/** The container ship's bow thruster dial: a rudder indicator reading per cent. */
export function bowThrusterIndicator(c, W, H, d) {
  rudderIndicator(c, W, H, { ...d, rudder: d.thruster * 100, rudderCmd: d.thruster * 100, maxRudder: 100 });
  c.fillStyle = '#121416';
  c.fillRect(0, H * 0.86, W, H * 0.1);
  txt(c, 'BOW THRUSTER %', W / 2, H * 0.92, H * 0.045, '#9aa3ab');
}

/**
 * Every face a layout can put on a screen, by name: (c, W, H, d, k, ...args),
 * k being the cockpit (its radar and chart pictures, the bridge's depth trace).
 * The Unreal port (SimCore/CockpitFaces.cpp) draws the same faces by these names.
 */
export const FACES = {
  radar: (c, W, H, d, k) => radarScreen(c, W, H, d, k.scope.c),
  chart: (c, W, H, d, k, style) => chartScreen(c, W, H, d, k.chart.c, style),
  conning: (c, W, H, d) => conningScreen(c, W, H, d),
  echo: (c, W, H, d, k) => echoScreen(c, W, H, d, k.bridge?.depthTrace ?? []),
  engines: (c, W, H, d, k, title) => engineScreen(c, W, H, d, title),
  rudder: (c, W, H, d) => rudderIndicator(c, W, H, d),
  rot: (c, W, H, d, k, max) => rotIndicator(c, W, H, d, max),
  rpm: (c, W, H, d, k, i, label) => rpmIndicator(c, W, H, d, i, label),
  speed: (c, W, H, d, k, max) => speedIndicator(c, W, H, d, max),
  compass: (c, W, H, d, k, label) => compassRepeater(c, W, H, d, label),
  wind: (c, W, H, d) => windIndicator(c, W, H, d),
  clock: (c, W, H, d) => clockFace(c, W, H, d),
  azimuth: (c, W, H, d, k, i, label) => azimuthIndicator(c, W, H, d, i, label),
  repeater: (c, W, H, d, k, what) => {
    const [label, value, units] = REPEATERS[what];
    digitalRepeater(c, W, H, label, value(d), units);
  },
  autopilot: (c, W, H, d) => autopilotPanel(c, W, H, d),
  vhf: (c, W, H, d) => vhfPanel(c, W, H, d),
  shipAlarms: (c, W, H, d) => alarmPanel(c, W, H, d, SHIP_ALARMS),
  goFastSwitches: (c, W, H, d) => switchPanel(c, W, H, d, GO_FAST_SWITCHES),
  telegraph: (c, W, H, d, k, pos) => telegraphPlate(c, W, H, d, pos),
  bowThruster: (c, W, H, d) => bowThrusterIndicator(c, W, H, d),
  gauge: (c, W, H, d, k, which) => goFastGauge(c, W, H, d, which),
};
