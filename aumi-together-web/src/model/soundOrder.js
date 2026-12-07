// Sound order: instrument + setup -> ordered list of slots (wiki: SoundSlot object).
// Ports AUMISynth.m -configAsSampler / -configAsProximity / -configAsMIDI. The Relative tracker
// (AUMI iOS -configAsRelative, the "REL" instruments) plays the first 4 of any non-loop instrument.
//
// Slot: { index, midi_note, uiname, sources: [poolId], round_robin, volume, pan, blank }
//   round_robin: 0 first only, 1 serial, 2 scramble (no repeats until all used), 3 random

import { scaleNamed, scaleIntervals } from './scales.js';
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
export function buildSlots(inst, setup, random = Math.random) {
  if (!usesRelative(setup, inst)) return instrumentSlots(inst, setup, Math.max(1, setup.scale.maxNotes | 0), random);
  // Relative tracker: the first 4 sounds (in sound order) for up, right, down, left
  return instrumentSlots(inst, setup, Math.max(RELATIVE_COUNT, setup.scale.maxNotes | 0), random)
    .filter((sl) => !sl.blank).slice(0, RELATIVE_COUNT).map((sl, index) => ({ ...sl, index }));
}

/** True when the Relative tracker's four areas replace the layout (loops keep their circle). */
export const usesRelative = (setup, inst) => setup?.tracker?.type === 'relative' && inst?.kind !== 'loop';

function instrumentSlots(inst, setup, maxNotes, random) {
  switch (inst.kind) {
    case 'loop': return proximitySlots(inst, setup, maxNotes);
    case 'midi': return scaleSlots(inst, setup, maxNotes, () => [], random);
    default:
      if (inst.scalable) {
        if (isMultisample(inst)) {
          // every region covering this key (all velocity layers / round-robin variants);
          // the engine picks by velocity and sequence position at play time
          return scaleSlots(inst, setup, maxNotes, (note) => regionsFor(inst, note, -1).map((p) => p.id), random);
        }
        // AUMI -configAsSampler: the sound order (assignment) is the file list, indexed by
        // note − midiLow, so reordering changes which sound each scale note plays
        const pool = orderedPool(inst, setup.instrument.assignment);
        const byNote = (note) => pool[note - inst.midiLow];
        return scaleSlots(inst, setup, maxNotes, (note) => {
          const p = byNote(note);
          if (p?.src?.silence) return null;
          return p ? [p.id] : [];
        }, random, {
          midiHigh: Math.max(inst.midiHigh, inst.midiLow + pool.length - 1), // longer with copies or silences
          label: pool === inst.pool ? null : (note) => { const p = byNote(note); return p?.rootNote !== undefined ? midiNoteName(p.rootNote) : labelFor(inst, p?.name ?? ''); },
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

// SoundOrderViewController -setupPresetPatterns
export const ORDER_PRESETS = { ionian: '1 3 5 6 8 10 12 *12', jminor: '1 3 4 6 8 10 12 *12', space: '1 0 *1', pelog: '1 3 7 9 12 *12' };
export const MAX_IN_GRID = 121; // Globals.h

/**
 * The most sound areas an instrument can fill with the current scale and base note (the top of
 * "Number of notes"): melodic and MIDI instruments walk the scale from the base note to their
 * highest note (MIDI, chromatic from 36: 61), percussive ones have every sound in the sound order
 * (with copies and silences), loops up to 16; at most 121. Counted as for the play screen's
 * layout, even while the Relative tracker uses only 4.
 */
export function maxNotesFor(inst, setup) {
  if (!inst) return 64;
  const probe = { ...setup, tracker: { ...setup?.tracker, type: 'motion' }, scale: { ...setup?.scale, maxNotes: MAX_IN_GRID } };
  return Math.max(1, Math.min(MAX_IN_GRID, buildSlots(inst, probe, () => 0).length));
}

/**
 * AUMI "pattern" (SoundOrderViewController -act_patternize): pick sounds by their 1-based place
 * in the current order. 0 is a silence. "*n" repeats the pattern n places further on (a naked
 * "*" is *12) until the sounds run out. A preset name (ionian, jminor, space, pelog) stands for its
 * pattern. Example: "1 3 5 6 8 10 12 *12" takes a major scale out of a chromatic set of sounds.
 * @returns {string[]|null} the new order, or null when the pattern picks nothing
 */
export function patternOrder(names, text, max = MAX_IN_GRID) {
  const key = Object.keys(ORDER_PRESETS).find((k) => String(text).toLowerCase().startsWith(k));
  const parts = (key ? ORDER_PRESETS[key] : String(text)).split(/\s+/).filter(Boolean);
  const indices = []; let repeat = false; let phaseInc = 12;
  for (const part of parts) {
    if (/^\d+$/.test(part)) indices.push(Number(part));
    else if (part.startsWith('*')) { repeat = true; phaseInc = part.length > 1 ? parseInt(part.slice(1), 10) || 0 : 12; }
  }
  if (!indices.length) return null;
  const out = []; let phase = 0;
  for (;;) {
    for (const n of indices) {
      if (n === 0) { out.push('Silence'); continue; }
      const nn = phase + n - 1;
      if (nn < 0 || nn >= names.length) { repeat = false; break; } // ran out of sounds
      out.push(names[nn]);
      if (out.length >= max) { repeat = false; break; }
    }
    if (!repeat || out.length >= max) break;
    phase += phaseInc;
  }
  return out.length ? out.slice(0, max) : null;
}

/** AUMI Scramble: the current order (duplicates and silences too) shuffled. */
export function scrambleOrder(names, random = Math.random) {
  const supply = [...names]; const out = [];
  while (supply.length) out.push(supply.splice(Math.floor(random() * supply.length), 1)[0]);
  return out;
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

/** Melodic & MIDI: walk the scale from the base note (see -configAsSampler:). */
function scaleSlots(inst, setup, maxNotes, sourcesFor, random, { midiHigh = inst.midiHigh, label = null } = {}) {
  const scale = scaleNamed(setup.scale.name);
  const { pattern, start } = scaleIntervals(scale, random);
  const midiLow = inst.midiLow;
  let nx = Math.min((setup.scale.baseNote | 0) + (start ?? 0), midiHigh);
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
      if (sources === null) {
        // a Silence in the sound order: an area that plays nothing
        slots.push({ index: slots.length, midi_note: nx, uiname: '', sources: [], round_robin: 0, volume: 1, pan: 0, blank: false, silence: true });
      } else if (inst.kind !== 'midi' && !sources.length) slots.push(blank(slots.length));
      else {
        slots.push({
          index: slots.length, midi_note: nx, uiname: label ? label(nx) : midiNoteName(nx), sources,
          round_robin: sources.length > 1 ? 1 : 0, volume: 1, pan: 0, blank: false,
        });
      }
    }
    nx += pattern[scalePos];
    scalePos = (scalePos + 1) % pattern.length;
  }
  return slots;
}
