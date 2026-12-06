// Readers for AUMI iOS instrument sources:
//  1. instrumentslist.plist — the built-in catalog (name -> {type, file, filenames, order, ...})
//  2. .aumiinst archives    — tar.gz or zip of audio files, organized by naming convention
//  3. loose audio files     — the same naming convention applied to a dropped folder
//
// Naming convention (Instruments.m -addAudioFile / -harvestUserInstruments):
//   dir/anything.mp3       -> instrument "dir"
//   NAME_xxx.mp3           -> instrument "NAME"
//   no dir, no "_"         -> "My Instrument" / "My Melodic"
//   trailing integer 36..96 => also part of a melodic instrument (only if no holes)
//   every file             => percussive instrument; > 3 files => loop instrument too
//   relatives (⇔) are derived for any sampler with > 3 files

import { readArchive, isJunkPath } from './archive.js';
import { extname, stripExt, basename } from './bytes.js';
import { makeInstrument, trailingInteger, deriveRelatives } from '../model/instrument.js';
import { PLIST_TYPES } from '../model/legacyEnums.js';

export const AUDIO_EXTENSIONS = ['mp3', 'aif', 'aiff', 'aac', 'wav', 'm4a', 'ogg', 'flac', 'caf'];
export const isAudioPath = (p) => AUDIO_EXTENSIONS.includes(extname(p));

// ---------------------------------------------------------------- built-in catalog

/**
 * Convert instrumentslist.plist (already parsed) into internal instruments.
 * @param {object} dict parsed plist
 * @param {object} opts
 * @param {string} opts.soundsBaseURL URL that "Sounds/Piano" etc. are relative to
 * @param {(dir:string, name:string)=>string|null} [opts.resolveFile] returns actual file name with
 *   extension (AUMI tries mp3, aif, aiff, wav, m4a). Defaults to name + ".mp3".
 */
export function catalogFromInstrumentList(dict, { soundsBaseURL = '', resolveFile } = {}) {
  const out = [];
  const warnings = [];
  for (const [name, d] of Object.entries(dict)) {
    const kind = PLIST_TYPES[d.type] ?? 'sampler';
    const dir = String(d.file ?? '');
    const names = Array.isArray(d.filenames) ? d.filenames.map(String) : [];
    const pool = [];
    names.forEach((fname, i) => {
      if (fname === 'Silence') { pool.push({ id: `s${i}`, name: fname, src: { silence: true } }); return; }
      const file = resolveFile ? resolveFile(dir, fname) : `${fname}.mp3`;
      if (!file) { warnings.push(`${name}: missing sound "${fname}"`); return; }
      const scalable = Boolean(d.scalable);
      pool.push({
        id: `s${i}`,
        name: fname,
        src: { url: joinURL(soundsBaseURL, dir, file) },
        ...(scalable ? { rootNote: trailingInteger(fname) } : {}),
      });
    });
    if (kind !== 'midi' && !pool.length) { warnings.push(`${name}: no sounds, skipped`); continue; }
    out.push(makeInstrument({
      id: `builtin:${name}`,
      kind,
      scalable: Boolean(d.scalable),
      user: false,
      midiLow: Number(d.midiLow ?? 36),
      midiHigh: Number(d.midiHi ?? d.midiHigh ?? 96),
      order: Number(d.order ?? 1000),
      pool,
      metadata: {
        name, uinames: { default: name }, icon: d.icon ?? '', description: d.desc ?? '',
        tags: ['built-in', kind, ...(d.scalable ? ['melodic'] : [])], author: 'AUMI / Deep Listening Institute',
      },
      source: { format: 'aumi-plist', file: dir },
    }));
  }
  out.push(...deriveRelatives(out));
  out.sort(byOrderThenName);
  return { instruments: out, warnings };
}

export function byOrderThenName(a, b) {
  return a.order - b.order || a.metadata.name.localeCompare(b.metadata.name);
}

function joinURL(...parts) {
  return parts.filter(Boolean).map((p, i) => (i ? p.replace(/^\/+/, '') : p.replace(/\/+$/, '')))
    .join('/').split('/').map((seg, i) => (i === 0 && /:$/.test(seg) ? seg : encodeURIComponent(decodeURIComponent(seg)))).join('/');
}

// ---------------------------------------------------------------- user instruments

/**
 * Group audio file paths into instruments using AUMI's naming convention.
 * @param {string[]} paths relative paths, e.g. ["Frogs/Frogs_60.mp3", "Bell_1.wav"]
 * @param {object} opts
 * @param {(path:string)=>object} opts.srcFor  build the pool `src` for a path
 * @param {string} [opts.originURL]
 * @param {number} [opts.startOrder]
 * @param {{myMelodic?:string,myInstrument?:string}} [opts.names] localized fallbacks
 */
export function harvestUserInstruments(paths, {
  srcFor, originURL = '', startOrder = 1000, sourceFormat = 'aumiinst',
  names = { myMelodic: 'My Melodic', myInstrument: 'My Instrument' },
  idPrefix = 'user',
} = {}) {
  const melodic = new Map();
  const percussive = new Map();
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };

  for (const rawPath of paths) {
    const path = rawPath.replace(/^\/+/, '');
    if (isJunkPath(path) || !isAudioPath(path)) continue;
    const segs = stripExt(path).split('/');
    // AUMI only goes one directory deep; for deeper archives use the innermost dir
    let shortName = segs.pop();
    let key = segs.length ? segs[segs.length - 1] : '';
    const u = shortName.indexOf('_');
    if (u >= 0) {
      if (!key) key = shortName.slice(0, u);
      shortName = shortName.slice(u + 1);
    }
    const midi = trailingInteger(shortName);
    const entry = { path, label: stripExt(basename(path)), shortName, midi };
    if (midi >= 36 && midi <= 96) {
      add(melodic, key || names.myMelodic, entry);
      add(percussive, key || names.myMelodic, entry);
    } else {
      add(percussive, key || names.myInstrument, entry);
    }
  }

  const instruments = [];
  let order = startOrder;
  const ci = (a, b) => a.toLowerCase().localeCompare(b.toLowerCase());

  for (const key of [...melodic.keys()].sort(ci)) {
    const files = melodic.get(key).slice().sort((a, b) => a.midi - b.midi);
    if (hasHoles(files)) continue;
    instruments.push(makeInstrument({
      id: `${idPrefix}:${key}:melodic`,
      kind: 'sampler', scalable: true, user: true,
      midiLow: files[0].midi, midiHigh: files[files.length - 1].midi,
      order: order++,
      pool: files.map((f, i) => ({ id: `s${i}`, name: String(f.midi), src: srcFor(f.path), rootNote: f.midi })),
      metadata: { name: key, icon: '🎹', description: "User's melodic", tags: ['user', 'melodic'], source: originURL },
      source: { format: sourceFormat, url: originURL },
    }));
  }
  for (const key of [...percussive.keys()].sort(ci)) {
    const files = percussive.get(key).slice().sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
    const pool = files.map((f, i) => ({ id: `s${i}`, name: f.shortName.replace(/_/g, ' '), src: srcFor(f.path) }));
    const common = {
      user: true, scalable: false, midiLow: 36, midiHigh: 36 + files.length - 1, pool,
      source: { format: sourceFormat, url: originURL },
    };
    instruments.push(makeInstrument({
      ...common, id: `${idPrefix}:${key}:perc`, kind: 'sampler', order: order++,
      metadata: { name: key, icon: '♬', description: "User's instrument", tags: ['user', 'percussive'], source: originURL },
    }));
    if (files.length > 3) {
      instruments.push(makeInstrument({
        ...common, id: `${idPrefix}:${key}:loop`, kind: 'loop', order: order++,
        metadata: { name: key, icon: '🔁', description: "User's loops", tags: ['user', 'loop'], source: originURL },
      }));
    }
  }
  instruments.push(...deriveRelatives(instruments.filter((i) => i.kind === 'sampler')));
  return instruments;
}

function hasHoles(sorted) {
  const have = new Set(sorted.map((f) => f.midi));
  for (let n = sorted[0].midi; n <= sorted[sorted.length - 1].midi; n++) if (!have.has(n)) return true;
  return false;
}

/**
 * Read an .aumiinst archive.
 * @returns {Promise<{instruments: object[], files: {key:string, path:string, data:Uint8Array}[], warnings:string[]}>}
 * `files` must be saved by the caller (e.g. BlobStore) under `key` so the pool `src.blob` resolves.
 */
export async function readAumiInst(bytes, { fileName = 'instrument.aumiinst', originURL = '' } = {}) {
  const entries = await readArchive(bytes);
  const warnings = [];
  const base = stripExt(basename(fileName));
  const audio = entries.filter((e) => !isJunkPath(e.path) && isAudioPath(e.path));
  if (!audio.length) warnings.push('Archive contains no audio files.');
  const skipped = entries.filter((e) => !isJunkPath(e.path) && !isAudioPath(e.path));
  if (skipped.length) warnings.push(`Ignored ${skipped.length} non-audio file(s).`);

  // Files at the archive root get grouped under the archive's name (AUMI unpacks into Documents,
  // so a root file "Frogs_60.mp3" already carries its name; a root "boing.mp3" would become
  // "My Instrument" there — we prefer the archive name).
  const paths = audio.map((e) => (e.path.includes('/') || e.path.includes('_') ? e.path : `${base}/${e.path}`));
  const keyFor = (p) => `aumiinst:${base}/${p}`;
  const instruments = harvestUserInstruments(paths, {
    srcFor: (p) => ({ blob: keyFor(p) }), originURL, idPrefix: `aumiinst:${base}`,
  });
  const files = audio.map((e, i) => ({ key: keyFor(paths[i]), path: paths[i], data: e.data }));
  return { instruments, files, warnings };
}
