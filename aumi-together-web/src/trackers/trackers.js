// Tracker protocol (wiki: "Tracker Technology").
// A tracker receives frames {data: Uint8ClampedArray RGBA, width, height, time, image?} and returns
//   { objects: [{ id, x, y, dx, dy, size, confidence }], debug?: {spots?, box?, face?} }
// x, y are ZO screen coordinates (the camera has already rotated/mirrored/zoomed the frame).
// Trackers are pure (no DOM) so they can be moved into a Web Worker later.
//
// Each tracker lists the settings it uses (TRACKER_INFO[].options) so the Camera and Trackers
// screen shows only those, as AUMI for iOS does.

import { rgbToCode } from './rgb4.js';
import { MAX_FRAME_SIDE } from '../camera/camera.js';
import { loadFaceDetector, FaceFinder, facePoint, detectorReady } from './blazeface.js';
import { PoseTracker } from './pose.js';

export const TRACKER_INFO = [
  { id: 'motion', title: 'Motion', icon: '🌊', alt: 'Cursor moves with the motion the camera sees', legacy: 'motion',
    options: ['multiplier', 'smoothing', 'features', 'minDist', 'sensitivity', 'showFeatures'],
    help: 'Finds high-contrast spots in the image and follows them from frame to frame. Spots that move more than the sensitivity are "meaningful motion"; their average movement, multiplied, moves the cursor. If the cursor stays at an edge for 2 seconds it goes back to the center. Works best with good light and a plain background.' },
  { id: 'face', title: 'Face', icon: '🙂', alt: 'Cursor follows your face', legacy: 'face',
    options: ['facePoint', 'showFeatures'],
    help: 'Puts the cursor on the nose, forehead or above the head (halo) of the nearest face it finds (MediaPipe BlazeFace, which comes with AUMI Together, so it works offline). It keeps finding the face when the head is tilted or turned to the side. When it cannot find a face it leaves the cursor where it is. The first time, loading the face detector takes a few seconds.' },
  { id: 'color', title: 'Color', icon: '🎨', alt: 'Cursor follows a chosen color', legacy: 'color',
    options: ['colorRange', 'showFeatures', 'colorClear'],
    help: 'Puts the cursor in the middle of the biggest patch of the tracked color (other patches of it are ignored). Double-click (double-tap) the video on a colored object to add its color; do it again to add more shades. A bright sticker on a glove, hat or stick works well. Colors are stored as in AUMI iOS, so old setups keep their colors.' },
  { id: 'distance', title: 'Distance', icon: '↕️', alt: 'Color tracker where nearer moves the cursor down', legacy: 'distance',
    options: ['colorRange', 'showFeatures', 'colorClear'],
    help: 'Like Color, but up and down come from how big the colored area looks: move the object toward the camera to go down, away to go up (as in AUMI iOS). Left and right work as usual.' },
  { id: 'relative', title: 'Relative', icon: '⇔', alt: 'Motion picks one of four sounds around the center; stillness brings the cursor back', legacy: 'motion',
    options: ['multiplier', 'smoothing', 'features', 'minDist', 'sensitivity', 'stillLimit', 'returnTime', 'showFeatures'],
    help: 'The Motion tracker with four sound areas around the center: up, right, down and left (the first four sounds of the instrument, in its sound order). Moving pushes the cursor out from the center into an area. When the motion drops below the Still Below limit, the cursor glides back to the middle over the return time, so you can see it reset. (AUMI iOS "REL" instruments.)' },
  { id: 'pose', title: 'Pose', icon: '🧍', alt: 'Trained poses play the sound boxes', legacy: 'pose',
    options: ['poseTrain', 'poseLearn', 'poseMatch', 'poseEnhance', 'showFeatures'],
    help: 'Not a tracker as such: it learns poses — still pictures from the camera — and when it sees one again it moves the cursor onto that pose\'s sound box. Double-tap (double-click) the play screen, or use Train Poses here, to start training; it forgets the old poses. Hold still in each pose until its number shows on the cursor: the first pose is "No Pose", which plays nothing (training plays a chord to show it was learned); then pose 1 plays the first sound box, pose 2 the second, and so on, up to 32. Double-tap again to stop training and play. Learn is how alike the pictures must be while holding a pose; Match is how close a picture must be to a pose to play it; Enhance stretches the contrast first. Show Poses shows the little pictures it compares, with bars for how well each matches. (AUMI iOS Pose Detector.)' },
  { id: 'pointer', title: 'Touch', icon: '👆', alt: 'Play with a finger, mouse or head-pointer', legacy: 'finger',
    options: [],
    help: 'The cursor follows your finger, mouse or any pointing device. No video is used; the background color is shown. (AUMI "finger" tracker.) Touch also works with every other tracker: while a finger or mouse button is down, it moves the cursor and the camera is ignored; when you let go, the camera tracker carries on from there.' },
];

/** AUMI's ranges for tracker settings (VideoOptionsViewController). */
export const TRACKER_RANGES = {
  features: { min: 32, max: 400, step: 10 },
  minDist: { min: 1, max: 8, step: 1 },
  sensitivity: { min: 0, max: 3, step: 0.1 },
  multiplier: { min: 1, max: 4, step: 0.1 },
  smoothing: { min: 0, max: 0.95, step: 0.05 },
  colorRange: { min: 1, max: 8, step: 1 },
  returnTime: { min: 0.1, max: 0.2, step: 0.01 }, // seconds (Relative tracker)
  stillLimit: { min: 0.001, max: 0.05, step: 0.001 }, // screen fraction per frame (Relative tracker)
};

// Frames are at most MAX_FRAME_SIDE pixels on a side (camera.js frameSize), so working buffers are made once, this big.
export { MAX_FRAME_SIDE };
export const MAX_FRAME_PIXELS = MAX_FRAME_SIDE * MAX_FRAME_SIDE;

const toGray = (data, n, out) => {
  for (let i = 0, j = 0; i < n; i++, j += 4) out[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
  return out;
};

// ---------------------------------------------------------------- motion

const PATCH = 3; // patch radius: 7×7 patches
const SEARCH = 6; // search radius in pixels per frame

/**
 * Spots ("features") are corners with a strong minimum eigenvalue of the gradient matrix
 * (Shi–Tomasi, as KLT uses), picked strongest first, at least minDist pixels apart.
 */
export function findSpots(gray, width, height, { count = 50, minDist = 4, exclude = [] } = {}) {
  const m = PATCH + SEARCH + 1;
  const cand = [];
  for (let y = m; y < height - m; y += 2) {
    for (let x = m; x < width - m; x += 2) {
      let gxx = 0; let gyy = 0; let gxy = 0;
      for (let yy = y - 1; yy <= y + 1; yy++) {
        for (let xx = x - 1; xx <= x + 1; xx++) {
          const i = yy * width + xx;
          const gx = gray[i + 1] - gray[i - 1]; const gy = gray[i + width] - gray[i - width];
          gxx += gx * gx; gyy += gy * gy; gxy += gx * gy;
        }
      }
      const tr = gxx + gyy; const det = gxx * gyy - gxy * gxy;
      const minEig = tr / 2 - Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
      if (minEig > 400) cand.push([minEig, x, y]);
    }
  }
  cand.sort((a, b) => b[0] - a[0]);
  const d2 = Math.max(1, minDist * 2) ** 2; // closeness, in tracker pixels (×2: our frames are coarser than KLT's)
  const out = [];
  const taken = exclude.map((s) => [s.x, s.y]);
  for (const [, x, y] of cand) {
    if (out.length >= count) break;
    if (taken.some(([tx, ty]) => (tx - x) ** 2 + (ty - y) ** 2 < d2)) continue;
    taken.push([x, y]);
    out.push({ x, y, moved: false, still: 0 });
  }
  return out;
}

/** Block-match a spot from prev to cur; returns [dx, dy, error] */
function matchSpot(prev, cur, width, x, y) {
  let best = Infinity; let bx = 0; let by = 0;
  for (let dy = -SEARCH; dy <= SEARCH; dy++) {
    for (let dx = -SEARCH; dx <= SEARCH; dx++) {
      let sad = 0;
      for (let py = -PATCH; py <= PATCH && sad <= best; py++) { // stop once worse (ties finish, so they compare fairly)
        const a = (y + py) * width + x; const b = (y + py + dy) * width + x + dx;
        for (let px = -PATCH; px <= PATCH; px++) sad += Math.abs(prev[a + px] - cur[b + px]);
      }
      if (sad < best || (sad === best && dx * dx + dy * dy < bx * bx + by * by)) { best = sad; bx = dx; by = dy; }
    }
  }
  return [bx, by, best / ((2 * PATCH + 1) ** 2)];
}

export class MotionTracker {
  constructor(params = {}) { this.reset(); this.configure(params); }
  configure({ features = 50, minDist = 4, sensitivity = 0.5, multiplier = 1, smoothing = 0 } = {}) {
    Object.assign(this, { features, minDist, sensitivity, multiplier, smoothing });
    this.spots = this.spots?.slice(0, features) ?? [];
  }
  reset() { this.prev = null; this.spots = []; this.cursor = { x: 0.5, y: 0.5 }; this.vel = { x: 0, y: 0 }; this.edgeSince = null; this.lastSeed = 0; }

  process({ data, width, height, time = 0 }) {
    // two gray frames, made once at the largest frame size and swapped (no allocation per frame)
    if (width * height > MAX_FRAME_PIXELS) throw new RangeError(`frame ${width}×${height} is bigger than ${MAX_FRAME_SIDE}×${MAX_FRAME_SIDE}`);
    this.grayA ??= new Uint8Array(MAX_FRAME_PIXELS); this.grayB ??= new Uint8Array(MAX_FRAME_PIXELS);
    const gray = toGray(data, width * height, this.prev === this.grayA ? this.grayB : this.grayA);
    const prev = this.prev;
    const sameSize = this.prevSize === width * 65536 + height;
    this.prev = gray; this.prevSize = width * 65536 + height;
    if (!prev || !sameSize) { this.spots = findSpots(gray, width, height, { count: this.features, minDist: this.minDist }); return { objects: [], debug: { spots: this.spots, size: { width, height } } }; }

    // follow each spot; meaningful motion = moved more than the sensitivity
    const lim = PATCH + SEARCH + 1;
    let mx = 0; let my = 0; let moving = 0;
    const kept = [];
    for (const s of this.spots) {
      const [dx, dy, err] = matchSpot(prev, gray, width, s.x, s.y);
      const nx = s.x + dx; const ny = s.y + dy;
      if (err > 40 || nx < lim || ny < lim || nx >= width - lim || ny >= height - lim) continue; // lost
      s.moved = Math.hypot(dx, dy) > this.sensitivity;
      if (s.moved) { mx += dx; my += dy; moving++; s.still = 0; } else s.still = (s.still ?? 0) + 1;
      s.x = nx; s.y = ny;
      kept.push(s);
    }
    this.spots = kept;
    // now and then: recycle spots that have been still for about 2 seconds (so new motion
    // elsewhere gets spots), and top up lost ones
    if (time - this.lastSeed > 500) {
      const stale = kept.filter((sp) => sp.still > 60).sort((a, b) => b.still - a.still).slice(0, Math.ceil(this.features * 0.2));
      if (stale.length) { this.spots = kept.filter((sp) => !stale.includes(sp)); this.recycled = stale; }
    }
    if (this.spots.length < this.features * 0.9 && time - this.lastSeed > 250) {
      this.lastSeed = time;
      const kept = this.spots;
      const avoid = [...kept, ...(this.recycled ?? [])]; this.recycled = null;
      this.spots.push(...findSpots(gray, width, height, { count: this.features - kept.length, minDist: this.minDist, exclude: avoid }));
    }

    // average meaningful motion × multiplier, smoothed, moves the cursor (relative, like AUMI)
    const tx = moving ? (mx / moving / width) * this.multiplier : 0;
    const ty = moving ? (my / moving / height) * this.multiplier : 0;
    const a = this.smoothing;
    this.vel.x = this.vel.x * a + tx * (1 - a);
    this.vel.y = this.vel.y * a + ty * (1 - a);
    const before = { ...this.cursor };
    this.cursor.x = Math.max(0, Math.min(1, this.cursor.x + this.vel.x));
    this.cursor.y = Math.max(0, Math.min(1, this.cursor.y + this.vel.y));
    // two seconds at an edge: back to the center
    const atEdge = this.cursor.x < 0.01 || this.cursor.x > 0.99 || this.cursor.y < 0.01 || this.cursor.y > 0.99;
    if (!atEdge) this.edgeSince = null; else if (this.edgeSince === null) this.edgeSince = time; else if (time - this.edgeSince > 2000) { this.cursor = { x: 0.5, y: 0.5 }; this.edgeSince = null; }
    const dx = this.cursor.x - before.x; const dy = this.cursor.y - before.y;
    const debug = { spots: this.spots, size: { width, height } };
    if (Math.abs(dx) + Math.abs(dy) < 1e-4) return { objects: [], debug };
    return { objects: [{ id: 0, ...this.cursor, dx, dy, size: moving / Math.max(1, this.spots.length), confidence: Math.min(1, moving / 5), time }], debug };
  }
}

// ---------------------------------------------------------------- relative

/** Relative tracker defaults: return time (s) and the still limit (screen fraction per frame). */
export const RELATIVE_DEFAULTS = Object.freeze({ returnTime: 0.15, stillLimit: 0.01 });

/**
 * Motion tracking for the four relative areas: motion pushes the cursor out from the center.
 * When the cursor's speed drops below `stillLimit` (screen fraction per frame) it glides back
 * to the center over `returnTime` seconds (eased, so the reset is visible). New motion stops the glide.
 */
export class RelativeTracker extends MotionTracker {
  configure({ returnTime = RELATIVE_DEFAULTS.returnTime, stillLimit = RELATIVE_DEFAULTS.stillLimit, ...rest } = {}) {
    super.configure(rest);
    this.returnTime = Math.max(0.1, Math.min(0.2, Number(returnTime) || RELATIVE_DEFAULTS.returnTime));
    this.stillLimit = Math.max(0.001, Math.min(0.05, Number(stillLimit) || RELATIVE_DEFAULTS.stillLimit));
  }
  reset() { super.reset(); this.glide = null; }

  process(frame) {
    const r = super.process(frame);
    const time = frame.time ?? 0;
    if (Math.hypot(this.vel.x, this.vel.y) >= this.stillLimit) { this.glide = null; return r; }
    const c = this.cursor;
    if (c.x === 0.5 && c.y === 0.5) { this.glide = null; return { objects: [], debug: r.debug }; }
    if (!this.glide) this.glide = { from: { ...c }, start: time };
    const k = Math.max(0, Math.min(1, (time - this.glide.start) / (this.returnTime * 1000)));
    const e = k * k * (3 - 2 * k);
    const { from } = this.glide;
    const x = k >= 1 ? 0.5 : from.x + (0.5 - from.x) * e;
    const y = k >= 1 ? 0.5 : from.y + (0.5 - from.y) * e;
    const dx = x - c.x; const dy = y - c.y;
    this.cursor = { x, y };
    this.edgeSince = null;
    if (k >= 1) this.glide = null;
    return { objects: [{ id: 0, x, y, dx, dy, size: 0, confidence: 0, time }], debug: r.debug };
  }
}

// ---------------------------------------------------------------- color

export class ColorTracker {
  constructor(params = {}) { this.map = new Uint8Array(4096); this.match = new Uint8Array(4096); this.last = null; this.distance = false; this.configure(params); }
  /**
   * colorRange 1–8 (AUMI default 4): how close a pixel's color must be to a learned color.
   * Learned colors are 12-bit rgb4 codes; the range widens each channel by range/4 steps of 16.
   */
  configure({ colorCodes, minFraction = 0.0015, colorRange = 4, distance } = {}) {
    if (colorCodes) { this.map.fill(0); for (const c of colorCodes) if (c >= 0 && c < 4096) this.map[c] = 1; }
    if (distance !== undefined) this.distance = distance;
    this.minFraction = minFraction;
    this.colorRange = colorRange;
    this.#widen();
  }
  #widen() {
    const t = Math.floor(this.colorRange / 4);
    this.match.fill(0);
    for (let c = 0; c < 4096; c++) {
      if (!this.map[c]) continue;
      const r = c >> 8; const g = (c >> 4) & 15; const b = c & 15;
      for (let rr = Math.max(0, r - t); rr <= Math.min(15, r + t); rr++) for (let gg = Math.max(0, g - t); gg <= Math.min(15, g + t); gg++) for (let bb = Math.max(0, b - t); bb <= Math.min(15, b + t); bb++) this.match[(rr << 8) | (gg << 4) | bb] = 1;
    }
  }
  codes() { const out = []; for (let i = 0; i < 4096; i++) if (this.map[i]) out.push(i); return out; }
  clear() { this.map.fill(0); this.match.fill(0); }
  /** Teach colors from a small square of the frame around (x,y) in ZO coords. */
  learnAt(frame, x, y, radius = 3) {
    const { data, width, height } = frame;
    const cx = Math.round(x * (width - 1)); const cy = Math.round(y * (height - 1));
    for (let yy = Math.max(0, cy - radius); yy <= Math.min(height - 1, cy + radius); yy++) {
      for (let xx = Math.max(0, cx - radius); xx <= Math.min(width - 1, cx + radius); xx++) {
        const j = (yy * width + xx) * 4;
        this.map[rgbToCode(data[j], data[j + 1], data[j + 2])] = 1;
      }
    }
    this.#widen();
    return this.codes();
  }
  process({ data, width, height, time }) {
    const n = width * height;
    if (n > MAX_FRAME_PIXELS) throw new RangeError(`frame ${width}×${height} is bigger than ${MAX_FRAME_SIDE}×${MAX_FRAME_SIDE}`);
    // mask and hit list made once at the largest frame size (no allocation per frame)
    this.mask ??= new Uint8Array(MAX_FRAME_PIXELS); this.hitList ??= new Int32Array(MAX_FRAME_PIXELS);
    const mask = this.mask; mask.fill(0, 0, n);
    let count = 0;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      if (this.match[rgbToCode(data[j], data[j + 1], data[j + 2])]) { mask[i] = 1; this.hitList[count++] = i; }
    }
    const hits = this.hitList.subarray(0, count);
    if (count < n * this.minFraction) return { objects: [] };
    // AUMI ColorTracker: the cursor goes to the middle of the biggest connected patch of the color
    // (-tagAreas: / -biggestAreaOfThatColor:), not the average of every matching pixel
    const blob = biggestBlob(mask, width, height);
    const x = (blob.minX + blob.maxX + 1) / 2 / width;
    // Distance tracker (AUMI ColorTracker closeness): the bigger the patch looks (the nearer the
    // camera), the lower the cursor: y = sqrt(diagonal of its box / diagonal of the frame)
    const bw = (blob.maxX - blob.minX + 1) / width; const bh = (blob.maxY - blob.minY + 1) / height;
    const y = this.distance ? Math.sqrt(Math.sqrt(bw * bw + bh * bh) / Math.SQRT2) : (blob.minY + blob.maxY + 1) / 2 / height;
    const prev = this.last ?? { x, y };
    this.last = { x, y };
    return {
      objects: [{ id: 0, x, y, dx: x - prev.x, dy: y - prev.y, size: blob.count / n, confidence: Math.min(1, blob.count / (n * 0.02)), time }],
      debug: { box: { x: blob.minX / width, y: blob.minY / height, w: (blob.maxX - blob.minX) / width, h: (blob.maxY - blob.minY) / height }, area: { hits, width, height } },
    };
  }
}

let blobStack = null; // reused flood-fill stack

/**
 * The biggest 8-connected patch of a 0/1 mask (AUMI ColorTracker -tagAreas:, which first fills
 * single pixels that are surrounded on all 8 sides). Mutates the mask.
 * @returns {{count:number, minX:number, minY:number, maxX:number, maxY:number}}
 */
export function biggestBlob(mask, width, height) {
  const n = width * height; // the mask may be a bigger, reused buffer
  const around = [-width - 1, -width, -width + 1, -1, 1, width - 1, width, width + 1];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (!mask[i] && around.every((d) => mask[i + d])) mask[i] = 1;
    }
  }
  let best = { count: 0, minX: 0, minY: 0, maxX: width - 1, maxY: height - 1 };
  if (!blobStack || blobStack.length < n) blobStack = new Int32Array(Math.max(n, MAX_FRAME_PIXELS));
  const stack = blobStack; let top = 0; // each pixel is pushed at most once
  for (let start = 0; start < n; start++) {
    if (mask[start] !== 1) continue;
    const b = { count: 0, minX: width, minY: height, maxX: 0, maxY: 0 };
    mask[start] = 2; stack[top++] = start;
    while (top) {
      const i = stack[--top];
      const x = i % width; const y = (i / width) | 0;
      b.count++;
      if (x < b.minX) b.minX = x; if (x > b.maxX) b.maxX = x; if (y < b.minY) b.minY = y; if (y > b.maxY) b.maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          const k = yy * width + xx;
          if (mask[k] === 1) { mask[k] = 2; stack[top++] = k; }
        }
      }
    }
    if (b.count > best.count) best = b;
  }
  return best;
}

// ---------------------------------------------------------------- face

/**
 * Face: MediaPipe BlazeFace (see blazeface.js) puts the cursor on the nearest face (its nose,
 * forehead or a halo above the head: params.facePoint),
 * also when the head is tilted or turned. While it loads the cursor stays put; when no face is
 * found it stays where it was (as AUMI iOS). If the detector can't be loaded (or outside a
 * browser) the Motion tracker is used, and onStatus says so.
 */
export class FaceTracker {
  constructor(params = {}, { onStatus } = {}) {
    this.fallback = new MotionTracker(params);
    this.finder = null; this.failed = false; this.point = params.facePoint ?? 'nose';
    if (typeof document === 'undefined' || typeof OffscreenCanvas === 'undefined') { this.failed = true; return; }
    if (!detectorReady) onStatus?.('Loading the face detector…', 0);
    loadFaceDetector().then((d) => {
      this.finder = new FaceFinder(d);
      onStatus?.('Face detector ready.', 2500);
    }).catch((e) => {
      this.failed = true;
      onStatus?.(`The face detector could not be loaded (${e?.message ?? e}); the Face tracker is using Motion instead.`, 8000);
    });
  }
  configure(p) { this.fallback.configure(p); this.point = p.facePoint ?? 'nose'; }
  reset() { this.fallback.reset(); }
  process(frame) {
    if (this.finder && frame.image) {
      let face = null;
      try { face = this.finder.find(frame.image); } catch { face = null; }
      if (!face) return { objects: [] };
      const at = facePoint(face, this.point, frame.width, frame.height);
      return {
        objects: [{ id: 0, x: at.x, y: at.y, dx: 0, dy: 0, size: face.w * face.h, confidence: 1, time: frame.time }],
        debug: { face: { x: face.x - face.w / 2, y: face.y - face.h / 2, w: face.w, h: face.h } },
      };
    }
    if (this.failed) return this.fallback.process(frame);
    return { objects: [] }; // still loading
  }
}

export function makeTracker(type, params, hooks = {}) {
  switch (type) {
    case 'motion': return new MotionTracker(params);
    case 'relative': return new RelativeTracker(params);
    case 'color': return new ColorTracker({ ...params, distance: false });
    case 'distance': return new ColorTracker({ ...params, distance: true });
    case 'face': return new FaceTracker(params, hooks);
    case 'pose': return new PoseTracker(params);
    default: return null; // pointer: handled by DOM events
  }
}
