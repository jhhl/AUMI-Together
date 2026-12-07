// Face finding for the Face tracker: MediaPipe's BlazeFace (short range) face detector, kept in
// public/vendor/mediapipe (Apache 2.0) so it works offline. Only the face's position is used.
//
// Tilt and turn: BlazeFace finds faces turned to the side and tilted a long way (in tests, still
// found at 90°), and detections down to a low confidence are accepted. When the upright frame has
// no face, copies rotated by ±TILT degrees are tried too (the one that worked last first).
// With more than one face, the one nearest the last position is followed (the biggest at first).
// The loader needs a browser; unrotate(), pickFace() and facePoint() are pure, for tests.

const BASE = new URL('../../public/vendor/mediapipe/', import.meta.url);
export const TILT = 35; // degrees
const MIN_CONFIDENCE = 0.35;

let loading = null;
export let detectorReady = false;

/** Load (once) the MediaPipe face detector; GPU if the browser allows it, else CPU. */
export function loadFaceDetector() {
  loading ??= (async () => {
    const { FaceDetector } = await import(new URL('vision_bundle.mjs', BASE).href);
    const fileset = {
      wasmLoaderPath: new URL('wasm/vision_wasm_internal.js', BASE).href,
      wasmBinaryPath: new URL('wasm/vision_wasm_internal.wasm', BASE).href,
    };
    const make = (delegate) => FaceDetector.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: new URL('blaze_face_short_range.tflite', BASE).href, delegate },
      runningMode: 'IMAGE',
      minDetectionConfidence: MIN_CONFIDENCE,
    });
    let d;
    try { d = await make('GPU'); } catch { d = await make('CPU'); }
    detectorReady = true;
    return d;
  })();
  loading.catch(() => { loading = null; }); // let a later try load it again
  return loading;
}

/**
 * A point found in a copy of a w×h image rotated by `deg` about its center, back in the
 * original image (normalized 0–1 coordinates in, and out).
 */
export function unrotate(x, y, deg, w, h) {
  if (!deg) return { x, y };
  const a = (-deg * Math.PI) / 180;
  const px = (x - 0.5) * w; const py = (y - 0.5) * h;
  return { x: 0.5 + (px * Math.cos(a) - py * Math.sin(a)) / w, y: 0.5 + (px * Math.sin(a) + py * Math.cos(a)) / h };
}

/** Where a frame point lands in the copy rotated by `deg` (the inverse of unrotate). */
export const rotate = (x, y, deg, w, h) => unrotate(x, y, -deg, w, h);

/**
 * One face of a MediaPipe result, as normalized {x, y, w, h, keys}: x, y is the nose tip
 * (keypoint 2), or the middle of the box; w, h the box; keys the 6 BlazeFace keypoints (right eye,
 * left eye, nose tip, mouth, right ear, left ear) as {x, y}, if any. The face nearest `near`
 * ({x, y}, normalized), or else the biggest (nearest the camera).
 */
export function pickFace(result, W, H, near = null) {
  const faces = (result?.detections ?? []).map((d) => {
    const b = d.boundingBox; const nose = d.keypoints?.[2];
    return {
      x: nose ? nose.x : (b.originX + b.width / 2) / W,
      y: nose ? nose.y : (b.originY + b.height / 2) / H,
      w: b.width / W, h: b.height / H,
      keys: d.keypoints?.length >= 4 ? d.keypoints.map((k) => ({ x: k.x, y: k.y })) : null,
    };
  });
  if (!faces.length) return null;
  const better = near
    ? (a, b) => Math.hypot(b.x - near.x, b.y - near.y) < Math.hypot(a.x - near.x, a.y - near.y)
    : (a, b) => b.w * b.h > a.w * a.h;
  return faces.reduce((a, b) => (better(a, b) ? b : a));
}

/** Where on the face the cursor goes (Camera and Trackers: Nose, Forehead, Halo). */
export const FACE_POINTS = ['nose', 'forehead', 'halo'];
// BlazeFace has no point for the top of the head; face proportions give it: the eyes are about
// halfway between the chin and the top of the head, which is about 1.7 eyes-to-mouth distances
// above the eyes.
export const HEAD_TOP_ABOVE = 1.7; // top of the head: this many eyes-to-mouth distances above the eyes
export const HALO_ABOVE = 1.8; // halo: this many eyes-to-mouth distances above the eyes

/**
 * The cursor's point on a face (normalized). Directions follow the face, so a tilted head
 * tilts them too; the math is done in pixels (W×H) so the frame's shape doesn't skew it.
 * - nose: the nose tip
 * - forehead: halfway between the eye line and the top of the head (HEAD_TOP_ABOVE / 2
 *   eyes-to-mouth distances above the point between the eyes)
 * - halo: centered above the head (HALO_ABOVE eyes-to-mouth distances above the eyes)
 * Without keypoints, the box is used instead.
 */
export function facePoint(face, point, W, H) {
  const clamp = (v) => Math.max(0, Math.min(1, v));
  if (point === 'nose' || !FACE_POINTS.includes(point)) return { x: face.x, y: face.y };
  const k = face.keys;
  if (!k) { // the box (eyebrows to chin): forehead near its top, halo above it
    const cy = face.y; // the middle of the box when there are no keypoints
    return point === 'forehead' ? { x: face.x, y: clamp(cy - face.h * 0.45) } : { x: face.x, y: clamp(cy - face.h * 0.85) };
  }
  const P = (q) => ({ x: q.x * W, y: q.y * H });
  const e0 = P(k[0]); const e1 = P(k[1]); const mouth = P(k[3]);
  const eyes = { x: (e0.x + e1.x) / 2, y: (e0.y + e1.y) / 2 };
  const to = { x: mouth.x - eyes.x, y: mouth.y - eyes.y }; // eyes→mouth, measured upward
  const dist = point === 'forehead' ? HEAD_TOP_ABOVE / 2 : HALO_ABOVE;
  return { x: clamp((eyes.x - to.x * dist) / W), y: clamp((eyes.y - to.y * dist) / H) };
}

/** Finds the face in ImageData frames, trying tilted copies when the upright frame has none. */
export class FaceFinder {
  constructor(detector) { this.detector = detector; this.lastTilt = 0; this.last = null; this.src = null; this.rot = null; }

  /** @returns {{x, y, w, h, tilt}|null} normalized, in the frame's own coordinates */
  find(image) {
    const { width: W, height: H } = image;
    // upright first (BlazeFace itself copes with most tilts), then the tilt that worked last
    const tilts = [0, ...(this.lastTilt ? [this.lastTilt] : []), ...[TILT, -TILT].filter((t) => t !== this.lastTilt)];
    for (const tilt of tilts) {
      const near = this.last && tilt ? rotate(this.last.x, this.last.y, tilt, W, H) : this.last;
      const face = pickFace(this.detector.detect(tilt ? this.#rotated(image, tilt) : image), W, H, near);
      if (!face) continue;
      this.lastTilt = tilt;
      const at = unrotate(face.x, face.y, tilt, W, H);
      const keys = face.keys?.map((k) => unrotate(k.x, k.y, tilt, W, H)) ?? null;
      this.last = at;
      return { ...face, ...at, keys, tilt };
    }
    return null;
  }

  #rotated(image, deg) {
    const { width: W, height: H } = image;
    if (!this.src || this.src.width !== W || this.src.height !== H) {
      this.src = new OffscreenCanvas(W, H); this.rot = new OffscreenCanvas(W, H);
    }
    this.src.getContext('2d').putImageData(image, 0, 0);
    const c = this.rot.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = '#808080'; c.fillRect(0, 0, W, H);
    c.translate(W / 2, H / 2); c.rotate((deg * Math.PI) / 180); c.translate(-W / 2, -H / 2);
    c.drawImage(this.src, 0, 0);
    return this.rot;
  }
}
