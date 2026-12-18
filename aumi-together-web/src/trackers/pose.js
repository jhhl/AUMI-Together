// Pose detector: a port of AUMI iOS PoseDetector.m (rel2.2.3) and its use in VideoViewController.
//
// Two modes, swapped by a double tap on the play screen:
// - Training: each camera frame becomes a thumbnail ("fingerprint"), kept in a list of the last
//   POSE_RECENT. When the newest is similar to all the others (Learn), the image has held still,
//   and unless it already matches a registered pose it is registered as the next one. The first
//   pose is the "No Pose" pose (silence); pose 1 plays the first sound box, pose 2 the second,
//   and so on, up to 32. A pose that matches one already registered is reported again.
// - Running: each frame's thumbnail is compared with the registered poses; the closest, if close
//   enough (Match), is the pose seen. Pose n moves the cursor onto sound box n; No Pose parks it.
//
// How a thumbnail is made and how two are compared are kept in makeThumbnail() and
// compareThumbnails() so either can be changed later.
// Thumbnail: the frame shrunk (area average) to THUMB_WIDTH × THUMB_HEIGHT, optionally contrast
// stretched ("Enhance", as iOS's vImageEndsInContrastStretch: 20% low, 15% high), stored in the
// color tracker's 4096-color rgb4 codes.
// Comparison (iOS fingerprintCompare): pixels whose red, green or blue differ by more than 16
// (of 255) are counted; the result is their average difference, 0 (same) to 1 (opposite).
// Pixels that differ less are ignored, so camera noise doesn't count.

import { rgbToCode, CODE_TO_C8 } from './rgb4.js';

export const POSE_MAX = 33; // "No Pose" + 32 (PoseDetector.h MAX_POSES)
export const POSE_RECENT = 30; // thumbnails that must agree before a pose is registered (INCOMING_CAPACITY)
export const THUMB_WIDTH = 64;
export const THUMB_HEIGHT = 48;
const THUMB_PIXELS = THUMB_WIDTH * THUMB_HEIGHT;
const ETA = 16; // channel differences up to this don't count (iOS eta)
// iOS VideoOptionsViewController slider ranges and PoseDetector.h defaults
export const POSE_RANGES = {
  learning: { min: 0.001, max: 0.2, step: 0.001 },
  matching: { min: 0.001, max: 0.25, step: 0.001 },
};
export const POSE_DEFAULTS = Object.freeze({ learning: 0.05, matching: 0.15, enhance: false });

// |a − b| in 8-bit units for two 4-bit channel codes
const DIFF = new Uint8Array(256);
for (let a = 0; a < 16; a++) for (let b = 0; b < 16; b++) DIFF[a * 16 + b] = Math.abs(CODE_TO_C8[a] - CODE_TO_C8[b]);

const sums = new Float64Array(THUMB_PIXELS * 3); const counts = new Uint32Array(THUMB_PIXELS);
const hist = new Uint32Array(256);

/**
 * A frame ({data RGBA, width, height}) as a thumbnail: Uint16Array of rgb4 codes, row by row.
 * @param {Uint16Array} [out] reused if given
 */
export function makeThumbnail(frame, { enhance = false } = {}, out = new Uint16Array(THUMB_PIXELS)) {
  const { data, width, height } = frame;
  sums.fill(0); counts.fill(0);
  for (let y = 0; y < height; y++) {
    const ty = Math.min(THUMB_HEIGHT - 1, Math.floor((y * THUMB_HEIGHT) / height));
    for (let x = 0; x < width; x++) {
      const t = ty * THUMB_WIDTH + Math.min(THUMB_WIDTH - 1, Math.floor((x * THUMB_WIDTH) / width));
      const j = (y * width + x) * 4;
      sums[t * 3] += data[j]; sums[t * 3 + 1] += data[j + 1]; sums[t * 3 + 2] += data[j + 2];
      counts[t]++;
    }
  }
  for (let t = 0; t < THUMB_PIXELS; t++) {
    const n = counts[t] || 1;
    sums[t * 3] /= n; sums[t * 3 + 1] /= n; sums[t * 3 + 2] /= n;
  }
  const map = [null, null, null];
  if (enhance) for (let c = 0; c < 3; c++) map[c] = stretchTable(c);
  for (let t = 0; t < THUMB_PIXELS; t++) {
    let r = Math.round(sums[t * 3]); let g = Math.round(sums[t * 3 + 1]); let b = Math.round(sums[t * 3 + 2]);
    if (enhance) { r = map[0][r]; g = map[1][g]; b = map[2][b]; }
    out[t] = rgbToCode(r, g, b);
  }
  return out;
}

/** Ends-in contrast stretch for channel c: the darkest 20% go to 0, the brightest 15% to 255. */
function stretchTable(c) {
  hist.fill(0);
  for (let t = 0; t < THUMB_PIXELS; t++) hist[Math.round(sums[t * 3 + c])]++;
  const lowAt = THUMB_PIXELS * 0.2; const highAt = THUMB_PIXELS * 0.85;
  let lo = 0; let hi = 255; let acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= lowAt) { lo = v; break; } }
  acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= highAt) { hi = v; break; } }
  const table = new Uint8Array(256);
  const span = Math.max(1, hi - lo);
  for (let v = 0; v < 256; v++) table[v] = Math.max(0, Math.min(255, Math.round(((v - lo) * 255) / span)));
  return table;
}

/** How different two thumbnails are: 0 (the same) to 1 (iOS fingerprintCompare). */
export function compareThumbnails(a, b) {
  let sum = 0; let count = 0;
  for (let i = 0; i < a.length; i++) {
    const p = a[i]; const q = b[i];
    if (p === q) continue;
    const dr = DIFF[((p >> 8) & 15) * 16 + ((q >> 8) & 15)];
    const dg = DIFF[((p >> 4) & 15) * 16 + ((q >> 4) & 15)];
    const db = DIFF[(p & 15) * 16 + (q & 15)];
    if (dr > ETA || dg > ETA || db > ETA) { sum += dr + dg + db; count++; }
  }
  return count ? sum / (3 * count * 255) : 0;
}

/** Thumbnail as RGBA pixels (for showing it). */
export function thumbnailToRGBA(thumb, out = new Uint8ClampedArray(thumb.length * 4)) {
  for (let i = 0; i < thumb.length; i++) {
    const c = thumb[i];
    out[i * 4] = CODE_TO_C8[(c >> 8) & 15]; out[i * 4 + 1] = CODE_TO_C8[(c >> 4) & 15]; out[i * 4 + 2] = CODE_TO_C8[c & 15]; out[i * 4 + 3] = 255;
  }
  return out;
}

/**
 * The Pose tracker. process() returns { objects: [], pose } where pose is
 * { training, count, index, event } — index: the pose seen (0 = No Pose), or -1;
 * event: 'registered' (a new pose, training), 'again' (a known pose, training), 'match'
 * (running), or null.
 */
export class PoseTracker {
  constructor(params = {}) {
    this.poses = []; // { thumb, ratio }
    this.recent = Array.from({ length: POSE_RECENT }, () => new Uint16Array(THUMB_PIXELS));
    this.live = new Uint16Array(THUMB_PIXELS);
    this.training = false;
    this.version = 0; // changes when the poses change (so the page knows to copy them again)
    this.clear();
    this.configure(params);
  }

  configure(params = {}) {
    const p = params.pose ?? {};
    this.learning = p.learning || POSE_DEFAULTS.learning;
    this.matching = p.matching || POSE_DEFAULTS.matching;
    this.enhance = Boolean(p.enhance);
  }

  /** Forget the poses (iOS clearTraining; done when training starts). */
  clear() {
    this.poses = []; this.filled = 0; this.next = 0; this.lastFound = -1; this.worst = -1;
    this.version++;
  }

  reset() { /* the camera restarted: poses are kept */ }

  /** Training on (clears the poses, as iOS does) or off. */
  setTraining(on) {
    on = Boolean(on);
    if (on === this.training) return;
    this.training = on;
    if (on) this.clear();
    this.lastFound = -1;
  }

  /** Index of the registered pose closest to `thumb`, if within `tolerance`; sets each pose's ratio. */
  find(thumb, tolerance) {
    let best = -1; let min = 2;
    this.poses.forEach((p, i) => {
      p.ratio = compareThumbnails(p.thumb, thumb);
      if (p.ratio < min) { min = p.ratio; best = i; }
    });
    return min < tolerance ? best : -1;
  }

  process(frame) {
    return this.training ? this.#train(frame) : this.#run(frame);
  }

  #result(index, event, debugExtra = {}) {
    return {
      objects: [],
      pose: { training: this.training, count: this.poses.length, index, event },
      debug: {
        pose: {
          training: this.training, version: this.version, thumbs: this.poses.map((p) => p.thumb),
          ratios: this.poses.map((p) => p.ratio), threshold: this.training ? this.learning : this.matching, ...debugExtra,
        },
      },
    };
  }

  #run(frame) {
    makeThumbnail(frame, this, this.live);
    if (!this.poses.length) return this.#result(-1, null);
    const index = this.find(this.live, this.matching);
    return this.#result(index, index >= 0 ? 'match' : null);
  }

  #train(frame) {
    const thumb = makeThumbnail(frame, this, this.recent[this.next]);
    this.next = (this.next + 1) % POSE_RECENT;
    this.filled = Math.min(POSE_RECENT, this.filled + 1);
    const extra = () => ({ live: thumb, worst: this.worst >= 0 ? this.recent[this.worst] : null, worstRatio: this.worstRatio ?? 1 });
    if (this.poses.length >= POSE_MAX) return this.#result(-1, null, extra());
    // the newest against every other recent one: all must be within Learn
    this.worst = -1; this.worstRatio = 0;
    let ratio = 0;
    for (let i = 1; i < POSE_RECENT; i++) {
      const other = (this.next - 1 + i) % POSE_RECENT;
      if (i > this.filled - 1) { this.worst = other; this.worstRatio = 1; return this.#result(-1, null, extra()); } // not enough yet
      ratio = compareThumbnails(thumb, this.recent[other]);
      if (ratio > this.worstRatio) { this.worstRatio = ratio; this.worst = other; }
      if (ratio > this.learning) return this.#result(-1, null, extra());
    }
    // the image held still: is it a pose already? (stricter than when running, so more get registered)
    const known = this.find(thumb, this.matching * 0.5);
    if (known < 0) {
      this.poses.push({ thumb: Uint16Array.from(thumb), ratio });
      this.version++;
      this.lastFound = this.poses.length - 1;
      return this.#result(this.lastFound, 'registered', extra());
    }
    if (known !== this.lastFound) { this.lastFound = known; return this.#result(known, 'again', extra()); }
    return this.#result(-1, null, extra());
  }
}
