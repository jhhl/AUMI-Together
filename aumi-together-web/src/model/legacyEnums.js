// Enumerations from AUMI iOS (Objective-C), mapped to readable string ids.
// The arrays are indexed by the legacy integer value stored in .aumi files.

// Environment.h  InstrumentLayout
export const LAYOUTS = ['vertical', 'horizontal', 'grid', 'circle', 'semicircle']; // AUMI iOS IL_VERTICAL … IL_SEMI
// Environment.h  PolyphonyType
export const POLYPHONY = ['poly', 'mono', 'splice']; // AUMI iOS PT_POLY, PT_MONO, PT_SPLICE
// Trackers.h  TrackerType
export const TRACKERS = ['motion', 'color', 'face', 'finger', 'distance', 'pose', 'relative']; // AUMI iOS Trackers.h (POSE_DETECTOR: 2.2.3; RELATIVE: environment 2.0)
// legacy KLT_TRACKER is "motion"; finger == pointer/touch.

// EventQueue.h ActionSendType (2 was the retired "all" mode)
export const ACTIONS = {
  0: 'now', 1: 'last', 2: 'last', 3: 'dotty', 4: 'echo',
  5: 'scaleUp', 6: 'mordent', 7: 'walk', 8: 'bach', 9: 'saron',
  // AUMI iOS 2.2.3
  10: 'reichClap', 11: 'paradiddle', 12: 'maqsoum', 13: 'chacha', 14: 'take5',
  15: 'yankee', 16: 'birthday', 17: 'rowrow', 18: 'memory',
};
// EventQueue.h ChordType
export const CHORDS = ['none', '3', '135', '1357', '13579', '5', 'arp135', '4', '8'];

// Instrument.h DerivedInstType
export const DITS = [
  'melodic', 'percussive', 'loop', 'relative', 'midi',
  'user-melodic', 'user-percussive', 'user-loop', 'user-relative',
];
export const DIT_ICONS = ['♫', '🥁', '🔁', '⇔', 'MIDI', '😀♫', '😀🥁', '😀🔁', '😀⇔'];

// instrumentslist.plist "type" values -> instrument kind
export const PLIST_TYPES = { samples: 'sampler', proximity: 'loop', relative: 'relative', midi: 'midi' };

export function enumValue(table, n, fallback) {
  const v = Array.isArray(table) ? table[n] : table[n];
  return v ?? fallback;
}
export function enumIndex(table, id) {
  if (Array.isArray(table)) return Math.max(0, table.indexOf(id));
  const e = Object.entries(table).find(([, v]) => v === id);
  return e ? Number(e[0]) : 0;
}

/** Derived instrument type, as AUMI computes it (Instrument.m -dit). */
export function deriveDIT({ kind, scalable, user }) {
  const base = kind === 'loop' ? 'loop' : kind === 'relative' ? 'relative' : kind === 'midi' ? 'midi'
    : scalable ? 'melodic' : 'percussive';
  if (base === 'midi' || !user) return base;
  return `user-${base}`;
}
