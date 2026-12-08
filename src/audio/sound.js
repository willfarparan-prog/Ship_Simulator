// ---------------------------------------------------------------------------
// Sound, made on the fly with the Web Audio API (no recordings to load):
//
//   engine   for the boat you are driving: a firing note that follows each
//            engine's RPM (cylinders x RPM / 120 for a four-stroke), a
//            harmonic an octave down, a band of mechanical noise that grows
//            with load, and a throb at the firing rate. Twin engines beat
//            against each other a little. A slow two-stroke ship's main
//            engine fires a few times a second: you hear the thump and the
//            generators' hum over it, not a note.
//   water    rushing past the hull, with the speed through the water
//   slam     the hull coming down hard on a wave: a thud and a burst of
//            spray when she is suddenly pushed upward
//   contact  a crunch when she hits something; a long scrape while she is
//            dragging over the bottom
//   wind     the apparent wind, gusting, louder as the square of its speed
//   radio    VHF: a squelch, a babble of speech under static, the squelch
//            tail; and the beep of the handset
//
// Seen from the bridge or a closed wheelhouse the outside sounds are
// muffled and the engine is felt more than heard. Everything fades with the
// camera's distance from the boat.
//
// The browser only lets sound start after the player has pressed a key or
// clicked: start() is called on the first one.
// ---------------------------------------------------------------------------

/** Engine voices per boat: cylinders per engine, the noise colour, stroke. */
const ENGINE = {
  tug: { cyl: 16, stroke: 4, bright: 1.0, gain: 0.9, closed: true },
  tanker: { cyl: 7, stroke: 2, bright: 0.5, gain: 1.0, closed: true, hum: 60 },
  container: { cyl: 8, stroke: 2, bright: 0.5, gain: 1.0, closed: true, hum: 60 },
  speedboat: { cyl: 8, stroke: 4, bright: 2.4, gain: 0.85, closed: false },
  yacht: { cyl: 16, stroke: 4, bright: 0.8, gain: 0.6, closed: true },
};

const clamp = (x, a, b) => Math.min(Math.max(x, a), b);

export class SoundSystem {
  constructor() {
    this.ctx = null;
    this.volume = 0.7;
    this.on = true;
    this.paused = false;
    this.voices = null;
    this._prevVy = 0;
    this._slamT = 0;
    this._impact = 0;
    this._radioUntil = 0;
  }

  /** Call from a key press or click: browsers only start sound on one. */
  start() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended' && !this.paused) this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const a = (this.ctx = new AC());
    this.master = a.createGain();
    this.master.gain.value = this.on ? this.volume : 0;
    // A gentle limiter so a slam on top of the engine never clips.
    const comp = a.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.ratio.value = 6;
    this.master.connect(comp).connect(a.destination);
    this.noise = this.makeNoise(4);
    this.build();
  }

  setVolume(v) {
    this.volume = clamp(v, 0, 1);
    this.on = this.volume > 0;
    if (this.master) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
  }

  /** The game paused (the menu is open): silence, and pick up after. */
  setPaused(p) {
    this.paused = p;
    if (!this.ctx) return;
    if (p) this.ctx.suspend();
    else this.ctx.resume();
  }

  makeNoise(seconds) {
    const a = this.ctx;
    const buf = a.createBuffer(1, a.sampleRate * seconds, a.sampleRate);
    const d = buf.getChannelData(0);
    // Pink-ish: white noise through a one-pole filter, mixed with white.
    let b = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      b = 0.97 * b + 0.03 * w;
      d[i] = b * 3 + w * 0.25;
    }
    return buf;
  }

  /** A looping noise source through a filter and a gain, into `out`. */
  noiseVoice(type, freq, q, out) {
    const a = this.ctx;
    const src = a.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.loopStart = Math.random();
    const f = a.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = a.createGain();
    g.gain.value = 0;
    src.connect(f).connect(g).connect(out);
    src.start(0, Math.random() * 3);
    return { src, f, g };
  }

  build() {
    const a = this.ctx;
    // Outside sounds go through a filter that closes in the wheelhouse.
    this.outside = a.createBiquadFilter();
    this.outside.type = 'lowpass';
    this.outside.frequency.value = 18000;
    this.outside.connect(this.master);
    this.engineBus = a.createBiquadFilter();
    this.engineBus.type = 'lowpass';
    this.engineBus.frequency.value = 18000;
    this.engineBus.connect(this.master);

    // Two engines' worth of voices (a single engine uses the first).
    this.engines = [0, 1].map(() => {
      const g = a.createGain();
      g.gain.value = 0;
      const lp = a.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = 1.5;
      const fire = a.createOscillator();
      fire.type = 'sawtooth';
      const sub = a.createOscillator();
      sub.type = 'square';
      const subG = a.createGain();
      subG.gain.value = 0.35;
      // Throb: the firing pulses modulating the level.
      const lfo = a.createOscillator();
      lfo.type = 'sine';
      const lfoG = a.createGain();
      lfoG.gain.value = 0.25;
      const am = a.createGain();
      am.gain.value = 0.75;
      lfo.connect(lfoG).connect(am.gain);
      fire.connect(lp);
      sub.connect(subG).connect(lp);
      lp.connect(am).connect(g).connect(this.engineBus);
      const mech = this.noiseVoice('bandpass', 1200, 0.8, g);
      for (const o of [fire, sub, lfo]) o.start();
      return { g, lp, fire, sub, lfo, mech };
    });
    // Ship's generators: a steady hum with its harmonics.
    this.hum = a.createOscillator();
    this.hum.type = 'triangle';
    this.humG = a.createGain();
    this.humG.gain.value = 0;
    this.hum.connect(this.humG).connect(this.engineBus);
    this.hum.start();

    this.water = this.noiseVoice('lowpass', 800, 0.6, this.outside);
    this.wind = this.noiseVoice('bandpass', 600, 0.7, this.outside);
    this.scrape = this.noiseVoice('bandpass', 180, 2.5, this.master);
    // Radio: its own little speaker (band-limited to a VHF's 300-3000 Hz).
    this.radioOut = a.createBiquadFilter();
    this.radioOut.type = 'bandpass';
    this.radioOut.frequency.value = 1100;
    this.radioOut.Q.value = 0.7;
    this.radioOut.connect(this.master);
    this.static = this.noiseVoice('highpass', 1500, 0.5, this.radioOut);
    this.voice = this.noiseVoice('bandpass', 700, 4, this.radioOut);
    this.voiceLfo = a.createOscillator();
    this.voiceLfo.frequency.value = 4.5; // syllables a second
    const vl = a.createGain();
    vl.gain.value = 600;
    this.voiceLfo.connect(vl).connect(this.voice.f.frequency);
    this.voiceLfo.start();
  }

  /** A one-off noise burst: a thud or a splash. */
  burst({ type = 'lowpass', freq = 200, q = 0.7, gain = 0.5, attack = 0.005, decay = 0.4, out = this.outside }) {
    const a = this.ctx;
    const t = a.currentTime;
    const src = a.createBufferSource();
    src.buffer = this.noise;
    const f = a.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = a.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    src.connect(f).connect(g).connect(out);
    src.start(t, Math.random() * 3);
    src.stop(t + attack + decay + 0.05);
  }

  /** A VHF transmission: squelch, speech under static, squelch tail. */
  radio(seconds = 3, { loud = 1 } = {}) {
    if (!this.ctx || this.paused) return;
    const a = this.ctx;
    const t = Math.max(a.currentTime, this._radioUntil);
    const end = t + 0.15 + seconds;
    this._radioUntil = end + 0.6;
    const s = this.static.g.gain;
    const v = this.voice.g.gain;
    // Squelch opens: a crack of static, then speech with static under it.
    s.setValueAtTime(0, t);
    s.linearRampToValueAtTime(0.5 * loud, t + 0.02);
    s.linearRampToValueAtTime(0.08 * loud, t + 0.15);
    v.setValueAtTime(0, t + 0.12);
    v.linearRampToValueAtTime(0.9 * loud, t + 0.2);
    // Pauses between words.
    for (let k = t + 0.6; k < end - 0.3; k += 0.5 + Math.random() * 0.9) {
      v.setValueAtTime(0.9 * loud, k);
      v.linearRampToValueAtTime(0.1 * loud, k + 0.08);
      v.linearRampToValueAtTime(0.9 * loud, k + 0.2);
    }
    v.setValueAtTime(0.9 * loud, end);
    v.linearRampToValueAtTime(0, end + 0.05);
    // Squelch tail.
    s.setValueAtTime(0.08 * loud, end);
    s.linearRampToValueAtTime(0.45 * loud, end + 0.04);
    s.linearRampToValueAtTime(0, end + 0.3);
  }

  /** The handset's beep (a channel change, a button). */
  beep(f = 1800, len = 0.06) {
    if (!this.ctx || this.paused) return;
    const a = this.ctx;
    const o = a.createOscillator();
    o.type = 'square';
    o.frequency.value = f;
    const g = a.createGain();
    g.gain.value = 0.05;
    o.connect(g).connect(this.master);
    o.start();
    o.stop(a.currentTime + len);
  }

  /**
   * Every frame.
   *   v       the boat you are driving
   *   camDist the camera's distance from it (m)
   *   inside  the camera is in the wheelhouse
   *   wind    { speed: apparent wind m/s }
   */
  update(dt, { v, camDist, inside }) {
    if (!this.ctx || this.paused || !this.on) return;
    const a = this.ctx;
    const t = a.currentTime;
    const set = (param, value, tc = 0.08) => param.setTargetAtTime(value, t, tc);
    const e = ENGINE[v.def.id] ?? ENGINE.yacht;
    const sys = v.systems;
    const cfg = sys.cfg;
    const L = v.def.hull.L;
    // Distance fade for what you hear outside; the inside view is close.
    const near = inside ? 1 : clamp(1 / (1 + Math.max(0, camDist - L * 0.6) / 60), 0, 1);
    const shut = inside && e.closed;
    set(this.outside.frequency, shut ? 900 : 18000, 0.2);
    set(this.engineBus.frequency, inside ? (e.stroke === 2 ? 350 : 1400) : 18000, 0.2);

    // --- Engines ------------------------------------------------------------
    const engs = sys.engines;
    for (let i = 0; i < 2; i++) {
      const voice = this.engines[i];
      const eng = engs[i];
      if (!eng || eng.rpm < 5) {
        set(voice.g.gain, 0, 0.3);
        continue;
      }
      const rpm = eng.rpm;
      const frac = clamp((rpm - cfg.idleRpm) / (cfg.maxRpm - cfg.idleRpm), 0, 1);
      const load = Math.abs(v.engine);
      // Firing frequency, lifted to something you can hear on a slow ship.
      let fire = (rpm / 60) * (e.stroke === 2 ? e.cyl : e.cyl / 2);
      const thump = fire;
      while (fire < 38) fire *= 2;
      const detune = i === 1 ? 1.012 : 1;
      set(voice.fire.frequency, fire * detune, 0.05);
      set(voice.sub.frequency, (fire / 2) * detune, 0.05);
      set(voice.lfo.frequency, Math.min(thump, 60), 0.05);
      set(voice.lp.frequency, fire * (2.5 + 6 * e.bright * (0.3 + load)), 0.05);
      set(voice.mech.f.frequency, 600 + 1800 * e.bright * frac, 0.1);
      set(voice.mech.g.gain, 0.05 + 0.35 * load, 0.1);
      const starting = eng.state === 'starting' ? 0.6 : 1;
      const level = e.gain * (0.22 + 0.5 * frac + 0.25 * load) * starting * (engs.length > 1 ? 0.7 : 1);
      set(voice.g.gain, level * (inside ? 1 : near) * 0.8, 0.08);
    }
    if (e.hum) {
      set(this.hum.frequency, e.hum * 2, 0.5);
      set(this.humG.gain, (inside ? 0.06 : 0.025 * near), 0.5);
    } else set(this.humG.gain, 0, 0.3);

    // --- Water and wind ---------------------------------------------------------
    const sp = Math.abs(v.speed);
    const rush = clamp(sp / Math.max(v.vMax, 1), 0, 1.2);
    set(this.water.f.frequency, 300 + 2200 * rush * (L < 40 ? 1.3 : 0.7), 0.2);
    set(this.water.g.gain, 0.45 * rush * rush * near * (0.5 + 0.5 * v.wetFrac), 0.2);
    const aw = v.windRel.length();
    const gust = 0.75 + 0.25 * Math.sin(t * 0.7) * Math.sin(t * 1.9 + 1);
    set(this.wind.f.frequency, 250 + aw * 28, 0.4);
    set(this.wind.g.gain, clamp((aw / 25) ** 2, 0, 1) * 0.35 * gust * (inside && e.closed ? 0.6 : 1), 0.3);

    // --- Slamming ---------------------------------------------------------------
    // Pushed upward suddenly: the hull has come down on a wave.
    const vy = v.vel.y;
    const ay = (vy - this._prevVy) / Math.max(dt, 1e-3);
    this._prevVy = vy;
    this._slamT -= dt;
    const slamAt = L < 40 ? 6 : L < 100 ? 3 : 1.2; // m/s^2 that makes a bang
    if (ay > slamAt && this._slamT <= 0) {
      const k = clamp((ay - slamAt) / (slamAt * 2), 0, 1);
      this.burst({ type: 'lowpass', freq: L < 40 ? 260 : 120, gain: (0.4 + 0.6 * k) * Math.max(near, 0.3), decay: L < 40 ? 0.25 : 0.6 });
      this.burst({ type: 'highpass', freq: 2500, gain: 0.25 * k * near, attack: 0.05, decay: 0.8 });
      this._slamT = 0.35;
    }

    // --- Contact and grounding ---------------------------------------------------
    const imp = v.impact ?? 0;
    if (imp > 0.25 && imp > this._impact * 1.3) {
      this.burst({ type: 'lowpass', freq: 160, gain: clamp(imp / 1.5, 0.3, 1), decay: 0.7, out: this.master });
      this.burst({ type: 'bandpass', freq: 900, q: 3, gain: clamp(imp / 2, 0.1, 0.6), decay: 0.4, out: this.master });
    }
    this._impact = imp;
    const g = v.shallow?.ground;
    const dragging = g?.touching ? clamp(v.sog / 2, 0, 1) : 0;
    set(this.scrape.g.gain, dragging * 0.6, 0.15);
    set(this.scrape.f.frequency, 120 + 200 * dragging, 0.2);
  }
}
