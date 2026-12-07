import { test } from 'node:test';
import assert from 'node:assert/strict';

import { defaultSetup } from '../src/formats/aumiSetup.js';
import { makeInstrument, midiNoteName } from '../src/model/instrument.js';
import { buildSlots, maxNotesFor } from '../src/model/soundOrder.js';
import { layoutQuads, buildAreas, hitTest, pointInQuad, LAYOUT_MACROS } from '../src/model/layout.js';
import { SampleCache, SILENCE } from '../src/audio/sampleCache.js';
import { MotionTracker, ColorTracker, RelativeTracker, biggestBlob, makeTracker } from '../src/trackers/trackers.js';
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
  assert.ok(big > small, 'bigger (nearer) is lower on the screen (AUMI)');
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

test('color tracker follows the biggest patch of the color, not the average of all of it (AUMI)', () => {
  // a big red patch on the left, a small one on the right
  const red = (x, y) => ((x < 12 && y < 12) || (x >= 56 && y >= 40 && y < 44) ? [230, 20, 30] : [40, 120, 60]);
  const f = frame(64, 48, red);
  const t = new ColorTracker();
  t.learnAt(f, 2 / 63, 2 / 47, 1);
  const o = t.process(f).objects[0];
  assert.ok(Math.abs(o.x - 6 / 64) < 0.01 && Math.abs(o.y - 6 / 48) < 0.01, `${o.x}, ${o.y}`);
  // diagonal neighbours belong to the same patch; a pixel surrounded on all sides is filled in
  const m = new Uint8Array(25); [0, 6, 12, 18, 24].forEach((i) => { m[i] = 1; });
  assert.equal(biggestBlob(m, 5, 5).count, 5);
  const ring = new Uint8Array(9).fill(1); ring[4] = 0;
  assert.equal(biggestBlob(ring, 3, 3).count, 9);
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

test('AUMI 2.2.3 scales: Slendro (a mode), Whole, Jazz Minor, and the tone rows', async () => {
  const { scaleNamed, scaleIntervals } = await import('../src/model/scales.js');
  const notes = (name, base, n, random) => buildSlots(piano, setupWith({ scale: { name, baseNote: base, maxNotes: n } }), random).map((s) => s.midi_note);
  assert.deepEqual(notes('Slendro', 24, 6), [36, 38, 40, 43, 45, 48]); // modal: starts on an octave of the base inside the range
  assert.deepEqual(notes('Whole', 60, 4), [60, 62, 64, 66]);
  assert.deepEqual(notes('Jazz Minor', 60, 8), [60, 62, 63, 65, 67, 69, 71, 72]);
  assert.equal(scaleNamed('up down').name, 'Up Down'); // older web setups
  // Tone Row: all 12 notes once per octave, in a random order; a new order each time
  const row = notes('Tone Row', 60, 12, () => 0.5);
  assert.equal(new Set(row.map((n) => n % 12)).size, 12);
  assert.equal(row[0], 60);
  const r = scaleIntervals(scaleNamed('Tone Row'), () => 0);
  assert.deepEqual(r.pattern, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]); // random 0: the row in order
  // Tone Row D / P: the major / pentatonic notes, starting on the row's first note above the base
  const d = scaleIntervals(scaleNamed('Tone Row D'), () => 0.99);
  assert.equal(d.start, 11); // last of 0 2 4 5 7 9 11 picked first
  assert.equal(d.pattern.reduce((a, b) => a + b), 12);
  const p = notes('Tone Row P', 60, 5, () => 0.99);
  assert.deepEqual([...p.map((n) => (n - 60) % 12)].sort((a, b) => a - b), [0, 2, 4, 7, 9]);
  assert.equal(p[0], 69);
});

test('grids of 26–121 areas follow AUMI\'s order100 / order121 tables', () => {
  const cell = (n, g, i) => { const q = layoutQuads(n, { macro: 'grid', gap: 0 })[i]; const p = 1 / g; return [(q[0] - (0.5 - p / 2)) / p, (q[1] - (0.5 - p / 2)) / p].map((v) => Math.round(v * 2) / 2); };
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => cell(36, 6, i)), [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5], [-1.5, 0.5]]);
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => cell(49, 7, i)), [[0, 0], [-1, 0], [1, 0], [0, 1], [0, -1]]);
  // every cell used once
  const all = layoutQuads(64, { macro: 'grid', gap: 0 }).map((q) => `${q[0].toFixed(4)},${q[1].toFixed(4)}`);
  assert.equal(new Set(all).size, 64);
});

test('Sound Order pattern and scramble (AUMI SoundOrderViewController)', async () => {
  const { patternOrder, scrambleOrder } = await import('../src/model/soundOrder.js');
  const names = Array.from({ length: 25 }, (_, i) => `n${i + 1}`);
  assert.deepEqual(patternOrder(names, '1 3 5'), ['n1', 'n3', 'n5']);
  assert.deepEqual(patternOrder(names, '2 0 4'), ['n2', 'Silence', 'n4']);
  // ionian = 1 3 5 6 8 10 12 *12: a major scale from chromatic sounds, repeated an octave up until they run out
  assert.deepEqual(patternOrder(names, 'ionian'), ['n1', 'n3', 'n5', 'n6', 'n8', 'n10', 'n12', 'n13', 'n15', 'n17', 'n18', 'n20', 'n22', 'n24', 'n25']);
  assert.deepEqual(patternOrder(names.slice(0, 3), 'space'), ['n1', 'Silence', 'n2', 'Silence', 'n3', 'Silence']);
  assert.equal(patternOrder(names, 'hello'), null);
  assert.equal(patternOrder(names, '1 *0', 10).length, 10); // a pattern that never moves stops at the limit
  const sc = scrambleOrder(['a', 'b', 'Silence', 'a'], () => 0);
  assert.deepEqual(sc, ['a', 'b', 'Silence', 'a']);
  assert.deepEqual([...scrambleOrder(names, Math.random)].sort(), [...names].sort());
});

test('shift-click: the clicked point is a corner of the centered span (macCatalyst)', async () => {
  const { spanFromCorner } = await import('../src/model/layout.js');
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
  let s = spanFromCorner(0.9, 0.2); near(s.w, 0.8); near(s.h, 0.6);
  s = spanFromCorner(0.1, 0.8); near(s.w, 0.8); near(s.h, 0.6);
  s = spanFromCorner(0.5, 0.5); near(s.w, 0.02); near(s.h, 0.02);
  s = spanFromCorner(-1, 2); near(s.w, 1); near(s.h, 1);
});

test('melodic instruments can be reordered: the order is indexed by note − lowest note (AUMI)', () => {
  const names = piano.pool.map((p) => p.name);
  const swapped = [...names]; [swapped[24], swapped[26]] = [swapped[26], swapped[24]]; // C4 ↔ D4
  swapped.splice(28, 0, 'Silence'); // E4's place becomes a silence; the rest move up one
  const slots = buildSlots(piano, setupWith({ scale: { name: 'Major', baseNote: 60, maxNotes: 4 }, instrument: { assignment: swapped } }));
  assert.deepEqual(slots.map((s) => s.midi_note), [60, 62, 64, 65]);
  assert.deepEqual(slots.map((s) => s.sources[0] ?? null), ['s26', 's24', null, 's28']);
  assert.equal(slots[0].uiname, 'D4'); // labelled with the sound it plays
  assert.equal(slots[2].silence, true);
});

test('Relative tracker: the first 4 sounds go up, right, down, left around the center (any non-loop instrument)', () => {
  const s = setupWith({ scale: { maxNotes: 9 } });
  s.tracker.type = 'relative';
  const slots = buildSlots(piano, s);
  assert.deepEqual(slots.map((x) => x.uiname), ['C4', 'C♯4', 'D4', 'E♭4']);
  assert.deepEqual(slots.map((x) => x.index), [0, 1, 2, 3]);
  const areas = buildAreas(slots, s, piano);
  assert.equal(hitTest(areas, 0.5, 0.5), null, 'nothing in the middle');
  const [up, right, down, left] = areas.map((a) => a.center);
  assert.ok(up.y < 0.5 && down.y > 0.5 && right.x > 0.5 && left.x < 0.5 && up.x === 0.5 && right.y === 0.5);
  for (const a of areas) assert.equal(hitTest(areas, a.center.x, a.center.y)?.index, a.index);
  s.tracker.type = 'motion';
  assert.equal(buildSlots(piano, s).length, 9);
});

test('Relative tracker: with no motion the cursor glides back to the center over the return time', () => {
  const t = makeTracker('relative', { returnTime: 0.2 });
  assert.ok(t instanceof RelativeTracker);
  const w = 64; const h = 48; const data = new Uint8ClampedArray(w * h * 4).fill(128); // a still, plain picture
  t.process({ data, width: w, height: h, time: 0 });
  t.cursor = { x: 0.9, y: 0.3 };
  const at = (time) => t.process({ data, width: w, height: h, time }).objects[0];
  const a = at(100); // glide starts
  assert.ok(a.x > 0.89 && a.y < 0.31, 'starts where the cursor was');
  const b = at(200);
  assert.ok(b.x < 0.9 && b.x > 0.5 && b.y > 0.3 && b.y < 0.5, 'part way');
  const c = at(300);
  assert.deepEqual([c.x, c.y], [0.5, 0.5], 'back in the middle after 0.2 s');
  assert.equal(at(400), undefined, 'then still');
  assert.equal(makeTracker('relative', { returnTime: 1 }).returnTime, 0.2, 'at most 0.2 s');
});

test('Relative tracker: motion under the Still Below limit counts as stopped', () => {
  const w = 64; const h = 48; const data = new Uint8ClampedArray(w * h * 4).fill(128);
  const drift = (stillLimit) => {
    const t = makeTracker('relative', { stillLimit, smoothing: 0.95 });
    t.process({ data, width: w, height: h, time: 0 });
    t.cursor = { x: 0.8, y: 0.5 }; t.vel = { x: 0.005, y: 0 }; // slow drift (camera noise), decaying slowly
    return Boolean(t.glide ?? (t.process({ data, width: w, height: h, time: 50 }), t.glide));
  };
  assert.equal(drift(0.01), true, '0.5% per frame is under 1%: goes back');
  assert.equal(drift(0.002), false, 'but not under 0.2%');
});

test('Number of notes tops out at the instrument\'s own notes (MIDI 61, loops 16, at most 121)', () => {
  const s = setupWith({ scale: { name: 'Chromatic', baseNote: 36 } });
  assert.equal(maxNotesFor(piano, s), 61);
  assert.equal(maxNotesFor(makeInstrument({ kind: 'midi', midiLow: 36, midiHigh: 96, pool: [], metadata: { name: 'MIDI' } }), s), 61);
  assert.equal(maxNotesFor(piano, setupWith({ scale: { name: 'Major', baseNote: 48 } })), 29, 'C3 to C7 in Major');
  const cats = makeInstrument({ kind: 'sampler', pool: ['Aeow', 'Kitten 1', 'Kitten 2'].map((n) => ({ name: n, src: { url: n } })), metadata: { name: 'Cats' } });
  assert.equal(maxNotesFor(cats, s), 3);
  assert.equal(maxNotesFor(cats, setupWith({ instrument: { assignment: ['Aeow', 'Aeow', 'Silence', 'Kitten 1', 'Kitten 2'] } })), 5, 'copies and silences count');
  const loops = makeInstrument({ kind: 'loop', pool: Array.from({ length: 20 }, (_, i) => ({ name: `L${i}`, src: { url: `${i}` } })), metadata: { name: 'Loops' } });
  assert.equal(maxNotesFor(loops, s), 16);
});

test('Face tracker: BlazeFace face position, tilted copies mapped back, Motion outside a browser', async () => {
  const { unrotate, pickFace, facePoint, TILT } = await import('../src/trackers/blazeface.js');
  // a point found in a copy rotated 90° (square frame) is back where it was
  const p = unrotate(0.5, 0.25, 90, 100, 100); // straight up in the rotated copy…
  assert.ok(Math.abs(p.x - 0.25) < 1e-9 && Math.abs(p.y - 0.5) < 1e-9, '…is to the left in the frame');
  const q = unrotate(0.7, 0.4, TILT, 320, 240); const back = unrotate(q.x, q.y, -TILT, 320, 240);
  assert.ok(Math.abs(back.x - 0.7) < 1e-9 && Math.abs(back.y - 0.4) < 1e-9);
  assert.deepEqual(unrotate(0.3, 0.6, 0, 320, 240), { x: 0.3, y: 0.6 });
  // the biggest face wins; its nose tip is the point
  const det = (x, y, w, h, nose) => ({ boundingBox: { originX: x, originY: y, width: w, height: h }, keypoints: nose ? [{}, {}, nose] : undefined });
  const f = pickFace({ detections: [det(0, 0, 20, 20), det(100, 60, 80, 80, { x: 0.43, y: 0.41 })] }, 320, 240);
  assert.deepEqual(f, { x: 0.43, y: 0.41, w: 0.25, h: 1 / 3, keys: null });
  assert.deepEqual(pickFace({ detections: [det(100, 60, 80, 80)] }, 320, 240), { x: 140 / 320, y: 100 / 240, w: 0.25, h: 1 / 3, keys: null });
  assert.equal(pickFace({ detections: [] }, 320, 240), null);
  assert.deepEqual(pickFace({ detections: [det(0, 0, 20, 20), det(100, 60, 80, 80)] }, 320, 240, { x: 0.05, y: 0.05 }), { x: 10 / 320, y: 10 / 240, w: 20 / 320, h: 20 / 240, keys: null }, 'the face nearest the last one is followed');
  const t = makeTracker('face', {});
  assert.equal(t.failed, true, 'no browser: Motion');

  // where the cursor goes: eyes at y 100, nose 40 px below them, mouth 70 px below (a 400×300 frame)
  const n = (x, y) => ({ x: x / 400, y: y / 300 });
  const face = { x: 0.5, y: 140 / 300, w: 0.3, h: 0.5, keys: [n(170, 100), n(230, 100), n(200, 140), n(200, 170), n(130, 120), n(270, 120)] };
  const px = (p) => [Math.round(p.x * 400), Math.round(p.y * 300)];
  assert.deepEqual(px(facePoint(face, 'nose', 400, 300)), [200, 140]);
  // forehead: halfway between the eye line (100) and the top of the head (1.7 × 70 above the eyes)
  const fh = facePoint(face, 'forehead', 400, 300);
  assert.ok(Math.abs(fh.x * 400 - 200) < 1e-9 && Math.abs(fh.y * 300 - (100 - (1.7 * 70) / 2)) < 1e-9, `forehead at ${px(fh)}`);
  assert.deepEqual(px(facePoint(face, 'halo', 400, 300)), [200, 100 - Math.round(1.8 * 70)].map((v) => Math.max(0, v)), 'above the head');
  // a head on its side (eyes one above the other, nose to the left): "up" is to the right
  const tilted = { ...face, keys: [n(200, 70), n(200, 130), n(160, 100), n(130, 100), n(180, 40), n(180, 160)] };
  const ft = facePoint(tilted, 'forehead', 400, 300);
  assert.ok(Math.abs(ft.x * 400 - (200 + (1.7 * 70) / 2)) < 1e-9 && Math.abs(ft.y * 300 - 100) < 1e-9, `tilted forehead at ${px(ft)}`);
  // without keypoints: the box
  assert.deepEqual(px(facePoint({ x: 0.5, y: 0.5, w: 0.2, h: 0.4, keys: null }, 'forehead', 400, 300)), [200, 96]);
});
