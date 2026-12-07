// MIDI output (AUMI iOS MIDIUtils.m and the MIDI parts of AUMISynth.m), over Web MIDI.
// Web MIDI is in Chrome, Edge and Opera (and Firefox with a site permission add-on), not Safari.
//
// Ports: MIDI sends to every MIDI port it can see (iOS sendMidiToAll), unless a port has been
// switched off in the port list. A port's on/off is remembered by its name, so a port that
// appears later (plugged in, or a new virtual port) is on, as iOS does. refresh() rereads the
// ports; they are also reread whenever Web MIDI reports a port came or went.
//
// Messages, as iOS sends them:
//  - note on [0x90|ch, note, vel·127], note off [0x80|ch, note, 0] (only for a note that is on),
//    the note off sent the Off Delay after the cursor leaves (setup.midi.offDelay)
//  - CC 1 (modulation) [0xB0|ch, 1, v·127], at most 30 a second
//  - CC 7 (channel volume) [0xB0|ch, 7, vol·127]
//  - Program Change [0xC0|ch, p] (General MIDI programs, gmPrograms.js)
//  - all notes off (SILENCE, Panic): on all 16 channels, CC 123 and a note off for notes 36–95

export const CC1_PER_SECOND = 30;
const ALL_OFF_LOW = 36; const ALL_OFF_HIGH = 95; // MIDIUtils midiAllNotesOff

const clamp7 = (v) => Math.max(0, Math.min(127, Math.round(v)));

/** A port's key in the saved on/off list: its name (port ids may change between visits). */
export const portKey = (port) => [port.manufacturer, port.name].filter(Boolean).join(' · ') || port.id;

export class MidiOut {
  /**
   * @param {object} o
   * @param {() => Promise<MIDIAccess>} [o.requestAccess] navigator.requestMIDIAccess
   * @param {string[]} [o.disabled] keys (portKey) of ports switched off
   * @param {(disabled: string[]) => void} [o.onSave] the off list changed (to remember it)
   * @param {() => void} [o.onChange] ports came, went, or were switched on or off
   * @param {() => number} [o.now] ms clock
   * @param {(fn, ms) => any} [o.setTimer] [o.clearTimer] timers (tests)
   */
  constructor({
    requestAccess = globalThis.navigator?.requestMIDIAccess?.bind(globalThis.navigator),
    disabled = [], onSave = () => {}, onChange = () => {},
    now = () => performance.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t),
  } = {}) {
    Object.assign(this, { requestAccess, onSave, onChange, now, setTimer, clearTimer });
    this.disabled = new Set(disabled);
    this.access = null;
    this.error = null;
    this.outputs = []; // MIDIOutput ports seen
    this.channel = 0; // 0..15
    this.playing = new Set(); // notes on (iOS MIDI_notePlaying)
    this.offTimers = new Map(); // note -> timer for its delayed note off
    this.lastCC1 = -Infinity; this.lastCC1Value = -1;
  }

  /** Is Web MIDI in this browser? */
  get supported() { return typeof this.requestAccess === 'function'; }
  get connected() { return Boolean(this.access); }

  /** Ask for MIDI (the browser may ask the player first). @returns {Promise<boolean>} */
  async connect() {
    if (this.access) { this.refresh(); return true; }
    if (!this.supported) { this.error = 'This browser has no Web MIDI (use Chrome or Edge).'; return false; }
    try {
      this.access = await this.requestAccess({ sysex: false });
    } catch (e) {
      this.error = `MIDI was not allowed${e?.message ? `: ${e.message}` : ''}.`;
      return false;
    }
    this.error = null;
    this.access.onstatechange = () => this.refresh();
    this.refresh();
    return true;
  }

  /** Reread the ports. */
  refresh() {
    if (!this.access) return;
    this.outputs = [...this.access.outputs.values()].filter((p) => p.state !== 'disconnected');
    this.onChange();
  }

  /** The ports, for the list: { key, name, manufacturer, enabled } */
  ports() {
    return this.outputs.map((p) => ({ key: portKey(p), name: p.name || p.id, manufacturer: p.manufacturer || '', enabled: !this.disabled.has(portKey(p)) }));
  }

  /** Switch a port (by key) on or off. A port switched off gets all notes off first. */
  setEnabled(key, on) {
    if (!on && !this.disabled.has(key)) {
      for (const p of this.outputs) if (portKey(p) === key) this.#allOff(p);
      this.disabled.add(key);
    } else if (on) this.disabled.delete(key);
    else return;
    this.onSave([...this.disabled]);
    this.onChange();
  }

  /** The ports MIDI goes to. */
  get targets() { return this.outputs.filter((p) => !this.disabled.has(portKey(p))); }
  /** Will anything hear MIDI? */
  get active() { return this.targets.length > 0; }

  send(bytes, timestamp) {
    for (const p of this.targets) {
      try { p.send(bytes, timestamp); } catch { /* the port went away */ }
    }
  }

  setChannel(ch) { this.channel = Math.max(0, Math.min(15, Math.round(Number(ch) || 0))); }

  /** Note on (vel 0..1). A note already on is ended first, so it sounds again. */
  noteOn(note, vel) {
    if (note === null || note === undefined || note > 127) return; // 255: a rest
    this.#cancelOff(note);
    if (this.playing.has(note)) this.send([0x80 | this.channel, note, 0]);
    this.send([0x90 | this.channel, note, Math.max(1, clamp7(vel * 127))]);
    this.playing.add(note);
  }

  /** Note off, now or after `delay` seconds (iOS midiNOFFTarget). Only for a note that is on. */
  noteOff(note, delay = 0) {
    if (!this.playing.has(note)) return;
    this.#cancelOff(note);
    const off = () => { this.offTimers.delete(note); if (this.playing.delete(note)) this.send([0x80 | this.channel, note, 0]); };
    if (delay > 0) this.offTimers.set(note, this.setTimer(off, delay * 1000));
    else off();
  }

  /** Every playing note but `keep` off (mono). */
  othersOff(keep) { for (const n of [...this.playing]) if (n !== keep) this.noteOff(n); }

  #cancelOff(note) {
    const t = this.offTimers.get(note);
    if (t !== undefined) { this.clearTimer(t); this.offTimers.delete(note); }
  }

  /** CC 1 (modulation wheel), v 0..1, at most 30 a second; the same value is not sent again. */
  cc1(v) {
    const t = this.now();
    const value = clamp7(v * 127);
    if (t - this.lastCC1 < 1000 / CC1_PER_SECOND || value === this.lastCC1Value) return false;
    this.lastCC1 = t; this.lastCC1Value = value;
    this.send([0xB0 | this.channel, 1, value]);
    return true;
  }

  /** CC 7 (channel volume), v 0..1. */
  volume(v) { this.send([0xB0 | this.channel, 7, clamp7(v * 127)]); }

  /** Program Change, p 0..127. */
  program(p) { this.send([0xC0 | this.channel, clamp7(p)]); }

  /** End every note this has started (no flood of messages: for switching screens or instruments). */
  releaseAll() {
    for (const t of this.offTimers.values()) this.clearTimer(t);
    this.offTimers.clear();
    for (const n of [...this.playing]) this.send([0x80 | this.channel, n, 0]);
    this.playing.clear();
  }

  /** All notes off on every channel of every connected port (the ones switched on), as SILENCE does. */
  allNotesOff() {
    for (const t of this.offTimers.values()) this.clearTimer(t);
    this.offTimers.clear();
    this.playing.clear();
    this.lastCC1Value = -1;
    for (const p of this.targets) this.#allOff(p);
  }

  #allOff(port) {
    try {
      for (let ch = 0; ch < 16; ch++) {
        port.send([0xB0 | ch, 123, 0]);
        for (let n = ALL_OFF_LOW; n <= ALL_OFF_HIGH; n++) port.send([0x80 | ch, n, 0]);
      }
    } catch { /* the port went away */ }
  }
}
