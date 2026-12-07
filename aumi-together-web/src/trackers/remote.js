// The page's side of the tracker worker (trackerWorker.js). WorkerTracker looks like a tracker to
// the app (configure, reset, clear, cursor, learnAt), but frames go in with submit() and results
// come back through onResult. If the worker can't start or fails, onFail is called and the app
// goes back to running trackers on the page.

/** Trackers that run in the worker (Face uses MediaPipe on the page). */
export const WORKER_TRACKERS = ['motion', 'relative', 'color', 'distance', 'pose'];

export class TrackerWorker {
  constructor({ onResult, onFail } = {}) {
    this.onResult = onResult; this.onFail = onFail;
    this.failed = false; this.busy = false; this.learnIds = 0; this.learning = new Map();
    this.type = null; this.cursorAt = { x: 0.5, y: 0.5 };
    this.stats = { frames: 0, ms: 0 };
    try {
      this.worker = new Worker(new URL('./trackerWorker.js', import.meta.url), { type: 'module' });
    } catch (e) { this.#fail(e); return; }
    this.worker.onmessage = ({ data: m }) => {
      if (m.kind === 'result') {
        this.busy = false;
        this.stats.frames++; this.stats.ms += m.ms;
        if (m.objects?.length) this.cursorAt = { x: m.objects[0].x, y: m.objects[0].y };
        this.onResult?.(m);
      } else if (m.kind === 'learned') {
        this.learning.get(m.id)?.(m.codes); this.learning.delete(m.id);
      } else if (m.kind === 'error') {
        this.busy = false;
        this.#fail(new Error(m.message));
      }
    };
    this.worker.onerror = (e) => { e.preventDefault?.(); this.#fail(new Error(e.message || 'the tracker worker could not start')); };
  }

  #fail(e) {
    if (this.failed) return;
    this.failed = true; this.busy = false;
    this.worker?.terminate();
    for (const done of this.learning.values()) done(null);
    this.learning.clear();
    this.onFail?.(e);
  }

  #post(m, transfer) { if (!this.failed) this.worker.postMessage(m, transfer ?? []); }

  /** Choose the tracker (null: none) and its settings. */
  set(type, params) { this.type = type; this.cursorAt = { x: 0.5, y: 0.5 }; this.#post({ kind: 'set', type, params }); }

  /**
   * Send the newest camera image, unless a frame is still being tracked (then this one is
   * skipped). @returns {Promise<boolean>} whether it was sent
   */
  async submit(video, opts, width, height, time, debug) {
    if (this.failed || this.busy || !this.type || !video.videoWidth) return false;
    this.busy = true;
    let bitmap;
    try { bitmap = await createImageBitmap(video); } catch { this.busy = false; return false; }
    if (this.failed) { bitmap.close(); return false; }
    const { rotate, mirror, zoom, brightness, contrast } = opts;
    this.#post({ kind: 'frame', bitmap, vw: video.videoWidth, vh: video.videoHeight, opts: { rotate, mirror, zoom, brightness, contrast }, width, height, time, debug }, [bitmap]);
    return true;
  }

  /** A tracker-like object for the app. */
  tracker() {
    const w = this;
    return {
      remote: true,
      configure: (p) => w.#post({ kind: 'configure', params: p }),
      reset: () => w.#post({ kind: 'reset' }),
      clear: () => w.#post({ kind: 'clear' }),
      /** Pose tracker: training on or off */
      setTraining: (on) => w.#post({ kind: 'train', on: Boolean(on) }),
      // relative trackers (Motion, Relative) have a cursor that a touch can move
      get cursor() { return ['motion', 'relative'].includes(w.type) ? w.cursorAt : undefined; },
      set cursor(at) { w.cursorAt = { ...at }; w.#post({ kind: 'cursor', at }); },
      /** Teach a color at (x, y) of the last frame: @returns {Promise<number[]|null>} the color codes */
      learnAt: (_frame, x, y) => new Promise((done) => {
        if (w.failed) { done(null); return; }
        const id = ++w.learnIds; w.learning.set(id, done); w.#post({ kind: 'learn', id, x, y });
      }),
    };
  }
}
