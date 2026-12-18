// SoundFont 2 (.sf2) reader -> internal instruments.
// Parses RIFF sfbk: INFO, sdta (smpl/sm24), pdta (phdr pbag pgen inst ibag igen shdr).
// A preset becomes one instrument; every (preset zone x instrument zone) becomes a pool entry.
// The PCM for each referenced sample is extracted and encoded as WAV so it can be stored
// as a blob and lazily decoded like any other sample.

import { toBytes, fourCC, cString } from './bytes.js';
import { encodeWav } from './wav.js';
import { makeInstrument } from '../model/instrument.js';

// generator operators we use
const G = {
  startAddrsOffset: 0, endAddrsOffset: 1, startloopAddrsOffset: 2, endloopAddrsOffset: 3,
  startAddrsCoarseOffset: 4, pan: 17, endAddrsCoarseOffset: 12,
  attackVolEnv: 34, releaseVolEnv: 38,
  instrument: 41, keyRange: 43, velRange: 44, startloopAddrsCoarseOffset: 45,
  initialAttenuation: 48, endloopAddrsCoarseOffset: 50, coarseTune: 51, fineTune: 52,
  sampleID: 53, sampleModes: 54, overridingRootKey: 58,
};
const RANGE_GENS = new Set([G.keyRange, G.velRange]);

function readChunks(b, start, end) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = [];
  let o = start;
  while (o + 8 <= end) {
    const id = fourCC(b, o);
    const size = dv.getUint32(o + 4, true);
    const body = o + 8;
    if (id === 'LIST') out.push({ id, type: fourCC(b, body), start: body + 4, end: body + size });
    else out.push({ id, start: body, end: body + size });
    o = body + size + (size & 1);
  }
  return out;
}

/** Parse the structure (no sample extraction). */
export function parseSoundFont(input) {
  const b = toBytes(input);
  if (fourCC(b, 0) !== 'RIFF' || fourCC(b, 8) !== 'sfbk') throw new Error('Not a SoundFont 2 file');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const top = readChunks(b, 12, 8 + dv.getUint32(4, true));
  const list = (t) => top.find((c) => c.id === 'LIST' && c.type === t);
  const info = {};
  const infoList = list('INFO');
  if (infoList) for (const c of readChunks(b, infoList.start, infoList.end)) info[c.id] = cString(b, c.start, c.end - c.start);

  const sdta = list('sdta');
  const sdtaChunks = sdta ? readChunks(b, sdta.start, sdta.end) : [];
  const smpl = sdtaChunks.find((c) => c.id === 'smpl');
  const pdta = list('pdta');
  if (!pdta) throw new Error('SoundFont has no pdta');
  const P = Object.fromEntries(readChunks(b, pdta.start, pdta.end).map((c) => [c.id, c]));

  const recs = (c, size, fn) => { const out = []; for (let o = c.start; o + size <= c.end; o += size) out.push(fn(o)); return out; };
  const phdr = recs(P.phdr, 38, (o) => ({ name: cString(b, o, 20), preset: dv.getUint16(o + 20, true), bank: dv.getUint16(o + 22, true), bag: dv.getUint16(o + 24, true) }));
  const pbag = recs(P.pbag, 4, (o) => dv.getUint16(o, true));
  const pgen = recs(P.pgen, 4, (o) => genRec(dv, o));
  const inst = recs(P.inst, 22, (o) => ({ name: cString(b, o, 20), bag: dv.getUint16(o + 20, true) }));
  const ibag = recs(P.ibag, 4, (o) => dv.getUint16(o, true));
  const igen = recs(P.igen, 4, (o) => genRec(dv, o));
  const shdr = recs(P.shdr, 46, (o) => ({
    name: cString(b, o, 20), start: dv.getUint32(o + 20, true), end: dv.getUint32(o + 24, true),
    loopStart: dv.getUint32(o + 28, true), loopEnd: dv.getUint32(o + 32, true),
    sampleRate: dv.getUint32(o + 36, true), originalPitch: b[o + 40], pitchCorrection: dv.getInt8(o + 41),
    link: dv.getUint16(o + 42, true), type: dv.getUint16(o + 44, true),
  }));

  const zones = (bags, gens, from, to) => {
    const zs = [];
    for (let z = from; z < to; z++) {
      const g = {};
      for (let k = bags[z]; k < bags[z + 1]; k++) g[gens[k].op] = gens[k];
      zs.push(g);
    }
    return zs;
  };
  const instruments = inst.slice(0, -1).map((ins, i) => {
    const zs = zones(ibag, igen, ins.bag, inst[i + 1].bag);
    const global = zs.length && zs[0][G.sampleID] === undefined ? zs.shift() : {};
    return { name: ins.name, global, zones: zs };
  });
  const presets = phdr.slice(0, -1).map((p, i) => {
    const zs = zones(pbag, pgen, p.bag, phdr[i + 1].bag);
    const global = zs.length && zs[0][G.instrument] === undefined ? zs.shift() : {};
    return { ...p, global, zones: zs };
  }).sort((a, z) => a.bank - z.bank || a.preset - z.preset);

  return { info, presets, instruments, samples: shdr.slice(0, -1), smpl, bytes: b };
}

function genRec(dv, o) {
  const op = dv.getUint16(o, true);
  return { op, amount: dv.getInt16(o + 2, true), lo: dv.getUint8(o + 2), hi: dv.getUint8(o + 3) };
}

const gv = (zone, global, op, d) => (zone[op] ?? global[op])?.amount ?? d;
const gr = (zone, global, op) => { const r = zone[op] ?? global[op]; return r ? [r.lo, r.hi] : [0, 127]; };
const intersect = (a, b) => [Math.max(a[0], b[0]), Math.min(a[1], b[1])];
const timecents = (tc) => (tc === undefined || tc <= -12000 ? 0 : 2 ** (tc / 1200));

/**
 * Convert one preset to an internal instrument plus WAV files to store.
 * @returns {{instrument, files: {key, data}[], warnings: string[]}}
 */
export function soundFontPresetToInstrument(sf, presetIndex = 0, { fileName = 'font.sf2' } = {}) {
  const preset = sf.presets[presetIndex];
  if (!preset) throw new Error(`No preset #${presetIndex}`);
  const warnings = [];
  const dv = new DataView(sf.bytes.buffer, sf.bytes.byteOffset, sf.bytes.byteLength);
  const pool = [];
  const files = new Map();
  const base = fileName.replace(/\.[^.]+$/, '');
  let attack = 0; let release = 0;

  for (const pz of preset.zones) {
    const insIx = gv(pz, preset.global, G.instrument);
    const ins = sf.instruments[insIx];
    if (!ins) continue;
    const pKeys = gr(pz, preset.global, G.keyRange);
    const pVels = gr(pz, preset.global, G.velRange);
    for (const iz of ins.zones) {
      const sIx = gv(iz, ins.global, G.sampleID);
      const s = sf.samples[sIx];
      if (!s) continue;
      if (s.type & 0x8000) { warnings.push(`ROM sample "${s.name}" skipped`); continue; }
      const keyRange = intersect(pKeys, gr(iz, ins.global, G.keyRange));
      const velRange = intersect(pVels, gr(iz, ins.global, G.velRange));
      if (keyRange[0] > keyRange[1] || velRange[0] > velRange[1]) continue;

      const add = (op, coarse) => gv(iz, ins.global, op, 0) + 32768 * gv(iz, ins.global, coarse, 0);
      const start = s.start + add(G.startAddrsOffset, G.startAddrsCoarseOffset);
      const end = s.end + add(G.endAddrsOffset, G.endAddrsCoarseOffset);
      const loopStart = s.loopStart + add(G.startloopAddrsOffset, G.startloopAddrsCoarseOffset) - start;
      const loopEnd = s.loopEnd + add(G.endloopAddrsOffset, G.endloopAddrsCoarseOffset) - start;
      const modes = gv(iz, ins.global, G.sampleModes, 0);
      const rootOverride = gv(iz, ins.global, G.overridingRootKey, -1);
      const root = rootOverride >= 0 ? rootOverride : s.originalPitch === 255 ? 60 : s.originalPitch;
      const tune = 100 * (gv(iz, ins.global, G.coarseTune, 0) + gv(pz, preset.global, G.coarseTune, 0))
        + gv(iz, ins.global, G.fineTune, 0) + gv(pz, preset.global, G.fineTune, 0) + s.pitchCorrection;
      const atten = (gv(iz, ins.global, G.initialAttenuation, 0) + gv(pz, preset.global, G.initialAttenuation, 0)) / 10;
      const pan = (gv(iz, ins.global, G.pan, 0) + gv(pz, preset.global, G.pan, 0)) / 500;
      attack = Math.max(attack, timecents(gv(iz, ins.global, G.attackVolEnv)));
      release = Math.max(release, timecents(gv(iz, ins.global, G.releaseVolEnv)));

      const key = `sf2:${base}/${s.name}@${start}-${end}`;
      if (!files.has(key)) {
        const n = Math.max(0, end - start);
        const pcm = new Int16Array(n);
        const off = sf.smpl.start + start * 2;
        for (let i = 0; i < n; i++) pcm[i] = dv.getInt16(off + i * 2, true);
        const looping = (modes & 1) === 1;
        files.set(key, encodeWav(pcm, s.sampleRate, looping ? { loopStart, loopEnd, rootNote: root } : { rootNote: root }));
      }
      const entry = {
        id: `z${pool.length}`, name: s.name, src: { blob: key }, rootNote: root, keyRange, velRange,
      };
      if (tune) entry.tune = tune;
      if (atten) entry.gain = -atten;
      if (pan) entry.pan = Math.max(-1, Math.min(1, pan));
      if ((modes & 1) === 1 && loopEnd > loopStart) entry.loop = { start: loopStart / s.sampleRate, end: loopEnd / s.sampleRate, mode: modes === 3 ? 'loop_sustain' : 'loop_continuous' };
      pool.push(entry);
    }
  }
  const keys = pool.flatMap((p) => p.keyRange);
  const instrument = makeInstrument({
    id: `sf2:${base}:${preset.bank}:${preset.preset}`,
    kind: 'sampler', scalable: true, user: true,
    midiLow: keys.length ? Math.min(...keys) : 36,
    midiHigh: keys.length ? Math.max(...keys) : 96,
    envelope: attack || release ? { attack, release } : null,
    pool,
    metadata: {
      name: preset.name, icon: '🎼',
      description: `${sf.info.INAM ?? base} — bank ${preset.bank} preset ${preset.preset}`,
      tags: ['user', 'soundfont', 'melodic'], credits: sf.info.ICOP ?? '', author: sf.info.IENG ?? '',
    },
    source: { format: 'sf2', file: fileName, bank: preset.bank, preset: preset.preset },
  });
  return { instrument, files: [...files].map(([k, data]) => ({ key: k, data })), warnings };
}

/** List presets for a picker: [{index, name, bank, preset}] */
export function listSoundFontPresets(sf) {
  return sf.presets.map((p, index) => ({ index, name: p.name, bank: p.bank, preset: p.preset }));
}
