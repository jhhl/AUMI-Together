import test from 'node:test';
import assert from 'node:assert/strict';
import { MidiOut, portKey } from '../src/audio/midi.js';
import { GM_PROGRAMS, gmProgramLabel } from '../src/model/gmPrograms.js';
import { SoundEngine } from '../src/audio/engine.js';
import { NoteScheduler, ECHOS_INFINITE } from '../src/audio/scheduler.js';

// A fake Web MIDI: ports record what they were sent
const port = (id, name, manufacturer = '') => ({ id, name, manufacturer, state: 'connected', sent: [], send(b) { this.sent.push([...b]); } });
function fakeAccess(ports) {
  const access = { outputs: new Map(ports.map((p) => [p.id, p])), onstatechange: null };
  return { access, requestAccess: async () => access };
}
// timers run when the test says so
function fakeTimers() {
  const due = new Map(); let n = 0;
  return {
    setTimer: (fn, ms) => { due.set(++n, { fn, ms }); return n; },
    clearTimer: (id) => due.delete(id),
    run: () => { const all = [...due.values()]; due.clear(); all.forEach((t) => t.fn()); },
    due,
  };
}

test('MIDI goes to every port by default; ports switched off are remembered by name; new ports are on', async () => {
  const a = port('1', 'IAC Bus 1', 'Apple'); const b = port('2', 'Synth');
  const { access, requestAccess } = fakeAccess([a, b]);
  let saved = null; let changes = 0;
  const m = new MidiOut({ requestAccess, onSave: (d) => { saved = d; }, onChange: () => { changes++; } });
  assert.equal(m.active, false);
  assert.ok(await m.connect());
  assert.deepEqual(m.ports().map((p) => [p.name, p.enabled]), [['IAC Bus 1', true], ['Synth', true]]);
  m.noteOn(60, 1);
  assert.deepEqual(a.sent, [[0x90, 60, 127]]); assert.deepEqual(b.sent, [[0x90, 60, 127]]);
  m.setEnabled(portKey(b), false);
  assert.deepEqual(saved, ['Synth']);
  assert.ok(b.sent.some((x) => x[0] === 0xB0 && x[1] === 123), 'a port switched off gets all notes off');
  b.sent = [];
  m.noteOn(62, 0.5);
  assert.deepEqual(b.sent, []);
  assert.deepEqual(a.sent.at(-1), [0x90, 62, 64]);
  // a new port appears: on; refresh (by Web MIDI or the Refresh button) reads it
  const c = port('3', 'New Device');
  access.outputs.set('3', c);
  const before = changes;
  access.onstatechange();
  assert.ok(changes > before);
  assert.deepEqual(m.ports().map((p) => p.enabled), [true, false, true]);
  // a port that goes away
  a.state = 'disconnected'; m.refresh();
  assert.deepEqual(m.ports().map((p) => p.name), ['Synth', 'New Device']);
  // remembered next time
  const m2 = new MidiOut({ requestAccess, disabled: saved });
  await m2.connect();
  assert.deepEqual(m2.ports().map((p) => p.enabled), [false, true]);
});

test('no Web MIDI (Safari) or not allowed: not active, with a reason', async () => {
  const none = new MidiOut({ requestAccess: undefined });
  assert.equal(none.supported, false);
  assert.equal(await none.connect(), false);
  assert.match(none.error, /Web MIDI/);
  const denied = new MidiOut({ requestAccess: async () => { throw new Error('denied'); } });
  assert.equal(await denied.connect(), false);
  assert.match(denied.error, /not allowed/);
  denied.noteOn(60, 1); // nothing to send to: no error
});

test('note on/off as AUMI iOS: channel, off only for notes on, delayed off, retrigger, mono', async () => {
  const p = port('1', 'Synth'); const { requestAccess } = fakeAccess([p]);
  const timers = fakeTimers();
  const m = new MidiOut({ requestAccess, ...timers });
  await m.connect();
  m.setChannel(2);
  m.noteOff(60); // not on: nothing
  assert.deepEqual(p.sent, []);
  m.noteOn(60, 0.5);
  m.noteOff(60, 0.2); // the off delay
  assert.deepEqual(p.sent, [[0x92, 60, 64]]);
  assert.equal([...timers.due.values()][0].ms, 200);
  m.noteOn(60, 1); // played again before the off: the waiting off is dropped, the note restarts
  assert.equal(timers.due.size, 0);
  assert.deepEqual(p.sent.slice(1), [[0x82, 60, 0], [0x92, 60, 127]]);
  m.noteOff(60, 0.2); timers.run();
  assert.deepEqual(p.sent.at(-1), [0x82, 60, 0]);
  m.noteOn(255, 1); // a rest
  assert.equal(p.sent.length, 4);
  m.noteOn(60, 1); m.noteOn(64, 1); p.sent = [];
  m.othersOff(67); m.noteOn(67, 1);
  assert.deepEqual(p.sent, [[0x82, 60, 0], [0x82, 64, 0], [0x92, 67, 127]]);
});

test('CC 1 at most 30 a second, CC 7 volume, Program Change; GM program names', async () => {
  const p = port('1', 'Synth'); const { requestAccess } = fakeAccess([p]);
  let now = 0;
  const m = new MidiOut({ requestAccess, now: () => now });
  await m.connect();
  assert.ok(m.cc1(0.5));
  now = 10; assert.equal(m.cc1(0.9), false, 'too soon');
  now = 40; assert.ok(m.cc1(0.9));
  now = 80; assert.equal(m.cc1(0.9), false, 'the same value');
  assert.deepEqual(p.sent, [[0xB0, 1, 64], [0xB0, 1, 114]]);
  p.sent = [];
  m.volume(1); m.program(40);
  assert.deepEqual(p.sent, [[0xB0, 7, 127], [0xC0, 40]]);
  assert.equal(GM_PROGRAMS.length, 128);
  assert.equal(gmProgramLabel(0), '1 Acoustic Grand Piano');
  assert.equal(gmProgramLabel(127), '128 Gunshot');
});

test('all notes off (SILENCE): CC 123 and note offs 36–95 on all 16 channels of every port that is on', async () => {
  const a = port('1', 'A'); const b = port('2', 'B'); const { requestAccess } = fakeAccess([a, b]);
  const timers = fakeTimers();
  const m = new MidiOut({ requestAccess, ...timers });
  await m.connect();
  m.setEnabled('B', false);
  m.noteOn(60, 1); m.noteOff(60, 1);
  a.sent = []; b.sent = [];
  m.allNotesOff();
  assert.equal(timers.due.size, 0, 'waiting note offs are dropped');
  assert.equal(a.sent.length, 16 * (1 + 60));
  assert.deepEqual(a.sent[0], [0xB0, 123, 0]);
  assert.deepEqual(a.sent[1], [0x80, 36, 0]);
  assert.deepEqual(a.sent.at(-1), [0x8F, 95, 0]);
  assert.deepEqual(b.sent, [], 'not to ports switched off');
  assert.equal(m.playing.size, 0);
});

const fakeCtx = () => ({
  currentTime: 0, destination: {}, state: 'running',
  createGain: () => ({ gain: { setTargetAtTime() {}, value: 1 }, connect() {} }),
});

test('engine: the MIDI instrument sends MIDI when Send MIDI is on and a port is on; mono ends other notes', async () => {
  const p = port('1', 'Synth'); const { requestAccess } = fakeAccess([p]);
  const timers = fakeTimers();
  const midi = new MidiOut({ requestAccess, ...timers });
  await midi.connect();
  const e = new SoundEngine({ ctx: fakeCtx(), cache: {}, midi });
  e.inst = { kind: 'midi' };
  e.midiOffDelay = 0.3;
  const s60 = { midi_note: 60 }; const s64 = { midi_note: 64 };
  await e.enter(s60, { vel: 1 });
  await e.enter(s64, { vel: 1, chord: 1 }); // a chord note: no cut
  assert.deepEqual(p.sent, [[0x90, 60, 127], [0x90, 64, 127]]);
  e.exit(s60);
  assert.equal([...timers.due.values()][0].ms, 300, 'note off after the Off Delay');
  timers.run();
  e.setOptions({ polyphony: 'mono' });
  p.sent = [];
  await e.enter(s60, { vel: 1 });
  assert.deepEqual(p.sent, [[0x80, 64, 0], [0x90, 60, 127]]);
  // switching instruments or screens ends the notes it played (not a flood of all notes off)
  p.sent = [];
  e.panic();
  assert.deepEqual(p.sent, [[0x80, 60, 0]]);
  // Send MIDI off: no MIDI
  e.sendMidi = false;
  assert.equal(e.midiOn, false);
});

test('SILENCE (scheduler.clear with memory): a playing pattern such as Happy Birthday starts again from the beginning', () => {
  let now = 0; const played = [];
  const q = new NoteScheduler({ play: (a) => played.push(a.index), now: () => now, interval: 0 });
  q.baseTime = 0; q.setEnv({ count: 30, chromatic: false });
  q.setTiming({ action: 'birthday', echos: ECHOS_INFINITE });
  const run = (until) => { for (; now < until; now += 0.004) q.tick(); };
  q.submit({ index: 10, vel: 1 });
  run(60);
  const first = played.slice(0, 8);
  assert.ok(played.length > 8);
  q.clear({ memory: true });
  assert.equal(q.pattern, null);
  const n = played.length; run(now + 5);
  assert.equal(played.length, n, 'nothing more plays');
  played.length = 0;
  q.submit({ index: 10, vel: 1 }); run(now + 60);
  assert.deepEqual(played.slice(0, 8), first, 'the song starts from its first note');
});

test('the real timers work when called from the object (no "Illegal invocation")', async () => {
  const p = port('1', 'Synth'); const { requestAccess } = fakeAccess([p]);
  const m = new MidiOut({ requestAccess });
  await m.connect();
  m.noteOn(60, 1); m.noteOff(60, 0.01);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(p.sent.at(-1), [0x80, 60, 0]);
});

test('Speed = loudness off: the bottom of a vertical sound area plays at Low Velocity, the top at High, as MIDI velocity too', async () => {
  const p = port('1', 'Synth'); const { requestAccess } = fakeAccess([p]);
  const midi = new MidiOut({ requestAccess, ...fakeTimers() });
  await midi.connect();
  const e = new SoundEngine({ ctx: fakeCtx(), cache: {}, midi });
  e.inst = { kind: 'midi' };
  e.setOptions({ useVelocity: false, lowVelocity: 0.2, highVelocity: 0.8 });
  const vel = (y) => e.velocityFor(5, { x: 0.5, y, macro: 'vertical' }); // speed doesn't count
  await e.enter({ midi_note: 60 }, { vel: vel(1) }); // bottom
  await e.enter({ midi_note: 62 }, { vel: vel(0.5) });
  await e.enter({ midi_note: 64 }, { vel: vel(0) }); // top
  assert.deepEqual(p.sent.map((m) => m[2]), [25, 64, 102]); // 0.2, 0.5, 0.8 × 127
  // horizontal: left to right
  assert.ok(Math.abs(e.velocityFor(0, { x: 0, y: 0.3, macro: 'horizontal' }) - 0.2) < 1e-9);
  assert.ok(Math.abs(e.velocityFor(0, { x: 1, y: 0.3, macro: 'horizontal' }) - 0.8) < 1e-9);
});
