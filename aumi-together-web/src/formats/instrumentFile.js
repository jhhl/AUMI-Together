// AUMI instrument files: one self-describing JSON file per instrument, stored next to its
// sounds. An instrument is just a folder, wherever it lives (this server, another server,
// inside an .aumiinst archive):
//
//   Sounds/Piano/Piano.aumiinst.json      Sounds/Waterphone/Waterphone.aumiinst.json
//   Sounds/Piano/036.mp3 ...              Sounds/Waterphone/Waterphone Loops.aumiinst.json
//
// File shape = the internal instrument format (model/instrument.js) with sample locations
// written as paths relative to the file:  pool: [{ id, name, file: "036.mp3", rootNote: 36 }]
// Runtime-only fields (dit, src, user) are not stored; they are derived when the file is read.
//
// A folder index lists the instrument files with just enough to show them in a list, so
// instrument files (and their sounds) are only fetched when chosen:
//   Sounds/index.json  { type: 'aumi.instrument-index', instruments: [Summary] }
//
// Also accepted: the minimal AUMI/Web (AUMI-o) manifest  { version, name, sounds: [file] }.

import { makeInstrument, trailingInteger } from '../model/instrument.js';
import { toText } from './bytes.js';

export const INSTRUMENT_FILE_SUFFIX = '.aumiinst.json';
export const LEGACY_WEB_MANIFEST = 'aumi-manifest.json';
export const INDEX_TYPE = 'aumi.instrument-index';

export const isInstrumentFile = (path) => path.endsWith(INSTRUMENT_FILE_SUFFIX) || path.split('/').pop() === LEGACY_WEB_MANIFEST;

/** Serialize an instrument for storage next to its sounds. `fileFor(entry)` gives the relative path. */
export function toInstrumentFile(inst, fileFor = (p) => p.file) {
  const { dit, user, pool, source, ...rest } = inst;
  return {
    ...rest,
    pool: pool.map(({ src, ...p }) => (src?.silence ? { ...p, silence: true } : { ...p, file: fileFor({ src, ...p }) })),
    source: source?.format ? { format: source.format, ...(source.file ? { file: source.file } : {}) } : undefined,
  };
}

/** Encode each path segment, keep the slashes. */
export const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');

/**
 * Read an instrument file (or AUMI-o manifest).
 * @param {string|object|Uint8Array} input
 * @param {object} o
 * @param {(file:string)=>object} o.srcFor  pool `src` for a file path relative to the instrument file
 * @param {boolean} [o.user] mark as user instrument (imports)
 * @param {string} [o.fileName] for ids / messages
 */
export function readInstrumentFile(input, { srcFor, user = false, fileName = '' } = {}) {
  const json = typeof input === 'object' && !(input instanceof Uint8Array) ? input : JSON.parse(toText(input));
  if (json.type === 'aumi.instrument') {
    return makeInstrument({
      ...json,
      user: user || json.user,
      pool: (json.pool ?? []).map(({ file, silence, ...p }) => ({ ...p, src: silence ? { silence: true } : srcFor(file) })),
      source: { ...(json.source ?? {}), format: json.source?.format ?? 'aumi-instrument', file: fileName },
    });
  }
  if (Array.isArray(json.sounds)) return fromWebManifest(json, { srcFor, user, fileName });
  throw new Error(`${fileName || 'file'} is not an AUMI instrument file`);
}

/** AUMI/Web manifest: numbered files 36..96 with no gaps => melodic, otherwise percussive. */
function fromWebManifest(json, { srcFor, user, fileName }) {
  const files = json.sounds.map(String);
  const stem = (f) => f.replace(/\.[^.]+$/, '');
  const notes = files.map((f) => (/^\d+$/.test(stem(f)) ? Number(stem(f)) : NaN));
  const melodic = notes.every((n) => n >= 0 && n <= 127)
    && notes.slice().sort((a, b) => a - b).every((n, i, a) => i === 0 || n === a[i - 1] + 1);
  const name = json.name ?? fileName.split('/').slice(-2, -1)[0] ?? 'Instrument';
  const sorted = melodic ? files.slice().sort((a, b) => trailingInteger(stem(a)) - trailingInteger(stem(b))) : files;
  return makeInstrument({
    id: `web:${name}`,
    kind: 'sampler', scalable: melodic, user,
    midiLow: melodic ? Math.min(...notes) : 36,
    midiHigh: melodic ? Math.max(...notes) : 36 + files.length - 1,
    pool: sorted.map((f, i) => ({ id: `s${i}`, name: stem(f), src: srcFor(f), ...(melodic ? { rootNote: Number(stem(f)) } : {}) })),
    metadata: { name, tags: ['aumi-web', melodic ? 'melodic' : 'percussive'] },
    source: { format: 'aumi-web-manifest', file: fileName },
  });
}

/** Index entry for a list (no pool). */
export function summarize(inst, path) {
  const m = inst.metadata;
  return {
    path, id: inst.id, kind: inst.kind, scalable: inst.scalable, dit: inst.dit, order: inst.order,
    count: inst.pool.length, multisample: inst.pool.some((p) => p.keyRange),
    metadata: { name: m.name, uinames: m.uinames, icon: m.icon, description: m.description, tags: m.tags },
  };
}

export function makeIndex(summaries) {
  return { type: INDEX_TYPE, formatVersion: 1, generated: new Date().toISOString(), instruments: summaries };
}
