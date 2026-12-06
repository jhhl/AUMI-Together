// Scales, converted from AUMI iOS scales.plist. `pattern` is the repeating list of
// semitone steps; `range` limits how far above the first used note the scale extends;
// `modal` scales must start on the base note (or an octave of it) inside the instrument range.

export const SCALES = [
  { name: 'Chromatic', order: 0, pattern: [1], range: 128, modal: false },
  { name: 'Major', order: 1, pattern: [2, 2, 1, 2, 2, 2, 1], range: 128, modal: false },
  { name: 'Penta', order: 2, pattern: [2, 2, 3, 2, 3], range: 128, modal: false },
  { name: 'Minor', order: 3, pattern: [2, 1, 2, 2, 2, 1, 2], range: 24, modal: false },
  { name: 'Maj Triad', order: 4, pattern: [4, 3, 5], range: 24, modal: false },
  { name: '7th', order: 5, pattern: [4, 3, 3, 2], range: 24, modal: false },
  { name: 'Min Triad', order: 5, pattern: [3, 4, 5], range: 24, modal: false },
  { name: 'up down', order: 6, pattern: [4, 3, -5, 3], range: 128, modal: false, comment: '4 3 -5 3' },
  { name: 'Blues', order: 7, pattern: [3, 2, 1, 1, 3, 2], range: 24, modal: false },
  { name: 'Pelog', order: 8, pattern: [4, 1, 2, 4, 1], range: 128, modal: false },
  { name: 'Madenda', order: 9, pattern: [4, 1, 4, 2, 1], range: 128, modal: false },
  { name: 'Ionian', order: 20, pattern: [2, 2, 1, 2, 2, 2, 1], range: 128, modal: true },
  { name: 'Dorian', order: 21, pattern: [2, 1, 2, 2, 2, 1, 2], range: 128, modal: true },
  { name: 'Phrygian', order: 22, pattern: [1, 2, 2, 2, 1, 2, 2], range: 128, modal: true },
  { name: 'Lydian', order: 23, pattern: [2, 2, 2, 1, 2, 2, 1], range: 128, modal: true },
  { name: 'Mixolydian', order: 24, pattern: [2, 2, 1, 2, 2, 1, 2], range: 128, modal: true },
  { name: 'Aeolian', order: 25, pattern: [2, 1, 2, 2, 1, 2, 2], range: 128, modal: true },
  { name: 'Locrian', order: 26, pattern: [1, 2, 2, 1, 2, 2, 2], range: 128, modal: true },
  { name: 'Sun', order: 30, pattern: [2, 3, 2], range: 128, modal: false, comment: '2 3 2' },
  { name: 'Earth', order: 31, pattern: [3, 2, 2], range: 128, modal: false, comment: '3 2 2' },
  { name: 'Star', order: 32, pattern: [4, 1, 2], range: 128, modal: false, comment: '4 1 2' },
  { name: 'Moon', order: 33, pattern: [4, 2, 1], range: 128, modal: false, comment: '4 2 1' },
];

export function scaleNamed(name) {
  return SCALES.find((s) => s.name === name) ?? SCALES[0];
}

/** Read scales from a parsed scales.plist dictionary (for user-supplied scale files). */
export function scalesFromPlist(dict) {
  return Object.entries(dict).map(([name, d]) => ({
    name, order: Number(d.order ?? 100), pattern: (d.ratios ?? [1]).map(Number),
    range: Number(d.range ?? 128), modal: Boolean(d.modal), comment: d.comment ?? '',
  })).sort((a, b) => a.order - b.order);
}
