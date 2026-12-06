// Sound order: instrument + setup -> ordered list of slots (wiki: SoundSlot object).
// Ports AUMISynth.m -configAsSampler / -configAsProximity / -configAsRelative / -configAsMIDI.
//
// Slot: { index, midi_note, uiname, sources: [poolId], round_robin, volume, pan, blank }
//   round_robin: 0 first only, 1 serial, 2 scramble (no repeats until all used), 3 random

import { scaleNamed } from './scales.js';
import { midiNoteName, regionsFor, isMultisample, trailingInteger } from './instrument.js';

/** Slot label: note name for instruments whose sound names are MIDI numbers (translatesMIDIName). */
const labelFor = (inst, name) => (inst.translatesMIDIName && /\d+$/.test(name) ? midiNoteName(trailingInteger(name)) : name);

export const PROXIMITY_MAX = 16; // AUMI 1.2 raised loop sounds to 16
export const RELATIVE_COUNT = 4;

function blank(index) {
  return { index, midi_note: null, uiname: '', sources: [], round_robin: 0, volume: 1, pan: 0, blank: true };
}

/**
 * @param {object} inst internal instrument
 * @param {object} setup AUMI Together setup
 * @returns {object[]} slots
 */
export function buildSlots(inst, setup) {
  const maxNotes = Math.max(1, setup.scale.maxNotes | 0);
  switch (inst.kind) {
    case 'loop': return proximitySlots(inst, setup, maxNotes);
    case 'relative': return relativeSlots(inst, setup);
    case 'midi': return scaleSlots(inst, setup, maxNotes, () => []);
    default:
      if (inst.scalable) {
        if (isMultisample(inst)) {
          // every region covering this key (all velocity layers / round-robin variants);
          // the engine picks by velocity and sequence position at play time
          return scaleSlots(inst, setup, maxNotes, (note) => regionsFor(inst, note, -1).map((p) => p.id));
        }
        return scaleSlots(inst, setup, maxNotes, (note) => {
          const p = inst.pool[note - inst.midiLow];
          return p ? [p.id] : [];
        });
      }
      return percussiveSlots(inst, setup, maxNotes);
  }
}

/** Pool entries in "assignment" order (user re-ordering), validated like -validateAssignment:. */
export function orderedPool(inst, assignment = []) {
  if (!assignment?.length) return inst.pool;
  const byName = new Map(inst.pool.map((p) => [p.name, p]));
  const ok = assignment.every((n) => n === 'Silence' || byName.has(n));
  if (!ok) return inst.pool;
  const ordered = assignment.map((n, i) => (n === 'Silence' ? { id: `silence${i}`, name: 'Silence', src: { silence: true } } : byName.get(n)));
  // files newer than the assignment are appended
  for (const p of inst.pool) if (!assignment.includes(p.name)) ordered.push(p);
  return ordered;
}

function percussiveSlots(inst, setup, maxNotes) {
  const pool = orderedPool(inst, setup.instrument.assignment);
  return pool.slice(0, maxNotes).map((p, index) => ({
    index, midi_note: 36 + index, uiname: labelFor(inst, p.name), sources: p.src?.silence ? [] : [p.id],
    round_robin: 0, volume: 1, pan: 0, blank: false, silence: Boolean(p.src?.silence),
  }));
}

function proximitySlots(inst, setup, maxNotes) {
  const pool = orderedPool(inst, setup.instrument.assignment);
  const n = Math.min(PROXIMITY_MAX, maxNotes, pool.length);
  return pool.slice(0, n).map((p, index) => ({
    index, midi_note: index, uiname: labelFor(inst, p.name), sources: [p.id], round_robin: 0, volume: 1, pan: 0, blank: false, loop: true,
  }));
}

function relativeSlots(inst, setup) {
  const pool = orderedPool(inst, setup.instrument.assignment);
  if (pool.length < RELATIVE_COUNT) return [];
  return pool.slice(0, RELATIVE_COUNT).map((p, index) => ({
    index, midi_note: index,
    uiname: labelFor(inst, p.name),
    sources: [p.id], round_robin: 0, volume: 1, pan: 0, blank: false,
  }));
}

/** Melodic & MIDI: walk the scale from the base note (see -configAsSampler:). */
function scaleSlots(inst, setup, maxNotes, sourcesFor) {
  const scale = scaleNamed(setup.scale.name);
  const pattern = scale.pattern.length ? scale.pattern : [1];
  const midiLow = inst.midiLow;
  const midiHigh = inst.midiHigh;
  let nx = Math.min(setup.scale.baseNote | 0, midiHigh);
  if (scale.modal) while (nx < midiLow) nx += 12;
  let topNote = inst.kind === 'midi' ? Math.min(96, nx + scale.range, midiHigh) : 96;
  let topSet = inst.kind === 'midi';
  const slots = [];
  let scalePos = 0;
  let guard = 0;
  while (nx <= topNote && slots.length < maxNotes && guard++ < 1000) {
    if (nx >= midiLow && nx <= midiHigh) {
      if (!topSet) { topNote = Math.min(nx + scale.range, midiHigh); topSet = true; }
      const sources = sourcesFor(nx);
      if (inst.kind !== 'midi' && !sources.length) slots.push(blank(slots.length));
      else {
        slots.push({
          index: slots.length, midi_note: nx, uiname: midiNoteName(nx), sources,
          round_robin: sources.length > 1 ? 1 : 0, volume: 1, pan: 0, blank: false,
        });
      }
    }
    nx += pattern[scalePos];
    scalePos = (scalePos + 1) % pattern.length;
  }
  return slots;
}
