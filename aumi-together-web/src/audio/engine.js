// Sound engine (wiki: "AUMI Synth"). Receives enter/exit/proximity events for slots
// and plays pool samples through Web Audio. Implements:
//  - velocity layers + round robin (serial / scramble / random / SFZ seq_position)
//  - pitch shifting from rootNote (multisample instruments), tune in cents
//  - poly / mono / splice polyphony (splice: nothing is cut off; the scheduler waits for sounds to end), cutoff time, attack/release envelopes (AUMI Sings ASR)
//  - loop ("proximity") instruments: all loops run, gain follows distance to the cursor
//  - MIDI kind: notes go to the MIDI ports (midi.js) when MIDI is on and a port is on; otherwise a
//    soft sine fallback voice plays

import { SILENCE } from './sampleCache.js';
import { loudnessPosition } from '../model/layout.js';

const dbToGain = (db) => 10 ** (db / 20);

export class SoundEngine {
  constructor({ ctx, cache, midi = null }) {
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
    this.midi = midi; // MidiOut
    this.sendMidi = true; // the Send MIDI switch
    this.midiOffDelay = 0.2; // s after the cursor leaves (setup.midi.offDelay)
    this.midiEnds = new Map(); // MIDI note -> onEnd, for notes held until exit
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
   * @param {{speed?:number, vel?:number, duration?:number, chord?:number}} [info]
   *   speed in screen-units/sec gives the velocity, unless vel (0..1) is given (scheduled notes).
   *   chord: which note of a chord this is (0 = the root); mono only cuts sounds on the root,
   *   so a chord's notes don't cut each other off (AUMISynth -playTarget: iota).
   *   duration (s): release sustaining sounds and MIDI notes after this long; without it they
   *   are released by exit().
   * onEnd(): called once when the sound has finished (or at once if nothing plays).
   */
  async enter(slot, info = {}) {
    const end = info.onEnd ?? (() => {});
    if (!slot || slot.blank) return end();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    const vel = info.vel ?? this.#velocity(info.speed ?? 0);
    if (vel <= 0) return end();
    if (this.inst?.kind === 'midi') {
      const ms = this.#midiNote(slot.midi_note, vel, info.chord);
      const off = info.duration ?? (ms === undefined ? undefined : ms / 1000);
      if (info.duration && ms === undefined) this.midi.noteOff(slot.midi_note, info.duration);
      if (off !== undefined) setTimeout(end, off * 1000); else { this.midiEnds.get(slot.midi_note)?.(); this.midiEnds.set(slot.midi_note, end); }
      return;
    }
    if (this.inst?.kind === 'loop') return end(); // loops respond to proximity, not entry
    const entry = this.#pick(slot, vel);
    if (!entry) return end();
    const requested = this.ctx.currentTime;
    let buffer = this.cache.peek(entry.src);
    if (!buffer) {
      try { buffer = await this.cache.get(entry.src); } catch { return end(); }
      if (this.ctx.currentTime - requested > 0.35) return end(); // too late to be musical
    }
    if (buffer === SILENCE) return end();
    if (this.opts.polyphony === 'mono' && !info.chord) this.#stopAll(0.03);
    const v = this.#voice(slot, entry, buffer, vel, end);
    if (info.duration && v?.sustain) setTimeout(() => this.#release(v), info.duration * 1000);
  }

  /**
   * Velocity (0..1) for a cursor speed, from the velocity settings.
   * pos {x, y, macro, reverse}: where the cursor is inside the sound areas' span (0..1). With
   * velocity off, AUMI still uses the low–high range along the strips: higher up in vertical
   * strips, further right in horizontal ones, is louder (AUMISynth -checkForTriggersBetween:);
   * here circles and semicircles too, out from the center (layout.js loudnessPosition).
   */
  velocityFor(speed, pos) { return this.#velocity(speed, pos); }

  /** The cursor left a slot: release sustaining voices of that slot. */
  exit(slot) {
    if (!slot) return;
    if (this.inst?.kind === 'midi') {
      this.midi?.noteOff(slot.midi_note, this.midiOffDelay); // only for a note that is on
      this.midiEnds.get(slot.midi_note)?.(); this.midiEnds.delete(slot.midi_note);
      return;
    }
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
    this.midi?.releaseAll(); // the MIDI notes this played (SILENCE also sends all notes off: app.js)
    for (const end of this.midiEnds.values()) end();
    this.midiEnds.clear();
  }

  /** After panic (SILENCE → RESUME): loop instruments start playing again. */
  resumeLoops() {
    if (this.inst?.kind === 'loop' && !this.loops.size) this.#startLoops();
  }

  // ------------------------------------------------------------ internals

  #velocity(speed, pos) {
    const { useVelocity, lowVelocity, highVelocity } = this.opts;
    // AUMI -lerpVel: never quite silent, never over 1
    const lerp = (v) => Math.max(2 / 127, Math.min(1, lowVelocity + (highVelocity - lowVelocity) * Math.max(0, Math.min(1, v))));
    if (!useVelocity) {
      const at = loudnessPosition(pos, pos?.macro, pos?.reverse);
      return at === null ? 1 : lerp(at);
    }
    return lerp(speed / 2.5); // ~2.5 screen widths / sec = full velocity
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

  #voice(slot, entry, buffer, vel, onEnd) {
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
    src.onended = () => { this.voices.delete(v); node.disconnect(); onEnd?.(); };
    if (this.opts.cutoffTime > 0) setTimeout(() => this.#release(v), this.opts.cutoffTime * 1000);
    return v;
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

  /** Do MIDI instruments send MIDI now? (Send MIDI is on and a port is on) */
  get midiOn() { return Boolean(this.sendMidi && this.midi?.active); }

  /** Returns the fallback tone's length (ms), or undefined if the note went out as MIDI. */
  #midiNote(note, vel, chord) {
    if (this.midiOn) {
      // mono: one note at a time, but a chord's notes don't end each other (AUMISynth playMidi iota)
      if (this.opts.polyphony !== 'poly' && !chord) this.midi.othersOff(note);
      this.midi.noteOn(note, vel);
      return undefined;
    }
    // fallback tone so MIDI instruments are audible without a synth
    const ctx = this.ctx; const t = ctx.currentTime;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.value = 440 * 2 ** ((note - 69) / 12);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.25 * vel, t + 0.01); g.gain.exponentialRampToValueAtTime(0.001, t + 1.2);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + 1.25);
    return 1250; // the fallback tone's length (ms)
  }
}
