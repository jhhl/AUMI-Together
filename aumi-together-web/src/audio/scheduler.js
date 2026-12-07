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

/**
 * Turn one event into timed actions.
 * @param {{index:number, vel:number}} ev
 * @param {object} t timing: {action, bpm, spb, echos, chordNotes, arp:{on,division,order}}
 * @param {{now:number, baseTime:number, count:number, reverse?:boolean, chromatic?:boolean, random?:()=>number}} env
 *   count = number of sound boxes; chromatic = the scale is Chromatic or Tone Row; times in seconds
 * @returns {{time:number, index:number, vel:number, step:number, chord:number, duration:number}[]}
 */
export function planEvent(ev, t, env) {
  const random = env.random ?? Math.random;
  const quant = 60 / (Math.max(1, t.bpm) * Math.max(1, t.spb ?? 1));
  const real = env.now - env.baseTime;
  const beat = 1 + Math.floor(real / quant); // the next beat
  let realQuant = quant * beat;
  const style = TIMING_STYLES.find((s) => s.id === t.action) ?? TIMING_STYLES[0];
  const out = [];

  // chord: offsets in sound boxes; paradiddle and maqsoum use it to pick their other note instead
  const chordOffs = chordOffsets(t.chordNotes, env.chromatic);
  const oneNoter = style.id === 'paradiddle' || style.id === 'maqsoum';
  const offsets = oneNoter ? [0] : chordOffs;
  const arp = t.arp?.on && offsets.length > 1;
  const arpStep = 60 / (Math.max(1, t.bpm) * (t.arp?.division ?? 4));

  const enroll = (index, time, vel, step) => {
    if (index < 0 || index + offsets.at(-1) >= env.count) return; // a chord plays only if all its notes fit
    const seq = arp ? arpOrder(offsets, t.arp.order, random) : offsets;
    seq.forEach((off, i) => {
      out.push({
        time: time + (arp ? i * arpStep : (i / seq.length) * CHORD_STAGGER),
        index: index + off, vel, step, chord: i,
        duration: arp ? arpStep : quant,
      });
    });
  };

  if (style.id === 'now') { enroll(ev.index, env.now, ev.vel, 0); return out; }
  if (style.id === 'last') { enroll(ev.index, env.baseTime + realQuant, ev.vel, 0); return out; }
  if (style.id === 'dotty') {
    if (beat % 2 === 0) realQuant += quant * 0.5;
    enroll(ev.index, env.baseTime + realQuant, ev.vel, 0);
    return out;
  }

  // echo family: a micro-sequencer, one step per beat. Patterns (len > 1) repeat `echos` times
  // and start at the next multiple of their length.
  const len = style.len ?? 1;
  const start = len > 1 ? beat - (beat % len) + len : beat;
  const steps = Math.max(1, Math.round(t.echos ?? 1)) * len;
  const echos = Math.max(1, Math.round(t.echos ?? 1));
  const table = TABLES[style.id]?.[env.chromatic ? 1 : 0];
  const jump = chordOffs.length > 1 ? chordOffs[1] : 1;
  const paraJump = (p) => ({ 0: 0, 1: jump, [-1]: -jump, 998: 999, [-998]: -999, 999: 999 + jump, [-999]: -999 - jump })[p];
  let ix = ev.index;
  let vel = ev.vel;
  for (let k = 0; k < steps; k++) {
    if (style.fade) vel *= Math.sqrt(1 - k / echos); // AUMI: each echo a bit quieter than the last
    // notes out of range are skipped, but the pattern continues
    if (ix >= 0 && ix < env.count) enroll(ix, env.baseTime + (start + k) * quant, vel, k);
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
      default: if (table) next = ix + table[k % table.length]; // echo repeats the same note
    }
    ix = next;
  }
  return out;
}

export const MEMORY_SIZE = 256; // EventQueue INFINITE_ECHOS
const NO_NOTE = -1000;

/** An empty Memory loop. */
export function newMemory() {
  return { on: false, n: 1, notes: new Array(MEMORY_SIZE).fill(NO_NOTE), vels: new Array(MEMORY_SIZE).fill(0), w: 0 };
}

/**
 * Memory (rel2.2.3): a loop of `echos` steps. The new note is written at the loop position the
 * clock is at, then the whole loop is planned from there, starting on the next beat.
 * Empty places are rests. Mutates `mem`.
 */
export function planMemory(mem, ev, t, env) {
  const quant = 60 / (Math.max(1, t.bpm) * Math.max(1, t.spb ?? 1));
  const n = Math.max(1, Math.min(MEMORY_SIZE, Math.round(t.echos ?? 1)));
  mem.on = true; mem.n = n;
  // AUMI's write pointer runs on the timer's ticks (2 per beat)
  mem.w = ((Math.floor((env.now - env.baseTime) / (quant / 2)) % n) + n) % n;
  mem.notes[mem.w] = ev.index; mem.vels[mem.w] = ev.vel;
  const beat = 1 + Math.floor((env.now - env.baseTime) / quant);
  return memoryLoop(mem, t, { ...env, at: env.baseTime + beat * quant });
}

/** One pass of the Memory loop from `env.at`. */
export function memoryLoop(mem, t, env) {
  const quant = 60 / (Math.max(1, t.bpm) * Math.max(1, t.spb ?? 1));
  const out = [];
  for (let k = 0; k < mem.n; k++) {
    const r = (mem.w + k) % mem.n;
    if (mem.notes[r] === NO_NOTE) continue;
    const acts = planEvent({ index: mem.notes[r], vel: mem.vels[r] }, { ...t, action: 'now' }, { ...env, now: env.at + k * quant });
    for (const a of acts) out.push({ ...a, step: k });
  }
  return out;
}

/**
 * The queue. submit() plans an event and places its actions; a timer plays due actions.
 * As in AUMI, a new event replaces everything queued from its first action's time on ("last"
 * wins; a new note replaces the echoes), and in mono/splice polyphony it clears everything
 * still waiting. Memory keeps re-planning its loop whenever the queue runs empty.
 *
 * Holding (new): everything planned from one event — a pattern, its echoes, a chord, an
 * arpeggio — is one gesture. While the gesture must finish, new events are not planned; the
 * scheduler keeps only the last one chosen and plays it when the gesture is done.
 *  - timing.whole ("Finish pattern"): hold until the pattern has played its last step.
 *  - polyphony 'whole' ("Monophonic whole"): hold until the pattern's sounds have finished
 *    playing — the play callback gets a done() to call when its sound ends.
 */
export class NoteScheduler {
  constructor({ play, now = () => performance.now() / 1000, random = Math.random, interval = 8, maxSound = 30 }) {
    Object.assign(this, { play, now, random, maxSound });
    this.queue = [];
    this.timing = { action: 'now', bpm: 120, spb: 1, echos: 1, chordNotes: [], arp: { on: false, division: 4, order: 'up' }, whole: false };
    this.env = { count: 0, reverse: false, chromatic: false, polyphony: 'poly' };
    this.memory = newMemory();
    this.baseTime = now();
    this.patternEnd = -Infinity; // when the current gesture's last step is over
    this.sounding = new Map(); // token -> start time, sounds still playing (Monophonic whole)
    this.held = null; // the last event chosen while holding
    this.timer = interval ? setInterval(() => this.tick(), interval) : null;
  }

  setTiming(t) { this.timing = { ...this.timing, ...t, arp: { ...this.timing.arp, ...(t.arp ?? {}) } }; }
  /** count: number of sound boxes; reverse: layout reversed; chromatic: Chromatic or Tone Row scale;
   *  polyphony: poly/mono/splice/whole */
  setEnv(e) { Object.assign(this.env, e); }

  /** Is a gesture still playing that new events must wait for? */
  holding(now = this.now()) {
    const whole = this.env.polyphony === 'whole';
    if (!this.timing.whole && !whole) return false;
    if (this.timing.action === 'memory') return false; // the loop never ends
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
    if (this.holding(now)) { this.held = ev; return []; }
    return this.#start(ev, now);
  }

  #start(ev, now) {
    this.held = null;
    if (this.env.polyphony === 'mono' || this.env.polyphony === 'splice') this.queue = [];
    const env = { ...this.env, now, baseTime: this.baseTime, random: this.random };
    const memory = this.timing.action === 'memory';
    if (!memory) this.memory.on = false; // another style stops the loop (its notes stay remembered)
    const actions = memory ? planMemory(this.memory, ev, this.timing, env) : planEvent(ev, this.timing, env);
    // AUMI enrollNoteOrChord: the new notes replace everything queued from their time on
    const from = actions.length ? Math.min(...actions.map((a) => a.time)) : Infinity;
    this.queue = this.queue.filter((q) => q.time < from - 1e-6);
    this.queue.push(...actions);
    if (actions.length) {
      // the pattern lasts until its last step's time is up (a plain "None" note ends at once)
      const plain = this.timing.action === 'now' && !(this.timing.arp?.on && actions.length > 1);
      this.patternEnd = Math.max(...actions.map((a) => a.time + (plain ? 0 : a.duration)));
    }
    this.tick();
    return actions;
  }

  /** Play everything due; start the held event when the gesture is over. */
  tick() {
    const now = this.now();
    if (this.queue.length) {
      const due = this.queue.filter((a) => a.time <= now + 0.002);
      if (due.length) {
        this.queue = this.queue.filter((a) => !due.includes(a));
        for (const a of due.sort((x, y) => x.time - y.time)) {
          this.lastPlayed = a.time;
          const tok = {};
          this.sounding.set(tok, now);
          let ended = false;
          this.play(a, () => { if (!ended) { ended = true; this.sounding.delete(tok); } });
        }
      }
    }
    if (!this.queue.length && this.memory.on && this.timing.action === 'memory') {
      // Memory: when the loop has played out, it starts again a beat after its last note
      // (AUMI refills its queue and restarts its clock). Trailing empty places are skipped, as in AUMI.
      const quant = 60 / (Math.max(1, this.timing.bpm) * Math.max(1, this.timing.spb ?? 1));
      const at = Math.max(now, (this.lastPlayed ?? now) + quant);
      this.baseTime = at;
      this.queue = memoryLoop(this.memory, this.timing, { ...this.env, at, baseTime: at, random: this.random });
      if (!this.queue.length) this.memory.on = false; // nothing remembered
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
    this.queue = []; this.held = null; this.sounding.clear(); this.patternEnd = -Infinity;
    this.baseTime = this.now();
    if (memory) this.memory = newMemory();
  }
  dispose() { clearInterval(this.timer); }
}
