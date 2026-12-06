// Note scheduler — a port of AUMI iOS EventQueue, extended with chord toggles and an arpeggiator.
//
// Every note goes through here. One event (the cursor entering a sound box) can become many
// played notes: timing styles move it onto the beat or turn it into a little pattern of steps
// (echoes, scale runs, hard-coded micro-melodies), and chords add notes above it. Notes are
// sound-box indexes in scale order, so "up the scale" is index + 1 and a chord "4th" is the
// note 3 scale steps above — whatever the scale is (AUMI's chords are relative to the scale).
//
// Pure: no Web Audio or DOM. The app gives it a clock and a play(action) callback.

/** AUMI timing styles (ActionSendType). `steps`: uses the Echos/Steps count. `fade`: gets quieter. */
export const TIMING_STYLES = [
  { id: 'now', title: 'None', legacy: 0, help: 'No timing: every sound plays immediately.' },
  { id: 'last', title: 'Last', legacy: 1, help: 'Plays on the beat. If several sound boxes are passed during a beat, only the last one plays, so there is more time to choose.' },
  { id: 'dotty', title: 'Dotted', legacy: 3, help: 'Like Last, but in a dotted rhythm: long, short, long, short.' },
  { id: 'echo', title: 'Echo', legacy: 4, steps: true, fade: true, help: 'Like Last, then the same note repeats on the following beats, each time quieter. A lot of sound from a little motion. A new note replaces the echoes.' },
  { id: 'scaleUp', title: 'Up', legacy: 5, steps: true, help: 'Each step plays the next sound box up the scale (down if the layout is reversed). With a chord scale it arpeggiates upward.' },
  { id: 'mordent', title: 'Mordent', legacy: 6, steps: true, help: 'The note, the one above, the note, the one below, the note… Set Steps to 5 to hear one mordent.' },
  { id: 'walk', title: 'Walk', legacy: 7, steps: true, help: 'A random walk: each step repeats, or moves one box up or down.' },
  { id: 'bach', title: 'Bach', legacy: 8, steps: true, help: 'The first 8 notes of Bach\'s Prelude 1 (BWV 846), recognizable in any scale.' },
  { id: 'saron', title: 'Saron', legacy: 9, steps: true, help: 'A traditional Indonesian gamelan saron pattern, 16 steps long. Sounds good with Pelog, Madenda, the diatonic and the fifth-based scales.' },
];

// hard-coded relative patterns from EventQueue.m (99 = out of range = a rest)
export const MORDENT = [+1, -1, -1, +1];
export const BACH = [2, 2, 3, 2, -5, 3, 2, -9]; // 0 2 4 7 9 4 7 9
export const SARON = [-2, +1, +1, -1, +1, +1, -1, +1, +2, -1, -1, -1, +1, -1, +99, -99];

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

/**
 * Turn one event into timed actions.
 * @param {{index:number, vel:number}} ev
 * @param {object} t timing: {action, bpm, spb, echos, chordNotes, arp:{on,division,order}}
 * @param {{now:number, baseTime:number, count:number, reverse?:boolean, random?:()=>number}} env
 *   count = number of sound boxes; times in seconds
 * @returns {{time:number, index:number, vel:number, step:number, chord:number, duration:number}[]}
 */
export function planEvent(ev, t, env) {
  const random = env.random ?? Math.random;
  const quant = 60 / (Math.max(1, t.bpm) * Math.max(1, t.spb ?? 1));
  const real = env.now - env.baseTime;
  let realQuant = quant * (1 + Math.floor(real / quant));
  const style = TIMING_STYLES.find((s) => s.id === t.action) ?? TIMING_STYLES[0];
  const out = [];

  // chord: offsets in scale steps (degree n → n-1 steps), the note itself first
  const offsets = [0, ...[...new Set(t.chordNotes ?? [])].filter((n) => n >= 2).sort((a, b) => a - b).map((n) => n - 1)];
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
    if (Math.round(realQuant / quant) % 2 === 0) realQuant += quant * 0.5;
    enroll(ev.index, env.baseTime + realQuant, ev.vel, 0);
    return out;
  }

  // echo family: a micro-sequencer of `echos` steps, one per quantum
  const steps = Math.max(1, Math.round(t.echos ?? 1));
  let ix = ev.index;
  for (let k = 0; k < steps; k++) {
    // notes out of range are skipped, but the pattern continues
    if (ix >= 0 && ix < env.count) enroll(ix, env.baseTime + realQuant + k * quant, style.fade ? ev.vel * (1 - k / steps) : ev.vel, k);
    let next = ix;
    switch (style.id) {
      case 'scaleUp': next = ix + (env.reverse ? -1 : 1); break;
      case 'mordent': next = ix + MORDENT[k % 4]; break;
      case 'bach': next = ix + BACH[k % 8]; break;
      case 'saron': next = ix + SARON[k % 16]; break;
      case 'walk': {
        // AUMI: sum of three random nibbles (0..45), biased toward staying
        const r = Math.floor(random() * 2 ** 32);
        const rf = (r & 0xf) + ((r >> 4) & 0xf) + ((r >> 8) & 0xf);
        if (rf <= 20) next = Math.max(0, ix - 1); else if (rf >= 25) next = Math.min(env.count - 1, ix + 1);
        break;
      }
      default: break; // echo repeats the same note
    }
    ix = next;
  }
  return out;
}

/**
 * The queue. submit() plans an event and places its actions; a timer plays due actions.
 * As in AUMI, an action at exactly the same time as a queued one replaces it ("last" wins),
 * and in mono/splice polyphony a new event clears everything still waiting.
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
    this.env = { count: 0, reverse: false, polyphony: 'poly' };
    this.baseTime = now();
    this.patternEnd = -Infinity; // when the current gesture's last step is over
    this.sounding = new Map(); // token -> start time, sounds still playing (Monophonic whole)
    this.held = null; // the last event chosen while holding
    this.timer = interval ? setInterval(() => this.tick(), interval) : null;
  }

  setTiming(t) { this.timing = { ...this.timing, ...t, arp: { ...this.timing.arp, ...(t.arp ?? {}) } }; }
  /** count: number of sound boxes; reverse: layout reversed; polyphony: poly/mono/splice/whole */
  setEnv(e) { Object.assign(this.env, e); }

  /** Is a gesture still playing that new events must wait for? */
  holding(now = this.now()) {
    const whole = this.env.polyphony === 'whole';
    if (!this.timing.whole && !whole) return false;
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
    const actions = planEvent(ev, this.timing, { ...this.env, now, baseTime: this.baseTime, random: this.random });
    for (const a of actions) {
      const same = this.queue.findIndex((q) => Math.abs(q.time - a.time) < 1e-6);
      if (same >= 0) this.queue[same] = a; else this.queue.push(a);
    }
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

  /** Forget waiting notes and restart the beat (AUMI clearQueue). */
  clear() {
    this.queue = []; this.held = null; this.sounding.clear(); this.patternEnd = -Infinity;
    this.baseTime = this.now();
  }
  dispose() { clearInterval(this.timer); }
}
