// Tracker protocol (wiki: "Tracker Technology").
// A tracker receives frames {data: Uint8ClampedArray RGBA, width, height, time} and returns
//   { objects: [{ id, x, y, dx, dy, size, confidence }], debug?: {points?, box?} }
// x, y are ZO screen coordinates (already mirrored by the camera if needed).
// Trackers are pure (no DOM) so they can be moved into a Web Worker later.

import { rgbToCode } from './rgb4.js';

export const TRACKER_INFO = [
  { id: 'pointer', title: 'Touch / Mouse', icon: '👆', alt: 'Play with a finger, mouse, or head-pointer',
    help: 'The cursor follows your finger, mouse or any pointing device. No camera is needed. (AUMI "finger" tracker.)', legacy: 'finger' },
  { id: 'motion', title: 'Motion', icon: '🌊', alt: 'Cursor follows movement seen by the camera',
    help: 'Watches for movement between video frames and moves the cursor toward where the movement is. Sensitivity sets how small a movement counts. Replaces AUMI\'s KLT point tracker with a cheaper frame-difference tracker.', legacy: 'motion' },
  { id: 'color', title: 'Color', icon: '🎨', alt: 'Cursor follows a chosen color',
    help: 'Double-click (or double-tap) the video on a colored object to teach the tracker that color, then move the object. Colors are stored the same way AUMI iOS stores them, so old setups keep their colors.', legacy: 'color' },
  { id: 'face', title: 'Face', icon: '🙂', alt: 'Cursor follows your face',
    help: 'Uses the browser\'s built-in face detector where available (Chrome with the Shape Detection API). Falls back to Motion otherwise.', legacy: 'face' },
];

// ---------------------------------------------------------------- motion

export class MotionTracker {
  constructor(params = {}) { this.prev = null; this.cursor = { x: 0.5, y: 0.5 }; this.configure(params); }
  configure({ sensitivity = 1.5, features = 64, smoothing = 0.35 } = {}) {
    // AUMI sensitivity ~0.5..3; higher = smaller motion counts
    this.threshold = Math.max(6, 40 / Math.max(0.2, sensitivity));
    this.maxPoints = features;
    this.smoothing = smoothing;
  }
  reset() { this.prev = null; }
  process({ data, width, height, time }) {
    const n = width * height;
    const gray = new Uint8Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) gray[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
    const prev = this.prev;
    this.prev = gray;
    if (!prev || prev.length !== n) return { objects: [] };
    let sx = 0; let sy = 0; let sw = 0; let count = 0;
    const points = [];
    const step = Math.max(1, Math.floor(n / 4000));
    for (let i = 0; i < n; i++) {
      const d = Math.abs(gray[i] - prev[i]);
      if (d > this.threshold) {
        const x = i % width; const y = (i / width) | 0;
        const w = d - this.threshold;
        sx += x * w; sy += y * w; sw += w; count++;
        if (i % step === 0 && points.length < this.maxPoints) points.push([x / width, y / height]);
      }
    }
    const minCount = n * 0.002;
    if (count < minCount) return { objects: [], debug: { points } };
    const tx = sx / sw / width; const ty = sy / sw / height;
    const a = this.smoothing;
    const nx = this.cursor.x + (tx - this.cursor.x) * a;
    const ny = this.cursor.y + (ty - this.cursor.y) * a;
    const obj = { id: 0, x: nx, y: ny, dx: nx - this.cursor.x, dy: ny - this.cursor.y, size: count / n, confidence: Math.min(1, count / (n * 0.05)), time };
    this.cursor = { x: nx, y: ny };
    return { objects: [obj], debug: { points } };
  }
}

// ---------------------------------------------------------------- color

export class ColorTracker {
  constructor(params = {}) { this.map = new Uint8Array(4096); this.last = null; this.configure(params); }
  configure({ colorCodes = [], minFraction = 0.0015 } = {}) {
    this.map.fill(0);
    for (const c of colorCodes) if (c >= 0 && c < 4096) this.map[c] = 1;
    this.minFraction = minFraction;
  }
  codes() { const out = []; for (let i = 0; i < 4096; i++) if (this.map[i]) out.push(i); return out; }
  clear() { this.map.fill(0); }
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
    return this.codes();
  }
  process({ data, width, height, time }) {
    const n = width * height;
    let sx = 0; let sy = 0; let count = 0;
    let minX = width; let minY = height; let maxX = 0; let maxY = 0;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      if (this.map[rgbToCode(data[j], data[j + 1], data[j + 2])]) {
        const x = i % width; const y = (i / width) | 0;
        sx += x; sy += y; count++;
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    if (count < n * this.minFraction) return { objects: [] };
    const x = sx / count / width; const y = sy / count / height;
    const prev = this.last ?? { x, y };
    this.last = { x, y };
    return {
      objects: [{ id: 0, x, y, dx: x - prev.x, dy: y - prev.y, size: count / n, confidence: Math.min(1, count / (n * 0.02)), time }],
      debug: { box: { x: minX / width, y: minY / height, w: (maxX - minX) / width, h: (maxY - minY) / height } },
    };
  }
}

// ---------------------------------------------------------------- face

export class FaceTracker {
  constructor() {
    this.available = typeof globalThis.FaceDetector === 'function';
    this.detector = this.available ? new globalThis.FaceDetector({ fastMode: true, maxDetectedFaces: 4 }) : null;
    this.fallback = new MotionTracker();
    this.busy = false; this.lastResult = { objects: [] };
  }
  configure(p) { this.fallback.configure(p); }
  /** Needs the ImageBitmap/canvas too; async detection result is used on the following frame. */
  process(frame) {
    if (!this.detector || !frame.source) return this.fallback.process(frame);
    if (!this.busy) {
      this.busy = true;
      this.detector.detect(frame.source).then((faces) => {
        const W = frame.source.videoWidth || frame.source.width; const H = frame.source.videoHeight || frame.source.height;
        this.lastResult = {
          objects: faces.map((f, id) => {
            const b = f.boundingBox;
            const x = (b.x + b.width / 2) / W;
            return { id, x: frame.mirrored ? 1 - x : x, y: (b.y + b.height / 2) / H, dx: 0, dy: 0, size: (b.width * b.height) / (W * H), confidence: 1 };
          }),
        };
      }).catch(() => { this.detector = null; }).finally(() => { this.busy = false; });
    }
    return this.lastResult;
  }
}

export function makeTracker(type, params) {
  switch (type) {
    case 'motion': return new MotionTracker(params);
    case 'color': case 'distance': return new ColorTracker(params);
    case 'face': return new FaceTracker(params);
    default: return null; // pointer: handled by DOM events
  }
}
