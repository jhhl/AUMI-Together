// Tracker worker: runs the camera trackers (Motion, Relative, Color, Distance) off the page's
// thread, so they can look at every camera frame without slowing drawing or sound.
// The page sends each new camera image as an ImageBitmap with the camera settings; here it is
// turned into the tracker frame (same transform as the play screen: camera.js drawTransformed),
// read back, and tracked. One frame is in flight at a time; the page sends the next when the
// result comes back, so a slow device skips frames instead of falling behind.
//
// Messages in:  {kind:'set', type, params} | {kind:'configure', params} | {kind:'reset'} | {kind:'clear'}
//               {kind:'cursor', at:{x,y}} | {kind:'learn', id, x, y}
//               {kind:'frame', bitmap, vw, vh, opts, width, height, time, debug}
// Messages out: {kind:'ready'} | {kind:'result', time, objects, debug, ms, width, height}
//               {kind:'learned', id, codes} | {kind:'error', message}

import { makeTracker } from './trackers.js';
import { drawTransformed } from '../camera/camera.js';

let tracker = null;
let canvas = null; let ctx = null;
let last = null; // the last tracker frame, for teaching colors
let poseVersion = -1; // pose thumbnails are sent again only when they change

function frame({ bitmap, vw, vh, opts, width, height, time, debug }) {
  if (!canvas) {
    canvas = new OffscreenCanvas(width, height);
    ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('no 2D canvas in this worker');
  }
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  ctx.clearRect(0, 0, width, height);
  drawTransformed(ctx, bitmap, vw, vh, opts, width, height);
  bitmap.close();
  const image = ctx.getImageData(0, 0, width, height);
  last = { data: image.data, width, height, time };
  const t0 = performance.now();
  const r = tracker ? tracker.process(last) : { objects: [] };
  const ms = performance.now() - t0;
  let dbg = null;
  if (!debug) poseVersion = -1; // send the pose pictures again when Show Poses is turned on
  if (debug && r.debug) {
    const d = r.debug;
    dbg = {
      size: d.size ?? { width, height },
      spots: d.spots?.map((s) => ({ x: s.x, y: s.y, moved: s.moved })),
      box: d.box, face: d.face, pose: d.pose && posePart(d.pose),
      area: d.area ? { hits: Int32Array.from(d.area.hits), width: d.area.width, height: d.area.height } : undefined,
    };
  }
  postMessage({ kind: 'result', time, objects: r.objects ?? [], pose: r.pose, debug: dbg, ms, width, height });
}

function posePart(p) {
  const fresh = p.version !== poseVersion;
  poseVersion = p.version;
  return { ...p, thumbs: fresh ? p.thumbs.map((t) => Uint16Array.from(t)) : undefined, live: p.live && Uint16Array.from(p.live), worst: p.worst && Uint16Array.from(p.worst) };
}

self.onmessage = ({ data: m }) => {
  try {
    switch (m.kind) {
      case 'set': tracker = m.type ? makeTracker(m.type, m.params) : null; last = null; poseVersion = -1; break;
      case 'train': tracker?.setTraining?.(m.on); break;
      case 'configure': tracker?.configure?.(m.params); break;
      case 'reset': tracker?.reset?.(); break;
      case 'clear': tracker?.clear?.(); break;
      case 'cursor': if (tracker?.cursor) tracker.cursor = { ...m.at }; break;
      case 'learn': postMessage({ kind: 'learned', id: m.id, codes: last && tracker?.learnAt ? tracker.learnAt(last, m.x, m.y) : null }); break;
      case 'frame': frame(m); break;
      default: break;
    }
  } catch (e) {
    m.bitmap?.close?.();
    postMessage({ kind: 'error', message: e?.message ?? String(e), during: m.kind });
  }
};
postMessage({ kind: 'ready' });
