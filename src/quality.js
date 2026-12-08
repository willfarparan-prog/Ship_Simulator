// ---------------------------------------------------------------------------
// Automatic resolution: when frames start missing 60 fps, draw fewer pixels;
// when there has been room to spare for a while, try more again. Most of the
// GPU's work (the water above all) scales with pixel count, so this buys
// headroom without changing what is simulated or how anything looks up
// close, only how sharp it is.
// ---------------------------------------------------------------------------

const BUDGET = 1 / 60; // seconds per frame we aim for
const STEP = 0.1; // pixel-ratio change per adjustment

export class AdaptiveResolution {
  constructor(renderer, { max = Math.min(window.devicePixelRatio, 1.5), min = 0.7 } = {}) {
    this.renderer = renderer;
    this.max = max;
    this.min = Math.min(min, max);
    this.enabled = true;
    this.scale = max;
    this.times = [];
    this.window = 0; // seconds of frames gathered
    this.calm = 0; // seconds in a row with time to spare
    this.hold = 4; // seconds of calm needed before trying a sharper picture
    this.justRaised = false;
    renderer.setPixelRatio(this.scale);
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) this.set(this.max);
  }

  set(scale) {
    scale = Math.round(Math.min(this.max, Math.max(this.min, scale)) * 100) / 100;
    if (scale === this.scale) return;
    this.scale = scale;
    this.renderer.setPixelRatio(scale);
  }

  /** Call once per frame with the real (unclamped) frame time in seconds. */
  update(frameTime) {
    if (!this.enabled) return;
    // A long gap means the tab was hidden or the page paused: not our doing.
    if (frameTime > 0.25) return;
    this.times.push(frameTime);
    this.window += frameTime;
    if (this.window < 1) return;

    const n = this.times.length;
    const mean = this.window / n;
    const slow = this.times.filter((t) => t > BUDGET * 1.2).length / n;
    this.times.length = 0;
    this.window = 0;

    // Judge by the steady picture, not stray hitches (a garbage collection or
    // a one-off upload), which a lower resolution would not cure anyway.
    if (mean > BUDGET * 1.1 || slow > 0.2) {
      // Falling behind. If we only just went sharper, that was too far: back
      // off and wait longer before trying again.
      if (this.justRaised) this.hold = Math.min(this.hold * 2, 32);
      this.set(this.scale - STEP);
      this.calm = 0;
    } else if (slow < 0.08 && mean < BUDGET * 1.04) {
      this.calm += 1;
      if (this.calm >= this.hold && this.scale < this.max) {
        this.set(this.scale + STEP);
        this.calm = 0;
        this.justRaised = true;
        return;
      }
    } else {
      this.calm = 0;
    }
    this.justRaised = false;
  }
}
