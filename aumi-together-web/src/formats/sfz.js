// SFZ reader (sforzando and friends) -> internal instrument.
// Supports <control> <global> <master> <group> <region> inheritance, #define, default_path,
// key/lokey/hikey/pitch_keycenter (numbers or note names), lovel/hivel, volume, pan, tune,
// transpose, offset/end, loop_mode/loop_start/loop_end, seq_length/seq_position (round robin),
// ampeg_attack / ampeg_release (AUMI Sings style attack/release).
// Samples are referenced by path relative to the .sfz file; the caller supplies `srcFor(path)`.

import { makeInstrument } from '../model/instrument.js';
import { toText } from './bytes.js';

const NOTE_BASE = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** SFZ note value: 60, "c4", "C#4", "db3" -> MIDI number (c4 = 60, sfz convention) */
export function sfzNote(v) {
  if (v === undefined || v === null || v === '') return undefined;
  if (/^-?\d+$/.test(String(v).trim())) return Number.parseInt(v, 10);
  const m = /^([a-gA-G])([#♯b♭]?)(-?\d+)$/.exec(String(v).trim());
  if (!m) return undefined;
  let n = NOTE_BASE[m[1].toLowerCase()] + (Number.parseInt(m[3], 10) + 1) * 12;
  if (m[2] === '#' || m[2] === '♯') n += 1;
  if (m[2] === 'b' || m[2] === '♭') n -= 1;
  return n;
}

/** Tokenize SFZ text into [{header, opcodes:{}}] in file order. */
export function parseSfzSections(text) {
  const defines = {};
  const lines = toText(text).replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/);
  const sections = [];
  let cur = null;
  for (let line of lines) {
    const c = line.indexOf('//');
    if (c >= 0) line = line.slice(0, c);
    const def = /^\s*#define\s+(\$\w+)\s+(.*)$/.exec(line);
    if (def) { defines[def[1]] = def[2].trim(); continue; }
    if (/^\s*#include/.test(line)) continue; // not supported in the prototype
    for (const [k, v] of Object.entries(defines)) line = line.split(k).join(v);
    // split by headers
    const re = /<(\w+)>/g;
    let last = 0;
    let m;
    const chunks = [];
    while ((m = re.exec(line))) { chunks.push([null, line.slice(last, m.index)]); chunks.push([m[1], '']); last = re.lastIndex; }
    chunks.push([null, line.slice(last)]);
    for (const [hdr, body] of chunks) {
      if (hdr) { cur = { header: hdr.toLowerCase(), opcodes: {} }; sections.push(cur); continue; }
      if (!body.trim() || !cur) continue;
      // opcode values may contain spaces (sample=My File.wav) — value runs until next "name="
      const opRe = /([A-Za-z0-9_]+)=/g;
      const found = [];
      let om;
      while ((om = opRe.exec(body))) found.push({ key: om[1], start: om.index, vstart: opRe.lastIndex });
      found.forEach((f, i) => {
        const end = i + 1 < found.length ? found[i + 1].start : body.length;
        cur.opcodes[f.key] = body.slice(f.vstart, end).trim();
      });
    }
  }
  return sections;
}

/** Flatten sections into regions with inherited opcodes. */
export function sfzRegions(text) {
  const sections = parseSfzSections(text);
  let control = {}; let global = {}; let master = {}; let group = {};
  const regions = [];
  for (const s of sections) {
    switch (s.header) {
      case 'control': control = { ...control, ...s.opcodes }; break;
      case 'global': global = s.opcodes; master = {}; group = {}; break;
      case 'master': master = s.opcodes; group = {}; break;
      case 'group': group = s.opcodes; break;
      case 'region': regions.push({ ...global, ...master, ...group, ...s.opcodes, __control: control }); break;
      default: break; // <curve>, <effect>, <midi> ignored
    }
  }
  return regions;
}

/**
 * @param {string|Uint8Array} text SFZ contents
 * @param {{fileName?:string, srcFor:(samplePath:string)=>object, name?:string}} opts
 */
export function sfzToInstrument(text, { fileName = 'instrument.sfz', srcFor, name } = {}) {
  const regions = sfzRegions(text);
  const warnings = [];
  const pool = [];
  let attack = 0; let release = 0;
  regions.forEach((r, i) => {
    const sample = r.sample;
    if (!sample) { warnings.push(`region ${i}: no sample`); return; }
    const defaultPath = (r.__control.default_path ?? '').replace(/\\/g, '/');
    const path = (sample.startsWith('*') ? sample : defaultPath + sample).replace(/\\/g, '/');
    if (path.startsWith('*')) { warnings.push(`region ${i}: generator "${path}" not supported`); return; }
    const key = sfzNote(r.key);
    const lo = sfzNote(r.lokey) ?? key ?? 0;
    const hi = sfzNote(r.hikey) ?? key ?? 127;
    const root = sfzNote(r.pitch_keycenter) ?? key ?? lo;
    const transpose = Number(r.transpose ?? 0);
    const tune = Number(r.tune ?? 0) + transpose * 100;
    const entry = {
      id: `r${i}`,
      name: path.split('/').pop(),
      src: srcFor(path),
      path,
      rootNote: root,
      keyRange: [lo, hi],
      velRange: [Number(r.lovel ?? 0), Number(r.hivel ?? 127)],
    };
    if (tune) entry.tune = tune;
    if (r.volume) entry.gain = Number(r.volume);
    if (r.pan) entry.pan = Math.max(-1, Math.min(1, Number(r.pan) / 100));
    if (r.seq_length && Number(r.seq_length) > 1) {
      entry.seq = { length: Number(r.seq_length), position: Number(r.seq_position ?? 1) };
    }
    const mode = r.loop_mode ?? r.loopmode;
    // loop points are in sample frames; sample rate is unknown until decode -> keep frames
    if ((mode === 'loop_continuous' || mode === 'loop_sustain') && r.loop_start !== undefined) {
      entry.loopFrames = { start: Number(r.loop_start), end: Number(r.loop_end ?? 0), mode };
    }
    if (r.offset || r.end) entry.offsetFrames = { start: Number(r.offset ?? 0), end: r.end ? Number(r.end) : undefined };
    attack = Math.max(attack, Number(r.ampeg_attack ?? 0));
    release = Math.max(release, Number(r.ampeg_release ?? 0));
    pool.push(entry);
  });
  const notes = pool.flatMap((p) => p.keyRange);
  const base = name ?? fileName.replace(/\.[^.]+$/, '').split('/').pop();
  const inst = makeInstrument({
    id: `sfz:${base}`,
    kind: 'sampler', scalable: true, user: true,
    midiLow: notes.length ? Math.min(...notes) : 36,
    midiHigh: notes.length ? Math.max(...notes) : 96,
    envelope: attack || release ? { attack, release } : null,
    pool,
    metadata: { name: base, icon: '🎼', description: `Imported from ${fileName}`, tags: ['user', 'sfz', 'melodic'] },
    source: { format: 'sfz', file: fileName },
  });
  return { instrument: inst, warnings, samplePaths: [...new Set(pool.map((p) => p.path))] };
}
