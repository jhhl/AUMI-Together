// EXS24 / Logic Sampler (.exs) reader — EXPERIMENTAL.
//
// The format is undocumented; offsets follow the community reverse engineering used by
// exs2sfz and ConvertWithMoss. EXS files do not contain audio: sample chunks refer to
// external files by name, so the caller must supply those files (e.g. a dropped folder).
//
// File = sequence of chunks; each has an 84-byte header:
//   0  u32 signature (chunk type in high byte: 0x00 header, 0x01 zone, 0x02 group, 0x03 sample, 0x04 params)
//   4  u32 body size        8 u32 id        16 4cc "TBOS"/"JBOS" (or reversed when little-endian)
//   20 char[64] name
// Endianness is detected from the first chunk signature.

import { toBytes, cString } from './bytes.js';
import { makeInstrument } from '../model/instrument.js';

const HEADER = 84;

export function isExs(input) {
  const b = toBytes(input);
  if (b.length < HEADER) return false;
  const magic = String.fromCharCode(b[16], b[17], b[18], b[19]);
  return ['SOBT', 'SOBJ', 'TBOS', 'JBOS'].includes(magic);
}

export function parseExs(input) {
  const b = toBytes(input);
  if (!isExs(b)) throw new Error('Not an EXS24 instrument');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // little-endian files start 01 01 00 00 (0x00000101 LE); big-endian files 00 00 01 01
  const le = b[0] === 0x01;
  const u32 = (o) => dv.getUint32(o, le);
  const i8 = (o) => dv.getInt8(o);
  const zones = []; const groups = []; const samples = [];
  let name = '';
  let o = 0;
  while (o + HEADER <= b.length) {
    const sig = u32(o);
    const size = u32(o + 4);
    const type = le ? (sig >>> 24) & 0x0f : (sig >>> 24) & 0x0f;
    const chunkName = cString(b, o + 20, 64);
    const body = o + HEADER;
    if (type === 0x00) name = chunkName;
    else if (type === 0x01 && body + 92 <= b.length) {
      const opts = b[body];
      zones.push({
        name: chunkName,
        rootNote: b[body + 1],
        fineTune: i8(body + 2),
        pan: i8(body + 3),
        volume: i8(body + 4),
        keyLow: b[body + 6],
        keyHigh: b[body + 7],
        velLow: b[body + 9],
        velHigh: b[body + 10],
        sampleStart: u32(body + 12),
        sampleEnd: u32(body + 16),
        loopStart: u32(body + 20),
        loopEnd: u32(body + 24),
        loopOn: (b[body + 33] & 1) === 1,
        coarseTune: i8(body + 80) || 0,
        pitch: (opts & 0x01) === 0, // bit0 = "pitch off"
        oneShot: (opts & 0x02) !== 0,
        velRangeOn: (opts & 0x08) !== 0,
        group: u32(body + 88) | 0,
        sampleIndex: body + 96 <= b.length ? u32(body + 92) : 0,
      });
    } else if (type === 0x02) groups.push({ name: chunkName });
    else if (type === 0x03 && body + 336 <= b.length) {
      samples.push({
        name: chunkName,
        length: u32(body + 4),
        sampleRate: u32(body + 8),
        bitDepth: b[body + 12],
        filePath: cString(b, body + 80, 256),
        fileName: body + 592 <= b.length ? cString(b, body + 336, 256) || chunkName : chunkName,
      });
    }
    if (size === 0 && type !== 0x00) break;
    o = body + size;
  }
  return { name, zones, groups, samples, littleEndian: le };
}

/** @param {(fileName:string)=>object|null} srcFor resolves an external sample file name to a pool src */
export function exsToInstrument(input, { fileName = 'instrument.exs', srcFor }) {
  const exs = parseExs(input);
  const warnings = [];
  const pool = [];
  exs.zones.forEach((z, i) => {
    const s = exs.samples[z.sampleIndex];
    if (!s) { warnings.push(`zone ${i}: sample #${z.sampleIndex} missing`); return; }
    const src = srcFor(s.fileName);
    if (!src) { warnings.push(`zone ${i}: sample file "${s.fileName}" not supplied`); return; }
    const e = {
      id: `z${i}`, name: s.fileName, src, rootNote: z.rootNote,
      keyRange: [Math.min(z.keyLow, z.keyHigh), Math.max(z.keyLow, z.keyHigh)],
      velRange: z.velRangeOn ? [z.velLow, z.velHigh] : [0, 127],
    };
    const tune = z.coarseTune * 100 + z.fineTune;
    if (tune) e.tune = tune;
    if (z.volume) e.gain = z.volume;
    if (z.pan) e.pan = Math.max(-1, Math.min(1, z.pan / 50));
    if (z.loopOn && z.loopEnd > z.loopStart && s.sampleRate) e.loop = { start: z.loopStart / s.sampleRate, end: z.loopEnd / s.sampleRate };
    pool.push(e);
  });
  const base = exs.name || fileName.replace(/\.[^.]+$/, '');
  const keys = pool.flatMap((p) => p.keyRange);
  const instrument = makeInstrument({
    id: `exs:${base}`, kind: 'sampler', scalable: true, user: true,
    midiLow: keys.length ? Math.min(...keys) : 36, midiHigh: keys.length ? Math.max(...keys) : 96,
    pool,
    metadata: { name: base, icon: '🎼', description: `Imported from ${fileName} (EXS24, experimental)`, tags: ['user', 'exs', 'melodic', 'experimental'] },
    source: { format: 'exs', file: fileName },
  });
  return { instrument, warnings, requiredFiles: [...new Set(exs.samples.map((s) => s.fileName))] };
}
