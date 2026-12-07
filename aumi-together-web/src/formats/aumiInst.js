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
//   relatives (⇔) are derived at run time for any sampler with > 3 files
// An archive or folder that contains instrument files (*.aumiinst.json or an AUMI/Web
// aumi-manifest.json) is read from those instead — no guessing from file names.

import { readArchive, isJunkPath } from './archive.js';
import { extname, stripExt, basename } from './bytes.js';
import { makeInstrument, trailingInteger } from '../model/instrument.js';
import { readInstrumentFile, isInstrumentFile } from './instrumentFile.js';
import { PLIST_TYPES } from '../model/legacyEnums.js';

export const AUDIO_EXTENSIONS = ['mp3', 'aif', 'aiff', 'aac', 'wav', 'm4a', 'ogg', 'flac', 'caf'];
export const isAudioPath = (p) => AUDIO_EXTENSIONS.includes(extname(p));

// ---------------------------------------------------------------- legacy catalog (migration only)

/**
 * Convert AUMI iOS instrumentslist.plist (parsed) into instrument files, one per instrument,
 * to be written into each instrument's sound folder. Used by tools/instruments.mjs; the app
 * itself never reads the plist.
 * @param {object} dict parsed plist
 * @param {(dir:string, name:string)=>string|null} resolveFile actual file name with extension
 *   (AUMI tries mp3, aif, aiff, wav, m4a) or null when missing
 * @returns {{files: {dir:string, fileName:string, instrument:object}[], warnings:string[]}}
 *   instrument pool entries carry `file` (relative to `dir`), ready for toInstrumentFile()
 */
export function instrumentsFromLegacyPlist(dict, resolveFile) {
  const files = [];
  const warnings = [];
  for (const [name, d] of Object.entries(dict)) {
    const kind = PLIST_TYPES[d.type] ?? 'sampler';
    if (kind === 'midi') { warnings.push(`${name}: MIDI instrument is built into the app, not a sound folder`); continue; }
    const dir = String(d.file ?? '').replace(/^Sounds\/?/, '');
    const scalable = Boolean(d.scalable);
    const pool = [];
    (Array.isArray(d.filenames) ? d.filenames.map(String) : []).forEach((fname, i) => {
      if (fname === 'Silence') { pool.push({ id: `s${i}`, name: fname, src: { silence: true } }); return; }
      const file = resolveFile(d.file, fname);
      if (!file) { warnings.push(`${name}: missing sound "${fname}"`); return; }
      pool.push({
        id: `s${i}`, name: fname, file, src: { file },
        ...(scalable ? { rootNote: trailingInteger(fname) } : {}),
        ...(d.looping ? { loop: { start: 0, end: 0 } } : {}),
      });
    });
    if (!pool.length) { warnings.push(`${name}: no sounds, skipped`); continue; }
    const instrument = makeInstrument({
      id: `builtin:${name}`,
      kind, scalable, user: false,
      midiLow: Number(d.midiLow ?? 36),
      midiHigh: Number(d.midiHi ?? d.midiHigh ?? 96),
      translatesMIDIName: Boolean(d.translateMIDIName),
      order: Number(d.order ?? 1000),
      pool,
      metadata: {
        name, uinames: { default: name }, icon: d.icon ?? '', description: d.desc ?? '',
        tags: ['built-in', kind === 'sampler' ? (scalable ? 'melodic' : 'percussive') : kind],
        author: 'AUMI / Deep Listening Institute',
        comment: 'Converted from AUMI iOS instrumentslist.plist',
      },
      source: { format: 'aumi-plist' },
    });
    files.push({ dir, fileName: `${name}.aumiinst.json`, instrument });
  }
  return { files, warnings };
}

export function byOrderThenName(a, b) {
  return a.order - b.order || a.metadata.name.localeCompare(b.metadata.name);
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
  return instruments; // relative (⇔) versions are derived at run time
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
  const skipped = entries.filter((e) => !isJunkPath(e.path) && !isAudioPath(e.path) && !isInstrumentFile(e.path) && !/(^|\/)metadata\.json$/i.test(e.path));
  if (skipped.length) warnings.push(`Ignored ${skipped.length} non-audio file(s).`);

  const keyFor = (p) => `aumiinst:${base}/${p}`;

  // Self-describing archive: use its instrument files
  const manifests = entries.filter((e) => !isJunkPath(e.path) && isInstrumentFile(e.path));
  if (manifests.length) {
    const byPath = new Map(audio.map((e) => [e.path, e]));
    const files = new Map();
    const instruments = manifests.map((m) => {
      const dir = m.path.includes('/') ? m.path.slice(0, m.path.lastIndexOf('/') + 1) : '';
      return readInstrumentFile(m.data, {
        user: true, fileName: m.path,
        srcFor: (f) => {
          const path = dir + f;
          if (!byPath.has(path)) warnings.push(`${m.path}: sound "${f}" is not in the archive`);
          else files.set(path, { key: keyFor(path), path, data: byPath.get(path).data });
          return { blob: keyFor(path) };
        },
      });
    });
    for (const i of instruments) { i.id = `aumiinst:${base}:${i.id}`; i.source.url = originURL; }
    return { instruments, files: [...files.values()], warnings };
  }

  // Files at the archive root get grouped under the archive's name (AUMI unpacks into Documents,
  // so a root file "Frogs_60.mp3" already carries its name; a root "boing.mp3" would become
  // "My Instrument" there — we prefer the archive name).
  const paths = audio.map((e) => (e.path.includes('/') || e.path.includes('_') ? e.path : `${base}/${e.path}`));
  let instruments = harvestUserInstruments(paths, {
    srcFor: (p) => ({ blob: keyFor(p) }), originURL, idPrefix: `aumiinst:${base}`,
  });
  // AUMI's AIMetadata: an instrument folder's metadata.json names and describes it
  const metas = new Map();
  for (const e of entries.filter((x) => !isJunkPath(x.path) && /(^|\/)metadata\.json$/i.test(x.path))) {
    const dir = e.path.includes('/') ? e.path.slice(0, e.path.lastIndexOf('/')).split('/').pop() : base;
    try { metas.set(dir, JSON.parse(new TextDecoder().decode(e.data))); } catch { warnings.push(`${e.path}: not readable JSON; ignored.`); }
  }
  if (metas.size) instruments = applyAIMetadata(instruments, metas);
  const files = audio.map((e, i) => ({ key: keyFor(paths[i]), path: paths[i], data: e.data }));
  return { instruments, files, warnings };
}

const AIM_TYPES = { melodic: 'melodic', perc: 'perc', loop: 'loop' };

/**
 * Apply AUMI iOS AIMetadata (metadata.json in an instrument folder):
 *   uiname / uiname-sp, desc / desc-sp, icon, author, tags, source (the canonical URL), and
 *   types (which of melodic, perc, loop, rel to make; percl or melodicl make the percussive
 *   instrument's sounds loop while held, AUMI Instrument.looping).
 * @param {object[]} instruments from harvestUserInstruments (id ends in :melodic, :perc or :loop)
 * @param {Map<string, object>} metas folder name -> metadata.json
 */
export function applyAIMetadata(instruments, metas) {
  return instruments.filter((inst) => {
    const m = metas.get(inst.metadata?.name);
    if (!m) return true;
    const kind = inst.id.split(':').pop();
    if (Array.isArray(m.types) && AIM_TYPES[kind] && !m.types.includes(kind)) return false;
    const md = inst.metadata;
    const descDefault = typeof md.description === 'string' ? md.description : md.description?.default;
    if (m.uiname) { md.name = m.uiname; md.uinames = { ...(md.uinames ?? {}), default: m.uiname }; }
    if (m['uiname-sp']) md.uinames = { ...(md.uinames ?? { default: md.name }), es: m['uiname-sp'] };
    if (m.desc || m['desc-sp']) md.description = { default: m.desc ?? descDefault ?? '', ...(m['desc-sp'] ? { es: m['desc-sp'] } : {}) };
    if (m.icon) md.icon = m.icon;
    if (m.author) md.author = m.author;
    if (Array.isArray(m.tags)) md.tags = [...new Set([...(md.tags ?? []), ...m.tags])];
    if (m.source) { md.source = m.source; if (inst.source) inst.source.url = m.source; }
    if (Array.isArray(m.types) && !m.types.includes('rel')) inst.noRelative = true;
    if (kind === 'perc' && Array.isArray(m.types) && (m.types.includes('percl') || m.types.includes('melodicl'))) {
      inst.pool = inst.pool.map((p) => ({ ...p, loop: { start: 0, end: 0 } }));
    }
    return true;
  });
}
