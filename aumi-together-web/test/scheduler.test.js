import test from 'node:test';
import assert from 'node:assert/strict';
import { planEvent, NoteScheduler, chordFromLegacy, chordToLegacy, arpOrder } from '../src/audio/scheduler.js';
import { parseSetup, setupToLegacyDict, defaultSetup } from '../src/formats/aumiSetup.js';

const T = (o) => ({ action: 'now', bpm: 120, spb: 1, echos: 1, chordNotes: [], arp: { on: false, division: 4, order: 'up' }, ...o });
const env = (o) => ({ now: 10.2, baseTime: 0, count: 20, ...o }); // quantum 0.5 s at 120 BPM
const idx = (acts) => acts.map((a) => a.index);

test('None plays now; Last waits for the next beat; Dotted shifts every other beat', () => {
  assert.deepEqual(planEvent({ index: 3, vel: 1 }, T(), env()).map((a) => [a.time, a.index]), [[10.2, 3]]);
  assert.equal(planEvent({ index: 3, vel: 1 }, T({ action: 'last' }), env())[0].time, 10.5);
  assert.equal(planEvent({ index: 3, vel: 1 }, T({ action: 'dotty' }), env({ now: 10.6 }))[0].time, 11.25); // even beat (22): + half
  assert.equal(planEvent({ index: 3, vel: 1 }, T({ action: 'dotty' }), env())[0].time, 10.5); // odd beat (21): unchanged
});

test('Echo repeats on following beats, quieter each time', () => {
  const a = planEvent({ index: 5, vel: 1 }, T({ action: 'echo', echos: 4 }), env());
  assert.deepEqual(idx(a), [5, 5, 5, 5]);
  assert.deepEqual(a.map((x) => x.time), [10.5, 11, 11.5, 12]);
  assert.deepEqual(a.map((x) => x.vel), [1, 0.75, 0.5, 0.25]);
});

test('patterns: Up (and reversed), Mordent, Bach, Saron rest, out-of-range skipped', () => {
  assert.deepEqual(idx(planEvent({ index: 5, vel: 1 }, T({ action: 'scaleUp', echos: 4 }), env())), [5, 6, 7, 8]);
  assert.deepEqual(idx(planEvent({ index: 5, vel: 1 }, T({ action: 'scaleUp', echos: 3 }), env({ reverse: true }))), [5, 4, 3]);
  assert.deepEqual(idx(planEvent({ index: 5, vel: 1 }, T({ action: 'mordent', echos: 5 }), env())), [5, 6, 5, 4, 5]);
  assert.deepEqual(idx(planEvent({ index: 0, vel: 1 }, T({ action: 'bach', echos: 8 }), env())), [0, 2, 4, 7, 9, 4, 7, 9]);
  const saron = planEvent({ index: 5, vel: 1 }, T({ action: 'saron', echos: 16 }), env());
  assert.equal(saron.length, 15, 'step 15 (+99) is a rest');
  assert.deepEqual(idx(saron).slice(0, 4), [5, 3, 4, 5]);
  assert.equal(planEvent({ index: 19, vel: 1 }, T({ action: 'scaleUp', echos: 4 }), env()).length, 1, 'notes above the top are skipped');
  const walk = planEvent({ index: 10, vel: 1 }, T({ action: 'walk', echos: 30 }), env({ random: () => 0.37 }));
  for (let i = 1; i < walk.length; i++) assert.ok(Math.abs(walk[i].index - walk[i - 1].index) <= 1);
});

test('chords are scale steps above the note, slightly staggered; only when they fit', () => {
  const c = planEvent({ index: 2, vel: 1 }, T({ chordNotes: [3, 5] }), env());
  assert.deepEqual(idx(c), [2, 4, 6]); // a triad: 2 and 4 scale steps up
  assert.ok(c[1].time > c[0].time && c[2].time - c[0].time < 1 / 64);
  assert.deepEqual(idx(planEvent({ index: 2, vel: 1 }, T({ chordNotes: [4] }), env())), [2, 5]); // a 4th: 3 steps
  assert.equal(planEvent({ index: 15, vel: 1 }, T({ chordNotes: [8] }), env()).length, 0, 'octave above the top: no chord');
  const echoChord = planEvent({ index: 2, vel: 1 }, T({ action: 'scaleUp', echos: 2, chordNotes: [3] }), env());
  assert.deepEqual(idx(echoChord), [2, 4, 3, 5]);
});

test('arpeggiator: speed is a multiple of the BPM, five orders', () => {
  const a = planEvent({ index: 0, vel: 1 }, T({ chordNotes: [3, 5], arp: { on: true, division: 4, order: 'up' } }), env());
  assert.deepEqual(idx(a), [0, 2, 4]);
  assert.ok(Math.abs(a[1].time - a[0].time - 0.125) < 1e-9); // 120 BPM × 4 = 480/min
  assert.deepEqual(arpOrder([0, 2, 4], 'down'), [4, 2, 0]);
  assert.deepEqual(arpOrder([0, 2, 4], 'updown'), [0, 2, 4, 2, 0]);
  assert.deepEqual(arpOrder([0, 2, 4], 'downup'), [4, 2, 0, 2, 4]);
  assert.deepEqual([...arpOrder([0, 2, 4], 'random', () => 0.5)].sort(), [0, 2, 4]);
});

test('queue: same-time actions replace each other (Last); mono clears waiting notes', () => {
  let now = 10.2; const played = [];
  const q = new NoteScheduler({ play: (a) => played.push(a.index), now: () => now, interval: 0 });
  q.baseTime = 0;
  q.setTiming({ action: 'last' }); q.setEnv({ count: 20 });
  q.submit({ index: 1, vel: 1 }); now = 10.3; q.submit({ index: 2, vel: 1 });
  now = 10.6; q.tick();
  assert.deepEqual(played, [2]);
  q.setTiming({ action: 'echo', echos: 3 }); q.setEnv({ polyphony: 'mono' });
  q.submit({ index: 7, vel: 1 }); q.submit({ index: 8, vel: 1 });
  now = 20; q.tick();
  assert.deepEqual(played, [2, 8, 8, 8]);
});

test('setups: AUMI chord types become toggles and back', () => {
  assert.deepEqual(chordFromLegacy('135'), { chordNotes: [3, 5], arp: { on: false, division: 4, order: 'up' } });
  assert.equal(chordFromLegacy('arp135').arp.on, true);
  assert.equal(chordToLegacy([3, 5, 7]), '1357');
  assert.equal(chordToLegacy([3, 5], { on: true }), 'arp135');
  const s = defaultSetup(); s.timing.chordNotes = [8];
  assert.equal(setupToLegacyDict(s).environment?.cNotes ?? setupToLegacyDict(s).cNotes ?? JSON.stringify(setupToLegacyDict(s)).match(/"cNotes":(\d+)/)[1] * 1, 8);
  assert.ok(parseSetup);
});

test('Finish pattern: new events wait; the last one chosen plays when the pattern is done, on the beat', () => {
  let now = 10.2; const played = [];
  const q = new NoteScheduler({ play: (a, done) => { played.push([a.index, now]); done(); }, now: () => now, interval: 0 });
  q.baseTime = 0; q.setEnv({ count: 20 });
  q.setTiming({ action: 'scaleUp', echos: 3, whole: true });
  q.submit({ index: 1, vel: 1 }); // plays 1 2 3 at 10.5, 11, 11.5; done at 12
  now = 10.6; q.tick(); q.submit({ index: 7, vel: 1 });
  now = 10.7; q.submit({ index: 9, vel: 1 }); // replaces 7
  for (now = 10.7; now < 14; now += 0.004) q.tick();
  assert.deepEqual(played.map((p) => p[0]), [1, 2, 3, 9, 10, 11]);
  assert.ok(Math.abs(played[3][1] - 12) < 0.01, `held note starts at the next beat (${played[3][1]})`);
});

test('Monophonic whole: new events wait until the sounds have finished', () => {
  let now = 0; const played = []; const ends = [];
  const q = new NoteScheduler({ play: (a, done) => { played.push(a.index); ends.push(done); }, now: () => now, interval: 0 });
  q.setEnv({ count: 20, polyphony: 'whole' });
  q.setTiming({ action: 'now', chordNotes: [3] });
  q.submit({ index: 1, vel: 1 }); now = 0.1; q.tick();
  assert.deepEqual(played, [1, 3], 'a chord is one gesture: both notes sound');
  q.submit({ index: 5, vel: 1 }); q.submit({ index: 6, vel: 1 });
  now = 2; q.tick();
  assert.deepEqual(played, [1, 3], 'still sounding: held');
  ends[0](); q.tick();
  assert.deepEqual(played, [1, 3], 'one note still sounding');
  ends[1](); ends[1](); q.tick(); now = 2.1; q.tick();
  assert.deepEqual(played, [1, 3, 6, 8], 'the last box chosen plays next');
  q.clear(); assert.equal(q.holding(), false);
});

test('without holding, events start at once (poly)', () => {
  let now = 0; const played = [];
  const q = new NoteScheduler({ play: (a) => played.push(a.index), now: () => now, interval: 0 });
  q.setEnv({ count: 20 }); q.setTiming({ action: 'now' });
  q.submit({ index: 1, vel: 1 }); q.submit({ index: 2, vel: 1 });
  assert.deepEqual(played, [1, 2]);
});
