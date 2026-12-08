import * as THREE from 'three';
import GUI from 'three/addons/libs/lil-gui.module.min.js';
import { Ocean } from './ocean.js';
import { SkySystem } from './sky.js';
import { FlyControls } from './controls.js';
import { Buoys } from './buoys.js';
import { CameraRig } from './camera-rig.js';
import { Vessel } from './vessels/vessel.js';
import { TICK } from './sim/vessel-sim.js';
import { FLEET } from './vessels/fleet.js';
import { collideStatic, collidePair } from './world/collision.js';
import { Land } from './world/land.js';
import { Buildings } from './world/buildings.js';
import { CoastShelter } from './world/shelter.js';
import { CHANNEL_BUOYS, SPAWNS, zoneAt } from './world/places.js';
import { unproject, formatLatLon, NM } from './world/geo.js';
import { Minimap } from './ui/minimap.js';
import { Menu } from './ui/menu.js';
import { Bridge } from './ui/bridge.js';
import { loadSettings, saveSettings } from './ui/settings.js';
import './ui/ui.css';
import { WakeSim } from './water/wakesim.js';
import { Spray } from './water/spray.js';
import { addWaterMask } from './water/mask.js';
import { UnderwaterView } from './water/underwater.js';
import { BowWaves } from './water/bowwave.js';
import { AdaptiveResolution } from './quality.js';
import { MISSIONS } from './missions/index.js';
import { MissionUI } from './ui/missions.js';
import { PierView } from './world/piers.js';
import { Ropes } from './world/ropes.js';
import { Traffic, TRAFFIC_TYPES } from './sim/traffic.js';
import { STATUS } from './sim/colregs.js';
import { ROUTES, inChannel } from './world/traffic-routes.js';
import { TrafficView } from './world/traffic-view.js';
import { Horn } from './ui/bridge.js';
import { chartedDepth } from './world/channels.js';
import { Weather, STORIES, heightScaleFor } from './sim/weather.js';
import { angleTo } from './sim/colregs.js';
import { WeatherView, daylightFor } from './world/weather-view.js';
import { NightSky } from './world/night-sky.js';
import { FleetLights } from './world/nav-glow.js';
import { WeatherPage, loadWeatherPrefs, nowLine } from './ui/weather-page.js';
import { SoundSystem } from './audio/sound.js';
import { RadioChatter } from './audio/radio.js';
import { VHF_CHANNELS, TELEGRAPH } from './sim/systems.js';
import { GamepadInput } from './ui/gamepad.js';
import { Career, UNLOCKS } from './game/career.js';
import { snapshot, restore, writeSave, readSave, deleteSave, listSaves } from './game/saves.js';
import { renderCareer } from './ui/career-page.js';

const KT = 0.514444; // m/s per knot

// --- Renderer, scene, camera -------------------------------------------------

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
// Drops the pixel count when frames run late, and raises it again when there
// is room (see quality.js).
const resolution = new AdaptiveResolution(renderer);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.5;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 100000);
camera.position.set(0, 6, 0);

// Floating origin: the true world position of the scene's (0,0,0). When the
// camera strays more than REBASE metres away, everything shifts back so
// the GPU always works with small, precise numbers.
const origin = { x: 0, z: 0 };
const REBASE = 1000;

// --- World ---------------------------------------------------------------------

const sky = new SkySystem(renderer, scene);
const ocean = new Ocean(sky.envMap);
ocean.setRenderer(renderer); // the FFT waves are worked out on the GPU
scene.add(ocean.mesh);
// South Florida weather: the trade wind blows from the east-southeast most of
// the year, and the Atlantic swell rolls in from the east.
ocean.setParams({ windFrom: 110, swellFrom: 85 });
// Draw the water after land and hulls so pixels hidden behind them skip the
// (expensive) water shader.
ocean.mesh.renderOrder = 1;

// Everything painted reflects the sky (image-based light from the same cube
// map the water uses), and the sun casts shadows on and around the boat
// you are driving.
scene.environment = sky.envMap;
scene.environmentIntensity = 0.55;
const sun = new THREE.DirectionalLight(0xffffff, 1);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0003;
scene.add(sun.target);
const hemi = new THREE.HemisphereLight(0x9cc4ff, 0x0a2a3a, 0.6);
scene.add(sun, hemi);

// Haze over land and buildings (the water and sky do their own). It closes
// in at the draw distance, so land fades out there instead of popping.
scene.fog = new THREE.Fog(0x8fa6b8, 4000, 8000);

// South Florida and the Bahamas at true scale (see world/geo.js): flat land
// for now, plain buildings, and wave shelter from the coastline.
const land = new Land(scene);
const buildings = new Buildings(scene, land);
const shelter = new CoastShelter(land, ocean);
const buoys = new Buoys(scene, ocean, CHANNEL_BUOYS);
let waypoint = null;

const controls = new FlyControls(camera, renderer.domElement);
controls.enabled = false;
const rig = new CameraRig(camera, renderer.domElement);

// --- Fleet ---------------------------------------------------------------------

/** Nearest spot to (x, z) with clear water round a hull of length L. */
function clearWater(x, z, L) {
  const ok = (px, pz) => !land.isLand(px, pz) && land.distanceToCoast(px, pz, L) >= L * 0.6;
  if (ok(x, z)) return { x, z };
  for (let r = 25; r < 4000; r += 25) {
    for (let a = 0; a < 16; a++) {
      const px = x + Math.cos((a / 16) * Math.PI * 2) * r;
      const pz = z + Math.sin((a / 16) * Math.PI * 2) * r;
      if (ok(px, pz)) return { x: px, z: pz };
    }
  }
  return { x, z };
}

// Hulls seen through clear water (drawn on their own first, see underwater.js).
const underwater = new UnderwaterView();

const vessels = FLEET.map((def) => {
  const v = new Vessel(def, ocean);
  const spot = SPAWNS[def.id] ?? def.spawn;
  const berth = { ...clearWater(spot.x, spot.z, def.hull.L), heading: spot.heading };
  v.place(berth.x, berth.z, berth.heading);
  v.impact = 0;
  scene.add(v.body, v.wake.mesh);
  addWaterMask(v);
  underwater.add(v.body);
  return v;
});
let active = vessels[0];
// Every hull can feel every other one passing close (sim/shallow.js).
for (const v of vessels) v.neighbours = vessels;

// --- AI traffic -------------------------------------------------------------------
// Ships and boats on the lanes round you, keeping the Rules of the Road
// (sim/traffic.js, sim/colregs.js). Cheap: a point model each, thinking
// once a second, drawn as one instanced mesh per kind of ship.

const traffic = new Traffic({
  routes: ROUTES,
  inChannel,
  env: {
    isClear: (x, z, r) => !land.isLand(x, z) && land.distanceToCoast(x, z, r) >= r && !nearPier(x, z, r),
    depth: (x, z) => ocean.depthAt(x, z), // charted: the sea bed and the dredged channels
  },
});
const trafficView = new TrafficView(scene, ocean, TRAFFIC_TYPES);
const trafficHorn = new Horn();

// --- Sound -----------------------------------------------------------------------
// Engines, water, slamming, wind and the VHF (audio/sound.js). Browsers only
// let sound start after a key press or a click.
const sound = new SoundSystem();
const radioChatter = new RadioChatter();
let radioCh = -1;
const wakeSound = () => sound.start();
window.addEventListener('keydown', wakeSound);
window.addEventListener('pointerdown', wakeSound);
function radioUpdate(dt) {
  const r = active.systems.radio;
  if (r.ch !== radioCh) {
    if (radioCh >= 0) sound.beep();
    radioCh = r.ch;
  }
  const ch = VHF_CHANNELS[r.ch][0];
  const msg = radioChatter.update(dt, ch, r.dual);
  if (!msg) return;
  sound.radio(msg.seconds, { loud: msg.quiet ? 0.5 : 1 });
  if (msg.text) missionUI.toast(`<b>VHF ${msg.ch}</b> ${msg.text}`);
}
function nearPier(x, z, r) {
  for (const ob of pierObstacles) {
    if (x < ob.minX - r || x > ob.maxX + r || z < ob.minZ - r || z > ob.maxZ + r) continue;
    const dx = ob.bx - ob.ax;
    const dz = ob.bz - ob.az;
    const l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.min(Math.max(((x - ob.ax) * dx + (z - ob.az) * dz) / l2, 0), 1) : 0;
    if (Math.hypot(ob.ax + dx * t - x, ob.az + dz * t - z) < ob.r + r) return true;
  }
  return false;
}

/** Your boats as the AI sees them: where, how fast, and their status under Rule 18. */
const _others = FLEET.map((def) => ({ id: `you:${def.id}`, name: def.name, L: def.hull.L, B: def.hull.B }));
function trafficTargets() {
  vessels.forEach((v, i) => {
    const o = _others[i];
    o.x = v.pos.x;
    o.z = v.pos.z;
    o.vx = v.vel.x;
    o.vz = v.vel.z;
    o.hdg = v.heading;
    o.status = v.systems.anchor.state !== 'up' ? STATUS.anchored : STATUS.power;
    if (mission?.ship === v) o.status = STATUS.nuc; // the dead ship in the tow
    if (mission?.towline && !mission.towline.parted && mission.v === v) o.status = STATUS.ram; // the tug, towing
  });
  return _others;
}

/** Your boat against the traffic: the impulse shared by their masses. */
const _cap = { kind: 'ship' };
const _vel0 = new THREE.Vector3();
const _om0 = new THREE.Vector3();
function collideTraffic(v) {
  let impact = 0;
  for (const s of traffic.ships) {
    const R = v.radius + s.T.L / 2;
    if (Math.abs(s.pos.x - v.pos.x) > R || Math.abs(s.pos.z - v.pos.z) > R) continue;
    traffic.capsule(s, _cap);
    const px = v.pos.x;
    const pz = v.pos.z;
    _vel0.copy(v.vel);
    _om0.copy(v.omega);
    // Solved in her frame (she is moving), as if she could not be moved...
    v.vel.x -= s.vel.x;
    v.vel.z -= s.vel.z;
    const hit = collideStatic(v, [_cap]);
    v.vel.x += s.vel.x;
    v.vel.z += s.vel.z;
    if (v.pos.x === px && v.pos.z === pz && !hit) continue;
    // ...then shared out by mass: a sportfisher gives, a tanker does not.
    const mt = s.T.L * s.T.B * s.T.draft * 1025 * 0.65;
    const k = mt / (mt + v.mass);
    const dx = v.pos.x - px;
    const dz = v.pos.z - pz;
    v.pos.x = px + dx * k;
    v.pos.z = pz + dz * k;
    s.pos.x -= dx * (1 - k);
    s.pos.z -= dz * (1 - k);
    v.vel.lerpVectors(_vel0, v.vel, k);
    v.omega.lerpVectors(_om0, v.omega, k);
    if (hit > 0.2) traffic.struck(s, { id: `you:${v.def.id}`, name: v.def.name });
    impact = Math.max(impact, hit);
  }
  return impact;
}

/** Sound signals and contacts from the traffic: heard if you are near. */
function trafficEvents() {
  for (const e of traffic.events) {
    const d = Math.hypot(e.ship.pos.x - active.pos.x, e.ship.pos.z - active.pos.z);
    if (e.kind === 'contact') {
      if (e.target?.id === `you:${active.def.id}` || d < 1500) missionUI.toast(`<b>Contact</b> with ${e.ship.def.name}`);
      continue;
    }
    if (d > 3700) continue; // a ship's whistle carries about two miles
    if (e.kind === 'fog') {
      fogSignal(e, d);
      continue;
    }
    const toYou = e.target?.id === `you:${active.def.id}`;
    if (toYou || d < 1800) missionUI.toast(`<b>${e.ship.name}</b>: ${e.text}${toYou ? '' : ` <span class="dim">(to ${e.target.name})</span>`}`);
    // Ships talk on 13 as well as sounding their whistle.
    const r = active.systems.radio;
    if (toYou && VHF_CHANNELS[r.ch][0] === '13') sound.radio(2.5);
    // The whistle: deep for a ship, higher for a small boat; a short blast is one second.
    const f = e.ship.T.L > 150 ? 70 : e.ship.T.L > 60 ? 110 : 330;
    const vol = 0.2 * Math.max(0.1, 1 - d / 3700);
    e.blasts.forEach((len, i) => {
      setTimeout(() => trafficHorn.start(f, vol), i * 2000);
      setTimeout(() => trafficHorn.stop(), i * 2000 + len * 1000);
    });
  }
  traffic.events.length = 0;
}

// Water that reacts to the boat you're driving: a GPU wave simulation round it
// (bow waves, the V-shaped wake, foam) plus spray thrown off every hull nearby.
const wakeSim = new WakeSim(renderer);
const spray = new Spray(scene, ocean);
const bowWaves = new BowWaves(scene, ocean);
bowWaves.spray = spray; // the bow wave's crest throws spray as it tumbles
bowWaves.wakeSim = wakeSim; // and slams leave white water on the sea
let wakeWasOn = true; // to restart the wake simulation cleanly after it was off


// --- Weather ---------------------------------------------------------------------
// The day goes on and the weather changes (sim/weather.js): the wind builds
// and veers, squalls drift through, fog closes in. The boats feel the wind
// where they are at once; the waves follow a wind averaged over a quarter of
// an hour, and the FFT sea is rebuilt in small steps as it changes (its tile
// size stays put, so the waves grow rather than jump). Drawn by
// world/weather-view.js (fog veil, rain, squall shafts), world/night-sky.js
// (stars, moon) and the lights in world/nav-glow.js.
const weatherPrefs = loadWeatherPrefs();
const weather = new Weather({ story: weatherPrefs.story, startHour: weatherPrefs.startHour, seed: (Date.now() / 1000) | 0 });
let clockRate = Number(weatherPrefs.clock);
const weatherView = new WeatherView(scene, sky.envScene);
const nightSky = new NightSky(scene);
const fleetLights = new FleetLights(scene, vessels);
const lightDir = new THREE.Vector3().copy(sky.sunDir); // the sun by day, the moon by night
const _sunCol = new THREE.Color();
const CLEAR_WX = { windSpeed: 0, windFrom: 0, rain: 0, visibility: 30000, fogVis: Infinity, clouds: 0, squall: 0 };
let wxLocal = { ...CLEAR_WX }; // the weather where you are
let wxLight = 1; // daylight after cloud, 0..1
let wxNight = 0; // for the lights: 0 day .. 1 night (or thick weather)
let seaBuilt = null; // the sea the waves were last built for
let seaBuiltAt = -1e9;
let skyFull = { hour: -99, clouds: -1 }; // the sky last fully rebuilt for
let wxClock = 0; // real seconds, to pace the rebuilds
let wxDriving = false; // the weather drove the sea last frame
let lightsTold = false;
const _wxAt = {};
ocean.forecast = () => (weatherDriving() ? weather.forecast() : null); // read out on the VHF's WX channel
traffic.env.visibility = (x, z) => (weatherDriving() ? weather.at(x, z, _wxAt).visibility : Infinity);

function weatherDriving() {
  return weatherPrefs.mode === 'changing' && !missionRunning();
}
const hourDiff = (a, b) => ((((a - b + 12) % 24) + 24) % 24) - 12;
// Crests sharpen as the wind rises (the presets' values in between).
const chopFor = (kts) => (kts < 18 ? 0.4 + ((kts - 4) / 14) * 0.35 : Math.min(0.95, 0.75 + ((kts - 18) / 32) * 0.2));

/** Once a frame: the clock, the weather, and the sea, sky and light it makes. */
function weatherTick(dt, focus) {
  wxClock += dt;
  const wdt = dt * clockRate;
  const driving = weatherDriving();
  if (driving) {
    weather.update(wdt, focus);
    wxLocal = weather.local;
    // The wind the boats feel, at once.
    ocean.params.windSpeed = wxLocal.windSpeed;
    ocean.params.windFrom = wxLocal.windFrom;
    // The waves: rebuilt when the sea's wind has moved on, at most every 20 s.
    const s = weather.sea;
    const moved =
      !seaBuilt ||
      !wxDriving ||
      Math.abs(s.windSpeed - seaBuilt.windSpeed) > 0.75 ||
      Math.abs(angleTo(s.windFrom, seaBuilt.windFrom)) > 8 ||
      Math.abs(s.swellHeight - seaBuilt.swellHeight) > 0.15 ||
      Math.abs(angleTo(s.swellFrom, seaBuilt.swellFrom)) > 10;
    if (moved && (!seaBuilt || !wxDriving || wxClock - seaBuiltAt > 20)) {
      const kts = s.windSpeed / KT;
      const sea = { windSpeed: s.windSpeed, windFrom: s.windFrom, heightScale: heightScaleFor(kts), choppiness: chopFor(kts), swellHeight: s.swellHeight, swellPeriod: s.swellPeriod, swellFrom: s.swellFrom, foam: 1 };
      ocean.setParams({ ...sea, tile: weather.tile });
      ocean.params.windSpeed = wxLocal.windSpeed;
      ocean.params.windFrom = wxLocal.windFrom;
      seaBuilt = { ...s };
      seaBuiltAt = wxClock;
      // Keep the sliders telling the truth.
      Object.assign(ui, { windKts: kts, windFrom: s.windFrom, heightScale: sea.heightScale, choppiness: sea.choppiness, swellHeight: s.swellHeight, swellPeriod: s.swellPeriod, swellFrom: s.swellFrom });
      gui.controllersRecursive().forEach((c) => c.updateDisplay());
    }
    // A squall's gusts whiten the crests long before they raise the sea.
    const gust = wxLocal.windSpeed / Math.max(seaBuilt.windSpeed, 1);
    ocean.uniforms.uFoamAmount.value = THREE.MathUtils.clamp(gust * gust, 0.7, 2.5);
  } else {
    // Fixed weather: only the time of day moves on.
    weather.startHour = (weather.startHour + wdt / 3600) % 24;
    if (wxDriving) {
      // Back in your hands (or a mission's): the sliders' sea again.
      delete ocean.params.tile;
      pushSea();
      ocean.uniforms.uFoamAmount.value = ocean.params.foam;
    }
    wxLocal = { ...CLEAR_WX, windSpeed: ocean.params.windSpeed, windFrom: ocean.params.windFrom, clouds: ui.clouds };
  }
  wxDriving = driving;

  // The sky: a step at a time, and all of it (with the boats' lighting)
  // when the sun has moved a few degrees or the cloud has changed.
  const hour = weather.hour;
  ui.timeOfDay = hour;
  const clouds = driving ? wxLocal.clouds : ui.clouds;
  if (Math.abs(hourDiff(hour, sky.params.timeOfDay)) > 0.02 || Math.abs(clouds - sky.params.clouds) > 0.01) {
    const full = Math.abs(hourDiff(hour, skyFull.hour)) > 0.25 || Math.abs(clouds - skyFull.clouds) > 0.08;
    sky.setParams({ timeOfDay: hour, clouds }, !full);
    if (full) skyFull = { hour, clouds };
  }
  nightSky.update(dt, hour, sky.sunDir, clouds, camera);
  wxLight = daylightFor(sky.sunDir.y, clouds);
  wxNight = Math.max(1 - THREE.MathUtils.smoothstep(wxLight, 0.04, 0.45), wxLocal.visibility < 1000 ? 0.5 : 0);
  applySun();
  // Eyes get used to the dark.
  renderer.toneMappingExposure = ui.exposure * (1 + 0.7 * nightSky.dark);

  // Fog over the land and boats, and on the water.
  const D = settings.drawKm * 1000;
  const V = wxLocal.visibility;
  const far = Math.min(D, V * 1.15);
  scene.fog.far = far;
  scene.fog.near = 0.45 * far * Math.min(1, far / D) ** 2;
  ocean.uniforms.uFogDensity.value = Math.max(4.5e-5, 2.33 / V);

  // Lights: the other boats' crews switch theirs on; you are reminded.
  for (const v of vessels) if (v !== active) v.systems.lights = wxNight > 0.3;
  if (wxNight > 0.5 && !active.systems.lights && !lightsTold) {
    lightsTold = true;
    missionUI.toast('Sunset or thick weather: show your navigation lights (N) - Rule 20');
  }
  if (wxNight < 0.2) lightsTold = false;
}

/** Choices from the Weather page. */
function applyWeather(p) {
  Object.assign(weatherPrefs, p);
  clockRate = Number(p.clock);
  if (p.mode === 'changing') {
    weather.reset(p.story, p.startHour, (Math.random() * 1e6) | 0);
    seaBuilt = null;
    skyFull.hour = -99;
  }
  redraw = true;
}
const weatherPage = new WeatherPage({
  prefs: weatherPrefs,
  onApply: applyWeather,
  onClock: (r) => {
    clockRate = r;
    weatherPrefs.clock = String(r);
  },
  now: () => ({
    line: nowLine(wxLocal, weather.hour, weatherPrefs.mode === 'fixed' ? 'Fixed weather' : STORIES[weather.storyId].label),
    forecast: weatherPrefs.mode === 'fixed' ? 'Fixed weather: none.' : weather.forecast(),
  }),
});

/** Rule 35: a ship's fog signal, heard (and placed by ear) if not seen. */
function fogSignal(e, d) {
  if (d < 3000 && d > wxLocal.visibility) {
    const brg = Math.round(((Math.atan2(e.ship.pos.x - active.pos.x, -(e.ship.pos.z - active.pos.z)) * 180) / Math.PI + 360) % 360);
    missionUI.toast(`<b>Fog signal</b> about ${String(brg).padStart(3, '0')}°: ${e.text}`);
  }
  const f = e.ship.T.L > 150 ? 70 : e.ship.T.L > 60 ? 110 : 330;
  const vol = 0.2 * Math.max(0.1, 1 - d / 3700);
  let t = 0;
  for (const len of e.blasts) {
    const at = t;
    setTimeout(() => trafficHorn.start(f, vol), at * 1000);
    setTimeout(() => trafficHorn.stop(), (at + len) * 1000);
    t += len + 1;
  }
}
queueMicrotask(() => Object.assign(window.sim, { weather, weatherView, nightSky, fleetLights, applyWeather }));

let shadowFor = null;
function placeSun() {
  const v = active;
  const L = v.def.hull.L;
  if (shadowFor !== v) {
    shadowFor = v;
    const ext = L * 0.62 + 6;
    const cam = sun.shadow.camera;
    cam.left = cam.bottom = -ext;
    cam.right = cam.top = ext;
    cam.near = 1;
    cam.far = L * 4 + 200;
    cam.updateProjectionMatrix();
    sun.shadow.normalBias = ((2 * ext) / 2048) * 1.5;
  }
  sun.target.position.copy(v.body.position);
  sun.position.copy(v.body.position).addScaledVector(lightDir, L * 2 + 100);
}

const CAMERA_MODES = ['chase', 'bridge', 'free'];
function setCameraMode(mode) {
  rig.mode = mode;
  rig.enabled = mode !== 'free';
  controls.enabled = mode === 'free';
  if (mode === 'free') controls.syncFromCamera();
  rig.reset();
  view.camera = mode;
  gui?.controllersRecursive().forEach((c) => c.updateDisplay());
}
function selectVessel(i, force = false) {
  // Career: boats not yet earned stay locked (missions hand you theirs).
  if (!force && !career.boatUnlocked(vessels[i].def.id)) {
    missionUI.toast(`<b>${vessels[i].def.name}</b> is locked: ${UNLOCKS.boats[vessels[i].def.id]?.how ?? ''} (Esc, Career)`);
    view.vessel = active.def.name;
    gui?.controllersRecursive().forEach((c) => c.updateDisplay());
    return;
  }
  active = vessels[i];
  view.vessel = active.def.name;
  if (rig.mode === 'free') setCameraMode('chase');
  rig.reset();
  gui?.controllersRecursive().forEach((c) => c.updateDisplay());
}

// Helm: W/S throttle, A/D steer, X centre, Z stop, 1-5 boats, V camera.
const keys = new Set();
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  // A briefing or debrief is up: use its buttons (Enter or the pad's A
  // takes the main one, the pad's B goes back to the list).
  if (missionUI.cardOpen) {
    if (!e.repeat && (e.code === 'Enter' || e.code === 'KeyH')) missionUI.card.querySelector('.go')?.click();
    if (!e.repeat && e.code === 'KeyZ') missionUI.card.querySelector('[data-act="menu"]')?.click();
    return;
  }
  if (e.code === 'Escape' || e.code === 'KeyP') {
    menu.toggle();
    return;
  }
  if (e.code === 'KeyM') {
    menu.toggle('map');
    return;
  }
  if (menu.isOpen) return;
  // Bridge console keys: horn, thruster, autopilot, anchor, lights, telegraph...
  if (bridge.key(e, true, rig.mode)) return;
  keys.add(e.code);
  const n = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'].indexOf(e.code);
  if (n >= 0 && n < vessels.length) {
    if (missionRunning()) missionUI.toast('On a mission: finish it or abandon it (Esc, Missions) to change boats');
    else selectVessel(n);
  }
  if (e.code === 'KeyL' && missionRunning()) mission.action('lines', missionWorld);
  if (e.code === 'KeyV') setCameraMode(CAMERA_MODES[(CAMERA_MODES.indexOf(rig.mode) + 1) % CAMERA_MODES.length]);
  if (rig.mode === 'free') return;
  if (e.code === 'KeyZ') active.throttleCmd = 0;
  if (e.code === 'KeyX') active.systems.ap.mode = 'off';
  if (e.code === 'KeyX') active.steerCmd = 0;
  if (e.code === 'KeyR') active.reset();
});
window.addEventListener('keyup', (e) => {
  keys.delete(e.code);
  bridge.key(e, false, rig.mode);
});
window.addEventListener('blur', () => {
  keys.clear();
  bridge.horn.stop();
  for (const v of vessels) v.systems.thrusterCmd = 0;
});

// Gamepads and wheels (ui/gamepad.js): the buttons press keys, the sticks,
// triggers, wheel and lever are read here each frame.
const career = new Career();
const gamepad = new GamepadInput({
  key: (code, down) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code })),
  onChange: () => menu?.isOpen && menu.tab === 'controls' && menu.show('controls'),
});
let padIn = { steer: null, throttle: null, look: null, any: false };
let padSteerPrev = null;
let padLeverPrev = null;
let padTrig = 0;
function padHelm(dt) {
  if (!padIn.any) return;
  const v = active;
  const sys = v.systems;
  if (padIn.look) {
    if (rig.mode === 'bridge') {
      rig.lookYaw -= padIn.look.x * 1.8 * dt;
      rig.lookPitch = THREE.MathUtils.clamp(rig.lookPitch - padIn.look.y * 1.2 * dt, -1.2, 1.2);
    } else {
      rig.orbitYaw -= padIn.look.x * 2.2 * dt;
      rig.orbitPitch = THREE.MathUtils.clamp(rig.orbitPitch + padIn.look.y * 1.2 * dt, -0.05, 1.4);
    }
  }
  // The wheel: where the stick (or the wheel) is, the helm is. It only
  // takes over when it moves, so the keys and the autopilot still work.
  if (padIn.steer != null) {
    const moved = padSteerPrev == null || Math.abs(padIn.steer - padSteerPrev) > 0.01;
    if (Math.abs(padIn.steer) > 0.02 && sys.ap.mode !== 'off') {
      sys.ap.mode = 'off';
      sys.flash('Autopilot off - hand steering');
    }
    if (moved || Math.abs(padIn.steer) > 0.02) v.steerCmd = padIn.steer;
    padSteerPrev = padIn.steer;
  }
  const t = padIn.throttle;
  if (!t) return;
  if (t.set != null) {
    // A lever: ships go to the nearest telegraph order.
    if (padLeverPrev == null || Math.abs(t.set - padLeverPrev) > 0.01) {
      if (sys.telegraph) {
        let best = 0;
        TELEGRAPH.forEach(([, f], i) => Math.abs(f - t.set) < Math.abs(TELEGRAPH[best][1] - t.set) && (best = i));
        if (best !== sys.order) sys.setOrder(best);
      } else v.throttleCmd = t.set;
      padLeverPrev = t.set;
    }
  } else if (t.rate != null) {
    if (sys.telegraph) {
      // One order per pull of a trigger.
      const st = t.rate > 0.6 ? 1 : t.rate < -0.6 ? -1 : 0;
      if (st && st !== padTrig) sys.stepOrder(st);
      padTrig = st;
    } else if (Math.abs(t.rate) > 0.05) {
      const tRate = v.def.physics.autoCenter ? 0.8 : 0.4;
      v.throttleCmd = THREE.MathUtils.clamp(v.throttleCmd + t.rate * tRate * dt, -1, 1);
    }
  }
}

function helm(dt) {
  if (rig.mode === 'free') return;
  const v = active;
  const p = v.def.physics;
  const sys = v.systems;
  // Ships take engine orders on the telegraph (W/S step it, see bridge.js).
  if (!sys.telegraph) {
    const tRate = p.autoCenter ? 0.8 : 0.4;
    if (keys.has('KeyW')) v.throttleCmd = Math.min(1, v.throttleCmd + tRate * dt);
    if (keys.has('KeyS')) v.throttleCmd = Math.max(-1, v.throttleCmd - tRate * dt);
    // Snap through zero so stopping the engine is easy.
    if (!keys.has('KeyW') && !keys.has('KeyS') && Math.abs(v.throttleCmd) < 0.03) v.throttleCmd = 0;
  }
  const left = keys.has('KeyA');
  const right = keys.has('KeyD');
  // Taking the wheel switches the autopilot off.
  if ((left || right) && sys.ap.mode !== 'off') {
    sys.ap.mode = 'off';
    sys.flash('Autopilot off - hand steering');
  }
  const sRate = p.autoCenter ? 2.5 : 0.8;
  if (left) v.steerCmd = Math.max(-1, v.steerCmd - sRate * dt);
  if (right) v.steerCmd = Math.min(1, v.steerCmd + sRate * dt);
  if (p.autoCenter && !left && !right && !sys.helmHeld && sys.ap.mode === 'off') v.steerCmd *= Math.exp(-dt * 6);
  padHelm(dt); // after the keys, so a stick held over isn't centred by them
}

function applySun() {
  // By day the sun, dimmed under cloud; at night the moon (its glitter path
  // on the water, a little cold light).
  const sy = sky.sunDir.y;
  const clouds = sky.params.clouds;
  const dim = 1 - 0.6 * clouds * clouds;
  const moon = nightSky.moonLight;
  if (sy > -0.03) {
    lightDir.copy(sky.sunDir);
    ocean.setSun(sky.sunDir, _sunCol.copy(sky.sunColor).multiplyScalar(dim));
    sun.color.copy(sky.sunColor).multiplyScalar(1 / 9);
    sun.intensity = 6 * dim;
  } else {
    lightDir.copy(nightSky.moonDir);
    ocean.setSun(nightSky.moonDir, _sunCol.setRGB(0.6, 0.65, 0.78).multiplyScalar(0.14 * moon));
    sun.color.setRGB(0.55, 0.62, 0.8);
    sun.intensity = 0.5 * moon;
  }
  hemi.intensity = 0.06 + 0.19 * THREE.MathUtils.smoothstep(sy, -0.1, 0.1) + 1.2 * THREE.MathUtils.clamp(sy * 3, 0, 1) * (1 - 0.3 * clouds) + 0.1 * moon;
}
applySun();

// --- Settings panel --------------------------------------------------------------

const ui = {
  windKts: ocean.params.windSpeed / KT,
  windFrom: ocean.params.windFrom,
  heightScale: ocean.params.heightScale,
  choppiness: ocean.params.choppiness,
  swellHeight: ocean.params.swellHeight,
  swellPeriod: ocean.params.swellPeriod,
  swellFrom: ocean.params.swellFrom,
  foam: ocean.params.foam,
  timeOfDay: sky.params.timeOfDay,
  clouds: sky.params.clouds,
  haze: sky.params.turbidity,
  exposure: renderer.toneMappingExposure,
  buoys: true,
  wireframe: false,
};
const view = { vessel: FLEET[0].name, camera: 'chase' };

const pushSea = () =>
  ocean.setParams({
    windSpeed: ui.windKts * KT,
    windFrom: ui.windFrom,
    heightScale: ui.heightScale,
    choppiness: ui.choppiness,
    swellHeight: ui.swellHeight,
    swellPeriod: ui.swellPeriod,
    swellFrom: ui.swellFrom,
    foam: ui.foam,
  });
const pushSky = () => {
  sky.setParams({ timeOfDay: ui.timeOfDay, clouds: ui.clouds, turbidity: ui.haze });
  applySun();
};

const gui = new GUI({ title: 'Ship Sim' });
gui
  .add(view, 'vessel', FLEET.map((d) => d.name))
  .name('Vessel')
  .onChange((name) => selectVessel(FLEET.findIndex((d) => d.name === name)));
gui.add(view, 'camera', CAMERA_MODES).name('Camera').onChange(setCameraMode);
const fSea = gui.addFolder('Sea state');
fSea.close();
fSea.add(ui, 'windKts', 0, 60, 0.5).name('Wind (kt)').onChange(pushSea);
fSea.add(ui, 'windFrom', 0, 359, 1).name('Wind from (°)').onChange(pushSea);
fSea.add(ui, 'heightScale', 0, 2.5, 0.05).name('Wave height ×').onChange(pushSea);
fSea.add(ui, 'choppiness', 0, 1, 0.01).name('Choppiness').onChange(pushSea);
fSea.add(ui, 'foam', 0, 2, 0.05).name('Whitecaps').onChange(pushSea);
const fSwell = gui.addFolder('Swell').close();
fSwell.add(ui, 'swellHeight', 0, 6, 0.1).name('Height (m)').onChange(pushSea);
fSwell.add(ui, 'swellPeriod', 4, 20, 0.5).name('Period (s)').onChange(pushSea);
fSwell.add(ui, 'swellFrom', 0, 359, 1).name('From (°)').onChange(pushSea);
const fSky = gui.addFolder('Sky').close();
fSky.add(ui, 'timeOfDay', 0, 23.99, 0.05).name('Time of day').onChange(pushSky);
fSky.add(ui, 'clouds', 0, 1, 0.01).name('Clouds').onChange(pushSky);
fSky.add(ui, 'haze', 1, 10, 0.1).name('Haze').onChange(pushSky);
fSky.add(ui, 'exposure', 0.1, 1.2, 0.01).name('Exposure').onChange((v) => (renderer.toneMappingExposure = v));
const fDebug = gui.addFolder('Debug').close();
fDebug.add(ui, 'buoys').name('Buoys').onChange((v) => (buoys.group.visible = v));
fDebug.add(ui, 'wireframe').name('Wireframe').onChange((v) => (ocean.material.wireframe = v));

// Fully developed seas are rare; heightScale < 1 brings the bigger presets
// in line with typical open-ocean heights for their Beaufort force.
const presets = {
  Calm: { windKts: 4, heightScale: 1, choppiness: 0.4, swellHeight: 0.6, swellPeriod: 12, clouds: 0.15, haze: 2.5 },
  Moderate: { windKts: 18, heightScale: 1, choppiness: 0.75, swellHeight: 1.2, swellPeriod: 11, clouds: 0.35, haze: 3 },
  Rough: { windKts: 30, heightScale: 0.85, choppiness: 0.85, swellHeight: 2.5, swellPeriod: 12, clouds: 0.6, haze: 4 },
  Storm: { windKts: 50, heightScale: 0.7, choppiness: 0.95, swellHeight: 3, swellPeriod: 14, clouds: 0.9, haze: 7 },
};
const presetUi = { preset: 'Moderate' };
gui
  .add(presetUi, 'preset', Object.keys(presets))
  .name('Preset')
  .onChange((name) => {
    Object.assign(ui, presets[name]);
    gui.controllersRecursive().forEach((c) => c.updateDisplay());
    pushSea();
    pushSky();
  });

// The clock follows the time slider; moving a sea or sky slider takes the
// weather into your own hands (back to changing on the Weather page).
gui.onChange((e) => {
  if (e.property === 'timeOfDay') weather.setHour(e.value);
});
gui.onFinishChange((e) => {
  const mine = ['windKts', 'windFrom', 'heightScale', 'choppiness', 'foam', 'swellHeight', 'swellPeriod', 'swellFrom', 'clouds', 'haze', 'preset'];
  if (mine.includes(e.property) && weatherPrefs.mode === 'changing') {
    applyWeather({ mode: 'fixed' });
    weatherPage.p.mode = 'fixed';
    missionUI.toast('Weather fixed at your settings - Esc, Weather to let it change again');
  }
});

// --- Graphics settings, pause menu, minimap ------------------------------------

const settings = loadSettings();
const AUTO_MIN = resolution.min;
let paused = false;
let redraw = true; // render once more while paused

function applySettings(s) {
  // Draw distance: land and buildings beyond it are skipped, haze closes in.
  const D = s.drawKm * 1000;
  scene.fog.near = D * 0.45;
  scene.fog.far = D;
  // Resolution: automatic, or a fixed share of the screen's pixels.
  if (s.resolution === 'auto') {
    resolution.min = AUTO_MIN;
    resolution.setEnabled(true);
  } else {
    resolution.setEnabled(false);
    resolution.min = 0.3;
    resolution.set(resolution.max * (Number(s.resolution) / 100));
  }
  underwater.enabled = s.underwater !== false;
  // Shadows.
  sun.castShadow = s.shadows !== 'off';
  const size = s.shadows === 'high' ? 2048 : 1024;
  if (sun.shadow.mapSize.x !== size) {
    sun.shadow.mapSize.set(size, size);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
    shadowFor = null; // recompute the bias for the new texel size
  }
  if (!s.bowWaves) for (const v of vessels) bowWaves.hide(v);
  // Wake sim off: drop the last wake so boats don't ride a frozen copy.
  if (!s.wakeSim) ocean.clearWake();
  minimap.visible = s.minimap;
  traffic.setDensity(s.traffic);
  sound.setVolume(Number(s.volume ?? 75) / 100);
  trafficView.visible = s.traffic !== 'off';
  redraw = true;
}

const minimap = new Minimap();
const bridge = new Bridge();
const helpPanel = document.getElementById('help');
const mapWorld = () => ({ land, buildings, buoys: CHANNEL_BUOYS, vessels, traffic: traffic.ships, active, waypoint, marks: mission?.marks, rain: weatherDriving() ? weather.cells : null, visibility: wxLocal.visibility });
const menu = new Menu({
  getWorld: mapWorld,
  gamepad,
  settings,
  onSettings: (s) => {
    applySettings(s);
    saveSettings(s);
  },
  onWaypoint: (wp) => (waypoint = wp),
  renderWeather: (el) => weatherPage.render(el),
  renderMissions: (el) =>
    missionUI.renderList(el, MISSIONS, missionRunning() ? mission : null, startMission, () => {
      endMission();
      menu.show('missions');
    }, (id) => (career.missionUnlocked(id) ? null : UNLOCKS.missions[id]?.how ?? 'Locked')),
  renderCareer: (el) => renderCareerPage(el),
  // Dragged on the pause map: drop the boat there, stopped, in the nearest
  // clear water (the wake trails and the wave simulation start afresh when
  // a boat jumps).
  onMoveBoat: (v, x, z, heading) => {
    if (missionRunning()) return;
    const spot = clearWater(x, z, v.def.hull.L);
    v.throttleCmd = 0;
    v.engine = 0;
    v.steerCmd = 0;
    v.steer = 0;
    v.place(spot.x, spot.z, heading);
    v.impact = 0;
    if (v === active) rig.reset();
    redraw = true;
  },
  onOpenChange: (open) => {
    paused = open;
    keys.clear();
    if (open) gui.hide();
    else {
      gui.show();
      clock.getDelta(); // don't count the pause as one long frame
    }
    redraw = true;
  },
});
applySettings(settings);

// --- Missions --------------------------------------------------------------------
// A mission (missions/) sets the scene and judges the job; the game gives it
// a `world` to work through, draws its pier and ropes, ticks it with the
// physics, and shows the briefing, the objectives and the debrief.

let mission = null;
let missionEntry = null;
let missionPiers = []; // { pier, view }
const pierObstacles = [];
let missionBuoys = null;
const ropes = new Ropes(scene);
const missionRunning = () => mission?.status === 'running';
// Charted depth for the boats (squat, banks, grounding, the echo sounder):
// the sea bed with the dredged channels, and any basin a mission dredges.
const missionBasins = [];
const _sb = {};
ocean.depthAt = chartedDepth({ seabed: (x, z) => ocean.seabedAt(x, z, _sb).depth, land, extra: () => missionBasins });

const missionWorld = {
  vessel: (id) => vessels.find((v) => v.def.id === id),
  get cameraMode() {
    return rig.mode;
  },
  drive(id) {
    selectVessel(vessels.findIndex((v) => v.def.id === id), true);
    if (rig.mode === 'free') setCameraMode('chase');
  },
  place(v, x, z, heading) {
    v.throttleCmd = 0;
    v.engine = 0;
    v.steerCmd = 0;
    v.steer = 0;
    v.systems.reset();
    v.place(x, z, heading);
    v.impact = 0;
    if (v === active) rig.reset();
  },
  weather({ windKts, windFrom, preset }) {
    if (preset) {
      Object.assign(ui, presets[preset]);
      presetUi.preset = preset;
    }
    if (windKts != null) ui.windKts = windKts;
    if (windFrom != null) ui.windFrom = windFrom;
    gui.controllersRecursive().forEach((c) => c.updateDisplay());
    pushSea();
    pushSky();
  },
  distanceToCoast: (x, z, r) => land.distanceToCoast(x, z, r),
  addPier(pier) {
    missionPiers.push({ pier, view: new PierView(scene, pier) });
    pierObstacles.push(...pier.obstacles);
    if (pier.basin) missionBasins.push(pier.basin);
  },
  addLine: (line) => ropes.add(line, line.name === 'Towline' ? 0.1 : 0.05),
  removeLine: (line) => ropes.remove(line),
  flash: (text) => missionUI.toast(text),
};

const missionUI = new MissionUI({
  onBegin() {
    missionUI.hideCard();
    paused = false;
    gui.show();
    clock.getDelta();
  },
  onRetry: () => startMission(missionEntry.id),
  onQuit() {
    endMission();
    missionUI.hideCard();
    paused = false;
    gui.show();
    clock.getDelta();
  },
  onMenu() {
    endMission();
    missionUI.hideCard();
    menu.open('missions');
  },
});

function startMission(id) {
  if (!career.missionUnlocked(id)) return;
  endMission();
  missionEntry = MISSIONS.find((m) => m.id === id);
  if (!missionEntry) return;
  waypoint = null;
  mission = missionEntry.make();
  mission.start(missionWorld);
  // Yellow special marks round an anchorage.
  if (mission.anchorage) {
    const a = mission.anchorage;
    const spots = [];
    for (let i = 0; i < 6; i++) spots.push({ type: 'yellow', x: a.x + Math.cos((i / 6) * Math.PI * 2) * a.r, z: a.z + Math.sin((i / 6) * Math.PI * 2) * a.r });
    missionBuoys = new Buoys(scene, ocean, spots);
  }
  if (menu.isOpen) menu.close();
  // The sim waits behind the briefing.
  paused = true;
  redraw = true;
  keys.clear();
  gui.hide();
  missionUI.showBriefing(mission);
}

function endMission() {
  if (!mission) return;
  const ship = mission.ship;
  mission.stop(missionWorld);
  if (ship) ship.systems.reset(); // the casualty gets her engine back
  for (const p of missionPiers) p.view.dispose();
  missionPiers = [];
  pierObstacles.length = 0;
  missionBasins.length = 0;
  for (const v of vessels) v.fenders = null;
  ropes.clear();
  missionBuoys?.group.removeFromParent();
  missionBuoys = null;
  mission = null;
}

/** After the ticks: a mission that has just ended gets its debrief. */
function checkMissionEnd() {
  if (!mission || mission.status === 'running' || mission.status === 'ready' || mission._debriefed) return;
  mission._debriefed = true;
  keys.clear();
  paused = true;
  redraw = true;
  gui.hide();
  missionUI.showDebrief(mission, mission.debrief());
  // Career: anything this job has earned.
  const names = career.newlyUnlocked().map((u) => (u.kind === 'boats' ? vessels.find((v) => v.def.id === u.id)?.def.name : MISSIONS.find((m) => m.id === u.id)?.title)).filter(Boolean);
  if (names.length) missionUI.card.querySelector('.mc-head')?.insertAdjacentHTML('beforeend', `<div class="mc-unlock">Unlocked: ${names.join(' · ')}</div>`);
}

// --- Career and saved games ---------------------------------------------------------

function renderCareerPage(el) {
  renderCareer(el, {
    career,
    fleet: FLEET,
    saves: listSaves(),
    canSave: missionRunning() ? 'You can\'t save in the middle of a mission.' : null,
    onFreePlay(on) {
      career.setFreePlay(on);
      if (!career.boatUnlocked(active.def.id)) selectVessel(vessels.findIndex((v) => v.def.id === 'speedboat'), true);
      renderCareerPage(el);
    },
    onSave(slot) {
      if (missionRunning()) return;
      writeSave(slot, snapshot({ vessels, active, cameraMode: rig.mode, waypoint, where: zoneAt(active.pos.x, active.pos.z) }));
      renderCareerPage(el);
    },
    onLoad(slot) {
      const snap = readSave(slot);
      if (!snap) return;
      endMission();
      const r = restore(snap, { vessels, place: missionWorld.place });
      selectVessel(Math.max(0, vessels.findIndex((v) => v.def.id === r.activeId)), true);
      setCameraMode(r.cameraMode ?? 'chase');
      waypoint = r.waypoint;
      if (settings.wakeSim) wakeSim.reset(active);
      menu.close();
      missionUI.toast(`Loaded slot ${slot}: <b>${snap.meta.boat}</b>`);
    },
    onDelete(slot) {
      deleteSave(slot);
      renderCareerPage(el);
    },
    onReset() {
      career.resetProgress();
      if (!career.boatUnlocked(active.def.id)) selectVessel(vessels.findIndex((v) => v.def.id === 'speedboat'), true);
      renderCareerPage(el);
    },
  });
}

function waypointInfo() {
  if (!waypoint) return null;
  const a = active;
  const dx = waypoint.x - a.pos.x;
  const dz = waypoint.z - a.pos.z;
  const nm = Math.hypot(dx, dz) / NM;
  const brg = Math.round(((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360) % 360;
  const kts = a.speed / KT;
  let eta = '';
  if (kts > 1) {
    const h = nm / kts;
    eta = h >= 1 ? `${Math.floor(h)}h ${String(Math.round((h % 1) * 60)).padStart(2, '0')}m` : `${Math.round(h * 60)} min`;
  }
  return { nm, brg, eta };
}

// --- HUD ---------------------------------------------------------------------

const hud = document.getElementById('hud');
const BEAUFORT = [1, 4, 7, 11, 17, 22, 28, 34, 41, 48, 56, 64];
const BEAUFORT_NAME = [
  'Calm', 'Light air', 'Light breeze', 'Gentle breeze', 'Moderate breeze', 'Fresh breeze',
  'Strong breeze', 'Near gale', 'Gale', 'Strong gale', 'Storm', 'Violent storm', 'Hurricane',
];
const compass = (d) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(d / 45) % 8];

let fpsFrames = 0;
let fpsTime = 0;
let fps = 0;
const pad = (n, w) => String(Math.round(n)).padStart(w, '0');
const bar = (f, n = 10) => {
  const k = Math.round(Math.abs(f) * n);
  return (f < 0 ? '◀' : '') + '█'.repeat(k) + '·'.repeat(n - k) + (f > 0 ? '▶' : '');
};
function currentText(v) {
  const kts = Math.hypot(v.current.x, v.current.z) / KT;
  if (kts < 0.05) return 'slack';
  const set = ((Math.atan2(v.current.x, -v.current.z) * 180) / Math.PI + 360) % 360;
  return `setting ${pad(set, 3)}° at ${kts.toFixed(1)} kt`;
}
function vesselHud() {
  const v = active;
  const p = v.def.physics;
  const kts = v.speed / KT;
  const steerDeg = THREE.MathUtils.radToDeg(v.steer);
  const att = v.attitude;
  const steerName = p.steering === 'vector' ? (v.def.id === 'tug' ? 'Azimuth' : 'Drives') : 'Rudder';
  const side = steerDeg > 0.5 ? ' stbd' : steerDeg < -0.5 ? ' port' : '';
  return `
    <b>${v.def.name}</b> <span class="dim">${v.def.blurb}</span><br>
    <b>Speed</b> ${kts.toFixed(1)} kt through the water · ${(v.sog / KT).toFixed(1)} kt over ground · <b>Hdg</b> ${pad(v.heading, 3)}° · <b>COG</b> ${pad(v.cog, 3)}°<br>
    <b>Current</b> ${currentText(v)} · ${(v.mass / 1000).toLocaleString(undefined, { maximumFractionDigits: 0 })} t${v.deckWater.tonnes > 0.05 ? ` · <b style="color:#ffb347">Water on deck</b> ${v.deckWater.tonnes.toFixed(1)} t` : ''}<br>
    <b>Throttle</b> ${(v.throttleCmd * 100).toFixed(0)}% <span class="bar">${bar(v.engine)}</span><br>
    <b>${steerName}</b> ${Math.abs(steerDeg).toFixed(0)}°${side} <span class="bar">${bar(v.steer / THREE.MathUtils.degToRad(p.maxSteer))}</span><br>
    <b>Roll</b> ${att.roll.toFixed(1)}° · <b>Pitch</b> ${att.pitch.toFixed(1)}°<br>
    ${depthHud(v)}
    ${v.impact > 0.3 ? `<b style="color:#ff6b5a">Contact!</b> ${(v.impact / KT).toFixed(1)} kt impact<br>` : ''}`;
}
/** Depth, water under the keel, squat, a bank close by; aground. */
function depthHud(v) {
  const sh = v.shallow;
  const g = sh.ground;
  if (g.touching) {
    const what = g.aground ? 'AGROUND' : 'Touching bottom';
    return `<b style="color:#ff6b5a">${what}</b> in ${sh.depth.toFixed(1)} m${g.holed ? ' · hull holed' : ''} · hit at ${(g.worst / KT).toFixed(1)} kt<br>`;
  }
  if (sh.depth >= 199) return '<b>Depth</b> over 200 m<br>';
  const ukc = sh.ukc - sh.squat;
  const warn = ukc < 1 ? 'color:#ff6b5a' : ukc < 3 ? 'color:#ffb347' : '';
  return (
    `<b>Depth</b> ${sh.depth.toFixed(1)} m · <span style="${warn}">${ukc.toFixed(1)} m under the keel</span>` +
    (sh.squat > 0.05 ? ` · squat ${sh.squat.toFixed(2)} m` : '') +
    (Math.abs(sh.bank) > 0.2 && v.speed > 1 ? ` · <span style="color:#ffb347">bank to ${sh.bank > 0 ? 'starboard' : 'port'}</span>` : '') +
    '<br>'
  );
}
function updateHud(dt, waterH) {
  fpsFrames++;
  fpsTime += dt;
  if (fpsTime > 0.5) {
    fps = fpsFrames / fpsTime;
    fpsFrames = 0;
    fpsTime = 0;
  }
  const windKts = ocean.params.windSpeed / KT;
  const bf = BEAUFORT.findIndex((t) => windKts < t);
  const bfn = bf === -1 ? 12 : bf;
  const x = rig.mode === 'free' ? origin.x + camera.position.x : active.pos.x;
  const z = rig.mode === 'free' ? origin.z + camera.position.z : active.pos.z;
  const ll = unproject(x, z);
  const wp = waypointInfo();
  const camLine =
    `<b>${rig.mode === 'free' ? 'Camera' : 'Position'}</b> ${formatLatLon(ll.lat, ll.lon)} · ${zoneAt(x, z)}` +
    (rig.mode === 'free' ? ` · alt ${(camera.position.y - waterH).toFixed(0)} m` : '') +
    '<br>' +
    (wp ? `<b>Waypoint</b> ${wp.nm.toFixed(wp.nm < 10 ? 2 : 1)} nm · ${String(wp.brg).padStart(3, '0')}°${wp.eta ? ` · ETA ${wp.eta}` : ''}<br>` : '');
  hud.innerHTML = `${vesselHud()}
    <b>Sea</b> ${BEAUFORT_NAME[bfn]} (Bft ${bfn}) · wind ${windKts.toFixed(0)} kt from ${compass(ocean.params.windFrom)}<br>
    ${nowLine(wxLocal, weather.hour, '', false)}<br>
    Sig. wave height ${ocean.set.sigHeight.toFixed(1)} m · peak wavelength ${ocean.set.peakLength.toFixed(0)} m<br>
    ${camLine}${fps.toFixed(0)} fps · ${Math.round((resolution.scale / resolution.max) * 100)}% res`;
}

// --- Loop ----------------------------------------------------------------------

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const clock = new THREE.Clock();
let tickAcc = 0; // time not yet simulated, less than one physics tick
const _look = new THREE.Vector3();
function frame() {
  requestAnimationFrame(frame);
  const frameTime = clock.getDelta();
  padIn = gamepad.poll(Math.min(frameTime, 0.1));
  if (sound.paused !== paused) sound.setPaused(paused);
  // Paused: the world stands still; draw only when a setting changed.
  if (paused) {
    if (redraw) {
      // Boats may have been moved while paused (a mission setting up).
      for (const v of vessels) v.syncRender(origin);
      for (const p of missionPiers) p.view.update(origin);
      ropes.update(origin);
      if (trafficView.visible) trafficView.update(0, traffic.ships, { origin, camera, drawDist: settings.drawKm * 1000, daylight: THREE.MathUtils.clamp(sky.sunDir.y * 3, 0.12, 1) });
      if (rig.mode !== 'free') rig.update(0, active, ocean, origin);
      land.update(origin, camera, settings.drawKm * 1000);
      buildings.update(origin, camera, settings.drawKm * 1000, settings.buildings);
      underwater.render(renderer, scene, camera, ocean);
      renderer.render(scene, camera);
      redraw = false;
    }
    return;
  }
  const dt = Math.min(frameTime, 0.1);
  resolution.update(frameTime);

  // Waves first, so boats float on this frame's surface.
  ocean.update(dt, camera, origin);

  helm(dt);
  // Boats move in fixed physics ticks (TICK, sim/vessel-sim.js), however
  // fast frames come, so the same helm gives the same motion on any screen.
  // The ticks run up to one tick behind the frame and sample the sea at
  // their own moment; each boat is then drawn blended between its last two
  // ticks (vessels/vessel.js).
  for (const v of vessels) v.physicsPose();
  tickAcc += dt;
  let tickTime = ocean.time - tickAcc;
  while (tickAcc >= TICK) {
    tickAcc -= TICK;
    tickTime += TICK;
    ocean.setSampleTime(tickTime);
    for (const v of vessels) {
      v.savePrevPose();
      v.ownWake = v === active;
      v.tick(TICK, { ocean, waypoint }); // engines, autopilot, anchor, then motion
      const shore = land.obstaclesNear(v.pos.x, v.pos.z, v.radius + 10);
      v.impact = Math.max(v.impact * Math.exp(-TICK * 1.5), collideStatic(v, shore));
      if (pierObstacles.length) v.impact = Math.max(v.impact, collideStatic(v, pierObstacles));
      if (traffic.ships.length) v.impact = Math.max(v.impact, collideTraffic(v));
    }
    for (let i = 0; i < vessels.length; i++) {
      for (let j = i + 1; j < vessels.length; j++) {
        const hit = collidePair(vessels[i], vessels[j]);
        if (hit) vessels[i].impact = vessels[j].impact = Math.max(vessels[i].impact, hit);
      }
    }
    if (missionRunning()) mission.tick(TICK, missionWorld);
  }
  checkMissionEnd();
  // Your boat has just touched the bottom.
  const g = active.shallow.ground;
  if (g.touching && !g.told) missionUI.toast(`${g.holed ? 'Hard aground' : 'Touched bottom'} at ${(g.worst / KT).toFixed(1)} kt${g.holed ? ' - the hull is holed' : ''}`);
  g.told = g.touching;
  // The traffic moves once a frame (smooth enough without fixed ticks).
  const focus = rig.mode === 'free' ? { x: origin.x + camera.position.x, z: origin.z + camera.position.z } : active.pos;
  traffic.update(dt, focus, trafficTargets());
  trafficEvents();
  weatherTick(dt, focus);
  ocean.setSampleTime(ocean.time);
  for (const v of vessels) {
    v.renderPose(tickAcc / TICK);
    v.syncRender(origin);
    v.animate(dt);
  }
  if (settings.wakeSim) {
    // Coming back on after time off: the old waves are stale, start afresh.
    if (!wakeWasOn) wakeSim.reset(active);
    wakeSim.update(dt, active);
  }
  wakeWasOn = settings.wakeSim;

  if (rig.mode === 'free') controls.update(dt);
  else rig.update(dt, active, ocean, origin);

  // Keep the camera above the waves and below the clouds.
  const wx = origin.x + camera.position.x;
  const wz = origin.z + camera.position.z;
  const waterH = ocean.sampleHeight(wx, wz);
  if (rig.mode !== 'bridge') {
    const floor = Math.max(waterH + 0.8, land.groundHeight(wx, wz) + 2);
    camera.position.y = THREE.MathUtils.clamp(camera.position.y, floor, 3000);
  }

  // Near plane follows height above the water, so land a few metres above
  // the sea doesn't flicker against it when seen from high up.
  const near = THREE.MathUtils.clamp((camera.position.y - waterH) * 0.02, 0.1, 30);
  if (Math.abs(near - camera.near) > camera.near * 0.1) {
    camera.near = near;
    camera.updateProjectionMatrix();
  }

  // Rebase the floating origin.
  if (Math.abs(camera.position.x) > REBASE || Math.abs(camera.position.z) > REBASE) {
    const sx = Math.round(camera.position.x);
    const sz = Math.round(camera.position.z);
    origin.x += sx;
    origin.z += sz;
    camera.position.x -= sx;
    camera.position.z -= sz;
    for (const v of vessels) v.syncRender(origin);
  }

  const daylight = THREE.MathUtils.clamp(sky.sunDir.y * 3, 0.12, 1);
  for (const v of vessels) {
    const near = Math.hypot(v.body.position.x - camera.position.x, v.body.position.z - camera.position.z) < 6000;
    // The ribbon trail hands over to the simulated wake close to the active boat.
    v.wake.simArea = v === active && settings.wakeSim ? { x: wakeSim.center.x, z: wakeSim.center.z, half: wakeSim.extent / 2 } : null;
    v.updateWake(dt, origin, 1.5 * daylight, near);
    const camDist = Math.hypot(v.body.position.x - camera.position.x, v.body.position.z - camera.position.z);
    if (settings.spray && camDist < 2000) spray.emit(v, dt);
    // Water piling against the hull only shows from fairly close.
    if (settings.bowWaves && camDist < 900 + v.def.hull.L * 3) bowWaves.update(v, dt, origin);
    else bowWaves.hide(v);
  }
  spray.update(dt, origin, camera, renderer, 1.5 * daylight);
  if (settings.wakeSim) ocean.setWake(wakeSim, origin);
  else ocean.clearWake();

  placeSun();
  sky.update(dt, camera);
  // In fog the haze over the land takes the fog's colour.
  scene.fog.color.copy(sky.horizonColor).lerp(weatherView.uniforms.uColor.value, THREE.MathUtils.clamp(1 - wxLocal.visibility / (settings.drawKm * 1000), 0, 1));
  const D = settings.drawKm * 1000;
  land.update(origin, camera, D);
  buildings.update(origin, camera, D, settings.buildings);
  shelter.update(wx, wz);
  const lit = { night: wxNight, vis: wxLocal.visibility, camera };
  buoys.update(dt, origin, lit);
  missionBuoys?.update(dt, origin, lit);
  for (const p of missionPiers) p.view.update(origin);
  ropes.update(origin);
  if (trafficView.visible) trafficView.update(dt, traffic.ships, { origin, camera, drawDist: D, daylight, night: wxNight, vis: wxLocal.visibility });
  weatherView.update({ origin, camera, local: wxLocal, cells: weatherDriving() ? weather.cells : [], light: wxLight, dt });
  fleetLights.update({ camera, skip: rig.mode === 'bridge' ? active : null, night: wxNight, vis: wxLocal.visibility });

  underwater.render(renderer, scene, camera, ocean);
  renderer.render(scene, camera);
  updateHud(dt, waterH);
  sound.update(dt, { v: active, camDist: active.body.position.distanceTo(camera.position), inside: rig.mode === 'bridge' });
  radioUpdate(dt);
  missionUI.update(dt, mission);
  bridge.update(dt, { vessel: active, mode: rig.mode, world: mapWorld(), ocean, sky, waypoint });
  active.cockpit.update(dt, { ocean, sky, world: mapWorld(), bridge, inside: rig.mode === 'bridge', daylight });
  // The console has its own chart; the minimap and key help make way for it.
  const consoleUp = bridge.visibleFor(rig.mode);
  minimap.visible = settings.minimap && !consoleUp;
  helpPanel.style.display = consoleUp ? 'none' : '';
  if (settings.minimap && !consoleUp) {
    camera.getWorldDirection(_look);
    const wp = waypointInfo();
    minimap.update(dt, {
      world: mapWorld(),
      bearing: Math.atan2(_look.x, -_look.z),
      speed: active.speed,
      zone: zoneAt(active.pos.x, active.pos.z),
      waypointText: wp ? `${wp.nm.toFixed(wp.nm < 10 ? 1 : 0)} nm · ${String(wp.brg).padStart(3, '0')}°` : '',
    });
  }
}
// A new career starts in the go-fast.
if (!career.boatUnlocked(active.def.id)) selectVessel(vessels.findIndex((v) => v.def.id === 'speedboat'), true);
requestAnimationFrame(frame);

// Handy for poking at things from the browser console.
window.sim = { sound, gamepad, career, traffic, trafficView, get mission() { return mission; }, startMission, endMission, missionWorld, missionUI, bowWaves, resolution, wakeSim, spray, land, buildings, shelter, menu, settings, get waypoint() { return waypoint; }, ocean, sky, camera, controls, rig, origin, renderer, vessels, get active() { return active; }, selectVessel, setCameraMode };
