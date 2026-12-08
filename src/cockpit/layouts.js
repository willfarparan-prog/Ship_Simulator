import * as THREE from 'three';
import { box, rbox, cyl, sphere, add, mat, GLOSS, CHROME, STEEL } from '../vessels/parts.js';
import * as I from './draw.js';

// ---------------------------------------------------------------------------
// Where everything goes at each boat's helm, in model coordinates (metres
// from the keel baseline; x starboard, y up, bow toward -z). Each layout
// also sets the helm's eye point and the default downward look of the
// bridge camera, so the instruments sit in the lower part of the view the
// way they do from a real helm.
//
// Modelled on:
//   tug        32 m ASD harbour tug (Damen ASD 3212 / Robert Allan class):
//              low forward console with radar and ECDIS flush in it, a
//              gyro repeater between two Schottel-style azimuth indicators,
//              the two azimuth control heads beside the master's chair,
//              digital repeaters along the top of the front windows.
//   tanker,    integrated bridge front console (Kongsberg K-Bridge / Sperry
//   container  VisionMaster style): ECDIS and radar to port, the steering
//              stand in the middle (small follow-up wheel, rudder angle and
//              rate-of-turn indicators, autopilot), telegraph lever and
//              conning display to starboard, analog repeaters in an
//              overhead console, two pilot chairs.
//   speedboat  Miami go-fast (Cigarette 41 Nighthawk style): helm to
//              starboard, white-faced chrome-ringed gauges over a three-
//              spoke sport wheel, a 16" Garmin chart and a 12" VesselView
//              engine page, rocker switch panel, compass, twin throttles.
//   yacht      50 m motor yacht glass bridge (Benetti / Feadship style with
//              a Böning-type system): three 24" displays, engine and depth
//              pages, autopilot and VHF, wood-rimmed wheel, electronic
//              engine levers, thruster joystick, leather captain's chair.
// ---------------------------------------------------------------------------

const DEG = Math.PI / 180;
const CONSOLE_GREY = 0x3b4046;
const PANEL = 0x1c1f22;

function shipDial(ck, f, x, y, size, draw, hz = 20) {
  return ck.screen(f, size, size, x, y, { px: 256, hz, lit: true, draw, bezel: 0.012, bezelColor: 0x202326 });
}

// --- Ships --------------------------------------------------------------------------

/** F: wheelhouse floor; zFront: inside of the front windows at the centre line. */
function shipBridge(ck, { F, zFront, thruster }) {
  const zf = zFront + 0.3;
  const zb = zf + 0.9;
  const W = 7.4;
  // Console: deep plinth, a sloped instrument face, a desk edge to lean on.
  ck.cabinet([[zf, F], [zb, F], [zb, F + 0.9], [zb - 0.28, F + 0.95], [zf + 0.12, F + 1.25], [zf, F + 1.25]], W, 0, CONSOLE_GREY, { roughness: 0.6, metalness: 0.1 });
  box(ck.static, W, 0.04, 0.3, 0x2a2d31, 0, F + 0.88, zb - 0.14, { roughness: 0.5 }); // desk edge
  box(ck.static, W - 0.1, 0.08, 0.05, 0x111111, 0, F + 0.05, zb + 0.005, { roughness: 0.9 }); // kick plate
  const face = ck.slope([zb - 0.28, F + 0.95], [zf + 0.12, F + 1.25]);
  add(face, new THREE.PlaneGeometry(W - 0.15, face.userData.len - 0.04), mat(PANEL, { roughness: 0.7 }), { z: 0.001 });

  // Upright displays along the front edge.
  const upright = (x, w, h, draw, hz, px = 900) => {
    const f = ck.frame(x, F + 1.25, zf + 0.2, 0.22);
    rbox(f, 0.08, 0.1, 0.06, 0.01, 0x1a1a1a, 0, -0.08, -0.05, STEEL); // stand
    return ck.screen(f, w, h, 0, h / 2 + 0.02, { px, hz, draw, bezel: 0.03, depth: 0.06 });
  };
  ck.needsScope = ck.needsChart = true;
  upright(-3.0, 0.62, 0.4, (c, w, h, d, k) => I.chartScreen(c, w, h, d, k.chart.c), 3);
  upright(-1.85, 0.6, 0.46, (c, w, h, d, k) => I.radarScreen(c, w, h, d, k.scope.c), 12);
  upright(1.85, 0.62, 0.4, (c, w, h, d) => I.conningScreen(c, w, h, d), 6);
  upright(3.0, 0.52, 0.33, (c, w, h, d, k) => I.echoScreen(c, w, h, d, k.bridge?.depthTrace ?? []), 2, 640);

  // Steering stand in the middle: rudder angle and rate of turn over the wheel.
  shipDial(ck, face, -0.17, 0.14, 0.24, I.rudderIndicator);
  shipDial(ck, face, 0.17, 0.14, 0.24, (c, w, h, d) => I.rotIndicator(c, w, h, d, 30));
  ck.wheel(ck.static, { x: 0, y: F + 1.05, z: zb - 0.22, r: 0.16, tilt: 0.6, style: 'ship', turns: 35 / 360 });
  // (Follow-up steering: the wheel's angle is the rudder angle ordered.)
  ck.screen(face, 0.34, 0.22, -0.75, 0.05, { px: 400, hz: 8, draw: I.autopilotPanel, bezel: 0.015 });
  shipDial(ck, face, -1.2, 0.05, 0.22, (c, w, h, d) => I.rpmIndicator(c, w, h, d, 0, 'MAIN ENGINE RPM'));
  shipDial(ck, face, 1.25, 0.05, 0.22, (c, w, h, d) => I.speedIndicator(c, w, h, d, 25));
  ck.screen(face, 0.34, 0.13, -3.0, -0.08, { px: 400, hz: 4, draw: I.vhfPanel, bezel: 0.015 });
  ck.screen(face, 0.34, 0.13, 3.0, -0.08, { px: 400, hz: 4, draw: I.vhfPanel, bezel: 0.015 });
  ck.screen(face, 0.6, 0.12, 2.2, -0.1, {
    px: 600,
    hz: 4,
    bezel: 0.012,
    draw: (c, w, h, d) =>
      I.alarmPanel(c, w, h, d, [
        ['ME STOP', (d) => d.engState[0] !== 'running'],
        ['LOW FUEL', (d) => d.fuel < 0.1],
        ['SHALLOW', (d) => d.alarms.some((a) => a.startsWith('Shallow'))],
        ['OFF COURSE', (d) => d.alarms.some((a) => a.includes('Off course'))],
        ['NAV LTS', (d) => !d.lights],
        ['HEAVY ROLL', (d) => d.alarms.includes('Heavy roll')],
        ['ANCHOR', (d) => d.alarms.includes('Anchor dragging')],
        ['BNWAS', () => false],
      ]),
  });

  // Telegraph: a fore-and-aft lever over a plate of orders, beside the wheel.
  const tx = 0.75;
  rbox(ck.static, 0.26, 0.19, 0.4, 0.03, 0x2b2f33, tx, F + 0.88, zb - 0.17, STEEL); // on the desk, clear of the sloped face
  const plate = ck.frame(tx, F + 1.072, zb - 0.17, Math.PI / 2);
  const L = 0.2;
  const spread = 0.15; // lever angle per order, radians
  const plateL = 0.34;
  // Each order's label sits under where the knob stops: L sin(angle) along the plate.
  const at = (k) => (L * Math.sin((k - 4) * spread)) / (0.46 * plateL);
  ck.screen(plate, 0.2, plateL, 0, 0, { px: 220, hz: 6, lit: true, bezel: false, draw: (c, w, h, d) => I.telegraphPlate(c, w, h, d, at) });
  ck.lever(ck.static, { x: tx - 0.035, y: F + 1.05, z: zb - 0.17, len: L, r: 0.012, knobR: 0.07, ball: false, knob: 0xc81e1e, angle: (d) => (d.order - 4) * spread });

  // Bow thruster lever (container ship).
  if (thruster) {
    rbox(ck.static, 0.18, 0.12, 0.2, 0.03, 0x2b2f33, 1.15, F + 0.88, zb - 0.2, STEEL);
    const piv = new THREE.Group();
    piv.position.set(1.15, F + 1.0, zb - 0.2);
    piv.userData.noMerge = true;
    ck.static.add(piv);
    cyl(piv, 0.01, 0.12, 0xd0d0d0, 0, 0.06, 0, 'y', CHROME, 8);
    sphere(piv, 0.025, 0x2050c0, 0, 0.12, 0, GLOSS);
    ck.move((d) => (piv.rotation.z = -d.thruster * 0.5));
    shipDial(ck, face, 1.65, 0.05, 0.2, (c, w, h, d) => {
      const dd = { ...d, rudder: d.thruster * 100, rudderCmd: d.thruster * 100, maxRudder: 100 };
      I.rudderIndicator(c, w, h, dd);
      c.fillStyle = '#121416';
      c.fillRect(0, h * 0.86, w, h * 0.1);
      I.txt(c, 'BOW THRUSTER %', w / 2, h * 0.92, h * 0.045, '#9aa3ab');
    }, 10);
  }

  // Overhead console of analog repeaters along the top of the windows.
  const oy = F + 2.95;
  const oz = zFront + 0.32;
  rbox(ck.static, 3.1, 0.42, 0.28, 0.03, CONSOLE_GREY, 0, oy - 0.21, oz, { roughness: 0.6 });
  for (const sx of [-1.3, 1.3]) cyl(ck.static, 0.025, 0.6, 0x666a6e, sx, oy + 0.45, oz, 'y', STEEL, 8);
  const over = ck.frame(0, oy, oz + 0.23, -0.38); // tilted down at the helm, clear of the housing
  const dials = [
    I.rudderIndicator,
    (c, w, h, d) => I.rotIndicator(c, w, h, d, 30),
    (c, w, h, d) => I.rpmIndicator(c, w, h, d, 0, 'MAIN ENGINE RPM'),
    (c, w, h, d) => I.compassRepeater(c, w, h, d, 'GYRO HEADING'),
    (c, w, h, d) => I.speedIndicator(c, w, h, d, 25),
    I.windIndicator,
    I.clockFace,
  ];
  dials.forEach((draw, k) => shipDial(ck, over, (k - 3) * 0.42, 0, 0.36, draw, k === 6 ? 2 : 15));

  // Pilot chairs either side of the steering stand.
  for (const sx of [-1, 1]) ck.chair(sx * 1.5, F, zb + 0.65, { seat: 0.82, color: 0x2a2d30 });
  ck.eye = [0, F + 1.75, zb + 0.55];
  ck.pitch = -0.25;
}

// --- Tug ------------------------------------------------------------------------------

function tug(ck) {
  const F = 8.5;
  const zf = -5.75;
  const zb = -5.1;
  ck.cabinet([[zf, F], [zb, F], [zb, F + 0.82], [zb - 0.1, F + 0.85], [zf + 0.08, F + 1.12], [zf, F + 1.12]], 4.9, 0, 0x2e3338, { roughness: 0.6, metalness: 0.15 });
  const face = ck.slope([zb - 0.1, F + 0.85], [zf + 0.08, F + 1.12]);
  add(face, new THREE.PlaneGeometry(4.8, face.userData.len - 0.03), mat(PANEL, { roughness: 0.7 }), { z: 0.001 });
  ck.needsScope = ck.needsChart = true;
  ck.screen(face, 0.52, 0.39, -1.6, 0, { px: 900, hz: 12, draw: (c, w, h, d, k) => I.radarScreen(c, w, h, d, k.scope.c), bezel: 0.025, depth: 0.03 });
  ck.screen(face, 0.52, 0.39, 1.6, 0, { px: 900, hz: 3, draw: (c, w, h, d, k) => I.chartScreen(c, w, h, d, k.chart.c), bezel: 0.025, depth: 0.03 });
  shipDial(ck, face, -0.55, 0.02, 0.27, (c, w, h, d) => I.azimuthIndicator(c, w, h, d, 0, 'PORT AZIMUTH'));
  shipDial(ck, face, 0, 0.02, 0.27, (c, w, h, d) => I.compassRepeater(c, w, h, d, 'GYRO HEADING'));
  shipDial(ck, face, 0.55, 0.02, 0.27, (c, w, h, d) => I.azimuthIndicator(c, w, h, d, 1, 'STBD AZIMUTH'));
  ck.screen(face, 0.3, 0.2, 1.0, 0.04, { px: 360, hz: 8, draw: I.autopilotPanel, bezel: 0.012 });
  ck.screen(face, 0.3, 0.13, -1.0, 0.05, { px: 360, hz: 4, draw: I.vhfPanel, bezel: 0.012 });

  // Azimuth control heads on pedestals either side of the chair.
  for (const [i, sx] of [[0, -1], [1, 1]]) {
    rbox(ck.static, 0.32, 0.92, 0.36, 0.04, 0x2e3338, sx * 0.55, F, -4.85, { roughness: 0.6, metalness: 0.15 });
    ck.azimuthHead(ck.static, { x: sx * 0.55, y: F + 0.92, z: -4.85, i });
  }

  // Digital repeaters along the top of the front windows.
  const oy = F + 2.42;
  rbox(ck.static, 1.75, 0.2, 0.16, 0.02, 0x1c1e20, 0, oy - 0.1, -5.72);
  const over = ck.frame(0, oy, -5.635, -0.3);
  const reps = [
    ['HEADING', (d) => d.hdg.toFixed(1), '°'],
    ['SPEED', (d) => d.stw.toFixed(1), 'KN'],
    ['DEPTH', (d) => (d.depth > 999 ? '---' : d.depth.toFixed(1)), 'M'],
    ['WIND', (d) => d.tws.toFixed(0), 'KN'],
  ];
  reps.forEach(([label, val, units], k) => ck.screen(over, 0.4, 0.16, (k - 1.5) * 0.42, 0, { px: 320, hz: 6, bezel: false, draw: (c, w, h, d) => I.digitalRepeater(c, w, h, label, val(d), units) }));

  ck.chair(0, F, -3.72, { seat: 0.86, color: 0x24282c, width: 0.62 });
  ck.eye = [0, F + 1.66, -3.95];
  ck.pitch = -0.25;
}

// --- Go-fast --------------------------------------------------------------------------

const SOLE = 1.05;
const LIVORSI = { face: '#f4f2ec', ink: '#111111', needle: '#d8231c', bezel: 'chrome', hubColor: '#222' };

function speedboat(ck) {
  // The dash: a carbon-black brow over a sloped instrument face.
  ck.cabinet([[0.02, SOLE], [0.62, SOLE], [0.62, 1.4], [0.32, 1.77], [0.02, 1.77]], 1.72, 0, 0x121314, { roughness: 0.35, metalness: 0.25 });
  const face = ck.slope([0.62, 1.4], [0.32, 1.77]);
  add(face, new THREE.PlaneGeometry(1.66, face.userData.len - 0.02), mat(0x1a1b1d, { roughness: 0.3, metalness: 0.6 }), { z: 0.001 }); // brushed panel
  const gauge = (x, y, size, o, hz = 20) =>
    ck.screen(face, size, size, x, y, { px: 256, hz, lit: true, bezel: false, draw: (c, W, H, d) => I.dial(c, W, { ...LIVORSI, ...o(d) }) });
  const tach = (i) => (d) => ({ value: Math.abs(d.rpm[i] ?? 0) / 1000, min: 0, max: 7, a0: -130, a1: 130, major: 1, minor: 0.5, labels: 1, zones: [[6.2, 7, '#d8231c', 0.08]], title: `${i ? 'STBD' : 'PORT'} RPM×1000` });
  gauge(0.27, 0.11, 0.115, tach(0));
  gauge(0.44, 0.12, 0.14, (d) => ({ value: d.sog * 1.15078, min: 0, max: 100, a0: -130, a1: 130, major: 10, minor: 5, labels: 20, title: 'MPH', labelSize: 0.15 }));
  gauge(0.61, 0.11, 0.115, tach(1));
  const small = (x, y, o) => gauge(x, y, 0.07, o, 6);
  small(0.17, -0.02, (d) => ({ value: d.fuel, min: 0, max: 1, a0: -60, a1: 60, major: 0.25, labels: 0.5, fmt: (v) => (v === 0 ? 'E' : v === 1 ? 'F' : '½'), title: 'FUEL', zones: [[0, 0.12, '#d8231c', 0.12]], labelSize: 0.22, titleY: 0.5 }));
  small(0.29, -0.04, (d) => ({ value: d.oilPsi, min: 0, max: 100, a0: -60, a1: 60, major: 25, labels: 50, title: 'OIL PSI', labelSize: 0.22, titleY: 0.5 }));
  small(0.59, -0.04, (d) => ({ value: d.waterF, min: 100, max: 250, a0: -60, a1: 60, major: 50, labels: 150, title: 'TEMP °F', zones: [[220, 250, '#d8231c', 0.12]], labelSize: 0.22, titleY: 0.5 }));
  small(0.71, -0.02, (d) => ({ value: d.volts, min: 8, max: 18, a0: -60, a1: 60, major: 2, labels: 4, title: 'VOLTS', labelSize: 0.22, titleY: 0.5 }));

  ck.needsChart = true;
  ck.screen(face, 0.355, 0.222, -0.09, 0.07, { px: 900, hz: 3, draw: (c, w, h, d, k) => I.chartScreen(c, w, h, d, k.chart.c, 'garmin'), bezel: 0.014, depth: 0.03 });
  ck.screen(face, 0.262, 0.164, -0.58, 0.09, { px: 640, hz: 8, draw: (c, w, h, d) => I.engineScreen(c, w, h, d), bezel: 0.014, depth: 0.03 });
  ck.screen(face, 0.56, 0.07, -0.22, -0.155, {
    px: 640,
    hz: 3,
    bezel: 0.006,
    draw: (c, w, h, d) =>
      I.switchPanel(c, w, h, d, [
        ['NAV', (d) => d.lights],
        ['ANCHOR', () => false],
        ['BILGE', (d) => d.fuel >= 0 && d.alarms.some((a) => a.startsWith('Water'))],
        ['BLOWER', (d) => d.engState.some((s) => s === 'starting')],
        ['HORN', () => false],
        ['U/W LTS', (d) => d.underwaterLights],
        ['WIPER', () => false],
        ['TABS', () => true],
      ]),
  });

  // Ritchie-style compass on the brow in front of the helm.
  cyl(ck.static, 0.055, 0.03, 0x111111, 0.44, 1.785, 0.2, 'y', GLOSS, 20);
  const dome = add(ck.static, new THREE.SphereGeometry(0.05, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x223344, roughness: 0.05, metalness: 0.3, transparent: true, opacity: 0.55 }), { x: 0.44, y: 1.8, z: 0.2 });
  dome.userData.noShadow = true;

  ck.wheel(ck.static, { x: 0.44, y: 1.53, z: 0.84, r: 0.17, tilt: 0.55, style: 'sport', turns: 1.25 });
  // Twin throttles in a binnacle outboard of the wheel.
  rbox(ck.static, 0.13, 0.09, 0.16, 0.03, 0x1a1a1a, 0.78, 1.75, 0.24, GLOSS);
  for (const tx of [0.745, 0.815]) ck.lever(ck.static, { x: tx, y: 1.83, z: 0.24, len: 0.17, r: 0.01, knobR: 0.024, knob: 0x0d0d0d, angle: (d) => d.thrCmd * 0.6 });

  ck.eye = [0.44, 2.42, 1.6];
  ck.pitch = -0.32;
}

// --- Yacht ----------------------------------------------------------------------------

const DU = 7.4;

function yacht(ck) {
  const zf = -6.6;
  const zb = -5.75;
  ck.cabinet([[zf, DU], [zb, DU], [zb, DU + 0.82], [zb - 0.25, DU + 0.86], [zf + 0.12, DU + 1.12], [zf, DU + 1.12]], 3.2, 0, 0x16181b, GLOSS);
  box(ck.static, 3.2, 0.03, 0.27, 0x6b4a2e, 0, DU + 0.83, zb - 0.13, GLOSS); // wood desk edge
  const face = ck.slope([zb - 0.25, DU + 0.86], [zf + 0.12, DU + 1.12]);
  add(face, new THREE.PlaneGeometry(3.1, face.userData.len - 0.03), mat(0x0d0e10, { roughness: 0.25, metalness: 0.4 }), { z: 0.001 });

  ck.needsScope = ck.needsChart = true;
  const upright = (x, draw, hz) => {
    const f = ck.frame(x, DU + 1.12, zf + 0.16, 0.3);
    return ck.screen(f, 0.53, 0.3, 0, 0.17, { px: 960, hz, draw, bezel: 0.018, depth: 0.04 });
  };
  upright(-1.08, (c, w, h, d, k) => I.chartScreen(c, w, h, d, k.chart.c), 3);
  upright(0, (c, w, h, d) => I.conningScreen(c, w, h, d), 6);
  upright(1.08, (c, w, h, d, k) => I.radarScreen(c, w, h, d, k.scope.c), 12);
  ck.screen(face, 0.4, 0.25, -1.05, 0.02, { px: 640, hz: 8, draw: (c, w, h, d) => I.engineScreen(c, w, h, d, 'ENGINES · AMS'), bezel: 0.012 });
  ck.screen(face, 0.4, 0.25, 1.05, 0.02, { px: 640, hz: 2, draw: (c, w, h, d, k) => I.echoScreen(c, w, h, d, k.bridge?.depthTrace ?? []), bezel: 0.012 });
  ck.screen(face, 0.3, 0.2, -0.5, 0.04, { px: 360, hz: 8, draw: I.autopilotPanel, bezel: 0.01 });
  ck.screen(face, 0.3, 0.13, 0.5, 0.06, { px: 360, hz: 4, draw: I.vhfPanel, bezel: 0.01 });

  ck.wheel(ck.static, { x: 0, y: DU + 1.06, z: zb + 0.02, r: 0.19, tilt: 0.5, style: 'yacht', turns: 1.5 });
  // Electronic engine levers to starboard, thruster joystick to port.
  rbox(ck.static, 0.16, 0.05, 0.14, 0.02, 0x111111, 0.36, DU + 0.85, zb - 0.1, GLOSS);
  for (const tx of [0.32, 0.4]) ck.lever(ck.static, { x: tx, y: DU + 0.9, z: zb - 0.1, len: 0.14, r: 0.009, knobR: 0.05, ball: false, knob: 0xd8d8d8, angle: (d) => d.thrCmd * 0.55 });
  rbox(ck.static, 0.12, 0.04, 0.12, 0.02, 0x111111, -0.36, DU + 0.85, zb - 0.1, GLOSS);
  const joy = new THREE.Group();
  joy.position.set(-0.36, DU + 0.89, zb - 0.1);
  joy.userData.noMerge = true;
  ck.static.add(joy);
  cyl(joy, 0.012, 0.08, 0x222222, 0, 0.04, 0, 'y', STEEL, 8);
  sphere(joy, 0.028, 0x111111, 0, 0.09, 0, GLOSS);
  ck.move((d) => (joy.rotation.z = -d.thruster * 0.4));

  ck.chair(0, DU, -4.6, { seat: 0.72, color: 0xe8e0d0, width: 0.66 });
  ck.eye = [0, DU + 1.5, -4.85];
  ck.pitch = -0.25;
}

export const LAYOUTS = {
  tug,
  tanker: (ck) => shipBridge(ck, { F: 21 + 6 * 3.02, zFront: 84 - 0.8 }),
  container: (ck) => shipBridge(ck, { F: 19 + 7 * 3.02, zFront: 45 - 0.8, thruster: true }),
  speedboat,
  yacht,
};
