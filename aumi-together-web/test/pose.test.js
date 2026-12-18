import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PoseTracker, makeThumbnail, compareThumbnails, thumbnailToRGBA, THUMB_WIDTH, THUMB_HEIGHT, POSE_MAX, POSE_RECENT, POSE_DEFAULTS,
} from '../src/trackers/pose.js';
import { makeTracker } from '../src/trackers/trackers.js';

// a 160×120 frame: a background color with a block at one of a few places ("poses")
function scene(n, { noise = 0, w = 160, h = 120, seed = 1 } = {}) {
  const data = new Uint8ClampedArray(w * h * 4);
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const bx = (n * 37) % (w - 40); const by = (n * 23) % (h - 40);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inBlock = x >= bx && x < bx + 40 && y >= by && y < by + 40;
    const base = inBlock ? [230, 60 + n * 7, 40] : [30, 90, 140];
    const j = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) data[j + c] = base[c] + (rnd() - 0.5) * noise;
    data[j + 3] = 255;
  }
  return { data, width: w, height: h };
}

test('a thumbnail is a 64×48 picture in 4096 colors', () => {
  const t = makeThumbnail(scene(1));
  assert.equal(t.length, THUMB_WIDTH * THUMB_HEIGHT);
  assert.ok(t.every((c) => c >= 0 && c < 4096));
  const rgba = thumbnailToRGBA(t);
  assert.equal(rgba.length, THUMB_WIDTH * THUMB_HEIGHT * 4);
  // the block is red-ish at its place, the background blue-ish
  const at = (x, y) => [...rgba.slice((y * THUMB_WIDTH + x) * 4, (y * THUMB_WIDTH + x) * 4 + 3)];
  assert.ok(at(1, 47)[2] > at(1, 47)[0]);
  const bx = Math.floor(((37 + 20) * THUMB_WIDTH) / 160); const by = Math.floor(((23 + 20) * THUMB_HEIGHT) / 120);
  assert.ok(at(bx, by)[0] > 150, JSON.stringify(at(bx, by)));
});

test('comparing thumbnails: noise is ignored, different poses differ', () => {
  const a = makeThumbnail(scene(1, { noise: 8, seed: 3 })); const a2 = makeThumbnail(scene(1, { noise: 8, seed: 9 }));
  const b = makeThumbnail(scene(3));
  assert.equal(compareThumbnails(a, Uint16Array.from(a)), 0);
  assert.ok(compareThumbnails(a, a2) < POSE_DEFAULTS.learning, `noise ${compareThumbnails(a, a2)}`);
  assert.ok(compareThumbnails(a, b) > POSE_DEFAULTS.matching, `poses ${compareThumbnails(a, b)}`);
  assert.equal(compareThumbnails(a, b), compareThumbnails(b, a));
});

test('Enhance stretches the contrast', () => {
  const dim = scene(2);
  for (let i = 0; i < dim.data.length; i += 4) for (let c = 0; c < 3; c++) dim.data[i + c] = 100 + dim.data[i + c] / 8;
  const plain = thumbnailToRGBA(makeThumbnail(dim));
  const enhanced = thumbnailToRGBA(makeThumbnail(dim, { enhance: true }));
  const range = (px) => { let lo = 255; let hi = 0; for (let i = 0; i < px.length; i += 4) { lo = Math.min(lo, px[i]); hi = Math.max(hi, px[i]); } return hi - lo; };
  assert.ok(range(enhanced) > range(plain) * 3, `${range(plain)} → ${range(enhanced)}`);
});

/** Feeds `frames` of pose n; @returns the events */
function hold(t, n, frames, opts) {
  const events = [];
  for (let i = 0; i < frames; i++) {
    const r = t.process(scene(n, { noise: 6, seed: i + 1 + n * 1000, ...opts }));
    assert.deepEqual(r.objects, []);
    if (r.pose.event) events.push([r.pose.event, r.pose.index]);
  }
  return events;
}

test('training: a pose held still for 30 frames is learned; the first is "No Pose"', () => {
  const t = new PoseTracker({ pose: { learning: 0.05, matching: 0.15 } });
  assert.equal(makeTracker('pose', {}).constructor, PoseTracker);
  t.setTraining(true);
  assert.deepEqual(hold(t, 0, POSE_RECENT - 1), [], 'not before 30 alike');
  assert.deepEqual(hold(t, 0, 1), [['registered', 0]]);
  assert.deepEqual(hold(t, 0, 40), [], 'held: not again');
  assert.deepEqual(hold(t, 1, 45), [['registered', 1]]);
  assert.deepEqual(hold(t, 2, 45), [['registered', 2]]);
  // a known pose again: reported, not learned again
  assert.deepEqual(hold(t, 1, 45), [['again', 1]]);
  assert.equal(t.poses.length, 3);
  // moving all the time: nothing learned
  const moving = [];
  for (let i = 0; i < 60; i++) { const r = t.process(scene(3 + (i % 5))); if (r.pose.event) moving.push(r.pose.event); }
  assert.deepEqual(moving, []);
  // starting training again forgets the poses
  t.setTraining(false); t.setTraining(true);
  assert.equal(t.poses.length, 0);
});

test('running: the closest pose within Match is seen; unknown pictures are not', () => {
  const t = new PoseTracker({});
  t.setTraining(true);
  for (const n of [0, 1, 2]) hold(t, n, 40);
  t.setTraining(false);
  for (const n of [2, 0, 1]) {
    const r = t.process(scene(n, { noise: 6, seed: 77 }));
    assert.deepEqual(r.pose, { training: false, count: 3, index: n, event: 'match' });
    assert.equal(r.debug.pose.ratios.length, 3);
    assert.ok(r.debug.pose.ratios[n] < 0.15);
  }
  const strange = scene(5); for (let i = 0; i < strange.data.length; i += 4) strange.data[i + 1] = 250;
  assert.equal(t.process(strange).pose.index, -1);
});

test('at most 33 poses (No Pose + 32)', () => {
  const t = new PoseTracker({});
  t.setTraining(true);
  // distinct flat colors make distinct poses
  const flat = (k) => {
    const w = 64; const h = 48; const data = new Uint8ClampedArray(w * h * 4);
    const rgb = [k % 4, Math.floor(k / 4) % 4, Math.floor(k / 16) % 4].map((v) => v * 85); // 64 clearly different colors
    for (let i = 0; i < data.length; i += 4) { data.set(rgb, i); data[i + 3] = 255; }
    return { data, width: w, height: h };
  };
  let learned = 0;
  for (let k = 0; k < 60; k++) for (let i = 0; i < POSE_RECENT; i++) if (t.process(flat(k)).pose.event === 'registered') learned++;
  assert.equal(t.poses.length, POSE_MAX);
  assert.equal(learned, POSE_MAX);
});

test('settings: Learn, Match and Enhance come from the setup (0 means the default)', () => {
  const t = new PoseTracker({ pose: { learning: 0.1, matching: 0, enhance: true } });
  assert.deepEqual([t.learning, t.matching, t.enhance], [0.1, 0.15, true]);
  t.configure({ pose: { learning: 0.02, matching: 0.2 } });
  assert.deepEqual([t.learning, t.matching, t.enhance], [0.02, 0.2, false]);
});
