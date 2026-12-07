// Gestures on the play surface that don't depend on the DOM (so they can be tested in Node).

/**
 * Counts quick taps in about the same place: up() returns true on the `count`th. A tap is a touch
 * (or click) lifted within `maxPress` ms; taps must follow within `maxGap` ms and stay within
 * `maxDist` (normalized screen units) of the first.
 */
export class MultiTap {
  constructor({ count = 3, maxPress = 350, maxGap = 450, maxDist = 0.05 } = {}) {
    Object.assign(this, { count, maxPress, maxGap, maxDist });
    this.reset();
  }
  reset() { this.taps = 0; this.first = null; this.downAt = null; this.lastUp = -Infinity; }
  down(x, y, t) {
    if (t - this.lastUp > this.maxGap || (this.first && Math.hypot(x - this.first.x, y - this.first.y) > this.maxDist)) {
      this.taps = 0; this.first = null;
    }
    this.first ??= { x, y };
    this.downAt = { x, y, t };
  }
  /** @returns {boolean} whether this completes the multi-tap */
  up(x, y, t) {
    const d = this.downAt; this.downAt = null;
    if (!d || t - d.t > this.maxPress || Math.hypot(x - this.first.x, y - this.first.y) > this.maxDist) { this.reset(); return false; }
    this.lastUp = t;
    if (++this.taps < this.count) return false;
    this.reset();
    return true;
  }
  /** Something else happened (a second finger, a drag): start counting again. */
  cancel() { this.reset(); }
}

/**
 * Two fingers held still for `holdMs` call onHold once (AUMI iOS: a two-finger hold toggles the
 * layout lock). Moving either finger more than `slop` restarts the wait, so a slow resize does not
 * lock; the timer is injectable for tests.
 */
export class TwoFingerHold {
  constructor({ holdMs = 3000, slop = 0.02, onHold, timers = globalThis } = {}) {
    Object.assign(this, { holdMs, slop, onHold, timers });
    this.timer = null; this.anchor = null; this.fired = false;
  }
  /** Fingers went down or moved: [{x, y}, {x, y}] */
  update(points) {
    if (this.fired) return;
    const moved = this.anchor && points.some((p, i) => Math.hypot(p.x - this.anchor[i].x, p.y - this.anchor[i].y) > this.slop);
    if (this.anchor && !moved) return;
    this.anchor = points.map((p) => ({ ...p }));
    this.timers.clearTimeout(this.timer);
    this.timer = this.timers.setTimeout(() => { this.timer = null; this.fired = true; this.onHold?.(); }, this.holdMs);
  }
  /** A finger lifted: stop waiting. */
  end() { this.timers.clearTimeout(this.timer); this.timer = null; this.anchor = null; this.fired = false; }
}
