import { test } from 'node:test';
import assert from 'node:assert/strict';

import { defaultSetup } from '../src/formats/aumiSetup.js';
import { makeInstrument, midiNoteName } from '../src/model/instrument.js';
import { buildSlots } from '../src/model/soundOrder.js';
import { layoutQuads, buildAreas, hitTest, pointInQuad, LAYOUT_MACROS } from '../src/model/layout.js';
import { SampleCache, SILENCE } from '../src/audio/sampleCache.js';
import { MotionTracker, ColorTracker } from '../src/trackers/trackers.js';
import { rgbToCode, C8_TO_CODE } from '../src/trackers/rgb4.js';
import { querySortItems } from '../src/ui/searchList.js';

const piano = makeInstrument({
  kind: 'sampler', scalable: true, midiLow: 36, midiHigh: 96,
  pool: Array.from({ length: 61 }, (_, i) => ({ name: String(36 + i).padStart(3, '0'), src: { url: `${36 + i}.mp3` }, rootNote: 36 + i })),
  metadata: { name: 'Piano' },
});
const setupWith = (patch) => { const s = defaultSetup(); Object.assign(s.scale, patch.scale ?? {}); Object.assign(s.layout, patch.layout ?? {}); Object.assign(s.instrument, patch.instrument ?? {}); return s; };

test('note names follow AUMI (36 = C2, 60 = C4)', () => {
  assert.equal(midiNoteName(36), 'C2');
  assert.equal(midiNoteName(61), 'C♯4');
});

test('melodic slots walk the scale from the base note', () => {
  const slots = buildSlots(piano, setupWith({ scale: { name: 'Major', baseNote: 60, maxNotes: 8 } }));
  assert.deepEqual(slots.map((s) => s.midi_note), [60, 62, 64, 65, 67, 69, 71, 72]);
  assert.deepEqual(slots[0].sources, ['s24']);
});

test('scale range limits notes (Minor range 24)', () => {
  const slots = buildSlots(piano, setupWith({ scale: { name: 'Minor', baseNote: 60, maxNotes: 64 } }));
  assert.equal(slots.at(-1).midi_note, 84);
});

test('modal scales move the base up into the instrument range', () => {
  const small = { ...piano, midiLow: 60, pool: piano.pool.slice(24) };
  const slots = buildSlots(small, setupWith({ scale: { name: 'Dorian', baseNote: 38, maxNotes: 3 } }));
  assert.deepEqual(slots.map((s) => s.midi_note), [62, 64, 65]);
});

test('percussive slots respect assignment order and Silence', () => {
  const cats = makeInstrument({ kind: 'sampler', pool: ['Aeow', 'Kitten 1', 'Kitten 2'].map((n) => ({ name: n, src: { url: n } })), metadata: { name: 'Cats' } });
  const slots = buildSlots(cats, setupWith({ scale: { maxNotes: 9 }, instrument: { assignment: ['Kitten 2', 'Silence', 'Aeow'] } }));
  assert.deepEqual(slots.map((s) => s.uiname), ['Kitten 2', 'Silence', 'Aeow', 'Kitten 1']);
  assert.equal(slots[1].silence, true);
  const bad = buildSlots(cats, setupWith({ scale: { maxNotes: 9 }, instrument: { assignment: ['Gone'] } }));
  assert.deepEqual(bad.map((s) => s.uiname), ['Aeow', 'Kitten 1', 'Kitten 2'], 'stale assignment ignored');
});

test('multisample melodic slots collect every region covering the key', () => {
  const inst = makeInstrument({
    kind: 'sampler', scalable: true, midiLow: 48, midiHigh: 72,
    pool: [
      { id: 'soft', keyRange: [48, 72], velRange: [0, 63], rootNote: 60, src: { blob: 'a' } },
      { id: 'loud', keyRange: [48, 72], velRange: [64, 127], rootNote: 60, src: { blob: 'b' } },
    ],
  });
  const slots = buildSlots(inst, setupWith({ scale: { baseNote: 60, maxNotes: 2 } }));
  assert.deepEqual(slots[0].sources, ['soft', 'loud']);
});

test('every layout macro produces n quads inside the unit square', () => {
  for (const { id } of LAYOUT_MACROS) {
    for (const n of [1, 5, 9, 16, 25, 36, 64]) {
      const qs = layoutQuads(n, { macro: id });
      assert.equal(qs.length, n, `${id} ${n}`);
      for (const q of qs) for (const v of q) assert.ok(v >= -0.01 && v <= 1.01, `${id} ${n} ${v}`);
    }
  }
});

test('grid puts the 5th of 9 sounds in the center (AUMI order9)', () => {
  const qs = layoutQuads(9, { macro: 'grid' });
  assert.ok(pointInQuad(0.5, 0.5, qs[4]));
});

test('areas fit to span and hit-test', () => {
  const setup = setupWith({ scale: { name: 'Chromatic', baseNote: 60, maxNotes: 4 }, layout: { macro: 'vertical', span: { w: 0.5, h: 0.5 } } });
  const areas = buildAreas(buildSlots(piano, setup), setup, piano);
  assert.equal(hitTest(areas, 0.1, 0.5), null, 'outside the span');
  assert.equal(hitTest(areas, 0.26, 0.5)?.slot.midi_note, 60);
  assert.equal(hitTest(areas, 0.74, 0.5)?.slot.midi_note, 63);
});

// ---------------------------------------------------------------- cache

const fakeBuffer = (frames) => ({ length: frames, numberOfChannels: 1 });
test('sample cache: dedupes in-flight loads, LRU-evicts, never evicts pinned', async () => {
  let loads = 0;
  const cache = new SampleCache({
    loadBytes: async (src) => { loads++; await new Promise((r) => setTimeout(r, 5)); return src.url; },
    decode: async () => fakeBuffer(1000), // 4000 bytes each
    maxBytes: 10000,
  });
  const [a, b] = await Promise.all([cache.get({ url: 'a' }), cache.get({ url: 'a' })]);
  assert.equal(a, b);
  assert.equal(loads, 1);
  cache.pin([{ url: 'a' }]);
  await cache.get({ url: 'b' });
  await cache.get({ url: 'c' }); // 12000 > 10000: evict oldest unpinned = b
  assert.ok(cache.has({ url: 'a' }));
  assert.ok(!cache.has({ url: 'b' }));
  assert.ok(cache.has({ url: 'c' }));
  assert.equal(await cache.get({ silence: true }), SILENCE);
});

test('sample cache: prefetch respects concurrency and priority', async () => {
  let active = 0; let peak = 0; const order = [];
  const cache = new SampleCache({
    loadBytes: async (src) => { active++; peak = Math.max(peak, active); order.push(src.url); await new Promise((r) => setTimeout(r, 5)); active--; return 0; },
    decode: async () => fakeBuffer(1), concurrency: 2,
  });
  cache.prefetch([{ url: 'late1' }, { url: 'late2' }, { url: 'late3' }], 20);
  cache.prefetch([{ url: 'now' }], 0);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(peak, 2);
  assert.ok(order.indexOf('now') < order.indexOf('late3'));
  assert.equal(cache.summary().entries, 4);
});

// ---------------------------------------------------------------- trackers

function frame(w, h, paint) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b] = paint(x, y); const j = (y * w + x) * 4; data[j] = r; data[j + 1] = g; data[j + 2] = b; data[j + 3] = 255; }
  return { data, width: w, height: h, time: 0 };
}

test('motion tracker: spots follow a moving texture and move the cursor the same way', () => {
  // a seeded random texture, then the same texture shifted 2 pixels right and 1 down
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const tex = Array.from({ length: 120 * 90 }, () => (rnd() > 0.5 ? 230 : 25));
  const shifted = (sx, sy) => frame(120, 90, (x, y) => { const v = tex[Math.max(0, Math.min(89, y - sy)) * 120 + Math.max(0, Math.min(119, x - sx))]; return [v, v, v]; });
  const t = new MotionTracker({ features: 60, minDist: 3, sensitivity: 0.5, multiplier: 2, smoothing: 0 });
  assert.equal(t.process(shifted(0, 0)).objects.length, 0);
  assert.ok(t.spots.length >= 30, `found ${t.spots.length} spots`);
  const r = t.process(shifted(2, 1));
  assert.equal(r.objects.length, 1);
  assert.ok(Math.abs(r.objects[0].dx - (2 / 120) * 2) < 0.005, `dx ${r.objects[0].dx}`);
  assert.ok(r.objects[0].dy > 0);
  assert.ok(r.debug.spots.some((s) => s.moved));
  const still = t.process(shifted(2, 1));
  assert.equal(still.objects.length, 0, 'no motion, no update');
});

test('color tracker range widens the match; distance mode maps area to height', () => {
  const f = frame(40, 30, (x) => (x < 20 ? [200, 30, 30] : [30, 30, 30]));
  const near = new ColorTracker({ colorRange: 1 });
  near.learnAt(f, 0.1, 0.5, 1);
  const g = frame(40, 30, (x) => (x < 20 ? [215, 45, 45] : [30, 30, 30])); // a slightly different red
  assert.equal(near.process(g).objects.length, 0);
  near.configure({ colorRange: 4 });
  assert.equal(near.process(g).objects.length, 1);
  const dist = new ColorTracker({ colorCodes: near.codes(), colorRange: 4, distance: true });
  const big = dist.process(f).objects[0].y;
  const small = dist.process(frame(40, 30, (x, y) => (x < 6 && y < 6 ? [200, 30, 30] : [30, 30, 30]))).objects[0].y;
  assert.ok(big < small, 'bigger (nearer) is higher on the screen');
});

test('color tracker learns a color and finds its centroid', () => {
  const red = (x, y) => (x < 10 && y > 30 ? [230, 20, 30] : [40, 120, 60]);
  const f = frame(64, 48, red);
  const t = new ColorTracker();
  const codes = t.learnAt(f, 4 / 63, 40 / 47, 1);
  assert.deepEqual(codes, [rgbToCode(230, 20, 30)]);
  const r = t.process(f);
  assert.ok(Math.abs(r.objects[0].x - 4.5 / 64) < 0.02);
  assert.ok(r.objects[0].y > 0.6);
});

test('rgb4 table is monotonic 0..15 like AUMI', () => {
  assert.equal(C8_TO_CODE[0], 0);
  assert.equal(C8_TO_CODE[255], 15);
  for (let i = 1; i < 256; i++) assert.ok(C8_TO_CODE[i] >= C8_TO_CODE[i - 1]);
});

// ---------------------------------------------------------------- lists

test('search/sort lists: all terms must match, sort and reverse', () => {
  const items = [{ n: 'Piano', t: 'melodic' }, { n: 'Cats', t: 'percussive' }, { n: 'Cat Loops', t: 'loop' }];
  const searchFields = (i) => [i.n, i.t];
  const byName = { compare: (a, b) => a.n.localeCompare(b.n) };
  assert.deepEqual(querySortItems(items, { query: 'cat', searchFields, sort: byName }).map((i) => i.n), ['Cat Loops', 'Cats']);
  assert.deepEqual(querySortItems(items, { query: 'cat loop', searchFields }).map((i) => i.n), ['Cat Loops']);
  assert.deepEqual(querySortItems(items, { searchFields, sort: { ...byName, desc: true } }).map((i) => i.n), ['Piano', 'Cats', 'Cat Loops']);
});

test('circle and semicircle areas are ring segments with curved edges; retired layouts open as circle', async () => {
  const { normalizeSetup } = await import('../src/formats/aumiSetup.js');
  const ring = layoutQuads(4, { macro: 'circle' });
  assert.ok(ring[0].length > 8, 'more corners than a box');
  assert.ok(!pointInQuad(0.5, 0.5, ring[0]), 'the middle of the ring is empty');
  assert.ok(pointInQuad(0.5, 0.1, ring[0]), 'the first segment is at the top');
  assert.ok(pointInQuad(0.9, 0.5, ring[1]), 'then clockwise');
  assert.ok(pointInQuad(0.1, 0.5, layoutQuads(4, { macro: 'circle', reverse: true })[1]), 'reversed: counterclockwise');
  const arch = layoutQuads(3, { macro: 'semicircle' });
  assert.ok(pointInQuad(0.1, 0.8, arch[0]) && pointInQuad(0.5, 0.15, arch[1]) && pointInQuad(0.9, 0.8, arch[2]), 'left, top, right');
  assert.ok(pointInQuad(0.5, 0.05, layoutQuads(1, { macro: 'circle' })[0]), 'one sound: the whole ring');
  assert.ok(!LAYOUT_MACROS.some((m) => m.id === 'spiral' || m.id === 'ring'));
  assert.equal(normalizeSetup({ layout: { macro: 'spiral' } }).layout.macro, 'circle');
  assert.equal(normalizeSetup({ layout: { macro: 'ring' } }).layout.macro, 'circle');
});
