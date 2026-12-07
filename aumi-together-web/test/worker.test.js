import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_FRAME_PIXELS, makeTracker } from '../src/trackers/trackers.js';
import { frameSize, MAX_FRAME_SIDE } from '../src/camera/camera.js';

// ---- a fake worker environment for trackerWorker.js: the "canvas" hands back preset pixels
let pixels = null; // {data, width, height}
const sent = [];
class FakeCanvas {
  constructor(w, h) { this.width = w; this.height = h; }
  getContext() {
    return {
      clearRect() {}, save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, drawImage() {}, set filter(_v) {},
      getImageData: (_x, _y, w, h) => {
        assert.equal(w, pixels.width); assert.equal(h, pixels.height);
        return { data: pixels.data, width: w, height: h };
      },
    };
  }
}
globalThis.OffscreenCanvas = FakeCanvas;
globalThis.self = globalThis;
globalThis.postMessage = (m) => sent.push(m);
await import('../src/trackers/trackerWorker.js');
const send = (m) => globalThis.onmessage({ data: m });

function image(width, height, dot) { // dark frame with a bright square at dot {x, y}
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const on = dot && Math.abs(x - dot.x) < 6 && Math.abs(y - dot.y) < 6;
    data.set(on ? [255, 40, 40, 255] : [10, 10, 10, 255], (y * width + x) * 4);
  }
  return { data, width, height };
}
const frameMsg = (time, debug = false) => ({ kind: 'frame', bitmap: { close() { this.closed = true; } }, vw: 640, vh: 480, opts: {}, width: pixels.width, height: pixels.height, time, debug });

test('the tracker worker says it is ready, tracks frames and closes their bitmaps', () => {
  assert.equal(sent[0].kind, 'ready');
  send({ kind: 'set', type: 'motion', params: {} });
  pixels = image(160, 120, { x: 40, y: 40 });
  const m = frameMsg(1, true);
  send(m);
  assert.ok(m.bitmap.closed);
  const r = sent.at(-1);
  assert.equal(r.kind, 'result'); assert.equal(r.time, 1); assert.equal(r.width, 160);
  assert.ok(Array.isArray(r.objects)); assert.ok(r.ms >= 0);
  assert.deepEqual(r.debug.size, { width: 160, height: 120 }); // for drawing the spots on the page
});

test('the tracker worker teaches colors from its last frame', () => {
  send({ kind: 'set', type: 'color', params: { colorCodes: [] } });
  send({ kind: 'learn', id: 7, x: 0.5, y: 0.5 });
  assert.deepEqual(sent.at(-1), { kind: 'learned', id: 7, codes: null }); // no frame yet
  pixels = image(160, 120, { x: 80, y: 60 });
  send(frameMsg(2));
  send({ kind: 'learn', id: 8, x: 0.5, y: 0.5 });
  const learned = sent.at(-1);
  assert.equal(learned.id, 8); assert.ok(learned.codes.length > 0);
  // and then finds that color
  send({ kind: 'configure', params: { colorCodes: learned.codes } });
  pixels = image(160, 120, { x: 120, y: 30 });
  send(frameMsg(3));
  const o = sent.at(-1).objects[0];
  assert.ok(Math.abs(o.x - 120 / 160) < 0.06 && Math.abs(o.y - 30 / 120) < 0.06, JSON.stringify(o));
});

test('the tracker worker reports errors instead of dying', () => {
  send({ kind: 'set', type: 'motion', params: {} });
  pixels = image(MAX_FRAME_SIDE + 10, MAX_FRAME_SIDE + 10); // bigger than the reused buffers
  const m = frameMsg(4);
  send(m);
  assert.equal(sent.at(-1).kind, 'error');
  assert.ok(m.bitmap.closed);
});

// ---- the page side: TrackerWorker with a fake Worker
class FakeWorker {
  static last = null;
  constructor() { this.posted = []; FakeWorker.last = this; }
  postMessage(m) { this.posted.push(m); }
  reply(m) { this.onmessage({ data: m }); }
  terminate() { this.terminated = true; }
}
globalThis.Worker = FakeWorker;
globalThis.createImageBitmap = async () => ({ close() {} });
const { TrackerWorker, WORKER_TRACKERS } = await import('../src/trackers/remote.js');
const video = { videoWidth: 640, videoHeight: 480 };

test('TrackerWorker keeps one frame in flight and passes results on', async () => {
  const results = [];
  const tw = new TrackerWorker({ onResult: (r) => results.push(r) });
  const w = FakeWorker.last;
  assert.equal(await tw.submit(video, {}, 160, 120, 1), false); // no tracker chosen yet
  tw.set('motion', {});
  assert.equal(await tw.submit(video, { zoom: 2, preset: 1 }, 160, 120, 1), true);
  assert.equal(await tw.submit(video, {}, 160, 120, 2), false); // busy: skipped
  const f = w.posted.at(-1);
  assert.equal(f.kind, 'frame'); assert.equal(f.vw, 640); assert.equal(f.opts.zoom, 2);
  w.reply({ kind: 'result', time: 1, objects: [{ x: 0.2, y: 0.3 }], ms: 1 });
  assert.equal(results.length, 1);
  assert.deepEqual(tw.tracker().cursor, { x: 0.2, y: 0.3 });
  assert.equal(await tw.submit(video, {}, 160, 120, 3), true); // free again
});

test('TrackerWorker proxies the tracker: cursor only for relative trackers, async learnAt', async () => {
  const tw = new TrackerWorker();
  const w = FakeWorker.last;
  tw.set('color', {});
  const t = tw.tracker();
  assert.equal(t.remote, true);
  assert.equal(t.cursor, undefined);
  const p = t.learnAt(null, 0.5, 0.5);
  const ask = w.posted.at(-1);
  assert.equal(ask.kind, 'learn');
  w.reply({ kind: 'learned', id: ask.id, codes: [1, 2, 3] });
  assert.deepEqual(await p, [1, 2, 3]);
  tw.set('relative', {});
  t.cursor = { x: 0.1, y: 0.9 };
  assert.deepEqual(w.posted.at(-1), { kind: 'cursor', at: { x: 0.1, y: 0.9 } });
  assert.deepEqual(WORKER_TRACKERS, ['motion', 'relative', 'color', 'distance', 'pose']);
});

test('TrackerWorker gives up on an error so the page can track instead', async () => {
  let failed = null;
  const tw = new TrackerWorker({ onFail: (e) => { failed = e; } });
  const w = FakeWorker.last;
  tw.set('motion', {});
  const learning = tw.tracker().learnAt(null, 0, 0);
  w.reply({ kind: 'error', message: 'boom' });
  assert.equal(failed.message, 'boom');
  assert.ok(w.terminated); assert.ok(tw.failed);
  assert.equal(await learning, null);
  assert.equal(await tw.submit(video, {}, 160, 120, 1), false);
});

test('frames fit the reused tracker buffers', () => {
  for (const preset of [0, 1, 2, 3]) for (const zoom of [0.5, 1, 4]) for (const aspect of [0.3, 4 / 3, 3]) {
    const { width, height } = frameSize({ preset, zoom }, aspect);
    assert.ok(width <= MAX_FRAME_SIDE && height <= MAX_FRAME_SIDE && width * height <= MAX_FRAME_PIXELS, `${preset} ${zoom} ${aspect}`);
  }
  // the buffers are reused across frame sizes
  const t = makeTracker('motion', {});
  t.process(image(320, 240)); const a = t.grayA;
  t.process(image(160, 120)); t.process(image(160, 120));
  assert.ok(t.grayA === a || t.grayB === a);
});
