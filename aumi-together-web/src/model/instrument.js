// Internal AUMI Together instrument format.
//
// Everything that can be played (legacy AUMI instruments, .aumiinst user instruments,
// SFZ / SoundFont / EXS imports) is converted to this one JSON-serializable shape.
// Sample bytes are NOT embedded; each pool entry has a `src` the SampleCache resolves:
//   { url: "sounds/Piano/060.mp3" }   fetched lazily, cached in Cache Storage
//   { blob: "aumiinst:Frogs/Frogs_60.mp3" }   bytes stored in IndexedDB by the importer
//
// {
//   type: 'aumi.instrument', formatVersion: 1, id, metadata,
//   kind: 'sampler' | 'loop' | 'relative' | 'midi',
//   scalable,            // melodic: slots follow a scale from a base note
//   user,                // user-supplied (affects DIT / icon)
//   dit,                 // derived type id: 'melodic' | 'user-percussive' | ...
//   midiLow, midiHigh, translatesMIDIName, order,
//   envelope: { attack, release } (seconds, optional — AUMI Sings style ASR),
//   pool: [ PoolEntry ],
//   source: { format, file?, url? }
// }
// PoolEntry: { id, name, src, rootNote?, keyRange?:[lo,hi], velRange?:[lo,hi],
//              tune? (cents), gain? (dB), pan? (-1..1), loop?: {start,end} (sec),
//              offset?: {start,end} (sec), seq?: {length, position} }

import { makeMetadata } from './metadata.js';
import { deriveDIT, DIT_ICONS, DITS } from './legacyEnums.js';

export const INSTRUMENT_TYPE = 'aumi.instrument';

let idCounter = 0;
export function makeId(prefix = 'id') {
  idCounter += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${idCounter}-${rand}`;
}

export function makeInstrument(f) {
  const kind = f.kind ?? 'sampler';
  const scalable = Boolean(f.scalable);
  const user = Boolean(f.user);
  const dit = deriveDIT({ kind, scalable, user });
  return {
    type: INSTRUMENT_TYPE,
    formatVersion: 1,
    id: f.id ?? makeId('inst'),
    metadata: makeMetadata({ icon: DIT_ICONS[DITS.indexOf(dit)] ?? '♪', ...f.metadata }),
    kind,
    scalable,
    user,
    dit,
    midiLow: f.midiLow ?? 36,
    midiHigh: f.midiHigh ?? 96,
    translatesMIDIName: Boolean(f.translatesMIDIName),
    order: f.order ?? 1000,
    envelope: f.envelope ?? null,
    pool: (f.pool ?? []).map((p, i) => ({ id: p.id ?? `s${i}`, ...p })),
    source: f.source ?? { format: 'unknown' },
  };
}

/** Pool entries playable at a MIDI note & velocity (0..127). velocity -1 = any velocity. */
export function regionsFor(inst, note, velocity = 100) {
  return inst.pool.filter((p) => {
    const [klo, khi] = p.keyRange ?? [p.rootNote ?? note, p.rootNote ?? note];
    const [vlo, vhi] = p.velRange ?? [0, 127];
    return note >= klo && note <= khi && (velocity < 0 || (velocity >= vlo && velocity <= vhi));
  });
}

/** True when the instrument maps keys to regions (SFZ/SF2/EXS) rather than one file per slot. */
export function isMultisample(inst) {
  return inst.pool.some((p) => p.keyRange);
}

/** Make the ⇔ "REL" relative variants AUMI builds for samplers with more than 3 files. */
export function deriveRelatives(instruments, relSuffix = ' REL') {
  return instruments
    .filter((i) => i.kind === 'sampler' && i.pool.length > 3 && !isMultisample(i))
    .map((i) => makeInstrument({
      id: `${i.id}~rel`,
      kind: 'relative',
      user: i.user,
      scalable: false,
      translatesMIDIName: i.scalable,
      midiLow: i.midiLow,
      midiHigh: i.midiHigh,
      order: i.order + 300,
      pool: i.pool,
      metadata: { ...i.metadata, name: i.metadata.name + relSuffix, uinames: { default: i.metadata.name + relSuffix } },
      source: { ...i.source, derivedFrom: i.id },
    }));
}

export const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
/** AUMI naming: 36 -> "C2", 60 -> "C4" */
export function midiNoteName(n) {
  if (!Number.isFinite(n)) return '?';
  return `${NOTE_NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;
}

/** Instrument.m +trailingIntegerOfString: ("Frogs_060" -> 60, "abc" -> 0) */
export function trailingInteger(s) {
  const m = /(\d+)$/.exec(s);
  return m ? Number.parseInt(m[1], 10) : 0;
}
