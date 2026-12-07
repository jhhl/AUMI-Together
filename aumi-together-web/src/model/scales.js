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
  { name: 'Up Down', order: 6, pattern: [4, 3, -5, 3], range: 128, modal: false, comment: '4 3 -5 3' },
  { name: 'Blues', order: 7, pattern: [3, 2, 1, 1, 3, 2], range: 24, modal: false },
  { name: 'Pelog', order: 8, pattern: [4, 1, 2, 4, 1], range: 128, modal: false },
  { name: 'Madenda', order: 9, pattern: [4, 1, 4, 2, 1], range: 128, modal: false },
  { name: 'Slendro', order: 10, pattern: [2, 2, 3, 2, 3], range: 128, modal: true },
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
  { name: 'Whole', order: 34, pattern: [2], range: 128, modal: false, comment: 'whole tone' },
  { name: 'Jazz Minor', order: 40, pattern: [2, 1, 2, 2, 2, 2, 1], range: 128, modal: false },
  // tone rows: a new random order every time the sound boxes are made (AUMISynth -getIntervals:)
  { name: 'Tone Row', order: 41, pattern: [100, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], range: 128, modal: false, comment: '12-tone row' },
  { name: 'Tone Row D', order: 42, pattern: [101, 1, 1, 1, 1, 1, 1], range: 128, modal: true, comment: 'row of the 7 major-scale notes' },
  { name: 'Tone Row P', order: 43, pattern: [102, 1, 1, 1, 1], range: 128, modal: true, comment: 'row of the 5 pentatonic notes' },
];

// AUMISynth -getIntervals: a first ratio of 100/101/102 means "make a tone row" of these notes
const ROWS = { 100: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 101: [0, 2, 4, 5, 7, 9, 11], 102: [0, 2, 4, 7, 9] };

/**
 * The steps to walk for a scale. Tone rows are shuffled each time; 101 and 102 also start on
 * the row's first note above the base note (`start`, in semitones).
 * @returns {{pattern:number[], start?:number}}
 */
export function scaleIntervals(scale, random = Math.random) {
  const pool = ROWS[scale.pattern[0]];
  if (!pool) return { pattern: scale.pattern.length ? scale.pattern : [1] };
  const order = [...pool]; const row = [];
  while (order.length) row.push(order.splice(Math.floor(random() * order.length), 1)[0]);
  const pattern = row.slice(1).map((n, i) => n - row[i]);
  pattern.push(12 + row[0] - row[row.length - 1]);
  return scale.pattern[0] === 100 ? { pattern } : { pattern, start: row[0] };
}

export function scaleNamed(name) {
  const lc = String(name ?? '').toLowerCase(); // older web setups saved "up down"
  return SCALES.find((s) => s.name === name) ?? SCALES.find((s) => s.name.toLowerCase() === lc) ?? SCALES[0];
}

/** Read scales from a parsed scales.plist dictionary (for user-supplied scale files). */
export function scalesFromPlist(dict) {
  return Object.entries(dict).map(([name, d]) => ({
    name, order: Number(d.order ?? 100), pattern: (d.ratios ?? [1]).map(Number),
    range: Number(d.range ?? 128), modal: Boolean(d.modal), comment: d.comment ?? '',
  })).sort((a, b) => a.order - b.order);
}
