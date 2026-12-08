// ---------------------------------------------------------------------------
// Weather that changes over a voyage. Plain numbers, no drawing (the game
// draws it in world/weather-view.js; a port keeps this file as it is).
//
//   the story    how the day goes: the weather at a few times from the
//                start (wind, its direction, cloud, swell, haze, fog, how
//                often showers come), blended smoothly between them. The
//                wind can build and veer (swing clockwise) as a front comes
//                through. On top of it, slow random wander of the wind
//                (minutes to tens of minutes), and the trade wind's
//                afternoon freshening.
//   squalls      shower and squall cells: a rain core a few kilometres
//                across that drifts downwind, grows, rains and dies within
//                an hour or so. Cold air pouring out of it makes a gust
//                front that runs out ahead of the rain: the wind jumps and
//                swings toward you from the cell before the rain arrives.
//   fog          a story can bring sea fog: a visibility that closes in and
//                lifts with the hours, patchy, in banks that drift with the
//                wind.
//   visibility   from the clear air, the fog and the rain (heavier rain,
//                shorter visibility: about 3 km in 10 mm/h, under 1 km in
//                a tropical downpour).
//   the sea      the waves lag the wind: the sea state follows a wind
//                averaged over the last quarter of an hour or so, which is
//                how long a wind sea takes to build or die down. A squall's
//                gusts whiten the crests at once but hardly raise the sea.
//
// Conventions as the rest of the sim: x east, z south, metres, seconds,
// wind speeds in m/s, directions in degrees true the wind blows FROM.
// Time is the weather's own clock: the game can run it faster than real
// time, and the hour of the day comes from it.
// ---------------------------------------------------------------------------

const KT = 0.514444;
const D2R = Math.PI / 180;
const G = 9.81;

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (t) => t * t * (3 - 2 * t);
const clamp = (x, a, b) => Math.min(Math.max(x, a), b);
const wrap360 = (a) => ((a % 360) + 360) % 360;
const angleTo = (a, b) => ((((a - b) % 360) + 540) % 360) - 180;

/**
 * The stories. keys: [hours from the start, values]; a value left out
 * keeps the one before. wind (kt), from (degrees, not wrapped: 160 then
 * 300 is a veer through the south-west), clouds (0..1), swell (m),
 * period (s), swellFrom, haze (clear-air visibility, m), fog (visibility
 * in the fog, m; 0: none), showers (cells born per hour round you),
 * squall (how strong they are, 0..1+).
 */
export const STORIES = {
  trades: {
    label: 'Trade wind',
    blurb: 'The usual Miami weather: 15 knots from the east-southeast, fresher in the afternoon, and a passing shower now and then.',
    keys: [[0, { wind: 15, from: 110, clouds: 0.3, swell: 1.2, period: 10, swellFrom: 85, haze: 22000, fog: 0, showers: 0.7, squall: 0.45 }]],
    diurnal: 2.5,
  },
  front: {
    label: 'Cold front',
    blurb: 'A winter cold front: the wind backs south and freshens ahead of it, a squall line comes through about five hours in, then the wind veers north-west and blows hard behind it, with a short steep sea against the Gulf Stream. Clearing later.',
    keys: [
      [0, { wind: 12, from: 135, clouds: 0.25, swell: 1.0, period: 9, swellFrom: 90, haze: 18000, fog: 0, showers: 0.15, squall: 0.4 }],
      [2, { wind: 16, from: 165, clouds: 0.45, haze: 14000 }],
      [4, { wind: 21, from: 195, clouds: 0.7, haze: 10000, showers: 0.4, squall: 0.6 }],
      [5.1, { wind: 23, from: 210, clouds: 0.85 }],
      [5.7, { wind: 28, from: 300, clouds: 0.9, haze: 9000, showers: 0.8, squall: 0.7 }],
      [7.5, { wind: 26, from: 320, clouds: 0.55, swell: 2.0, period: 8, swellFrom: 330, haze: 25000, showers: 0.2 }],
      [10, { wind: 20, from: 340, clouds: 0.25, swell: 1.8, haze: 40000, showers: 0 }],
      [14, { wind: 15, from: 375, clouds: 0.15, swell: 1.3, period: 9 }],
    ],
    line: 5.4, // hours: the squall line passes
  },
  squalls: {
    label: 'Squalls',
    blurb: 'Hot and humid, with squalls building all round: each one a dark wall of rain with a gust front ahead of it. Watch them on the radar and keep clear if you can.',
    keys: [[0, { wind: 13, from: 120, clouds: 0.5, swell: 1.3, period: 10, swellFrom: 95, haze: 15000, fog: 0, showers: 3, squall: 1 }]],
    diurnal: 1.5,
  },
  fog: {
    label: 'Sea fog',
    blurb: 'Warm, moist air over cooler water: a light southerly and fog that closes in over a few hours, down to a few hundred metres in the banks, then lifts. Radar, fog signals and a safe speed (Rules 6, 19 and 35).',
    keys: [
      [0, { wind: 7, from: 175, clouds: 0.6, swell: 0.6, period: 9, swellFrom: 100, haze: 9000, fog: 4000, showers: 0, squall: 0 }],
      [1.5, { fog: 1200 }],
      [3, { fog: 400, wind: 6 }],
      [8, { fog: 350, from: 185 }],
      [10, { fog: 1500, wind: 9 }],
      [12, { fog: 0, haze: 14000, clouds: 0.35 }],
    ],
  },
};

/** The FFT tile size that holds the longest waves this wind and swell make. */
export function tileFor(windMs, swellPeriod) {
  const wp = (0.855 * G) / Math.max(windMs, 0.3);
  const lp = (2 * Math.PI * G) / (wp * wp);
  const ls = (G * swellPeriod * swellPeriod) / (2 * Math.PI);
  return clamp(Math.max(8 * lp, 6 * ls), 1000, 5000);
}

/** Fully developed seas are rare: the bigger winds raise less than the formula. */
export const heightScaleFor = (windKts) => clamp(1 - ((windKts - 18) / 32) * 0.3, 0.7, 1);

/** Visibility in rain (m) for a rate in mm/h. */
export const rainVisibility = (mmh) => (mmh > 0.05 ? 12000 * Math.pow(mmh, -0.6) : Infinity);

const FIELDS = ['wind', 'from', 'clouds', 'swell', 'period', 'swellFrom', 'haze', 'fog', 'showers', 'squall'];

export class Weather {
  constructor({ story = 'trades', startHour = 16.5, seed = 1 } = {}) {
    this.cells = [];
    this.local = {}; // the weather where you are, after update()
    this.sea = {}; // what the waves follow
    this.reset(story, startHour, seed);
  }

  reset(story = this.storyId, startHour = this.startHour, seed = this.seed) {
    this.storyId = STORIES[story] ? story : 'trades';
    this.story = STORIES[this.storyId];
    this.startHour = startHour;
    this.seed = seed;
    this.rnd = mulberry32(seed * 7919 + 17);
    this.time = 0; // seconds of weather time since the start
    this.cells.length = 0;
    this.nSpeed = 0; // wander of the wind (kt, degrees)
    this.nDir = 0;
    this.fogDrift = { x: 0, z: 0 };
    this.lineDone = false;
    this._id = 0;
    // Expand the keys so every one has every field.
    let prev = {};
    this.keys = this.story.keys.map(([h, v]) => {
      prev = { ...prev, ...v };
      return [h, prev];
    });
    this.base = {};
    this._base(0, this.base);
    // The FFT tile, fixed for the voyage: big enough for its windiest sea.
    let maxWind = 0;
    let maxPeriod = 0;
    for (const [, k] of this.keys) {
      maxWind = Math.max(maxWind, k.wind + (k.squall > 0.3 ? 4 : 0));
      maxPeriod = Math.max(maxPeriod, k.period);
    }
    this.tile = tileFor(maxWind * KT, maxPeriod);
    const b = this.base;
    Object.assign(this.sea, { windSpeed: b.wind * KT, windFrom: wrap360(b.from), swellHeight: b.swell, swellPeriod: b.period, swellFrom: wrap360(b.swellFrom) });
    this._seeded = false;
    this.at(0, 0, this.local);
  }

  /** Hour of the day (0..24). */
  get hour() {
    return (((this.startHour + this.time / 3600) % 24) + 24) % 24;
  }

  /** Move the clock to this hour of the day without changing the weather. */
  setHour(h) {
    this.startHour = h - this.time / 3600;
  }

  /** The story's weather at t hours from the start (no squalls, no wander). */
  _base(hours, out) {
    const k = this.keys;
    let i = 0;
    while (i < k.length - 1 && k[i + 1][0] <= hours) i++;
    const a = k[i][1];
    const nb = k[i + 1];
    const f = nb ? smooth(clamp((hours - k[i][0]) / (nb[0] - k[i][0]), 0, 1)) : 0;
    const b = nb ? nb[1] : a;
    for (const key of FIELDS) {
      if (key === 'fog' || key === 'haze') {
        // Blended as extinction (1/visibility), so fog thickens evenly.
        const ea = a[key] ? 1 / a[key] : 0;
        const eb = b[key] ? 1 / b[key] : 0;
        const e = ea + (eb - ea) * f;
        out[key] = e > 1e-7 ? 1 / e : 0;
      } else out[key] = a[key] + (b[key] - a[key]) * f;
    }
    return out;
  }

  /** Advance the weather by dt seconds of its own clock. focus: { x, z }. */
  update(dt, focus) {
    // A stopped clock (dt 0) still says what the weather is where you are.
    dt = Math.max(dt, 0);
    this.time += dt;
    const r = this.rnd;
    const gauss = () => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
    const b = this._base(this.time / 3600, this.base);
    // Wander: Ornstein-Uhlenbeck, exact for any step.
    const es = Math.exp(-dt / 900);
    this.nSpeed = this.nSpeed * es + 1.6 * Math.sqrt(1 - es * es) * gauss();
    const ed = Math.exp(-dt / 1200);
    this.nDir = this.nDir * ed + 7 * Math.sqrt(1 - ed * ed) * gauss();
    // The trade wind freshens in the afternoon (strongest about 15:00).
    const diurnal = (this.story.diurnal ?? 0) * Math.sin((2 * Math.PI * (this.hour - 9)) / 24);
    b.windKts = Math.max(1, b.wind + this.nSpeed + diurnal);
    b.fromDeg = wrap360(b.from + this.nDir);
    const U = b.windKts * KT;
    const th = b.fromDeg * D2R;
    // Fog banks drift with the wind.
    this.fogDrift.x += -Math.sin(th) * U * dt;
    this.fogDrift.z += Math.cos(th) * U * dt;

    if (focus) this._cells(dt, focus, b);
    if (focus) this.at(focus.x, focus.z, this.local);

    // The sea follows the wind averaged over a quarter of an hour or so.
    const L = this.local;
    const k = 1 - Math.exp(-dt / 900);
    const s = this.sea;
    s.windSpeed += (L.windSpeed - s.windSpeed) * k;
    s.windFrom = wrap360(s.windFrom + angleTo(L.windFrom, s.windFrom) * k);
    s.swellHeight = b.swell;
    s.swellPeriod = b.period;
    s.swellFrom = wrap360(b.swellFrom);
  }

  /** Shower and squall cells: born upwind, drift down on you, die. */
  _cells(dt, focus, b) {
    const r = this.rnd;
    const th = b.fromDeg * D2R;
    const mx = -Math.sin(th); // they drift downwind
    const mz = Math.cos(th);
    const drift = 2 + 0.55 * b.windKts * KT;
    const born = (x, z, age = 0, o = {}) => {
      const life = o.life ?? (2400 + r() * 2700) * (0.6 + 0.6 * Math.min(b.squall, 1));
      this.cells.push({
        id: ++this._id,
        x,
        z,
        vx: mx * drift,
        vz: mz * drift,
        r: o.r ?? 1400 + r() * 2000 * Math.min(1.3, 0.5 + b.squall),
        rain: o.rain ?? (12 + r() * 60) * b.squall,
        gust: o.gust ?? (8 + r() * 14) * b.squall * KT,
        life,
        age: age * life,
        I: 0,
      });
    };
    // Some already about when the voyage starts.
    if (!this._seeded) {
      this._seeded = true;
      const n = Math.round(b.showers * 1.2);
      for (let i = 0; i < n; i++) {
        const a = r() * Math.PI * 2;
        const d = 5000 + r() * 20000;
        born(focus.x + Math.cos(a) * d, focus.z + Math.sin(a) * d, r() * 0.7);
      }
    }
    // New ones upwind, so they come down on you.
    if (b.showers > 0 && r() < (b.showers * dt) / 3600) {
      const up = 9000 + r() * 14000;
      const side = (r() - 0.5) * 28000;
      born(focus.x - mx * up - mz * side, focus.z - mz * up + mx * side, 0);
    }
    // A front's squall line: a row of strong cells across the wind.
    const line = this.story.line;
    if (line != null && !this.lineDone) {
      const lead = 18000 / drift; // seconds for the line to reach you
      if (this.time >= line * 3600 - lead) {
        this.lineDone = true;
        for (let i = -8; i <= 8; i++) {
          const x = focus.x - mx * 18000 - mz * i * 4200 + (r() - 0.5) * 1500;
          const z = focus.z - mz * 18000 + mx * i * 4200 + (r() - 0.5) * 1500;
          born(x, z, 0.1, { life: 14400, r: 3000 + r() * 1000, rain: 50 + r() * 40, gust: (20 + r() * 8) * KT });
        }
      }
    }
    for (let i = this.cells.length - 1; i >= 0; i--) {
      const c = this.cells[i];
      c.age += dt;
      c.x += c.vx * dt;
      c.z += c.vz * dt;
      const a = c.age / c.life;
      c.I = a < 0.25 ? smooth(a / 0.25) : a > 0.6 ? 1 - smooth(clamp((a - 0.6) / 0.4, 0, 1)) : 1;
      if (a >= 1 || Math.hypot(c.x - focus.x, c.z - focus.z) > 45000) this.cells.splice(i, 1);
    }
  }

  /**
   * The weather at (x, z), now: { windSpeed, windFrom, rain (mm/h),
   * visibility (m), fogVis, clouds, squall (0..1: how near a squall's gust
   * front) }.
   */
  at(x, z, out = {}) {
    const b = this.base;
    const U = (b.windKts ?? b.wind) * KT;
    const th = (b.fromDeg ?? b.from) * D2R;
    let wx = -Math.sin(th) * U; // the air's velocity
    let wz = Math.cos(th) * U;
    let rain = 0;
    let clouds = b.clouds;
    let squall = 0;
    let gx = 0; // the gusts out of the cells, summed
    let gz = 0;
    let gMax = 0;
    for (const c of this.cells) {
      if (c.I <= 0) continue;
      const dx = x - c.x;
      const dz = z - c.z;
      const d = Math.hypot(dx, dz);
      if (d > c.r * 4) continue;
      const q = d / c.r;
      rain += c.rain * c.I * Math.exp(-q * q * 1.2);
      clouds = Math.max(clouds, Math.min(0.97, 0.45 + 0.5 * c.I) * Math.exp(-((q / 2.5) ** 2)));
      // The gust front: air pouring out of the cell, strongest just ahead
      // of the rain, running out a few kilometres in front of it.
      const sp = Math.hypot(c.vx, c.vz) || 1;
      const nx = d > 1 ? dx / d : c.vx / sp;
      const nz = d > 1 ? dz / d : c.vz / sp;
      const ahead = (nx * c.vx + nz * c.vz) / sp;
      // Right under the core the downdraft spreads every way: no one
      // outward direction, so the wind there just runs along the track.
      const core = clamp(q / 0.5, 0, 1);
      const ring = q < 0.8 ? 0.85 + 0.15 * (q / 0.8) : Math.exp(-(((q - 0.8) / (ahead > 0 ? 1.3 : 0.7)) ** 2));
      const g = c.gust * c.I * ring * (0.75 + 0.25 * ahead * core);
      if (g <= 0.01) continue;
      // Outward from the cell, bent along its track.
      gx += g * (nx * 0.65 * core + (c.vx / sp) * 0.35);
      gz += g * (nz * 0.65 * core + (c.vz / sp) * 0.35);
      gMax = Math.max(gMax, g);
      squall = Math.max(squall, (g / Math.max(c.gust, 1)) * c.I);
    }
    // Where two outflows meet they do not simply add up.
    const gl = Math.hypot(gx, gz);
    const k = gl > gMax * 1.15 ? (gMax * 1.15) / gl : 1;
    wx += gx * k;
    wz += gz * k;
    out.windSpeed = Math.hypot(wx, wz);
    out.windFrom = wrap360(Math.atan2(-wx, wz) / D2R);
    out.rain = rain;
    out.clouds = clouds;
    out.squall = squall;
    // Fog: thicker and thinner in banks a few kilometres across.
    let fogVis = Infinity;
    if (b.fog > 0) {
      const fx = x - this.fogDrift.x;
      const fz = z - this.fogDrift.z;
      const n =
        0.5 +
        0.22 * Math.sin(fx / 2300 + 1.3) * Math.cos(fz / 3100 - 0.4) +
        0.16 * Math.sin((fx + fz) / 1700 + 2.1) +
        0.12 * Math.cos((fx - 0.6 * fz) / 4100 + 0.7);
      fogVis = b.fog * Math.exp(2.2 * (n - 0.5));
    }
    out.fogVis = fogVis;
    const ext = 1 / (b.haze || 30000) + 1 / fogVis + 1 / rainVisibility(rain);
    out.visibility = 1 / ext;
    return out;
  }

  /** The marine forecast, as the NOAA weather radio reads it. */
  forecast() {
    const t = this.time / 3600;
    const now = this._base(t, {});
    const later = this._base(t + 3, {});
    const night = this._base(t + 8, {});
    const dirName = (d) =>
      ['north', 'north-northeast', 'northeast', 'east-northeast', 'east', 'east-southeast', 'southeast', 'south-southeast', 'south', 'south-southwest', 'southwest', 'west-southwest', 'west', 'west-northwest', 'northwest', 'north-northwest'][Math.round(wrap360(d) / 22.5) % 16];
    const kt = (w) => `${Math.max(5, Math.round(w / 5) * 5)} knots`;
    // Wind sea (fetch-limited near the coast) on top of the swell, in feet.
    const ft = (k) => Math.max(1, Math.round(Math.hypot(k.swell, 0.012 * (k.wind * KT) ** 2) * 3.28));
    const turn = angleTo(later.from, now.from);
    let wind = `${dirName(now.from)} winds ${kt(now.wind)}`;
    if (Math.abs(turn) > 25 || Math.abs(later.wind - now.wind) > 3) {
      const how = later.wind > now.wind + 3 ? 'increasing to' : later.wind < now.wind - 3 ? 'diminishing to' : 'around';
      const swing = turn > 25 ? `, veering ${dirName(later.from)}` : turn < -25 ? `, backing ${dirName(later.from)}` : '';
      wind += `, ${how} ${kt(later.wind)}${swing} in the next few hours`;
    }
    const seas = `Seas ${ft(now)} feet${ft(later) > ft(now) + 1 ? `, building to ${ft(later)} feet` : ''}.`;
    let wx = '';
    if (now.fog > 0 || later.fog > 0) {
      const v = Math.min(now.fog || Infinity, later.fog || Infinity);
      wx = v < 1000 ? ' Dense fog advisory: visibility one quarter mile or less in patchy dense fog.' : ' Patchy fog, visibility 1 to 3 miles.';
    } else if (this.story.line != null && t < this.story.line) wx = ' A cold front will move through the waters this evening, preceded by a line of strong squalls with gusts to 40 knots.';
    else if (now.showers > 2) wx = ' Numerous showers and thunderstorms; locally higher winds and seas in and near the squalls.';
    else if (now.showers > 0.3) wx = ' Scattered showers.';
    const adv = later.wind >= 33 ? 'Gale warning in effect. ' : later.wind >= 20 || now.wind >= 20 ? 'Small craft advisory in effect. ' : '';
    const tonight = night.wind < later.wind - 4 ? ` Later, winds ${dirName(night.from)} ${kt(night.wind)}.` : '';
    return `${adv}Coastal waters from Jupiter Inlet to Ocean Reef and the Straits of Florida: ${wind}. ${seas}${wx}${tonight} Gulf Stream: north 3 to 4 knots in the core.`;
  }
}
