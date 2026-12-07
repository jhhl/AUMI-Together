import test from 'node:test';
import assert from 'node:assert/strict';
import { planEvent, NoteScheduler, chordFromLegacy, chordToLegacy, arpOrder, chordOffsets } from '../src/audio/scheduler.js';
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

test('Echo repeats on following beats, quieter each time (AUMI: vel *= sqrt(1 - k/echos))', () => {
  const a = planEvent({ index: 5, vel: 1 }, T({ action: 'echo', echos: 4 }), env());
  assert.deepEqual(idx(a), [5, 5, 5, 5]);
  assert.deepEqual(a.map((x) => x.time), [10.5, 11, 11.5, 12]);
  const want = [1, Math.sqrt(0.75), Math.sqrt(0.75 * 0.5), Math.sqrt(0.75 * 0.5 * 0.25)];
  a.forEach((x, i) => assert.ok(Math.abs(x.vel - want[i]) < 1e-9));
});

test('patterns: Up (and reversed), Mordent, Bach, Saron rest, out-of-range skipped', () => {
  assert.deepEqual(idx(planEvent({ index: 5, vel: 1 }, T({ action: 'scaleUp', echos: 4 }), env())), [5, 6, 7, 8]);
  assert.deepEqual(idx(planEvent({ index: 5, vel: 1 }, T({ action: 'scaleUp', echos: 3 }), env({ reverse: true }))), [5, 4, 3]);
  // patterns with a length: Echos counts repeats of the whole pattern
  assert.deepEqual(idx(planEvent({ index: 5, vel: 1 }, T({ action: 'mordent', echos: 1 }), env())), [5, 6, 5, 4]);
  assert.deepEqual(idx(planEvent({ index: 5, vel: 1 }, T({ action: 'mordent', echos: 2 }), env())), [5, 6, 5, 4, 5, 6, 5, 4]);
  assert.deepEqual(idx(planEvent({ index: 0, vel: 1 }, T({ action: 'bach', echos: 1 }), env())), [0, 2, 4, 7, 9, 4, 7, 9]);
  const saron = planEvent({ index: 5, vel: 1 }, T({ action: 'saron', echos: 1 }), env());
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

test('rel2.2.3 patterns start at the next multiple of their length', () => {
  // now 10.2 s = beat 20.4, next beat 21; a 4-step mordent waits for beat 24 (12 s)
  assert.equal(planEvent({ index: 5, vel: 1 }, T({ action: 'mordent', echos: 1 }), env())[0].time, 12);
  // on beat 24 exactly (now 11.9 → next beat 24): AUMI still moves on to the following slot (28)
  assert.equal(planEvent({ index: 5, vel: 1 }, T({ action: 'mordent', echos: 1 }), env({ now: 11.9 }))[0].time, 14);
  // length-1 styles still start on the next beat
  assert.equal(planEvent({ index: 5, vel: 1 }, T({ action: 'walk', echos: 1 }), env())[0].time, 10.5);
});

test('rel2.2.3 rhythm and tune patterns', () => {
  const at = (action, o = {}, e = {}) => planEvent({ index: 10, vel: 1 }, T({ action, echos: 1, ...o }), env({ count: 40, ...e }));
  const beats = (acts) => acts.map((a) => Math.round((a.time - 12) / 0.5));
  // Reich clap: x x x . x x . x . x x .  (12 steps; a 12-beat slot: starts at beat 24 = 12 s)
  const reich = at('reichClap');
  assert.ok(idx(reich).every((i) => i === 10));
  assert.deepEqual(beats(reich), [0, 1, 2, 4, 5, 7, 9, 10]);
  // Cha cha: x . x . x x x .  (8-beat slot: beat 24)
  assert.deepEqual(beats(at('chacha')), [0, 2, 4, 5, 6]);
  // paradiddle: jumps by 1 without a chord, by the lowest chord note with one; the chord is not played
  assert.deepEqual(idx(at('paradiddle')), [10, 11, 10, 10, 11, 10, 11, 11]);
  assert.deepEqual(idx(at('paradiddle', { chordNotes: [5] })), [10, 14, 10, 10, 14, 10, 14, 14]);
  // maqsoum: dum tek . tek dum . tek .
  assert.deepEqual(idx(at('maqsoum')), [10, 11, 11, 10, 11]);
  // Take 5 and Bach have semitone versions for Chromatic and Tone Row
  assert.deepEqual(idx(at('take5')), [10, 12, 10, 12, 7, 9]); // 0 2 x 0 2 x -3 x -1 x
  assert.deepEqual(idx(at('take5', {}, { chromatic: true })), [10, 13, 10, 13, 5, 8]);
  assert.deepEqual(idx(at('bach', {}, { chromatic: true })), [10, 14, 17, 22, 26, 17, 22, 26]);
  // the songs: lengths of the patterns
  for (const [id, n] of [['yankee', 64], ['birthday', 72], ['rowrow', 48]]) {
    const a = at(id, {}, { now: 0, count: 60 });
    assert.ok(a.length > 10 && a.every((x) => x.time < 60 / 120 * (n * 2)), id);
  }
});

test('chords in Chromatic and Tone Row are major-scale intervals (AUMI chordies_c)', () => {
  assert.deepEqual(idx(planEvent({ index: 0, vel: 1 }, T({ chordNotes: [3, 5] }), env({ chromatic: true }))), [0, 4, 7]);
  assert.deepEqual(idx(planEvent({ index: 0, vel: 1 }, T({ chordNotes: [4, 8] }), env({ chromatic: true }))), [0, 5, 12]);
  assert.deepEqual(chordOffsets([3, 5, 7, 9], true), [0, 4, 7, 11, 14]);
  assert.deepEqual(chordOffsets([3, 5, 7, 9], false), [0, 2, 4, 6, 8]);
});

test('queue: a new event replaces everything queued from its time on (AUMI enrollNoteOrChord)', () => {
  let now = 10.2;
  const q = new NoteScheduler({ play: () => {}, now: () => now, interval: 0 });
  q.baseTime = 0;
  q.setEnv({ count: 30 });
  q.setTiming({ action: 'echo', echos: 6 });
  q.submit({ index: 3, vel: 1 });
  q.setTiming({ action: 'last' });
  now = 10.6;
  q.submit({ index: 7, vel: 1 }); // lands on 11.0: the echoes at 11.0 … 13.0 are gone
  assert.deepEqual(q.queue.map((a) => [a.time, a.index]), [[11, 7]]);
});

test('Memory loops the last notes played, round and round; SILENCE empties it', () => {
  let now = 10.2; const played = [];
  const q = new NoteScheduler({ play: (a) => played.push(a.index), now: () => now, interval: 0 });
  q.baseTime = 0;
  q.setEnv({ count: 20 });
  q.setTiming({ action: 'memory', echos: 4 });
  q.submit({ index: 5, vel: 1 });
  // 4-step loop; ticks are 0.25 s, so 10.2 s → tick 40 → place 0
  assert.equal(q.memory.w, 0);
  assert.deepEqual(q.queue.map((a) => [a.time, a.index]), [[10.5, 5]]);
  now = 10.5; q.tick();
  assert.deepEqual(played, [5]);
  // played out (the other places are empty): it starts again a beat later, with its clock there
  assert.deepEqual(q.queue.map((a) => [a.time, a.index]), [[11, 5]]);
  assert.equal(q.baseTime, 11);
  now = 10.8; // a tick before the loop's start → place 3
  q.submit({ index: 9, vel: 1 });
  assert.equal(q.memory.w, 3);
  assert.deepEqual(q.queue.map((a) => [a.time, a.index]), [[11, 9], [11.5, 5]]);
  now = 11; q.tick(); now = 11.5; q.tick();
  assert.deepEqual(played, [5, 9, 5]);
  assert.deepEqual(q.queue.map((a) => [a.time, a.index]), [[12, 9], [12.5, 5]]);
  // another style stops the loop; SILENCE forgets it
  q.clear({ memory: true });
  assert.equal(q.memory.on, false);
  now = 20; q.tick();
  assert.equal(q.queue.length, 0);
});
