// Sound engine (wiki: "AUMI Synth"). Receives enter/exit/proximity events for slots
// and plays pool samples through Web Audio. Implements:
//  - velocity layers + round robin (serial / scramble / random / SFZ seq_position)
//  - pitch shifting from rootNote (multisample instruments), tune in cents
//  - poly / mono / splice polyphony, cutoff time, attack/release envelopes (AUMI Sings ASR)
//  - loop ("proximity") instruments: all loops run, gain follows distance to the cursor
//  - MIDI kind: Web MIDI output when available, otherwise a soft sine fallback voice

import { SILENCE } from './sampleCache.js';

const dbToGain = (db) => 10 ** (db / 20);

export class SoundEngine {
  constructor({ ctx, cache }) {
    this.ctx = ctx;
    this.cache = cache;
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    this.inst = null;
    this.slots = [];
    this.poolById = new Map();
    this.voices = new Set();
    this.rr = new Map(); // slot index -> round robin state
    this.loops = new Map(); // slot index -> {gain, source}
    this.opts = { volume: 1, polyphony: 'poly', cutoffTime: 0, useVelocity: false, lowVelocity: 0.15, highVelocity: 1 };
    this.midiOut = null;
    this.midiChannel = 0;
  }

  setOptions(o) {
    Object.assign(this.opts, o);
    this.master.gain.setTargetAtTime(this.opts.volume, this.ctx.currentTime, 0.02);
  }

  /** Switch instrument: pin & prefetch on-screen samples in slot order, then the rest. */
  setInstrument(inst, slots) {
    this.panic();
    this.inst = inst;
    this.slots = slots;
    this.poolById = new Map(inst.pool.map((p) => [p.id, p]));
    this.rr.clear();
    const onScreen = slots.flatMap((s) => s.sources.map((id) => this.poolById.get(id)?.src)).filter(Boolean);
    this.cache.cancelPrefetch();
    this.cache.pin(onScreen);
    this.cache.prefetch(onScreen, 0);
    if (inst.kind === 'loop') this.#startLoops();
  }

  /** Background-load the rest of the instrument (e.g. after the screen is ready). */
  prefetchRest() {
    if (!this.inst) return;
    this.cache.prefetch(this.inst.pool.map((p) => p.src), 20);
  }

  /**
   * A cursor entered a slot.
   * @param {object} slot
   * @param {{speed?:number}} [info] speed in screen-units/sec, used for velocity
   */
  async enter(slot, info = {}) {
    if (!slot || slot.blank) return;
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    const vel = this.#velocity(info.speed ?? 0);
    if (this.inst?.kind === 'midi') { this.#midiNote(slot.midi_note, vel); return; }
    if (this.inst?.kind === 'loop') return; // loops respond to proximity, not entry
    const entry = this.#pick(slot, vel);
    if (!entry) return;
    const requested = this.ctx.currentTime;
    let buffer = this.cache.peek(entry.src);
    if (!buffer) {
      try { buffer = await this.cache.get(entry.src); } catch { return; }
      if (this.ctx.currentTime - requested > 0.35) return; // too late to be musical
    }
    if (buffer === SILENCE) return;
    if (this.opts.polyphony !== 'poly') this.#stopAll(this.opts.polyphony === 'splice' ? 0.12 : 0.03);
    this.#voice(slot, entry, buffer, vel);
  }

  /** The cursor left a slot: release sustaining voices of that slot. */
  exit(slot) {
    if (!slot) return;
    if (this.inst?.kind === 'midi') { this.#midiOff(slot.midi_note); return; }
    for (const v of this.voices) if (v.slot === slot && v.sustain) this.#release(v);
  }

  /** Loop instruments: levels[i] in 0..1 for each slot. */
  setLoopLevels(levels) {
    const t = this.ctx.currentTime;
    for (const [i, l] of this.loops) l.gain.gain.setTargetAtTime((levels[i] ?? 0) ** 2, t, 0.08);
  }

  panic() {
    this.#stopAll(0.02);
    for (const l of this.loops.values()) { try { l.source?.stop(); } catch { /* not started */ } l.gain.disconnect(); }
    this.loops.clear();
    if (this.midiOut) for (let n = 0; n < 128; n++) this.midiOut.send([0x80 | this.midiChannel, n, 0]);
  }

  /** After panic (SILENCE → RESUME): loop instruments start playing again. */
  resumeLoops() {
    if (this.inst?.kind === 'loop' && !this.loops.size) this.#startLoops();
  }

  // ------------------------------------------------------------ internals

  #velocity(speed) {
    const { useVelocity, lowVelocity, highVelocity } = this.opts;
    if (!useVelocity) return 1;
    const v = Math.min(1, speed / 2.5); // ~2.5 screen widths / sec = full velocity
    return lowVelocity + (highVelocity - lowVelocity) * v;
  }

  /** Choose a pool entry for the slot: velocity layer, then round robin. */
  #pick(slot, vel) {
    const v127 = Math.round(vel * 127);
    let cands = slot.sources.map((id) => this.poolById.get(id)).filter(Boolean);
    const layered = cands.filter((p) => !p.velRange || (v127 >= p.velRange[0] && v127 <= p.velRange[1]));
    if (layered.length) cands = layered;
    if (cands.length <= 1) return cands[0];
    const st = this.rr.get(slot.index) ?? { n: 0, unused: [] };
    this.rr.set(slot.index, st);
    // SFZ seq_position round robin
    const seqd = cands.filter((p) => p.seq);
    if (seqd.length) {
      const len = seqd[0].seq.length;
      const pos = (st.n++ % len) + 1;
      return seqd.find((p) => p.seq.position === pos) ?? seqd[0];
    }
    switch (slot.round_robin) {
      case 1: return cands[st.n++ % cands.length];
      case 2: {
        if (!st.unused.length) st.unused = cands.map((_, i) => i);
        const k = Math.floor(Math.random() * st.unused.length);
        return cands[st.unused.splice(k, 1)[0]];
      }
      case 3: return cands[Math.floor(Math.random() * cands.length)];
      default: return cands[0];
    }
  }

  #voice(slot, entry, buffer, vel) {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    let semis = (entry.tune ?? 0) / 100;
    if (entry.keyRange && entry.rootNote !== undefined && slot.midi_note !== null) semis += slot.midi_note - entry.rootNote;
    if (semis) src.playbackRate.value = 2 ** (semis / 12);
    const loop = entry.loop ?? (entry.loopFrames && {
      start: entry.loopFrames.start / buffer.sampleRate, end: entry.loopFrames.end / buffer.sampleRate,
    });
    if (loop) {
      src.loop = true; // end 0 = whole sound (AUMI "looping" instruments sustain while held)
      if (loop.end > loop.start) { src.loopStart = loop.start; src.loopEnd = loop.end; }
    }

    const g = ctx.createGain();
    const level = vel * (slot.volume ?? 1) * dbToGain(entry.gain ?? 0);
    const attack = this.inst?.envelope?.attack ?? 0.003;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + Math.max(0.003, attack));
    let node = g;
    const pan = (entry.pan ?? 0) + (slot.pan ?? 0);
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(p); node = p;
    }
    node.connect(this.master);
    src.connect(g);
    const offset = entry.offsetFrames ? entry.offsetFrames.start / buffer.sampleRate : 0;
    src.start(t, offset);

    const v = { slot, src, gain: g, sustain: Boolean(src.loop || this.inst?.envelope), released: false };
    this.voices.add(v);
    src.onended = () => { this.voices.delete(v); node.disconnect(); };
    if (this.opts.cutoffTime > 0) setTimeout(() => this.#release(v), this.opts.cutoffTime * 1000);
  }

  #release(v, time) {
    if (v.released) return;
    v.released = true;
    const t = this.ctx.currentTime;
    const r = time ?? this.inst?.envelope?.release ?? 0.06;
    v.gain.gain.cancelScheduledValues(t);
    v.gain.gain.setValueAtTime(v.gain.gain.value, t);
    v.gain.gain.linearRampToValueAtTime(0, t + Math.max(0.01, r));
    try { v.src.stop(t + Math.max(0.01, r) + 0.02); } catch { /* already stopped */ }
  }

  #stopAll(fade) { for (const v of this.voices) this.#release(v, fade); }

  async #startLoops() {
    const ctx = this.ctx;
    const startAt = ctx.currentTime + 0.1;
    await Promise.all(this.slots.map(async (slot) => {
      const entry = this.poolById.get(slot.sources[0]);
      if (!entry) return;
      const g = ctx.createGain();
      g.gain.value = 0;
      g.connect(this.master);
      this.loops.set(slot.index, { gain: g, source: null });
      let buffer;
      try { buffer = await this.cache.get(entry.src); } catch { return; }
      if (buffer === SILENCE || !this.loops.has(slot.index)) return;
      const src = ctx.createBufferSource();
      src.buffer = buffer; src.loop = true; src.connect(g);
      // start aligned to a common zero so loops stay in sync (mellotron-like resync)
      const now = ctx.currentTime;
      const off = now > startAt ? (now - startAt) % buffer.duration : 0;
      src.start(Math.max(now, startAt), off);
      this.loops.get(slot.index).source = src;
    }));
  }

  // ------------------------------------------------------------ MIDI

  async enableMidi() {
    if (!navigator.requestMIDIAccess) return false;
    try {
      const access = await navigator.requestMIDIAccess();
      this.midiOut = [...access.outputs.values()][0] ?? null;
      return Boolean(this.midiOut);
    } catch { return false; }
  }

  #midiNote(note, vel) {
    if (this.midiOut) { this.midiOut.send([0x90 | this.midiChannel, note, Math.max(1, Math.round(vel * 127))]); return; }
    // fallback tone so MIDI instruments are audible without a synth
    const ctx = this.ctx; const t = ctx.currentTime;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.value = 440 * 2 ** ((note - 69) / 12);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.25 * vel, t + 0.01); g.gain.exponentialRampToValueAtTime(0.001, t + 1.2);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + 1.25);
  }

  #midiOff(note) {
    if (this.midiOut && note !== null) this.midiOut.send([0x80 | this.midiChannel, note, 0], performance.now() + 200);
  }
}

/** Quantizing scheduler (AUMI EventQueue: "now" and "last in quantum"). */
export class EventScheduler {
  constructor(play) { this.play = play; this.pending = null; this.timer = null; this.setTiming({ action: 'now', bpm: 120, spb: 1 }); }
  setTiming({ action, bpm, spb }) {
    this.action = action;
    clearInterval(this.timer); this.timer = null;
    if (action !== 'now') {
      const period = 60000 / Math.max(1, bpm) / Math.max(1, spb);
      this.timer = setInterval(() => { if (this.pending) { const p = this.pending; this.pending = null; this.play(p); } }, period);
    }
  }
  /** action 'now' plays immediately; anything else keeps only the last event per tick. */
  submit(ev) { if (this.action === 'now') this.play(ev); else this.pending = ev; }
  dispose() { clearInterval(this.timer); }
}
