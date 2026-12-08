// ---------------------------------------------------------------------------
// Gamepads and wheels, through the browser's Gamepad API (polled every
// frame: it has no events for sticks and pedals).
//
// A pad the browser knows the layout of ("standard" mapping: Xbox,
// PlayStation, Switch Pro and most others):
//   left stick       wheel (where the stick is, the wheel is)
//   RT / LT          throttle up / down (ships: one telegraph order a pull)
//   right stick      look round; R3 the console, L3 the mission action
//   A horn · B all stop · X autopilot · Y camera
//   LB / RB          bow thruster port / starboard
//   d-pad ← →        autopilot course −1° / +1°;  ↑ ↓ throttle in steps
//   View / Back      map;  Menu / Start  pause menu
// The buttons act as the keyboard's keys do, so everything the keys do the
// pad does too.
//
// A wheel, a throttle quadrant or a pad the browser doesn't know: teach it
// in the menu (Controls). Turn the wheel or push the lever and the axis that
// moved furthest is taken, with where it rests and where it ends; press a
// button to bind it to a key. What you teach is kept per device.
// ---------------------------------------------------------------------------

const STORE = 'ship-sim.pads';
const DEAD = 0.1;

/** Standard-mapping buttons, as the key each stands for. */
const STANDARD_BUTTONS = {
  0: 'KeyH', // A / cross
  1: 'KeyZ', // B / circle
  2: 'KeyT', // X / square
  3: 'KeyV', // Y / triangle
  4: 'KeyQ', // LB
  5: 'KeyE', // RB
  8: 'KeyM', // View / Back / Share
  9: 'Escape', // Menu / Start / Options
  10: 'KeyL', // L3
  11: 'KeyB', // R3
  12: 'KeyW', // d-pad up
  13: 'KeyS', // d-pad down
  14: 'BracketLeft', // d-pad left
  15: 'BracketRight', // d-pad right
};

/** What a learned button can do (for the menu). */
export const PAD_ACTIONS = [
  ['KeyH', 'Horn'],
  ['KeyZ', 'All stop'],
  ['KeyW', 'Throttle up'],
  ['KeyS', 'Throttle down'],
  ['KeyQ', 'Thruster port'],
  ['KeyE', 'Thruster starboard'],
  ['KeyT', 'Autopilot'],
  ['BracketLeft', 'Course −1°'],
  ['BracketRight', 'Course +1°'],
  ['KeyV', 'Camera'],
  ['KeyB', 'Console'],
  ['KeyL', 'Mission action'],
  ['KeyX', 'Centre the wheel'],
  ['KeyM', 'Map'],
  ['Escape', 'Pause menu'],
];

const clamp = (x, a, b) => Math.min(Math.max(x, a), b);

function loadBindings() {
  try {
    return JSON.parse(localStorage.getItem(STORE) || '{}');
  } catch {
    return {};
  }
}

/** An axis source's value, 0 at rest and 1 at full travel (or -1..1 for a centred one). */
function readSource(pad, src) {
  if (!src) return null;
  const raw = src.type === 'button' ? pad.buttons[src.index]?.value ?? 0 : pad.axes[src.index] ?? 0;
  if (src.centred) {
    // A wheel: rest in the middle, full right at `full`.
    const span = src.full - src.rest || 1;
    return clamp((raw - src.rest) / span, -1, 1);
  }
  const span = src.full - src.rest || 1;
  return clamp((raw - src.rest) / span, 0, 1);
}

export class GamepadInput {
  /**
   * @param o { key(code, down): press or release a key as the keyboard would }
   */
  constructor(o) {
    this.o = o;
    this.bindings = loadBindings();
    this.held = new Map(); // pad index -> Set of key codes held down by it
    this.learning = null; // { padIndex, what, base, resolve }
    this.prevSteer = null;
    this.prevThrottle = null;
    this.trigPrev = 0;
    this.connected = [];
    window.addEventListener('gamepadconnected', () => this.o.onChange?.());
    window.addEventListener('gamepaddisconnected', (e) => {
      this.release(e.gamepad.index);
      this.o.onChange?.();
    });
  }

  pads() {
    return [...(navigator.getGamepads?.() ?? [])].filter(Boolean);
  }

  save() {
    try {
      localStorage.setItem(STORE, JSON.stringify(this.bindings));
    } catch {
      // Private browsing: bindings last for this visit.
    }
  }

  /** Bindings for a pad: learned ones, else none (standard pads need none). */
  bound(pad) {
    return this.bindings[pad.id] ?? null;
  }

  release(index) {
    const set = this.held.get(index);
    if (!set) return;
    for (const code of set) this.o.key(code, false);
    set.clear();
  }

  setKey(index, code, down) {
    let set = this.held.get(index);
    if (!set) this.held.set(index, (set = new Set()));
    if (down === set.has(code)) return;
    if (down) set.add(code);
    else set.delete(code);
    this.o.key(code, down);
  }

  // --- Learning a wheel or a lever ------------------------------------------------------

  /**
   * Start learning on pad `padIndex`:
   *   'steer'     turn the wheel (or push the stick) fully to starboard
   *   'throttle'  push the lever fully ahead
   *   'button:CODE' press the button for that key
   * Returns a promise of a short description, or null if cancelled.
   */
  learn(padIndex, what) {
    this.cancelLearn();
    const pad = this.pads().find((p) => p.index === padIndex);
    if (!pad) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.learning = {
        padIndex,
        what,
        base: { axes: [...pad.axes], buttons: pad.buttons.map((b) => b.value) },
        best: null,
        t: 0,
        resolve,
      };
    });
  }

  cancelLearn() {
    if (!this.learning) return;
    this.learning.resolve(null);
    this.learning = null;
  }

  stepLearn(dt, pad) {
    const L = this.learning;
    L.t += dt;
    if (L.t > 15) return this.cancelLearn();
    const { base } = L;
    const b = (this.bindings[pad.id] ??= {});
    if (L.what.startsWith('button:')) {
      const i = pad.buttons.findIndex((btn, k) => btn.pressed && base.buttons[k] < 0.5);
      if (i < 0) return;
      const code = L.what.slice(7);
      b.buttons ??= {};
      // One button, one key.
      for (const [k, c] of Object.entries(b.buttons)) if (c === code) delete b.buttons[k];
      b.buttons[i] = code;
      this.finishLearn(`button ${i}`);
      return;
    }
    // The axis (or analogue button) that has moved furthest from rest.
    let best = null;
    pad.axes.forEach((a, i) => {
      const d = Math.abs(a - base.axes[i]);
      if (d > 0.5 && (!best || d > best.d)) best = { type: 'axis', index: i, d, full: a, rest: base.axes[i] };
    });
    pad.buttons.forEach((btn, i) => {
      const d = Math.abs(btn.value - base.buttons[i]);
      if (d > 0.5 && (!best || d > best.d)) best = { type: 'button', index: i, d, full: btn.value, rest: base.buttons[i] };
    });
    if (!best) {
      L.best = null;
      return;
    }
    // Wait until it has been held at the end for a moment.
    if (!L.best || L.best.index !== best.index || L.best.type !== best.type || Math.abs(L.best.full - best.full) > 0.02) {
      L.best = { ...best, since: L.t };
      return;
    }
    if (L.t - L.best.since < 0.6) return;
    const src = { type: best.type, index: best.index, rest: best.rest, full: best.full };
    if (L.what === 'steer') {
      // A wheel rests in the middle of its travel; take rest as the middle
      // even if it was a little off when learning started.
      src.centred = true;
      if (best.type === 'axis' && Math.abs(best.rest) < 0.3) src.rest = 0;
      b.steer = src;
    } else {
      // A lever rests at one end: a pedal at 0, an axis often at -1.
      b.throttle = src;
      b.throttleMode = 'set';
    }
    this.finishLearn(`${best.type} ${best.index}`);
  }

  finishLearn(text) {
    const L = this.learning;
    this.learning = null;
    this.save();
    L.resolve(text);
  }

  forget(id) {
    delete this.bindings[id];
    this.save();
  }

  // --- Every frame ----------------------------------------------------------------------

  /**
   * Reads the pads. Returns what they ask for this frame:
   *   steer     -1..1 wheel position, or null when no pad is steering
   *   throttle  { set: -1..1 } a lever position, or { rate: -1..1 } triggers, or null
   *   look      { x, y } right stick, -1..1
   */
  poll(dt) {
    const out = { steer: null, throttle: null, look: null, any: false };
    const pads = this.pads();
    this.connected = pads;
    for (const pad of pads) {
      if (this.learning?.padIndex === pad.index) {
        this.stepLearn(dt, pad);
        continue;
      }
      out.any = true;
      const learned = this.bound(pad);
      const standard = pad.mapping === 'standard';
      // Buttons.
      const map = { ...(standard ? STANDARD_BUTTONS : {}), ...(learned?.buttons ?? {}) };
      for (const [i, code] of Object.entries(map)) {
        const btn = pad.buttons[i];
        if (!btn) continue;
        // A learned axis on a button (a pedal) is not a key as well.
        if (learned?.throttle?.type === 'button' && learned.throttle.index === Number(i) && !learned.buttons?.[i]) continue;
        this.setKey(pad.index, code, btn.pressed);
      }
      // Steering: a learned wheel, else the left stick.
      if (learned?.steer) out.steer = readSource(pad, learned.steer);
      else if (standard) {
        const x = pad.axes[0] ?? 0;
        out.steer = Math.abs(x) < DEAD ? 0 : Math.sign(x) * (Math.abs(x) - DEAD) / (1 - DEAD);
      }
      // Throttle: a learned lever sets it; triggers move it.
      if (learned?.throttle) {
        let t = readSource(pad, learned.throttle);
        // A lever with a reverse button: held, the lever goes astern.
        if (learned.reverseButton != null && pad.buttons[learned.reverseButton]?.pressed) t = -t;
        out.throttle = { set: t };
      } else if (standard) {
        const rt = pad.buttons[7]?.value ?? 0;
        const lt = pad.buttons[6]?.value ?? 0;
        out.throttle = { rate: rt - lt };
      }
      if (standard) {
        const lx = pad.axes[2] ?? 0;
        const ly = pad.axes[3] ?? 0;
        out.look = { x: Math.abs(lx) < DEAD ? 0 : lx, y: Math.abs(ly) < DEAD ? 0 : ly };
      }
    }
    return out;
  }
}
