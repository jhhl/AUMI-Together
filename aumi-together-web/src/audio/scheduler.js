// Note scheduler — a port of AUMI iOS EventQueue, extended with chord toggles and an arpeggiator.
//
// Every note goes through here. One event (the cursor entering a sound box) can become many
// played notes: timing styles move it onto the beat or turn it into a little pattern of steps
// (echoes, scale runs, hard-coded micro-melodies), and chords add notes above it. Notes are
// sound-box indexes in scale order, so "up the scale" is index + 1 and a chord "4th" is the
// note 3 scale steps above — whatever the scale is (AUMI's chords are relative to the scale).
//
// Pure: no Web Audio or DOM. The app gives it a clock and a play(action) callback.

/**
 * AUMI timing styles (ActionSendType). `steps`: uses the Echos/Steps count. `fade`: gets quieter.
 * `len`: a pattern this many steps long (EventQueue.m actionLen); the count is then how many
 * times it repeats, and it starts at the next multiple of its length (its "slot").
 * `chromatic`: has a different table for the Chromatic and Tone Row scales.
 */
export const TIMING_STYLES = [
  { id: 'now', title: 'None', legacy: 0, help: 'No timing: every sound plays immediately.' },
  { id: 'last', title: 'Last', legacy: 1, help: 'Plays on the beat. If several sound boxes are passed during a beat, only the last one plays, so there is more time to choose.' },
  { id: 'dotty', title: 'Dotted', legacy: 3, help: 'Like Last, but in a dotted rhythm: long, short, long, short.' },
  { id: 'echo', title: 'Echo', legacy: 4, steps: true, fade: true, help: 'Like Last, then the same note repeats on the following beats, each time quieter. A lot of sound from a little motion. A new note replaces the echoes.' },
  { id: 'scaleUp', title: 'Up', legacy: 5, steps: true, help: 'Each step plays the next sound box up the scale (down if the layout is reversed). With a chord scale it arpeggiates upward.' },
  { id: 'mordent', title: 'Mordent', legacy: 6, steps: true, len: 4, help: 'The note, the one above, the note, the one below. Repeats sets how many times.' },
  { id: 'walk', title: 'Walk', legacy: 7, steps: true, help: 'A random walk: each step repeats, or moves one box up or down.' },
  { id: 'bach', title: 'Bach', legacy: 8, steps: true, len: 8, chromatic: true, help: 'The first 8 notes of Bach\'s Prelude 1 (BWV 846), recognizable in any scale.' },
  { id: 'saron', title: 'Saron', legacy: 9, steps: true, len: 16, help: 'A traditional Indonesian gamelan saron pattern, 16 steps long. Sounds good with Pelog, Slendro, Madenda, the diatonic and the fifth-based scales.' },
  { id: 'reichClap', title: 'Reich Clap', legacy: 10, steps: true, len: 12, help: 'The 12-beat rhythm of Steve Reich\'s Clapping Music on one sound box: x x x . x x . x . x x .' },
  { id: 'paradiddle', title: 'Paradiddle', legacy: 11, steps: true, len: 8, help: 'A drum paradiddle between the sound box and the one above it — or, with a chord chosen, its lowest chord note above and below. The chord itself does not play.' },
  { id: 'maqsoum', title: 'Maqsoum', legacy: 12, steps: true, len: 8, help: 'The Middle Eastern maqsoum rhythm (dum tek . tek dum . tek .) between the sound box and the one above it, or its lowest chord note. The chord itself does not play.' },
  { id: 'chacha', title: 'Cha Cha', legacy: 13, steps: true, len: 8, help: 'Cha-cha rhythm on one sound box: x . x . x x x .' },
  { id: 'take5', title: 'Take 5', legacy: 14, steps: true, len: 10, chromatic: true, help: 'The vamp of Take Five, in 5/4.' },
  { id: 'yankee', title: 'Yankee', legacy: 15, steps: true, len: 64, chromatic: true, help: 'Yankee Doodle, 64 steps.' },
  { id: 'birthday', title: 'Birthday', legacy: 16, steps: true, len: 72, chromatic: true, help: 'Happy Birthday, 72 steps (in 6/8).' },
  { id: 'rowrow', title: 'Row Row', legacy: 17, steps: true, len: 48, chromatic: true, help: 'Row, Row, Row Your Boat, 48 steps.' },
  { id: 'memory', title: 'Memory', legacy: 18, steps: true, memory: true, help: 'A loop of Steps beats that remembers the sound boxes you play and keeps playing them, round and round. A new sound box replaces the one at that place in the loop. SILENCE empties it.' },
];

// hard-coded relative patterns from EventQueue.m (±99x = out of range = a rest)
export const MORDENT = [+1, -1, -1, +1];
export const BACH = [2, 2, 3, 2, -5, 3, 2, -9]; // 0 2 4 7 9 4 7 9
export const SARON = [-2, +1, +1, -1, +1, +1, -1, +1, +2, -1, -1, -1, +1, -1, +999, -999];
// rel2.2.3 patterns; *_C: for Chromatic and Tone Row scales (EventQueue -scaleIsChromatic)
const BACH_C = [4, 3, 5, 4, -9, 5, 4, -16];
const REICH_CLAP = [0, 0, 999, -999, 0, 999, -999, 999, -999, 0, 999, -999];
// paradiddle and maqsoum: ±1 = the jump (lowest chord note, else 1), 998 = rest, 999 = rest + jump
const PARADIDDLE = [1, -1, 0, 1, -1, 1, 0, -1];
const MAQSOUM = [1, 998, -998, -1, 999, -998, 998, -999];
const CHACHA = [999, -999, 999, -999, 0, 0, 999, -999];
const TAKE5 = [2, 992, -994, 2, 992, -997, 997, -995, 995, -994];
const TAKE5_C = [3, 988, -991, 3, 988, -996, 996, -993, 993, -991];
const YANKEE = [0, 1, 1, -2, 2, -1, -4, 3, 0, 1, 1, -2, 992, -993, 993, -992, 0, 1, 1, 1, -1, -1, -1, -1, -2, 1, 1, 1, 992, -992, 992, -994, 1, -1, -1, 1, 1, 1, 992, -995, 1, -1, -1, -1, 997, -995, 995, -994, 1, -1, -1, 1, 1, 1, -2, -1, 3, -1, 2, -1, 992, -992, 992, -992];
const YANKEE_C = [0, 2, 2, -4, 4, -2, -7, 5, 0, 2, 2, -4, -1000, 999, -999, 1000, 0, 2, 2, 1, -1, -2, -2, -1, -4, 2, 2, 1, -1000, 1000, -1000, 997, 2, -2, -2, 2, 2, 1, -1000, 995, 2, -2, -2, -1, -992, 995, -995, 997, 2, -2, -2, 2, 2, 1, -3, -2, 5, -1, 3, -2, -1000, 1000, -1000, 1000];
const BIRTHDAY = [995, -995, 1, 994, 0, -995, 995, 0, -992, 992, 0, -993, 993, 0, 0, 0, 0, -995, 995, -995, 1, 994, 0, -995, 995, 0, -991, 991, 0, -992, 992, 0, 0, 0, 0, -995, 995, -995, 7, 988, 0, -990, 990, 0, -992, 992, 0, -993, 993, 0, -994, 994, 0, -989, 989, -989, -1, 990, 0, -992, 992, 0, -991, 991, 0, -992, 992, 0, 0, 0, 0, -995];
const BIRTHDAY_C = [993, -993, 2, 991, 0, -993, 993, 0, -988, 988, 0, -989, 989, 0, 0, 0, 0, -993, 993, -993, 2, 991, 0, -993, 993, 0, -986, 986, 0, -988, 988, 0, 0, 0, 0, -993, 993, -993, 12, 981, 0, -984, 984, 0, -988, 988, 0, -989, 989, 0, -991, 991, 0, -983, 983, -983, -1, 984, 0, -988, 988, 0, -986, 986, 0, -988, 988, 0, 0, 0, 0, -993];
const ROWROW = [999, 0, -999, 999, 0, -999, 999, -998, 1, 997, 0, -997, 997, -998, 1, 997, -996, 1, 995, 0, 0, 0, 0, -992, 0, 0, -3, 0, 0, -2, 0, 0, -2, 0, 0, 4, 995, -996, -1, 997, -998, -1, 999, 0, 0, 0, 0, -999];
const ROWROW_C = [1000, 0, -1000, 1000, 0, -1000, 1000, -998, 2, 996, 0, -996, 996, -998, 2, 996, -995, 2, 993, 0, 0, 0, 0, -988, 0, 0, -5, 0, 0, -3, 0, 0, -4, 0, 0, 7, 993, -995, -1, 996, -998, -2, 1000, 0, 0, 0, 0, -1000];
const TABLES = {
  saron: [SARON, SARON], bach: [BACH, BACH_C], reichClap: [REICH_CLAP, REICH_CLAP], chacha: [CHACHA, CHACHA],
  take5: [TAKE5, TAKE5_C], yankee: [YANKEE, YANKEE_C], birthday: [BIRTHDAY, BIRTHDAY_C], rowrow: [ROWROW, ROWROW_C],
};

/** Scales whose patterns and chords count in semitones (EventQueue -scaleIsChromatic). */
export const isChromaticScale = (name) => name === 'Chromatic' || name === 'Tone Row';
// in a chromatic scale a chord degree is the major-scale interval (EventQueue chordies_c)
const MAJOR_SEMIS = [0, 0, 2, 4, 5, 7, 9, 11, 12, 14, 16, 17, 19];

/** Chord presets as scale-degree toggles (1 = the note itself). AUMI's Chord Type choices. */
export const CHORD_PRESETS = [
  { id: 'none', title: 'None', notes: [] },
  { id: '3', title: '3rd', notes: [3] },
  { id: '4', title: '4th', notes: [4] },
  { id: '5', title: '5th', notes: [5] },
  { id: '8', title: '8ve', notes: [8] },
  { id: '135', title: 'Triad', notes: [3, 5] },
  { id: '1357', title: 'Tetrad', notes: [3, 5, 7] },
];
export const CHORD_DEGREES = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
export const ARP_ORDERS = [
  { id: 'up', title: 'Up' }, { id: 'down', title: 'Down' }, { id: 'updown', title: 'Up & Down' },
  { id: 'downup', title: 'Down & Up' }, { id: 'random', title: 'Random' },
];
export const ARP_DIVISIONS = [2, 4, 8, 16];

const CHORD_STAGGER = 1 / 64; // AUMI spreads chord notes over 1/64 s

/** AUMI iOS / older setups: chord type id → toggles + arpeggio. */
export function chordFromLegacy(chord) {
  const map = { none: [], 3: [3], 135: [3, 5], 1357: [3, 5, 7], 13579: [3, 5, 7, 9], 5: [5], arp135: [3, 5], 4: [4], 8: [8] };
  return { chordNotes: map[chord] ?? [], arp: { on: chord === 'arp135', division: 4, order: 'up' } };
}

/** Toggles → nearest AUMI iOS chord type (for saving iOS setups). */
export function chordToLegacy(notes = [], arp = {}) {
  const key = [...notes].sort((a, b) => a - b).join(',');
  if (arp.on && key === '3,5') return 'arp135';
  return { '': 'none', 3: '3', '3,5': '135', '3,5,7': '1357', '3,5,7,9': '13579', 5: '5', 4: '4', 8: '8' }[key] ?? (notes.includes(5) ? '135' : notes.length ? '3' : 'none');
}

/** Order of chord offsets for the arpeggiator. */
export function arpOrder(offsets, order, random = Math.random) {
  const up = [...offsets].sort((a, b) => a - b);
  const down = [...up].reverse();
  switch (order) {
    case 'down': return down;
    case 'updown': return [...up, ...down.slice(1)];
    case 'downup': return [...down, ...up.slice(1)];
    case 'random': {
      const a = [...up];
      for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
      return a;
    }
    default: return up;
  }
}

/** Chord offsets in sound boxes for degree toggles, the note itself first. */
export function chordOffsets(chordNotes = [], chromatic = false) {
  const degs = [...new Set(chordNotes)].filter((n) => n >= 2 && n <= 12).sort((a, b) => a - b);
  return [0, ...degs.map((n) => (chromatic ? MAJOR_SEMIS[n] : n - 1))];
}

/** The Echos slider's top position: ∞ (AUMI HIGH_ECHOS 33; saved in AUMI setups as INFINITE_ECHOS). */
export const ECHOS_INFINITE = 33;
export const INFINITE_ECHOS = 256;
/** Styles that play a pattern in passes: Up, Walk and the patterns (not Echo, not Memory). */
export const isPatternStyle = (style) => Boolean(style?.steps && !style.fade && !style.memory);
export const styleOf = (id) => TIMING_STYLES.find((s) => s.id === id) ?? TIMING_STYLES[0];
const quantOf = (t) => 60 / (Math.max(1, t.bpm) * Math.max(1, t.spb ?? 1));
const mod = (a, n) => ((a % n) + n) % n;

/** Adds a note (with its chord or arpeggio) at `time` to `out`. */
function enroller(t, env, out, oneNoter) {
  const random = env.random ?? Math.random;
  const offsets = oneNoter ? [0] : chordOffsets(t.chordNotes, env.chromatic);
  const arp = t.arp?.on && offsets.length > 1;
  const arpStep = 60 / (Math.max(1, t.bpm) * (t.arp?.division ?? 4));
  const quant = quantOf(t);
  return (index, time, vel, step) => {
    // AUMI enrollNoteOrChord: notes out of range are dropped, the rest of the chord still plays
    const fit = offsets.filter((off) => index + off >= 0 && index + off < env.count);
    if (!fit.length) return;
    const seq = arp && fit.length > 1 ? arpOrder(fit, t.arp.order, random) : fit;
    seq.forEach((off, i) => {
      out.push({
        time: time + (arp && fit.length > 1 ? i * arpStep : (i / seq.length) * CHORD_STAGGER),
        index: index + off, vel, step, chord: i,
        duration: arp && fit.length > 1 ? arpStep : quant,
      });
    });
  };
}

/** When a pattern started now begins: the next beat, or for a pattern with a length, the start of its next slot. */
export function patternStart(style, t, env) {
  if (env.fresh) return env.baseTime; // the first note after a reset starts the beat (see NoteScheduler.fresh)
  const quant = quantOf(t);
  const beat = 1 + Math.floor((env.now - env.baseTime) / quant);
  const len = style.len ?? 1;
  return env.baseTime + (len > 1 ? beat - (beat % len) + len : beat) * quant;
}

/**
 * One pass of a pattern: `len` steps (1 for Up and Walk) from sound box `ix`, one per beat from `at`.
 * Notes out of range are skipped (that is how the patterns rest), but the pattern continues.
 * @returns {{actions:object[], ix:number}} ix: where Up / Walk got to (the next pass goes on from there)
 */
export function planPass(style, ev, ix, t, env, at) {
  const out = [];
  const quant = quantOf(t);
  const oneNoter = style.id === 'paradiddle' || style.id === 'maqsoum';
  const enroll = enroller(t, env, out, oneNoter);
  const random = env.random ?? Math.random;
  const chordOffs = chordOffsets(t.chordNotes, env.chromatic);
  const table = TABLES[style.id]?.[env.chromatic ? 1 : 0];
  const jump = chordOffs.length > 1 ? chordOffs[1] : 1; // paradiddle / maqsoum: the lowest chord note, else 1
  const paraJump = (p) => ({ 0: 0, 1: jump, [-1]: -jump, 998: 999, [-998]: -999, 999: 999 + jump, [-999]: -999 - jump })[p];
  const len = style.len ?? 1;
  for (let k = 0; k < len; k++) {
    enroll(ix, at + k * quant, ev.vel, k); // out of range: a rest (only chord notes that fit play)
    let next = ix;
    switch (style.id) {
      case 'scaleUp': next = ix + (env.reverse ? -1 : 1); break;
      case 'mordent': next = ix + MORDENT[k % 4]; break;
      case 'paradiddle': next = ix + paraJump(PARADIDDLE[k % 8]); break;
      case 'maqsoum': next = ix + paraJump(MAQSOUM[k % 8]); break;
      case 'walk': {
        // AUMI: sum of three random nibbles (0..45), biased toward staying
        const r = Math.floor(random() * 2 ** 32);
        const rf = (r & 0xf) + ((r >> 4) & 0xf) + ((r >> 8) & 0xf);
        if (rf <= 20) next = Math.max(0, ix - 1); else if (rf >= 25) next = Math.min(env.count - 1, ix + 1);
        break;
      }
      default: if (table) next = ix + table[k % table.length];
    }
    ix = next;
  }
  return { actions: out, ix };
}

/**
 * Turn one event into timed actions, without anything interrupting it (the queue does the
 * interrupting). Patterns play `echos` passes (one pass for ∞). Memory plans nothing here.
 * @param {{index:number, vel:number}} ev
 * @param {object} t timing: {action, bpm, spb, echos, chordNotes, arp:{on,division,order}}
 * @param {{now:number, baseTime:number, count:number, reverse?:boolean, chromatic?:boolean, random?:()=>number, fresh?:boolean}} env
 *   count = number of sound boxes; fresh = the first note after a reset: it is on beat 0 (baseTime); chromatic = the scale is Chromatic or Tone Row; times in seconds
 * @returns {{time:number, index:number, vel:number, step:number, chord:number, duration:number}[]}
 */
export function planEvent(ev, t, env) {
  const quant = quantOf(t);
  const beat = env.fresh ? 0 : 1 + Math.floor((env.now - env.baseTime) / quant); // the next beat
  const style = styleOf(t.action);
  const out = [];
  const enroll = enroller(t, env, out, false);

  if (style.id === 'now') { enroll(ev.index, env.now, ev.vel, 0); return out; }
  if (style.id === 'last') { enroll(ev.index, env.baseTime + beat * quant, ev.vel, 0); return out; }
  if (style.id === 'dotty') {
    enroll(ev.index, env.baseTime + (beat + (beat % 2 === 0 ? 0.5 : 0)) * quant, ev.vel, 0);
    return out;
  }
  if (style.memory) return out;
  if (style.fade) {
    // Echo: the same note on the following beats, each a bit quieter than the last (∞ is ignored: 32)
    const echos = Math.max(1, Math.min(32, Math.round(t.echos ?? 1)));
    let vel = ev.vel;
    for (let k = 0; k < echos; k++) {
      vel *= Math.sqrt(1 - k / echos); // AUMI EventQueue: vel = vel*sqrt(1-k/echos)
      enroll(ev.index, env.baseTime + (beat + k) * quant, vel, k);
    }
    return out;
  }
  const repeats = t.echos >= ECHOS_INFINITE ? 1 : Math.max(1, Math.round(t.echos ?? 1));
  let at = patternStart(style, t, env);
  let ix = ev.index;
  for (let p = 0; p < repeats; p++) {
    const pass = planPass(style, ev, (style.len ?? 1) > 1 ? ev.index : ix, t, env, at);
    pass.actions.forEach((a) => { a.step += p * (style.len ?? 1); });
    out.push(...pass.actions);
    ix = pass.ix;
    at += (style.len ?? 1) * quant;
  }
  return out;
}

export const MEMORY_SIZE = INFINITE_ECHOS; // EventQueue memory_pool_notes[INFINITE_ECHOS]
const NO_NOTE = -1000;

/** An empty Memory loop. */
export function newMemory() {
  return { on: false, notes: new Array(MEMORY_SIZE).fill(NO_NOTE), vels: new Array(MEMORY_SIZE).fill(0), nextBeat: 0, nextTime: 0 };
}
/** Memory loop length: the Echos/Steps setting; ∞ = 256. */
export const memoryLength = (t) => (t.echos >= ECHOS_INFINITE ? MEMORY_SIZE : Math.max(1, Math.min(MEMORY_SIZE, Math.round(t.echos ?? 1))));

/**
 * The queue. submit() takes an event; a timer plays due actions.
 *
 * Patterns (Up, Walk, Mordent, Bach, Saron … Row Row) play in passes, and a pass is never
 * interrupted. When a pass is done the scheduler looks for a new note: if one came in meanwhile
 * (the last one wins) its pattern starts, with the repeat count reset; if not, the same pattern
 * plays again until it has played Repeats times (forever for ∞). Up and Walk go on from where
 * they got to. With Finish pattern on, a new note waits until all the repeats have played.
 *
 * Memory is a loop of Steps places that runs on the beat and feeds the queue one place at a time.
 * A new note goes into the place for the beat it is nearest to, replacing what was there.
 * SILENCE empties it; another style stops it (it is remembered).
 *
 * The other styles (None, Last, Dotted, Echo): as in AUMI, a new event replaces everything queued
 * from its first action's time on, and in mono polyphony clears everything still waiting.
 * Holding (new) applies to those: everything planned from one event is one gesture; while it
 * must finish, new events wait and the last one chosen plays when it is done.
 *  - timing.whole ("Finish pattern"): hold until the last step has played.
 *  - polyphony 'splice' (AUMI splice): hold until the sounds have finished playing — the
 *    play callback gets a done() to call when its sound ends.
 */
export class NoteScheduler {
  constructor({ play, now = () => performance.now() / 1000, random = Math.random, interval = 8, maxSound = 30 }) {
    Object.assign(this, { play, now, random, maxSound });
    this.queue = [];
    this.timing = { action: 'now', bpm: 120, spb: 1, echos: 1, chordNotes: [], arp: { on: false, division: 4, order: 'up' }, whole: false };
    this.env = { count: 0, reverse: false, chromatic: false, polyphony: 'poly' };
    this.memory = newMemory();
    this.pattern = null; // the pattern playing: {style, ev, ix, passes, end}
    this.pending = null; // the newest note that came in during a pass
    this.baseTime = now();
    this.patternEnd = -Infinity; // when the current gesture's last step is over
    this.sounding = new Map(); // token -> start time, sounds still playing (splice)
    this.held = null; // the last event chosen while holding
    this.tickTime = (interval || 8) / 1000; // one tick of the timer (s)
    // After a reset (SILENCE, a new timing style) the beat starts again from the next note: it plays
    // one tick from when it comes in, and the beats and pattern slots count from there (AUMI iOS
    // zeroTimer + reset_oQ: the queue's clock jumps to the first new action).
    this.fresh = false;
    this.timer = interval ? setInterval(() => this.tick(), interval) : null;
  }

  /** New timing settings. A new timing style clears the waiting notes and ends the pattern that
   *  was playing (it counts as complete), as SILENCE does. */
  setTiming(t) {
    const restyled = t.action !== undefined && t.action !== this.timing.action;
    this.timing = { ...this.timing, ...t, arp: { ...this.timing.arp, ...(t.arp ?? {}) } };
    if (restyled) this.#endGesture();
  }

  /** Forget the waiting notes and the pattern playing (sounds already playing carry on). */
  #endGesture() {
    this.queue = []; this.held = null; this.pending = null;
    this.pattern = null; this.patternEnd = -Infinity;
    this.fresh = true;
  }
  /** count: number of sound boxes; reverse: layout reversed; chromatic: Chromatic or Tone Row scale;
   *  polyphony: poly/mono/splice */
  setEnv(e) { Object.assign(this.env, e); }

  #env(now, fresh = false) { return { ...this.env, now, baseTime: this.baseTime, random: this.random, fresh }; }

  /** The first note after a reset: the beat starts one tick from now. @returns whether it was */
  #rebase(now) {
    if (!this.fresh) return false;
    this.fresh = false;
    this.baseTime = now + this.tickTime;
    return true;
  }

  /** Is a gesture still playing that new events must wait for? (not patterns or Memory) */
  holding(now = this.now()) {
    const whole = this.env.polyphony === 'splice'; // nothing cuts a sound off; the last box chosen waits
    if (!this.timing.whole && !whole) return false;
    const style = styleOf(this.timing.action);
    if (style.memory || isPatternStyle(style)) return false;
    if (this.queue.length) return true; // steps still to play
    if (this.timing.whole && now < this.patternEnd - 0.005) return true;
    if (whole) {
      for (const [tok, t0] of this.sounding) if (now - t0 > this.maxSound) this.sounding.delete(tok); // lost sounds
      if (this.sounding.size) return true;
    }
    return false;
  }

  submit(ev) {
    const now = this.now();
    const style = styleOf(this.timing.action);
    if (style.memory) { this.#record(ev, now, this.#rebase(now)); this.tick(); return []; }
    if (isPatternStyle(style)) {
      if (this.pattern) { this.pending = ev; return []; } // waits for the end of the pass
      if (this.env.polyphony === 'mono') this.queue = [];
      const actions = this.#startPattern(ev, patternStart(style, this.timing, this.#env(now, this.#rebase(now))));
      this.tick();
      return actions;
    }
    this.pattern = null; this.pending = null;
    if (this.holding(now)) { this.held = ev; return []; }
    return this.#start(ev, now, this.#rebase(now));
  }

  #start(ev, now, fresh = false) {
    this.held = null;
    if (this.env.polyphony === 'mono') this.queue = [];
    const actions = planEvent(ev, this.timing, this.#env(now, fresh));
    // AUMI enrollNoteOrChord: the new notes replace everything queued from their time on
    const from = actions.length ? Math.min(...actions.map((a) => a.time)) : Infinity;
    this.queue = this.queue.filter((q) => q.time < from - 1e-6);
    this.queue.push(...actions);
    if (actions.length) {
      // the gesture lasts until its last step's time is up (a plain "None" note ends at once)
      const plain = this.timing.action === 'now' && !(this.timing.arp?.on && actions.length > 1);
      this.patternEnd = Math.max(...actions.map((a) => a.time + (plain ? 0 : a.duration)));
    }
    this.tick();
    return actions;
  }

  #startPattern(ev, at) {
    this.pattern = { style: styleOf(this.timing.action), ev, ix: ev.index, passes: 0, end: at };
    return this.#nextPass(at);
  }

  /** Queue the pattern's next pass, starting at `at`. */
  #nextPass(at) {
    const p = this.pattern;
    const len = p.style.len ?? 1;
    const { actions, ix } = planPass(p.style, p.ev, len > 1 ? p.ev.index : p.ix, this.timing, this.#env(at), at);
    actions.forEach((a) => { a.step += p.passes * len; });
    p.ix = ix; p.passes += 1; p.end = at + len * quantOf(this.timing);
    // Up running off the end of the sound boxes: nothing more to play
    p.done = len === 1 && p.style.id === 'scaleUp' && (ix < 0 || ix >= this.env.count);
    this.queue.push(...actions);
    this.patternEnd = p.end;
    return actions;
  }

  /** A pass is over: a new note, the same pattern again, or stop. */
  #passDone(now) {
    const p = this.pattern;
    const style = styleOf(this.timing.action);
    // keep the beat: go on from the end of the pass, unless the timer has fallen far behind
    const at = now - p.end < 0.05 ? p.end : patternStart(style, this.timing, this.#env(now));
    if (!isPatternStyle(style)) { this.pattern = null; return; } // the style was changed
    const repeats = this.timing.echos >= ECHOS_INFINITE ? Infinity : Math.max(1, Math.round(this.timing.echos ?? 1));
    const more = p.passes < repeats && !p.done;
    // Finish pattern: a new note also waits for the repeats (with ∞, for the end of a pass)
    const waitForRepeats = this.timing.whole && more && repeats !== Infinity && style.id === p.style.id;
    if ((this.pending && !waitForRepeats) || style.id !== p.style.id) {
      const ev = this.pending ?? p.ev;
      this.pending = null;
      this.#startPattern(ev, at); // the repeat count starts again
      return;
    }
    if (more) this.#nextPass(at);
    else if (this.pending) { const ev = this.pending; this.pending = null; this.#startPattern(ev, at); } else this.pattern = null;
  }

  /** Memory: put the note into the loop place for the nearest beat. */
  #record(ev, now, fresh = false) {
    const m = this.memory;
    const quant = quantOf(this.timing);
    const n = memoryLength(this.timing);
    let place;
    if (!m.on) {
      // the loop starts on the next beat (right away after a reset), with this note in its first place
      m.on = true;
      m.nextBeat = 0;
      m.nextTime = fresh ? this.baseTime : this.baseTime + (1 + Math.floor((now - this.baseTime) / quant)) * quant;
      place = 0;
    } else {
      place = mod(m.nextBeat + Math.round((now - m.nextTime) / quant), n);
    }
    m.notes[place] = ev.index; m.vels[place] = ev.vel;
  }

  /** Memory: queue each place of the loop as its beat comes round. */
  #feedMemory(now) {
    const m = this.memory;
    if (!m.on) return;
    if (styleOf(this.timing.action).memory !== true) { m.on = false; return; } // another style stops it
    const quant = quantOf(this.timing);
    const n = memoryLength(this.timing);
    if (now - m.nextTime > 1) { const skip = Math.floor((now - m.nextTime) / quant); m.nextBeat += skip; m.nextTime += skip * quant; } // the timer stalled
    while (m.nextTime <= now + 0.002) {
      const place = mod(m.nextBeat, n);
      if (m.notes[place] !== NO_NOTE) {
        const out = [];
        enroller(this.timing, this.#env(now), out, false)(m.notes[place], m.nextTime, m.vels[place], place);
        this.queue.push(...out);
      }
      m.nextBeat += 1; m.nextTime += quant;
    }
  }

  /** Play everything due; carry on patterns and Memory; start a held event when its gesture is over. */
  tick() {
    const now = this.now();
    if (this.pattern && now >= this.pattern.end - 0.002) this.#passDone(now);
    this.#feedMemory(now);
    if (this.queue.length) {
      const due = this.queue.filter((a) => a.time <= now + 0.002);
      if (due.length) {
        this.queue = this.queue.filter((a) => !due.includes(a));
        for (const a of due.sort((x, y) => x.time - y.time)) {
          const tok = {};
          this.sounding.set(tok, now);
          let ended = false;
          this.play(a, () => { if (!ended) { ended = true; this.sounding.delete(tok); } });
        }
      }
    }
    if (this.held && !this.holding(now)) {
      // start right where the pattern ended, so it keeps the beat
      const at = this.timing.whole && now - this.patternEnd < 0.05 ? Math.min(now, this.patternEnd - 1e-4) : now;
      this.#start(this.held, at);
    }
  }

  /**
   * Forget waiting notes and restart the beat (AUMI clearQueue).
   * memory: also empty the Memory loop (AUMI clearMemory, done by SILENCE).
   */
  clear({ memory = false } = {}) {
    this.#endGesture();
    this.sounding.clear();
    this.baseTime = this.now();
    if (memory) this.memory = newMemory();
  }
  dispose() { clearInterval(this.timer); }
}
