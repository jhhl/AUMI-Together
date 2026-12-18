// AUMI Together prototype — app shell. Wires the modules together:
//   formats/*  readers for setups and instruments     model/*  slots, layouts, scales
//   audio/*    lazy sample cache + sound engine        trackers/*, camera/*  cursor sources
//   ui/*       control registry (id/title/icon/alt/help), widgets, lists, AUMI color picker
//
// The interface follows AUMI for iOS: screens, not menus. A tab bar switches between
// Setup, Play AUMI and Instructions; on the play screen a column of buttons opens the
// full-screen Looks, Instruments, Sounds, Video and Timing screens (each with Done).

import { parseSetup, defaultSetup, normalizeSetup, writeSetupJSON, writeLegacySetup } from './formats/aumiSetup.js';
import { readAumiInst, harvestUserInstruments, isAudioPath, byOrderThenName } from './formats/aumiInst.js';
import { readInstrumentFile, summarize, encodePath, INDEX_TYPE } from './formats/instrumentFile.js';
import { sfzToInstrument } from './formats/sfz.js';
import { parseSoundFont, soundFontPresetToInstrument } from './formats/soundfont.js';
import { exsToInstrument, isExs } from './formats/exs.js';
import { archiveKind } from './formats/archive.js';
import {
  CATALOG_SORTS, DEFAULT_CATALOG, catalogURL, archiveURL, parseCatalog, entryIcon, isLoaded, sortCatalog, searchCatalog, niceSize,
} from './formats/webAumiInsts.js';
import { extname } from './formats/bytes.js';
import { DITS, DIT_ICONS } from './model/legacyEnums.js';
import { localized } from './model/metadata.js';
import { SCALES } from './model/scales.js';
import { buildSlots, orderedPool, patternOrder, scrambleOrder, usesRelative, maxNotesFor } from './model/soundOrder.js';
import { buildAreas, hitTest, LAYOUT_MACROS, spanFromCorner, spanFromPoints, scaleSpan, loudnessPosition } from './model/layout.js';
import { MultiTap, TwoFingerHold } from './ui/gestures.js';
import { midiNoteName, isMultisample, makeInstrument } from './model/instrument.js';
import { SampleCache, browserByteLoader, clearDiskCache, srcKey } from './audio/sampleCache.js';
import { SoundEngine } from './audio/engine.js';
import { MidiOut } from './audio/midi.js';
import { GM_PROGRAMS, gmProgramLabel } from './model/gmPrograms.js';
import {
  NoteScheduler, TIMING_STYLES, CHORD_PRESETS, CHORD_DEGREES, ARP_ORDERS, ARP_DIVISIONS, chordFromLegacy, chordToLegacy, isChromaticScale,
} from './audio/scheduler.js';
import { TRACKER_INFO, TRACKER_RANGES, RELATIVE_DEFAULTS, makeTracker } from './trackers/trackers.js';
import { Camera, RESOLUTIONS, frameSize } from './camera/camera.js';
import { TrackerWorker, WORKER_TRACKERS } from './trackers/remote.js';
import { THUMB_WIDTH, THUMB_HEIGHT, POSE_RANGES, POSE_DEFAULTS, thumbnailToRGBA } from './trackers/pose.js';
import {
  instrumentsStore, blobStore, setupsStore, prefsStore, saveImport, requestPersistence,
} from './storage/db.js';
import { ControlRegistry, setIcon } from './ui/controls.js';
import { CONTROL_DEFS } from './ui/controlDefs.js';
import { SearchSortList } from './ui/searchList.js';
import { setupName, nameSetup, saveSetup, renameSetup, deleteSetup } from './storage/setupLibrary.js';
import { ColorPicker, parseHex, withAlpha, withColor } from './ui/colorPicker.js';
import { el, segmented, slider, toggle, select, textField } from './ui/widgets.js';

const $ = (s) => document.querySelector(s);
const VERSION = '0.2.0';

// ---------------------------------------------------------------- state

const params = new URLSearchParams(location.search);
const controls = new ControlRegistry().define(...CONTROL_DEFS, ...TRACKER_INFO.map((t) => ({ ...t, id: `tracker.${t.id}`, group: 'Camera and Trackers' })));
if (params.get('simple') === '1') controls.hideTags(['advanced']);

const audioCtx = new AudioContext({ latencyHint: 'interactive' });
const cache = new SampleCache({
  loadBytes: browserByteLoader({ blobStore }),
  decode: (bytes) => audioCtx.decodeAudioData(bytes),
});
// MIDI out (Web MIDI): Send MIDI and the ports switched off are kept in this browser, not the setup
const midiPrefs = { send: true, disabled: [] };
const saveMidiPrefs = () => prefsStore.put('midi', { ...midiPrefs }).catch(() => {});
let midiView = null; // the Instruments screen's MIDI port list, while built
const midi = new MidiOut({
  onSave: (disabled) => { midiPrefs.disabled = disabled; saveMidiPrefs(); },
  onChange: () => midiView?.sync(),
});
const engine = new SoundEngine({ ctx: audioCtx, cache, midi });
// Every note goes through the scheduler: timing styles, echoes, patterns and chords can turn one
// entry into many notes. The note the cursor plays right now (style None, chord root) is released
// when the cursor leaves its box; scheduled notes are released after their own duration.
const flashes = new Map(); // sound box index -> time it last played (to light up scheduled notes)
const scheduler = new NoteScheduler({
  play: (a, done) => {
    const slot = state.slots[a.index];
    if (!slot) { done(); return; }
    const immediate = state.setup.timing.action === 'now' && a.step === 0 && a.chord === 0;
    engine.enter(slot, { vel: a.vel, duration: immediate ? undefined : a.duration, chord: a.chord, onEnd: done });
    flashes.set(a.index, performance.now());
  },
});
const camera = new Camera({ video: $('#video') });

const state = {
  setup: defaultSetup(),
  builtins: [],
  imported: [],
  inst: null,
  slots: [],
  areas: [],
  tracker: null,
  cursor: { x: -1, y: -1, visible: false },
  activeArea: null,
  lastMove: { x: 0, y: 0, t: 0, speed: 0 },
  debug: null,
  lastFrame: null,
};
const allInstruments = () => [...state.builtins, ...state.imported];
// The instrument list: everything but the MIDI instrument, which has its own choice (Sounds / MIDI)
const listInstruments = () => allInstruments().filter((i) => i.kind !== 'midi');
let lastSoundEntry = null; // the sound instrument to go back to from MIDI

function status(msg, ms = 5000) {
  // the play screen's status line; on the Setup tab (which covers it) the message shows there too
  const lines = [$('#status')];
  if (setupNote && !$('#view-setup').hidden) lines.push(setupNote);
  for (const s of [$('#status'), setupNote]) if (s) s.textContent = '';
  for (const s of lines) s.textContent = msg;
  clearTimeout(status.t);
  if (ms) status.t = setTimeout(() => { for (const s of lines) s.textContent = ''; }, ms);
}

// ---------------------------------------------------------------- instruments
// The list holds lightweight entries (index summaries). An entry's instrument file and its
// sounds are only fetched when it is chosen: entry.load() -> instrument.

const SOUNDS_URL = new URL('./Sounds/', document.baseURI);
const fileCache = new Map();

/** Fetch an instrument file; its sounds are relative to the file's own URL. */
function loadInstrumentFile(url) {
  if (!fileCache.has(url)) {
    fileCache.set(url, fetch(url).then((r) => {
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return r.json();
    }).then((json) => readInstrumentFile(json, { fileName: url, srcFor: (f) => ({ url: new URL(encodePath(f), url).href }) }))
      .catch((e) => { fileCache.delete(url); throw e; }));
  }
  return fileCache.get(url);
}

const importedEntry = (inst) => ({ ...summarize(inst, null), user: true, load: async () => inst, instrument: inst });

// AUMI's MIDI instrument (instrumentslist.plist "MIDI"): no sounds of its own; it plays MIDI notes
// on a scale (midi.js), or a simple tone without MIDI.
const MIDI_INSTRUMENT = makeInstrument({
  id: 'builtin-midi', kind: 'midi', scalable: true, midiLow: 36, midiHigh: 96, order: 400,
  metadata: { name: 'MIDI', icon: '🎹', description: 'send MIDI notes', tags: ['midi'] }, source: { format: 'builtin' },
});
const midiEntry = () => ({ ...summarize(MIDI_INSTRUMENT, null), user: false, load: async () => MIDI_INSTRUMENT });

async function loadCatalog() {
  state.builtins = [midiEntry()];
  try {
    const res = await fetch(new URL('index.json', SOUNDS_URL));
    const index = await res.json();
    if (index.type !== INDEX_TYPE) throw new Error('not an instrument index');
    state.builtins = index.instruments
      .map((sum) => ({ ...sum, user: false, load: () => loadInstrumentFile(new URL(encodePath(sum.path), SOUNDS_URL).href) }))
      .concat(midiEntry())
      .sort(byOrderThenName);
  } catch (e) {
    status(`Instrument index not found (${e.message}). Run: node tools/instruments.mjs index`, 0);
  }
  try { state.imported = (await instrumentsStore.values()).map(importedEntry).sort(byOrderThenName); } catch { state.imported = []; }
}

function findInstrument({ name, dit, legacyIndex }) {
  const all = allInstruments();
  if (name) return all.find((i) => i.metadata.name === name && (!dit || i.dit === dit)) ?? all.find((i) => i.metadata.name === name);
  if (legacyIndex !== null && legacyIndex !== undefined) return state.builtins[legacyIndex];
  return null;
}

let selecting = 0;
async function selectInstrument(entry, { keepAssignment = false } = {}) {
  const ticket = ++selecting;
  let inst;
  try { inst = await entry.load(); } catch (e) { status(`Could not load ${entry.metadata.name}: ${e.message}`, 8000); return; }
  if (ticket !== selecting) return; // a newer choice won
  state.inst = inst;
  state.entry = entry;
  if (inst.kind !== 'midi') lastSoundEntry = entry;
  state.setup.instrument.name = inst.metadata.name;
  state.setup.instrument.dit = inst.dit;
  if (!keepAssignment) state.setup.instrument.assignment = [];
  rebuild();
  instList?.setSelected(entry.id);
  prefsStore.put('lastSetup', state.setup).catch(() => {});
}

/** Recompute slots + areas, pin/prefetch samples. */
function rebuild() {
  if (!state.inst) return;
  state.slots = buildSlots(state.inst, state.setup);
  state.areas = buildAreas(state.slots, state.setup, state.inst);
  state.activeArea = null;
  engine.setInstrument(state.inst, state.slots);
  scheduler.clear(); // waiting notes belonged to the old sound boxes
  scheduler.setEnv({ count: state.slots.length, reverse: state.setup.layout.reverse, chromatic: isChromaticScale(state.setup.scale.name), polyphony: state.setup.timing.polyphony });
  setTimeout(() => engine.prefetchRest(), 1500);
  if (state.inst.kind === 'midi') startMidi();
  status(`${state.inst.metadata.icon} ${localized(state.inst.metadata.uinames)} — ${state.slots.filter((s) => !s.blank).length} sounds`);
  updatePlayButtons();
  screen?.rebuilt?.();
}

// ---------------------------------------------------------------- setup

function applySetup(input, { warnings = [], label = '', checkSaved = true } = {}) {
  const setup = normalizeSetup(input); // setups saved by older versions lack newer fields (e.g. layout.gap)
  // is this a setup saved in this browser? (then Save updates it; Rename and Delete act on it)
  savedAs = null;
  if (checkSaved) {
    setupsStore.get(setup.metadata.name).then((x) => {
      if (x && state.setup === setup) { savedAs = setup.metadata.name; refreshSetupView(); }
    }).catch(() => { /* no IndexedDB */ });
  }
  if (input?.camera && input.camera.mirror === undefined) setup.camera.mirror = setup.camera.facing === 'user'; // AUMI: front camera only
  state.setup = setup;
  const s = setup;
  engine.setOptions({
    volume: s.sound.volume, polyphony: s.timing.polyphony, cutoffTime: s.timing.cutoffTime,
    useVelocity: s.sound.useVelocity, lowVelocity: s.sound.lowVelocity, highVelocity: s.sound.highVelocity,
  });
  // setups from before chord toggles: derive them from AUMI's chord type
  if (!Array.isArray(input?.timing?.chordNotes)) Object.assign(s.timing, chordFromLegacy(s.timing.chord));
  scheduler.setTiming(s.timing);
  midi.setChannel(s.midi.channel); engine.midiOffDelay = s.midi.offDelay;
  applyCamera();
  syncLooksLabel(); // now, not after the instrument has loaded
  s.tracker.type = { finger: 'pointer' }[s.tracker.type] ?? s.tracker.type;
  setTracker(s.tracker.type, { fromSetup: true });
  const inst = findInstrument(s.instrument) ?? state.builtins[0];
  const msgs = [...warnings];
  if (!findInstrument(s.instrument) && s.instrument.name) {
    if (s.instrument.originURL) {
      // AUMI: "if the setup knows where the sound came from, it can load it up from there"
      msgs.push(`Instrument "${s.instrument.name}" is not here yet: downloading it from ${s.instrument.originURL} …`);
      const want = { ...s.instrument }; // a copy: selecting the stand-in instrument changes s.instrument
      installFromURL(want.originURL, { name: want.name }).then((added) => {
        if (state.setup !== setup) return; // another setup was chosen meanwhile
        const got = findInstrument(want) ?? added.find((e) => e.metadata.name === want.name) ?? added[0];
        if (got) selectInstrument(got, { keepAssignment: true });
      }).catch((e) => status(`Could not download "${want.name}": ${e.message}`, 12000));
    } else msgs.push(`Instrument "${s.instrument.name}" is not available here; using ${inst?.metadata.name}.`);
  }
  if (inst) selectInstrument(inst, { keepAssignment: true });
  refreshUI();
  if (label || msgs.length) status([label, ...msgs].filter(Boolean).join('\n'), msgs.length ? 12000 : 4000);
}

async function openSetupFiles(files) {
  for (const f of files) {
    try {
      const { setup, warnings, format } = parseSetup(new Uint8Array(await f.arrayBuffer()), { fileName: f.name });
      await setupsStore.put(setup.metadata.name, setup);
      applySetup(setup, { warnings, label: `Opened "${setup.metadata.name}" (${format})` });
      savedAs = setup.metadata.name;
    } catch (e) {
      status(`Could not read ${f.name}: ${e.message}`, 10000);
    }
  }
  refreshSetupList();
}

function download(name, text, type) {
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------------------------------------------------------------- importing instruments

/**
 * Fetch from an AUMI instrument site. Those sites don't send CORS headers, so when the browser
 * may not read them directly, ask this site's /aumiinst-proxy relay (tools/serve.mjs has one).
 */
const relayHosts = new Set(); // hosts the browser may not read directly (this session)
async function fetchRemote(url) {
  const host = new URL(url).host;
  let direct = null;
  if (!relayHosts.has(host)) {
    try { direct = await fetch(url, { cache: 'no-store' }); } catch { relayHosts.add(host); } // blocked (CORS) or offline
  }
  if (direct?.ok) return new Uint8Array(await direct.arrayBuffer());
  if (direct) throw new Error(`${direct.status} ${direct.statusText} from ${host}`);
  let relayed;
  try { relayed = await fetch(`${location.origin}/aumiinst-proxy?url=${encodeURIComponent(url)}`, { cache: 'no-store' }); } catch { relayed = null; }
  if (relayed?.ok) return new Uint8Array(await relayed.arrayBuffer());
  if (relayed && relayed.status !== 404) throw new Error(`${relayed.status}: ${(await relayed.text()).slice(0, 200)}`);
  throw new Error(`${new URL(url).host} doesn't let web pages read its files (no CORS), and this server has no relay. `
    + 'Run AUMI Together with "npm run serve", or download the .aumiinst file and use Import.');
}

/** Installed user instruments, for the ✓ on the More list. */
const installedInstruments = () => state.imported.filter((e) => e.instrument && !e.derived)
  .map((e) => ({ name: e.metadata.name, source: e.instrument.source?.url || e.instrument.metadata?.source }));

/**
 * Download an .aumiinst (AUMI Setup -downloadAndInstall:) and keep it in this browser
 * (IndexedDB; AUMI iOS keeps it in Documents). A newer copy replaces the old one.
 * @returns {Promise<object[]>} the new instrument entries
 */
async function installFromURL(originURL, { name = '' } = {}) {
  const url = archiveURL(originURL);
  const fileName = decodeURIComponent(new URL(url).pathname.split('/').pop() || `${name || 'instrument'}.aumiinst`);
  status(`Downloading ${name || fileName} …`, 60000);
  const bytes = await fetchRemote(url);
  if (archiveKind(bytes) === 'unknown') throw new Error('the download is not an AUMI instrument archive');
  const r = await readAumiInst(bytes, { fileName, originURL });
  if (!r.instruments.length) throw new Error(r.warnings.join(' ') || 'no instruments in the archive');
  await saveImport(r);
  state.imported = (await instrumentsStore.values()).map(importedEntry).sort(byOrderThenName);
  instList.setItems(listInstruments());
  requestPersistence();
  const ids = new Set(r.instruments.map((i) => i.id));
  const added = state.imported.filter((e) => ids.has(e.id));
  status([`Installed ${name || fileName}: ${added.map((e) => e.metadata.name + (e.kind === 'loop' ? ' (loops)' : '')).join(', ')}.`, ...r.warnings].join('\n'), 6000);
  return added;
}

async function importFiles(fileList) {
  const files = [...fileList];
  const pathOf = (f) => f.webkitRelativePath || f.name;
  const byPath = new Map(files.map((f) => [pathOf(f), f]));
  const byName = new Map(files.map((f) => [f.name.toLowerCase(), f]));
  const used = new Set();
  const results = [];
  const log = [];
  const storeFile = async (f, key) => ({ key, data: new Uint8Array(await f.arrayBuffer()) });

  for (const f of files) {
    const ext = extname(f.name);
    try {
      if (['aumiinst', 'zip', 'tgz', 'gz', 'tar'].includes(ext)) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        if (archiveKind(bytes) === 'unknown') throw new Error('not an archive');
        const r = await readAumiInst(bytes, { fileName: f.name });
        results.push(r); log.push(...r.warnings.map((w) => `${f.name}: ${w}`)); used.add(f);
      } else if (ext === 'sfz') {
        const dir = pathOf(f).includes('/') ? pathOf(f).slice(0, pathOf(f).lastIndexOf('/') + 1) : '';
        const need = new Map();
        const { instrument, warnings, samplePaths } = sfzToInstrument(await f.text(), {
          fileName: f.name,
          srcFor: (p) => { const key = `sfz:${f.name}/${p}`; need.set(p, key); return { blob: key }; },
        });
        const stored = [];
        for (const p of samplePaths) {
          const sf = byPath.get(dir + p) ?? byName.get(p.split('/').pop().toLowerCase());
          if (!sf) { log.push(`${f.name}: sample "${p}" not selected`); continue; }
          used.add(sf); stored.push(await storeFile(sf, need.get(p)));
        }
        results.push({ instruments: [instrument], files: stored }); log.push(...warnings); used.add(f);
      } else if (ext === 'sf2') {
        const sf = parseSoundFont(new Uint8Array(await f.arrayBuffer()));
        const presets = sf.presets.slice(0, 128);
        for (let i = 0; i < presets.length; i++) {
          const r = soundFontPresetToInstrument(sf, i, { fileName: f.name });
          if (r.instrument.pool.length) results.push({ instruments: [r.instrument], files: r.files });
          log.push(...r.warnings);
        }
        if (sf.presets.length > 128) log.push(`${f.name}: only the first 128 presets were imported`);
        used.add(f);
      } else if (ext === 'exs') {
        const bytes = new Uint8Array(await f.arrayBuffer());
        if (!isExs(bytes)) throw new Error('not an EXS24 file');
        const stored = [];
        const { instrument, warnings } = exsToInstrument(bytes, {
          fileName: f.name,
          srcFor: (name) => { const sf = byName.get(name.toLowerCase()); if (!sf) return null; used.add(sf); const key = `exs:${f.name}/${name}`; stored.push(storeFile(sf, key)); return { blob: key }; },
        });
        results.push({ instruments: [instrument], files: await Promise.all(stored) }); log.push(...warnings); used.add(f);
      }
    } catch (e) {
      log.push(`${f.name}: ${e.message}`);
    }
  }
  // remaining loose audio files: AUMI naming convention
  const loose = files.filter((f) => !used.has(f) && isAudioPath(f.name));
  if (loose.length) {
    const keyOf = (f) => `files:${pathOf(f)}`;
    const insts = harvestUserInstruments(loose.map(pathOf), {
      srcFor: (p) => ({ blob: `files:${p}` }), idPrefix: 'files', sourceFormat: 'audio-files',
    });
    results.push({ instruments: insts, files: await Promise.all(loose.map((f) => storeFile(f, keyOf(f)))) });
  }
  let count = 0;
  for (const r of results) { await saveImport(r); count += r.instruments.length; }
  state.imported = (await instrumentsStore.values()).map(importedEntry).sort(byOrderThenName);
  instList.setItems(listInstruments());
  const first = results[0]?.instruments[0];
  if (first) selectInstrument(state.imported.find((i) => i.id === first.id));
  status([`Imported ${count} instrument(s).`, ...log].join('\n'), log.length ? 15000 : 5000);
  requestPersistence();
}

async function deleteInstrument(entry) {
  const inst = entry.instrument;
  if (!inst || entry.derived) return;
  const others = state.imported.filter((i) => i.instrument && i.id !== inst.id).map((i) => i.instrument);
  const stillUsed = new Set(others.flatMap((i) => i.pool.map((p) => p.src?.blob)));
  for (const k of inst.pool.map((p) => p.src?.blob).filter(Boolean)) if (!stillUsed.has(k)) await blobStore.delete(k);
  await instrumentsStore.delete(inst.id);
  state.imported = state.imported.filter((i) => i.id !== inst.id && i.id !== `${inst.id}~rel`);
  instList.setItems(listInstruments());
  if (state.inst?.id === inst.id || state.inst?.id === `${inst.id}~rel`) selectInstrument(state.builtins[0]);
}

// ---------------------------------------------------------------- trackers & cursor

/** Tracker settings: the setup's tracker params plus the camera's motion multiplier (where AUMI keeps it). */
const trackerParams = () => ({ ...state.setup.tracker.params, multiplier: state.setup.camera.multiplier });
const configureTracker = () => { state.tracker?.configure?.(trackerParams()); saveLastSetup(); };

/** Camera picture settings from the setup (rotate, mirror, zoom, brightness, contrast, resolution). */
function applyCamera() {
  const c = state.setup.camera;
  camera.configure({ rotate: c.rotate, mirror: c.mirror, zoom: c.zoom, brightness: c.brightness, contrast: c.contrast, preset: c.preset });
}

// The camera trackers run in a Web Worker, on every new camera frame (trackerWorker.js); Face, and
// all of them if the worker can't run here, run on the page about 30 times a second.
let trackerWorker = null;
function startTrackerWorker() {
  if (typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') return null;
  return new TrackerWorker({
    onResult: (r) => {
      if (state.silent || !usingWorker()) return;
      trackerResult(r, r.time);
    },
    onFail: (e) => {
      console.warn('Tracker worker:', e?.message ?? e);
      if (usingWorker()) setTracker(state.setup.tracker.type, { fromSetup: true }); // carry on, on the page
    },
  });
}
const usingWorker = () => Boolean(state.tracker?.remote);

function setTracker(type, { fromSetup = false } = {}) {
  const wasRelative = usesRelative(state.setup, state.inst);
  state.setup.tracker.type = type;
  if (WORKER_TRACKERS.includes(type) && trackerWorker && !trackerWorker.failed) {
    trackerWorker.set(type, trackerParams());
    state.tracker = trackerWorker.tracker();
  } else {
    trackerWorker?.set(null);
    state.tracker = makeTracker(type, trackerParams(), { onStatus: status });
  }
  state.debug = null;
  state.pose = { training: false, image: type === 'pose' ? 'YC-EYE' : null, count: 0, thumbs: [] };
  if (type !== 'pointer' && !camera.running && !fromSetup) startCamera();
  if (type === 'pointer') state.cursor.visible = false;
  if (!fromSetup && usesRelative(state.setup, state.inst) !== wasRelative) rebuild(); // 4 areas ↔ the layout
  screen?.cameraChanged?.();
}

async function startCamera() {
  const c = state.setup.camera;
  try {
    let deviceId = c.deviceId;
    // a camera chosen by name (AUMI iOS 1.1 "cameraWhich", or remembered here): find it again
    if (!deviceId && c.label) {
      try { deviceId = (await Camera.listCameras()).find((d) => d.label === c.label)?.id ?? ''; } catch { /* no list */ }
    }
    await camera.startCamera({ facing: c.facing, deviceId, preset: c.preset });
    state.tracker?.reset?.();
  } catch (e) {
    status(`Camera unavailable: ${e.message}`, 8000);
  }
  screen?.cameraChanged?.();
}

/** A tracker's result (from the worker or the page): move the cursor, or handle a pose. */
function trackerResult(r, t) {
  state.debug = r.debug ?? null;
  if (r.debug?.pose?.thumbs) state.pose.thumbs = r.debug.pose.thumbs; // the worker sends them when they change
  if (r.pose) { poseResult(r.pose, t); return; }
  if (r.objects?.length && !touching()) moveCursor(r.objects[0].x, r.objects[0].y, t); // a touch takes priority
}

// ---- Pose tracker (AUMI iOS PoseDetector; VideoViewController). The cursor shows AUMI's pose
// pictures: a yellow ring when training starts, green numbers as poses are learned; while
// playing, an eye while looking, yellow numbers for the pose seen, "NO POSE" for the No Pose pose.
const posePictures = new Map();
function posePicture(name) {
  if (!posePictures.has(name)) posePictures.set(name, Object.assign(new Image(), { src: new URL(`img/pose/${name}.png`, document.baseURI).href }));
  return posePictures.get(name);
}
const poseName = (prefix, i) => (i === 0 ? `${prefix}-NO-POSE` : `${prefix}-${String(Math.min(32, i)).padStart(2, '0')}`);

function setPoseTraining(on) {
  if (state.setup.tracker.type !== 'pose' || state.pose.training === on) return;
  state.pose.training = on;
  state.tracker?.setTraining?.(on);
  state.pose.image = on ? 'YR-00' : 'YC-EYE';
  if (on) {
    state.pose.count = 0; state.pose.thumbs = [];
    status(camera.running
      ? 'Training poses: hold still in each pose until its number shows. First "No Pose", then one pose for each sound box. Double-tap to stop.'
      : 'Training poses: start the camera first (Camera & Trackers).', 9000);
  } else {
    status(`${state.pose.count ? `${state.pose.count - 1} poses (and No Pose) learned` : 'No poses learned'}. Double-tap to train again.`, 5000);
  }
  screen?.cameraChanged?.();
}

/** The sound area for pose n (n ≥ 1): sound box n, or the last one. */
function poseArea(n) {
  const areas = state.areas.filter((a) => !a.slot.blank).sort((a, b) => a.index - b.index);
  return areas[Math.min(areas.length - 1, n - 1)] ?? null;
}

function poseResult(p, t) {
  state.pose.count = p.count;
  if (p.training) {
    if (!p.event) return;
    state.pose.image = poseName('GC', p.index); // while training, the last pose stays shown
    poseCue(p.index);
    if (p.event === 'registered') status(p.index === 0 ? 'Learned "No Pose".' : `Learned pose ${p.index}.`, 2500);
    return;
  }
  if (touching()) return; // a touch takes priority
  if (p.index < 0) { state.pose.image = 'YC-EYE'; return; }
  state.pose.image = poseName('YC', p.index);
  if (p.index === 0) { parkCursor(); return; }
  const a = poseArea(p.index);
  if (a) moveCursor(a.center.x, a.center.y, t);
}

/** No Pose: the cursor goes to the top left corner and nothing plays (iOS resetPlayingTarget). */
function parkCursor() {
  if (state.activeArea) { engine.exit(state.activeArea.slot); state.activeArea = null; }
  const r = state.setup.skin.cursor.size / 2;
  state.cursor = { x: r / Math.max(1, surface.clientWidth), y: r / Math.max(1, surface.clientHeight), visible: true };
}

/** Training feedback (iOS): No Pose plays a chord on the first sound box; pose n plays sound box n. */
function poseCue(n) {
  const play = (i, chord = 0) => {
    const slot = state.slots[i];
    if (!slot || state.silent) return;
    engine.enter(slot, { vel: 0.5, duration: 0.8, chord });
    const a = state.areas.find((x) => x.index === i); if (a) flashes.set(a.index, performance.now());
  };
  if (n === 0) [0, 2, 4].forEach((i, k) => play(i, k)); // root, third and fifth up the scale
  else { const a = poseArea(n); if (a) play(a.index); }
}

function moveCursor(x, y, t = performance.now()) {
  const lm = state.lastMove;
  const dt = Math.max(1, t - lm.t) / 1000;
  lm.speed = Math.hypot(x - lm.x, y - lm.y) / dt;
  Object.assign(lm, { x, y, t });
  state.cursor = { x, y, visible: true };
  updateHits();
  sendCC1(x, y);
}

/** MIDI: the MIDI instrument with Speed = loudness on sends CC 1 from where the cursor is in the
 *  sound areas (AUMISynth midiCC1): up in vertical layouts, right in horizontal ones, out from the
 *  center in circular ones (in, reversed). */
function sendCC1(x, y) {
  if (state.silent || state.inst?.kind !== 'midi' || !state.setup.sound.useVelocity || !engine.midiOn) return;
  const { span, macro, reverse } = state.setup.layout;
  const v = loudnessPosition({ x: (x - (0.5 - span.w / 2)) / span.w, y: (y - (0.5 - span.h / 2)) / span.h }, macro, reverse);
  if (v !== null) midi.cc1(v);
}

/** The MIDI instrument was chosen (or Send MIDI switched on): ask for MIDI, then send the channel
 *  volume and the program, as AUMI iOS does when MIDI is enabled. */
async function startMidi() {
  if (!engine.sendMidi || state.inst?.kind !== 'midi') return;
  if (!(await midi.connect())) { if (midi.error) status(`${midi.error} The MIDI instrument plays a tone.`); return; }
  midiHello();
}
function midiHello() {
  if (!engine.midiOn) return;
  midi.volume(Math.min(1, state.setup.sound.volume));
  midi.program(state.setup.midi.program ?? 0);
}

function updateHits() {
  if (state.silent) return;
  const { x, y } = state.cursor;
  if (state.inst?.kind === 'loop') {
    const levels = state.areas.map((a) => {
      const r = Math.max(a.bbox.w, a.bbox.h) * 1.2;
      return Math.max(0, 1 - Math.hypot(x - a.center.x, y - a.center.y) / r);
    });
    engine.setLoopLevels(levels);
    state.activeArea = state.areas[levels.indexOf(Math.max(...levels))] ?? null;
    return;
  }
  const hit = hitTest(state.areas, x, y);
  if (hit !== state.activeArea) {
    if (state.activeArea) engine.exit(state.activeArea.slot);
    state.activeArea = hit;
    if (hit) {
      scheduler.setEnv({ count: state.slots.length, reverse: state.setup.layout.reverse, chromatic: isChromaticScale(state.setup.scale.name), polyphony: state.setup.timing.polyphony });
      const span = state.setup.layout.span;
      const pos = state.inst?.kind === 'loop' || usesRelative(state.setup, state.inst) ? null : {
        x: (x - (0.5 - span.w / 2)) / span.w, y: (y - (0.5 - span.h / 2)) / span.h, macro: state.setup.layout.macro, reverse: state.setup.layout.reverse,
      };
      scheduler.submit({ index: hit.index, vel: engine.velocityFor(state.lastMove.speed, pos) });
    }
  }
}


// ---- macCatalyst mouse commands (AUMI iOS VideoViewController touchDown/Moved/Up)
// Shift-click or shift-drag: the clicked point becomes a corner of the active area (the span,
// kept centered), unless the layout is locked. Holding a Shift-click still for 3 seconds locks or
// unlocks the layout (also on the Looks screen); the Looks button reads "Looks 🔒" while locked.
// Control-click (or Option-click, as in iOS): hide or show the buttons and the tab bar.
// ---- multi-touch (AUMI iOS touchDown/touchMoved with two touches), on an iPad or a touch screen:
// two fingers set the size of the active area (it stays centered, so they mark opposite corners)
// unless the layout is locked; holding two fingers still for 3 seconds locks or unlocks it.
// A triple tap (or triple click) hides or shows the buttons and the tab bar. On a Mac trackpad,
// whose fingers browsers don't report, a pinch scales the active area instead.
const LOCK_HOLD_MS = 3000; const LOCK_HOLD_SLOP = 0.02; // a held click may wobble 2% of the screen
let resizing = false; let lockHold = null;
function startLockHold(x, y) {
  const span = { ...state.setup.layout.span };
  lockHold = { x, y, timer: setTimeout(() => {
    lockHold = null;
    if (resizing) { resizing = false; state.setup.layout.span = span; } // a long hold is not a resize
    toggleLayoutLock();
    rebuild();
  }, LOCK_HOLD_MS) };
}
function cancelLockHold() { if (lockHold) { clearTimeout(lockHold.timer); lockHold = null; } }
function resizeSpanTo(x, y) { setSpan(spanFromCorner(x, y)); }
function setSpan(span) {
  state.setup.layout.span = span;
  state.areas = buildAreas(state.slots, state.setup, state.inst); // cheap; rebuilt fully on release
  state.activeArea = null;
}
function setGuiHidden(hide) {
  document.body.classList.toggle('gui-hidden', hide);
  for (const id of ['#playbuttons', '#tabbar']) $(id).inert = hide;
  if (hide) status('Interface hidden. Triple-tap, Control-click or press Escape to show it.', 6000);
}
const guiHidden = () => document.body.classList.contains('gui-hidden');
function toggleLayoutLock() {
  state.setup.layout.lock = !state.setup.layout.lock;
  saveLastSetup();
  syncLooksLabel();
  status(state.setup.layout.lock ? 'Layout locked 🔒' : 'Layout unlocked', 3000);
}
const LOCK_SVG = '<svg viewBox="0 0 22 18" width="1.25em" height="1.05em"><path d="M7.5 8V5.5a3.5 3.5 0 0 1 7 0V8" fill="none" stroke="currentColor" stroke-width="2.2"/><rect x="4.5" y="8" width="13" height="9" rx="2" fill="currentColor"/></svg>'; // shackle closed, solid body
const UNLOCK_SVG = '<svg viewBox="0 0 22 18" width="1.25em" height="1.05em"><path d="M12 8V4.5a3.5 3.5 0 0 1 7 0V6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><rect x="1.5" y="8.5" width="12.5" height="8" rx="2" fill="none" stroke="currentColor" stroke-width="2"/></svg>'; // shackle swung open, hollow body
let looksLockSwitch = null; // the Lock switch on the Looks screen, while it is open
function syncLooksLabel() {
  const locked = Boolean(state.setup.layout.lock);
  const b = playButtons.looks;
  const t = b?.querySelector('.ctl-title');
  if (t) {
    // drawn padlocks: Apple's 🔓 emoji looks almost the same as 🔒 at button size
    t.textContent = 'Looks ';
    const icon = document.createElement('span');
    icon.className = `lock-icon ${locked ? 'locked' : 'unlocked'}`;
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = locked ? LOCK_SVG : UNLOCK_SVG;
    t.append(icon);
  }
  if (b) b.setAttribute('aria-description', locked ? 'The sound area layout is locked' : 'The sound area layout is unlocked');
  looksLockSwitch?.set(locked);
}

const surface = $('#surface');
surface.addEventListener('contextmenu', (e) => e.preventDefault()); // control-click on a Mac
const fingers = new Map(); // touch and pen pointers on the play surface: id → {x, y}
let twoFinger = null; // while two fingers are down: { resized }
const tripleTap = new MultiTap({ count: 3 });
const twoFingerHold = new TwoFingerHold({
  holdMs: LOCK_HOLD_MS, slop: LOCK_HOLD_SLOP,
  onHold: () => { toggleLayoutLock(); rebuild(); },
});
function startTwoFinger() {
  tripleTap.cancel();
  // the first finger stops playing; the pair is a gesture now
  const wasTouching = touching(); touches.clear();
  if (wasTouching && state.setup.tracker.type === 'pointer' && state.activeArea) { engine.exit(state.activeArea.slot); state.activeArea = null; }
  twoFinger = { resized: false };
  if (state.setup.layout.lock) status('The layout is locked 🔒. Hold two fingers still for 3 seconds to unlock it.', 3000);
  moveTwoFinger();
}
function moveTwoFinger() {
  const pts = [...fingers.values()];
  twoFingerHold.update(pts);
  if (!state.setup.layout.lock) { setSpan(spanFromPoints(pts[0], pts[1])); twoFinger.resized = true; }
}
function endTwoFinger() {
  twoFingerHold.end();
  if (twoFinger?.resized) relayout();
  twoFinger = null; // a finger still down does nothing until it is lifted
}
surface.addEventListener('pointerdown', (e) => {
  surface.setPointerCapture(e.pointerId);
  if (audioCtx.state === 'suspended') audioCtx.resume();
  if (e.pointerType !== 'mouse') {
    fingers.set(e.pointerId, { x: norm(e)[0], y: norm(e)[1] });
    if (fingers.size === 2 && !twoFinger && view === 'play') { startTwoFinger(); return; }
    if (fingers.size > 1) { tripleTap.cancel(); return; } // more fingers: nothing more (yet)
  }
  if (e.pointerType === 'mouse' && (e.ctrlKey || e.altKey)) { setGuiHidden(!guiHidden()); return; }
  if (doubleTap.timer) { clearTimeout(doubleTap.timer); doubleTap.timer = null; doubleTap.held = true; } // a third tap?
  if (!e.shiftKey) tripleTap.down(...norm(e), e.timeStamp);
  if (e.shiftKey && view === 'play') {
    const [x, y] = norm(e);
    startLockHold(x, y);
    if (state.setup.layout.lock) { status('The layout is locked 🔒. Hold Shift-click for 3 seconds to unlock it.', 3000); return; }
    resizing = true; resizeSpanTo(x, y); return;
  }
  if (state.silent) return;
  // Touch is always on, whatever the tracker: while a finger (or mouse button) is down, it moves
  // the cursor and the camera tracker's events are not used (AUMI iOS)
  touches.add(e.pointerId);
  touchAt(...norm(e), true);
});
const touches = new Set(); // pointers down on the play surface
/** Move the cursor by touch; a camera tracker carries on from there when the touch ends. */
function touchAt(x, y, down = false) {
  if (down) state.activeArea = null; // a new touch plays the area under it again
  if (state.tracker?.cursor) state.tracker.cursor = { x, y }; // "put the Cursor anywhere with a single touch" (AUMI instructions)
  moveCursor(x, y);
}
const touching = () => touches.size > 0;
surface.addEventListener('pointermove', (e) => {
  if (fingers.has(e.pointerId)) {
    fingers.set(e.pointerId, { x: norm(e)[0], y: norm(e)[1] });
    if (twoFinger) { if (fingers.size === 2) moveTwoFinger(); return; }
    if (fingers.size > 1) return;
  }
  if (lockHold) {
    const [x, y] = norm(e);
    if (Math.hypot(x - lockHold.x, y - lockHold.y) > LOCK_HOLD_SLOP) cancelLockHold();
  }
  if (resizing) { resizeSpanTo(...norm(e)); return; }
  if (state.silent) return;
  if (touches.has(e.pointerId)) touchAt(...norm(e));
  else if (state.setup.tracker.type === 'pointer' && e.pointerType === 'mouse' && !touching()) moveCursor(...norm(e)); // Touch tracker: the mouse plays without a click
});
const endTouch = (e) => {
  if (!touches.delete(e.pointerId) || touching()) return;
  // Touch tracker: lifting the finger leaves the area; a camera tracker takes over again
  if (state.setup.tracker.type === 'pointer' && state.activeArea) { engine.exit(state.activeArea.slot); state.activeArea = null; }
};
const endResize = () => { cancelLockHold(); if (resizing) { resizing = false; relayout(); } };
/** A finger lifted: @returns {boolean} whether it was part of a multi-finger gesture */
function liftFinger(e) {
  const multi = fingers.size > 1 || Boolean(twoFinger);
  fingers.delete(e.pointerId);
  if (twoFinger) endTwoFinger();
  return multi;
}
surface.addEventListener('pointercancel', (e) => { tripleTap.cancel(); liftFinger(e); endResize(); endTouch(e); });
surface.addEventListener('pointerup', (e) => {
  if (liftFinger(e)) { endTouch(e); return; }
  cancelLockHold();
  if (resizing) { resizing = false; relayout(); return; }
  endTouch(e);
  if (tripleTap.up(...norm(e), e.timeStamp)) { doubleTap.held = false; setGuiHidden(!guiHidden()); return; }
  // a double tap (Pose tracker: training on or off) waits to see that it isn't a triple tap
  if (doubleTap.held) { doubleTap.held = false; onDoubleTap(); return; }
  if (tripleTap.taps === 2) doubleTap.timer = setTimeout(() => { doubleTap.timer = null; onDoubleTap(); }, tripleTap.maxGap);
});
const doubleTap = { timer: null, held: false };
function onDoubleTap() {
  if (state.setup.tracker.type === 'pose' && view === 'play') setPoseTraining(!state.pose.training);
}
// Mac trackpad pinch: Chrome and Firefox send it as a Control-wheel, Safari as gesture events.
// (On an iPad, Safari's gesture events come from the two fingers above; they only stop page zoom.)
let pinchSettle = null; let pinchStart = null; let lockNoted = 0;
function pinchTo(span) {
  if (view !== 'play') return;
  if (state.setup.layout.lock) {
    if (performance.now() - lockNoted > 3000) { lockNoted = performance.now(); status('The layout is locked 🔒. Hold Shift-click for 3 seconds to unlock it.', 3000); }
    return;
  }
  setSpan(span);
  clearTimeout(pinchSettle); pinchSettle = setTimeout(relayout, 300);
}
surface.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault(); // not the page's zoom
  if (!pinchStart) pinchTo(scaleSpan(state.setup.layout.span, Math.exp(-e.deltaY / 100)));
}, { passive: false });
surface.addEventListener('gesturestart', (e) => {
  e.preventDefault();
  pinchStart = fingers.size ? null : { ...state.setup.layout.span };
});
surface.addEventListener('gesturechange', (e) => {
  e.preventDefault();
  if (!pinchStart || fingers.size) return;
  pinchTo(scaleSpan(pinchStart, e.scale));
});
surface.addEventListener('gestureend', (e) => { e.preventDefault(); pinchStart = null; });
surface.addEventListener('dblclick', async (e) => {
  if (!['color', 'distance'].includes(state.setup.tracker.type) || !state.tracker?.learnAt || !camera.running) return;
  if (!usingWorker() && !state.lastFrame) return;
  const [x, y] = norm(e);
  const codes = await state.tracker.learnAt(state.lastFrame, x, y); // the worker teaches its own last frame
  if (!codes) return;
  state.setup.tracker.params.colorCodes = codes;
  saveLastSetup();
  status(`Color tracker knows ${codes.length} color codes.`);
});
const norm = (e) => { const r = surface.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };

// ---------------------------------------------------------------- render loop

const g = surface.getContext('2d');
let lastTrack = 0;
/** Worker trackers: send each new camera frame (the next once the last is done). */
function sendFrame(t) {
  if (!usingWorker() || !camera.running || state.silent) return;
  const aspect = surface.clientWidth / Math.max(1, surface.clientHeight);
  const { width, height } = frameSize(camera.opts, aspect);
  trackerWorker.submit(camera.video, camera.opts, width, height, t, Boolean(state.setup.tracker.params.showFeatures));
}
const video = camera.video;
if (typeof video.requestVideoFrameCallback === 'function') {
  const onVideoFrame = (t) => { video.requestVideoFrameCallback(onVideoFrame); sendFrame(t); };
  video.requestVideoFrameCallback(onVideoFrame);
}
let lastVideoTime = -1;
function frame(t) {
  requestAnimationFrame(frame);
  // without requestVideoFrameCallback: whenever the video has moved on
  if (typeof video.requestVideoFrameCallback !== 'function' && video.currentTime !== lastVideoTime) { lastVideoTime = video.currentTime; sendFrame(t); }
  if (state.tracker && !usingWorker() && camera.running && !state.silent && t - lastTrack > 33) {
    lastTrack = t;
    const f = camera.grab(t, surface.clientWidth / Math.max(1, surface.clientHeight));
    if (f) {
      state.lastFrame = f;
      trackerResult(state.tracker.process(f), t);
    }
  }
  draw();
}

// AUMI's cursor image (DotView): a colored ellipse with a black edge, and radio-t.png at its
// natural size (64×51 points) in the middle.
const cursorImg = new Image();
cursorImg.src = new URL('img/radio-t.png', document.baseURI).href;

function drawCursor(ctx, x, y, color, size) {
  const r = Math.max(4, size / 2 - 4);
  ctx.beginPath();
  ctx.ellipse(x, y, r, r, 0, 0, Math.PI * 2);
  ctx.fillStyle = color; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = '#000'; ctx.stroke();
  const pose = state.setup.tracker.type === 'pose' && state.pose?.image ? posePicture(state.pose.image) : null;
  if (pose?.complete && pose.naturalWidth) ctx.drawImage(pose, x - 32, y - 32, 64, 64);
  else if (cursorImg.complete && cursorImg.naturalWidth) ctx.drawImage(cursorImg, x - 32, y - 25.5, 64, 51);
}

/** Sound areas: border in the box color, filled with the same color at a quarter of its opacity (AUMI Looks). */
function drawAreas(ctx, W, H, areas, skin, { active = null, showNames = false, loadedFor = () => true } = {}) {
  const c = parseHex(skin.soundArea.edgeColor);
  const rgb = `${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const a of areas) {
    if (a.slot.blank) continue;
    const q = a.quad;
    ctx.beginPath();
    ctx.moveTo(q[0] * W, q[1] * H);
    for (let i = 2; i < q.length; i += 2) ctx.lineTo(q[i] * W, q[i + 1] * H);
    ctx.closePath();
    const on = a === active || (flashes.has(a.index) && performance.now() - flashes.get(a.index) < 140);
    ctx.fillStyle = `rgba(${rgb},${on ? Math.min(1, c.a * 0.75 + 0.15) : c.a * 0.25})`;
    ctx.fill();
    // dashed edge while the sample is not loaded yet: lazy loading made visible
    ctx.setLineDash(loadedFor(a) ? [] : [4, 4]);
    ctx.lineWidth = skin.soundArea.edgeWidth + (on ? 2 : 0);
    ctx.strokeStyle = `rgba(${rgb},${c.a})`;
    ctx.stroke();
    ctx.setLineDash([]);
    if (showNames && a.slot.uiname) {
      ctx.font = `600 ${Math.max(11, Math.min(18, (a.bbox.w * W) / 6))}px system-ui`;
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.fillStyle = '#fff';
      ctx.strokeText(a.slot.uiname, a.center.x * W, a.center.y * H, a.bbox.w * W - 4);
      ctx.fillText(a.slot.uiname, a.center.x * W, a.center.y * H, a.bbox.w * W - 4);
    }
  }
}

/**
 * "Show Spots" / "Show Areas": Motion spots are numbered squares, dark blue when they moved
 * enough to move the cursor, pale when ignored. Color trackers show matching areas paler, with
 * a box around them. Face shows a box around the face.
 */
const areaCanvas = document.createElement('canvas');

/**
 * "Show Poses" (iOS drawPosesInVib / drawFingerprint): the little pictures the Pose tracker
 * compares, at the top right. While training, the live one is first, then the least alike of the recent ones.
 * "No Pose" is on a row of its own, the other poses in rows of 8. Each fades toward white the
 * less it matches, with a red bar for how well it matches and a green tick at the threshold.
 */
const thumbCanvases = new WeakMap();
const liveThumbs = [document.createElement('canvas'), document.createElement('canvas')];
function thumbCanvas(thumb, reuse = null) {
  let c = reuse ?? thumbCanvases.get(thumb);
  if (!c || reuse) {
    c ??= document.createElement('canvas');
    c.width = THUMB_WIDTH; c.height = THUMB_HEIGHT;
    c.getContext('2d').putImageData(new ImageData(thumbnailToRGBA(thumb), THUMB_WIDTH, THUMB_HEIGHT), 0, 0);
    if (!reuse) thumbCanvases.set(thumb, c);
  }
  return c;
}
function drawPoseDebug(ctx, W, H, d) {
  const tw = Math.max(32, Math.min(64, W / 12)); const th = tw * (THUMB_HEIGHT / THUMB_WIDTH); const gap = 3;
  const fourth = (v) => Math.max(0, Math.min(1, v)) ** 4;
  const x0 = Math.max(0, W - 8 * (tw + gap) - gap); // top right: the play buttons are on the left
  const tile = (canvas, col, row, ratio, label) => {
    const x = x0 + gap + col * (tw + gap); const y = gap + row * (th + gap);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(canvas, x, y, tw, th);
    ctx.imageSmoothingEnabled = true;
    const fade = Math.max(0.1, fourth(1 - ratio));
    ctx.fillStyle = `rgba(255,255,255,${1 - fade})`; ctx.fillRect(x, y, tw, th);
    ctx.fillStyle = 'rgb(255,64,64)'; ctx.fillRect(x, y + th - 3, tw * fourth(1 - ratio), 3);
    ctx.fillStyle = 'rgb(0,100,0)'; ctx.fillRect(x + tw * fourth(1 - d.threshold) - 1, y + th - 5, 2, 5);
    if (label) {
      ctx.font = '600 9px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.fillStyle = '#fff';
      ctx.strokeText(label, x + 2, y + 2); ctx.fillText(label, x + 2, y + 2);
    }
  };
  let row = 0;
  if (d.training) {
    if (d.live) tile(thumbCanvas(d.live, liveThumbs[0]), 0, 0, 0, 'live');
    if (d.worst) tile(thumbCanvas(d.worst, liveThumbs[1]), 1, 0, d.worstRatio ?? 1);
    row = 1;
  }
  const thumbs = state.pose.thumbs ?? [];
  thumbs.forEach((t, i) => {
    const ratio = d.ratios?.[i] ?? 1;
    if (i === 0) tile(thumbCanvas(t), 0, row, ratio, 'No Pose');
    else tile(thumbCanvas(t), (i - 1) % 8, row + 1 + Math.floor((i - 1) / 8), ratio, String(i));
  });
}
function drawTrackerDebug(ctx, W, H, d) {
  if (d.pose) { drawPoseDebug(ctx, W, H, d.pose); return; }
  if (d.area) {
    const { hits, width, height } = d.area;
    if (areaCanvas.width !== width || areaCanvas.height !== height) { areaCanvas.width = width; areaCanvas.height = height; }
    const actx = areaCanvas.getContext('2d');
    const img = actx.createImageData(width, height);
    for (const i of hits) { const j = i * 4; img.data[j] = 255; img.data[j + 1] = 255; img.data[j + 2] = 255; img.data[j + 3] = 120; }
    actx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(areaCanvas, 0, 0, W, H);
    ctx.imageSmoothingEnabled = true;
  }
  const box = d.box ?? d.face;
  if (box) { ctx.strokeStyle = 'rgba(30,90,220,.95)'; ctx.lineWidth = 2; ctx.strokeRect(box.x * W, box.y * H, box.w * W, box.h * H); }
  const size = d.size ?? state.lastFrame;
  if (d.spots?.length && size) {
    const sx = W / size.width; const sy = H / size.height;
    ctx.font = '600 9px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    d.spots.forEach((p, i) => {
      const x = p.x * sx; const y = p.y * sy;
      ctx.fillStyle = p.moved ? 'rgba(20,60,200,.9)' : 'rgba(170,200,255,.55)';
      ctx.fillRect(x - 7, y - 6, 14, 12);
      ctx.fillStyle = p.moved ? '#fff' : 'rgba(0,0,60,.8)';
      ctx.fillText(String(i + 1), x, y + 0.5);
    });
  }
}

function draw() {
  if ($('#view-play').hidden) return;
  const dpr = devicePixelRatio || 1;
  const W = surface.clientWidth; const H = surface.clientHeight;
  if (surface.width !== Math.round(W * dpr) || surface.height !== Math.round(H * dpr)) { surface.width = Math.round(W * dpr); surface.height = Math.round(H * dpr); }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const skin = state.setup.skin;
  // the camera picture, through the same transform the trackers see; or AUMI's background color
  const showVideo = camera.running && !state.setup.camera.hideVideo && state.setup.tracker.type !== 'pointer';
  if (!showVideo || !camera.render(g, W, H)) { g.fillStyle = withAlpha(skin.background.color, 1); g.fillRect(0, 0, W, H); }

  drawAreas(g, W, H, state.areas, skin, {
    active: state.activeArea,
    showNames: state.setup.layout.showNames,
    loadedFor: (a) => { const e = state.inst?.pool.find((p) => p.id === a.slot.sources[0]); return !e || e.src?.silence || cache.has(e.src); },
  });

  if (state.setup.tracker.params.showFeatures && state.debug && !state.silent) drawTrackerDebug(g, W, H, state.debug);

  if (state.cursor.visible) drawCursor(g, state.cursor.x * W, state.cursor.y * H, skin.cursor.color, skin.cursor.size);
}

// ---------------------------------------------------------------- tab bar & views

const VIEWS = ['setup', 'play', 'help'];
let view = 'play';

function buildTabBar() {
  const bar = $('#tabbar');
  for (const id of VIEWS) {
    const b = controls.button(`tab.${id}`, () => selectView(id));
    b.id = `tab-${id}`;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-controls', `view-${id}`);
    bar.append(b);
  }
  bar.addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    const next = VIEWS[(VIEWS.indexOf(view) + d + VIEWS.length) % VIEWS.length];
    selectView(next); $(`#tab-${next}`).focus();
  });
}

function selectView(id) {
  closeScreen({ focus: false });
  view = id;
  for (const v of VIEWS) {
    $(`#view-${v}`).hidden = v !== id;
    $(`#tab-${v}`).setAttribute('aria-selected', String(v === id));
    $(`#tab-${v}`).tabIndex = v === id ? 0 : -1;
  }
  if (id !== 'play') engine.panic();
  if (id === 'help') renderHelp($('#help-search').value);
  if (id === 'setup') refreshSetupView();
}

// ---------------------------------------------------------------- play screen buttons

const PLAY_BUTTONS = ['looks', 'instruments', 'sounds', 'camera', 'timing'];
const playButtons = {};
function buildPlayButtons() {
  const nav = $('#playbuttons');
  for (const id of PLAY_BUTTONS) nav.append(playButtons[id] = controls.button(`play.${id}`, () => openScreen(id)));
  nav.append(playButtons.silence = buildSilenceButton());
  nav.append(playButtons.reset = controls.button('reset', () => loadDefaultSetup(), { className: 'danger reset' }));
}

/** Sound Order is only offered for instruments whose sounds can be reordered (AUMI instructions). */
function updatePlayButtons() {
  const inst = state.inst;
  playButtons.sounds.hidden = !inst || inst.scalable || inst.kind === 'midi';
  syncSilenceLabel();
  syncLooksLabel();
  syncInstrumentsLabel();
}

/** The Instruments button names the instrument playing now, under its title. */
function syncInstrumentsLabel() {
  const b = playButtons.instruments;
  if (!b) return;
  let sub = b.querySelector('.ctl-sub');
  if (!sub) { sub = el('span', { className: 'ctl-sub' }); b.append(sub); b.classList.add('has-sub'); }
  const name = state.inst ? localized(state.inst.metadata.uinames) || state.inst.metadata.name : '';
  sub.textContent = name;
  sub.title = name;
  if (name) b.setAttribute('aria-description', `Now: ${name}`); else b.removeAttribute('aria-description');
}

// The big red SILENCE button is a toggle, as in AUMI iOS: a tap silences everything, clears
// waiting notes and stops the trackers (even loops stop); it then reads RESUME, and a tap plays
// again. With a MIDI instrument it reads CLEAR MIDI and also stops stuck MIDI notes.
function buildSilenceButton() {
  return controls.button('panic', () => toggleSilence(), { className: 'danger silence' });
}
function toggleSilence() { setSilent(!state.silent); }
function setSilent(on) {
  state.silent = on;
  if (state.pose?.training) setPoseTraining(false); // iOS: SILENCE ends training
  // SILENCE: stop every sound, MIDI all notes off on every port, patterns start again from the
  // beginning and the Memory loop is emptied
  if (on) { engine.panic(); midi.allNotesOff(); scheduler.clear({ memory: true }); flashes.clear(); if (state.activeArea) state.activeArea = null; } else engine.resumeLoops();
  syncSilenceLabel();
}
function syncSilenceLabel() {
  const b = playButtons.silence;
  if (!b) return;
  b.querySelector('.ctl-title').textContent = state.silent ? 'RESUME' : state.inst?.kind === 'midi' ? 'CLEAR MIDI' : 'SILENCE';
  b.setAttribute('aria-pressed', String(Boolean(state.silent)));
}

// ---------------------------------------------------------------- full screens
// Each screen is built fresh when opened from the current setup (AUMI's viewWillAppear/synchUI)
// and may return hooks: rebuilt() after the instrument changes, cameraChanged().

let screen = null; // { id, el, ...hooks }
const SCREENS = {
  looks: { title: 'Looks', build: buildLooks },
  instruments: { title: 'Instruments', build: buildInstruments },
  sounds: { title: 'Sound Order', build: buildSounds },
  camera: { title: 'Video Camera and Trackers', build: buildCamera },
  timing: { title: 'Timing and Chords', build: buildTiming },
  more: { title: 'More AUMI Instruments', build: buildMore, parent: 'instruments' },
};

function openScreen(id) {
  closeScreen({ focus: false });
  const def = SCREENS[id];
  const titleId = `screen-${id}-title`;
  const done = controls.button('screen.done', () => closeScreen(), { className: 'done' });
  const body = el('div', { className: 'scroll' });
  const sec = el('section', { className: 'screen', id: `screen-${id}` },
    el('header', { className: 'bar' }, el('h1', { id: titleId, textContent: def.title }), done), body);
  sec.setAttribute('role', 'dialog');
  sec.setAttribute('aria-modal', 'true');
  sec.setAttribute('aria-labelledby', titleId);
  const hooks = def.build(body) ?? {};
  $('#screens').append(sec);
  screen = { id, el: sec, ...hooks };
  done.focus();
}

function closeScreen({ focus = true } = {}) {
  if (!screen) return;
  const { id } = screen;
  screen.closed?.();
  screen = null;
  $('#screens').replaceChildren();
  saveLastSetup();
  if (SCREENS[id]?.parent) { openScreen(SCREENS[id].parent); return; } // More → back to Instruments
  if (focus) $(`#playbuttons [data-control-id="play.${id}"]`)?.focus();
}

/** Re-render whatever shows setup values (after a setup is applied). */
function refreshUI() {
  if (screen) openScreen(screen.id);
  refreshSetupView();
}

const saveLastSetup = () => prefsStore.put('lastSetup', state.setup).catch(() => {});
const relayout = () => { rebuild(); saveLastSetup(); };
const pct = (v) => `${Math.round(v * 100)}%`;
const cols = (...c) => el('div', { className: 'cols' }, ...c.map((kids) => el('div', { className: 'col' }, ...kids)));

// ---- Looks: layout, spacing, and colors/sizes of cursor, boxes and background
// (ColoringViewController + PickAFewColorsView)

let looksTarget = 'cursor';
const MIN_CURSOR = 70; const RANGE_CURSOR = 230; // DotView SMALLEST/BIGGEST_DOTVIEW_SIZE

function buildLooks(body) {
  const s = state.setup; const sk = s.skin;
  const colorOf = () => ({ cursor: sk.cursor.color, boxes: sk.soundArea.edgeColor, background: sk.background.color })[looksTarget];
  const setColorOf = (c) => {
    if (looksTarget === 'cursor') sk.cursor.color = c;
    else if (looksTarget === 'boxes') sk.soundArea.edgeColor = c;
    else sk.background.color = withAlpha(c, 1);
  };

  const preview = el('canvas');
  const previewBox = el('div', { className: 'looks-preview' }, preview);
  previewBox.setAttribute('aria-hidden', 'true');
  const info = el('div', { className: 'looks-info' });
  info.setAttribute('aria-live', 'polite');

  const target = segmented(controls, 'looks.target', [
    { value: 'cursor', label: 'Cursor' }, { value: 'boxes', label: 'Boxes' }, { value: 'background', label: 'Backgr.' },
  ], looksTarget, (v) => { looksTarget = v; sync(); });

  const picker = new ColorPicker({ label: 'Colors', onPick: (hex) => { setColorOf(withColor(colorOf(), hex)); sync(); } });
  const pickerField = controls.field('looks.color', picker.el);
  pickerField.classList.add('stack');

  const opacity = slider(controls, 'looks.opacity', {
    min: 0, max: 1, step: 0.01, value: 1, fmt: (v) => pct(0.25 + 0.75 * v),
    onInput: (v) => { setColorOf(withAlpha(colorOf(), 0.25 + 0.75 * v)); sync({ sliders: false }); },
  });
  const size = slider(controls, 'looks.size', {
    min: 0, max: 1, step: 0.005, value: 0, fmt: (v) => (looksTarget === 'cursor' ? `${Math.round(MIN_CURSOR + v * RANGE_CURSOR)}` : looksTarget === 'boxes' ? `${Math.round(1 + v * 19)}` : '—'),
    onInput: (v) => {
      if (looksTarget === 'cursor') sk.cursor.size = Math.round(MIN_CURSOR + v * RANGE_CURSOR);
      else if (looksTarget === 'boxes') sk.soundArea.edgeWidth = Math.round(1 + v * 19);
      sync({ sliders: false });
    },
  });

  const layoutImg = { vertical: './img/layout-horiz.png', horizontal: './img/layout-vert.png', grid: './img/layout-grid.png', circle: './img/layout-circle.png' };
  const layout = segmented(controls, 'layout.macro', LAYOUT_MACROS.map((m) => ({ value: m.id, icon: layoutImg[m.id] ?? m.icon, alt: m.title })),
    s.layout.macro, (v) => { s.layout.macro = v; relayout(); drawPreview(); });
  const reverse = controls.button('layout.reverse', () => { s.layout.reverse = !s.layout.reverse; syncReverse(); relayout(); }, { className: 'reverse-btn' });
  const syncReverse = () => {
    reverse.setAttribute('aria-pressed', String(s.layout.reverse));
    reverse.querySelector('.ctl-img')?.style.setProperty('--img', `url("${new URL(s.layout.reverse ? 'img/layout-backward.png' : 'img/layout-forward.png', document.baseURI).href}")`);
  };
  syncReverse();
  const layoutRow = el('div', { className: 'row' }, layout, reverse);

  const gap = slider(controls, 'layout.gap', { min: 0, max: 0.5, step: 0.01, value: s.layout.gap ?? 0.05, fmt: pct, onInput: (v) => { s.layout.gap = v; relayout(); drawPreview(); } });
  const spanW = slider(controls, 'layout.spanW', { min: 0.1, max: 1, step: 0.01, value: s.layout.span.w, fmt: pct, onInput: (v) => { s.layout.span.w = v; relayout(); } });
  const spanH = slider(controls, 'layout.spanH', { min: 0.1, max: 1, step: 0.01, value: s.layout.span.h, fmt: pct, onInput: (v) => { s.layout.span.h = v; relayout(); } });
  const lock = toggle(controls, 'layout.lock', s.layout.lock, (v) => { s.layout.lock = v; saveLastSetup(); syncLooksLabel(); });
  looksLockSwitch = lock; // kept in step when a gesture locks or unlocks
  const video = toggle(controls, 'looks.video', !s.camera.hideVideo, (v) => { s.camera.hideVideo = !v; });
  const names = toggle(controls, 'layout.names', s.layout.showNames, (v) => { s.layout.showNames = v; drawPreview(); });

  function sync({ sliders = true } = {}) {
    const c = colorOf();
    if (sliders) {
      opacity.set(Math.max(0, Math.min(1, (parseHex(c).a - 0.25) / 0.75)));
      size.set(looksTarget === 'cursor' ? (sk.cursor.size - MIN_CURSOR) / RANGE_CURSOR : looksTarget === 'boxes' ? (sk.soundArea.edgeWidth - 1) / 19 : 0);
    }
    opacity.input.disabled = looksTarget === 'background';
    size.input.disabled = looksTarget === 'background';
    info.textContent = looksTarget === 'cursor' ? `CURSOR: ${sk.cursor.size}` : looksTarget === 'boxes' ? `BORDER: ${sk.soundArea.edgeWidth}` : 'BACKGROUND';
    picker.markNearest(c);
    drawPreview();
  }

  // a small play screen: background, a few sound areas with the current layout, and the cursor
  function drawPreview() {
    const dpr = devicePixelRatio || 1;
    const W = preview.clientWidth || 360; const H = preview.clientHeight || 150;
    preview.width = W * dpr; preview.height = H * dpr;
    const ctx = preview.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const bw = W * 0.62;
    ctx.fillStyle = withAlpha(sk.background.color, 1);
    ctx.fillRect(0, 0, bw * 0.45, H); // background swatch; the rest shows the checkerboard
    const n = 5;
    const fake = { kind: 'sampler', pool: [] };
    const slots = Array.from({ length: n }, (_, i) => ({ uiname: midiNoteName(60 + i * 2), sources: [], blank: false }));
    const areas = buildAreas(slots, { ...s, layout: { ...s.layout, span: { w: 0.94, h: 0.86 } } }, fake);
    ctx.save(); ctx.translate(4, 0);
    drawAreas(ctx, bw - 8, H, areas, sk, { active: areas[2], showNames: s.layout.showNames });
    ctx.restore();
    const cs = Math.min(sk.cursor.size * 0.6, H - 8);
    ctx.save(); ctx.translate(bw + (W - bw) / 2, H / 2); ctx.scale(cs / sk.cursor.size, cs / sk.cursor.size);
    drawCursor(ctx, 0, 0, sk.cursor.color, sk.cursor.size);
    ctx.restore();
  }

  body.append(cols(
    [previewBox, target, info, pickerField, opacity, size],
    [layoutRow, gap, names, lock, video, spanW, spanH],
  ));
  requestAnimationFrame(() => sync());
  return { closed: () => { looksLockSwitch = null; rebuild(); } };
}

// ---- Instruments (ConfigViewiPad)

let instList; let cacheInfo;
function initInstrumentList() {
  const typeIcon = (i) => DIT_ICONS[DITS.indexOf(i.dit)] ?? '';
  instList = new SearchSortList({
    label: 'Instruments',
    key: (i) => i.id,
    searchFields: (i) => [i.metadata.name, localized(i.metadata.description), i.dit, ...(i.metadata.tags ?? [])],
    sorts: [
      { id: 'type', title: 'Type', compare: (a, b) => DITS.indexOf(a.dit.replace('user-', '')) - DITS.indexOf(b.dit.replace('user-', '')) || byOrderThenName(a, b) },
      { id: 'order', title: 'AUMI order', compare: byOrderThenName },
      { id: 'name', title: 'Name', compare: (a, b) => a.metadata.name.localeCompare(b.metadata.name) },
      { id: 'size', title: 'Number of sounds', compare: (a, b) => a.count - b.count },
    ],
    // toggle chips (none pressed = every instrument): AUMI's types on one row, your own on the next.
    // Relative (⇔) is a tracker now (Camera and Trackers), not a kind of instrument, so it has no
    // chip; MIDI has its own choice above the list. Imported user-relative instruments are still
    // listed (with no chip pressed) and play like the others.
    filters: DITS.filter((d) => !['relative', 'user-relative', 'midi'].includes(d)).map((d) => ({
      id: d,
      row: d.startsWith('user-') ? 'your instruments' : 'AUMI instruments',
      title: `${DIT_ICONS[DITS.indexOf(d)]} ${d.replace('user-', 'user ')}`,
      test: (i) => i.dit === d,
    })),
    // AUMI iOS rows: "icon name" (the icon from instrumentslist.plist), type underneath
    render: (i) => el('div', { className: 'item' },
      el('span', { className: 'ic', textContent: i.metadata.icon || typeIcon(i) }),
      el('span', {}, el('div', { className: 'nm', textContent: localized(i.metadata.uinames) || i.metadata.name }),
        el('div', { className: 'sub', textContent: `${typeIcon(i)} ${i.dit}${i.user ? ' · yours' : ''}${localized(i.metadata.description) ? ` · ${localized(i.metadata.description)}` : ''}` })),
      el('span', { className: 'meta', textContent: `${i.count}` })),
    onSelect: (i) => selectInstrument(i),
  });
  instList.setItems(listInstruments());
  cacheInfo = el('div', { className: 'log' });
  const update = () => { const s = cache.summary(); cacheInfo.textContent = `💾 ${s.entries} sounds in memory (${s.mb} MB) · ${s.loading} loading · ${s.queued} queued · ${s.hits} hits / ${s.misses} loads`; };
  cache.onChange(() => { clearTimeout(update.t); update.t = setTimeout(update, 100); });
  update();
}

function buildInstruments(body) {
  const s = state.setup;
  const opts = () => engine.setOptions({
    volume: s.sound.volume, polyphony: s.timing.polyphony, cutoffTime: s.timing.cutoffTime,
    useVelocity: s.sound.useVelocity, lowVelocity: s.sound.lowVelocity, highVelocity: s.sound.highVelocity,
  });
  if (state.entry) instList.setSelected(state.entry.id);
  const listField = controls.field('inst.list', instList.el);
  listField.classList.add('stack');

  const importInput = el('input', { type: 'file', multiple: true, hidden: true, accept: '.aumiinst,.zip,.tgz,.gz,.tar,.sfz,.sf2,.exs,audio/*' });
  importInput.addEventListener('change', () => { importFiles(importInput.files); importInput.value = ''; });
  const folderInput = el('input', { type: 'file', multiple: true, hidden: true, webkitdirectory: true });
  folderInput.addEventListener('change', () => { importFiles(folderInput.files); folderInput.value = ''; });
  const del = controls.button('inst.delete', () => {
    const e = state.entry;
    if (e?.instrument && !e.derived && confirm(`Delete "${e.metadata.name}" and its sounds from this browser?`)) deleteInstrument(e);
  }, { className: 'danger' });
  const syncDelete = () => { del.disabled = !(state.entry?.instrument && !state.entry.derived); };
  syncDelete();
  // melodic instruments: base note and scale (AUMI's picker columns)
  const scale = select(controls, 'scale.name', SCALES.map((x) => [x.name, x.name + (x.modal ? ' (mode)' : '')]), s.scale.name, (v) => { s.scale.name = v; relayout(); countField.sync(); });
  const base = select(controls, 'scale.base', Array.from({ length: 61 }, (_, i) => [36 + i, `${midiNoteName(36 + i)} (${36 + i})`]), s.scale.baseNote, (v) => { s.scale.baseNote = Number(v); relayout(); countField.sync(); });
  const countField = noteCountField();
  const syncScale = () => { scale.input.disabled = !state.inst?.scalable; base.input.disabled = !state.inst?.scalable; };
  syncScale();

  // Sounds (the instrument list) or MIDI (the one MIDI instrument: no list, no sounds to load)
  const isMidi = () => state.inst?.kind === 'midi';
  const source = segmented(controls, 'inst.source', [
    { value: 'sounds', label: '🎹 Sounds', alt: 'Play an instrument\'s sounds' },
    { value: 'midi', label: '🎛 MIDI', alt: 'Play MIDI notes on MIDI devices and apps' },
  ], isMidi() ? 'midi' : 'sounds', (v) => {
    if ((v === 'midi') === isMidi()) return;
    const entry = v === 'midi' ? allInstruments().find((i) => i.kind === 'midi')
      : lastSoundEntry ?? listInstruments().find((i) => i.metadata.name === 'Piano') ?? listInstruments()[0];
    if (entry) selectInstrument(entry);
  });
  const instRow = el('div', { className: 'row' }, controls.button('inst.more', () => openScreen('more')),
    controls.button('inst.import', () => importInput.click()),
    controls.button('inst.importFolder', () => folderInput.click()), del);
  const cutoff = slider(controls, 'timing.cutoff', { min: 0, max: 3, step: 0.05, value: s.timing.cutoffTime, fmt: (v) => (v ? `${v.toFixed(2)}s` : 'off'), onInput: (v) => { s.timing.cutoffTime = v; opts(); } });
  const cacheRow = el('div', { className: 'row' }, controls.button('cache.clear', async () => { await clearDiskCache(); status('Disk cache cleared.'); }));
  const midiOnly = midiFields();
  const soundsOnly = [listField, instRow, cutoff, cacheInfo, cacheRow];
  const syncSource = () => {
    const m = isMidi();
    source.set(m ? 'midi' : 'sounds');
    for (const e of soundsOnly) e.hidden = m;
    for (const e of midiOnly) e.hidden = !m;
  };

  body.append(cols(
    [source, listField, instRow, importInput, folderInput,
    countField, scale, base,
    toggle(controls, 'layout.names', s.layout.showNames, (v) => { s.layout.showNames = v; saveLastSetup(); })],
    [
      slider(controls, 'sound.volume', { min: 0, max: 2, step: 0.01, value: s.sound.volume, fmt: pct, onInput: (v) => { s.sound.volume = v; opts(); if (state.inst?.kind === 'midi' && engine.midiOn) midi.volume(Math.min(1, v)); } }),
      cutoff,
      segmented(controls, 'timing.polyphony', [
        { value: 'poly', label: '♫♫', alt: 'Poly: sounds overlap' }, { value: 'mono', label: '♪', alt: 'Mono: one sound at a time' },
        { value: 'splice', label: '|♪|', alt: 'Splice: one at a time, each plays to its end; then the last one chosen' },
      ], s.timing.polyphony, (v) => { s.timing.polyphony = v; opts(); }),
      toggle(controls, 'sound.velocity', s.sound.useVelocity, (v) => { s.sound.useVelocity = v; opts(); }),
      slider(controls, 'sound.lowVelocity', { min: 0, max: 1, step: 0.01, value: s.sound.lowVelocity, fmt: pct, onInput: (v) => { s.sound.lowVelocity = v; opts(); } }),
      slider(controls, 'sound.highVelocity', { min: 0, max: 1, step: 0.01, value: s.sound.highVelocity, fmt: pct, onInput: (v) => { s.sound.highVelocity = v; opts(); } }),
      ...midiOnly,
      cacheInfo,
      cacheRow,
    ],
  ));
  syncSource();
  return { rebuilt: () => { instList.setSelected(state.entry?.id); syncDelete(); syncScale(); countField.sync(); syncSource(); } };
}

/** MIDI settings (AUMI iOS MIDIConfigViewController) and the list of MIDI ports. */
function midiFields() {
  const s = state.setup;
  const list = el('div', { className: 'midi-ports' });
  const note = el('div', { className: 'log' });
  const sync = () => {
    list.replaceChildren(...midi.ports().map((p) => {
      const cb = el('input', { type: 'checkbox', checked: p.enabled });
      cb.addEventListener('change', () => midi.setEnabled(p.key, cb.checked));
      return el('label', { className: 'midi-port' }, cb, el('span', { textContent: p.name }),
        p.manufacturer ? el('span', { className: 'sub', textContent: p.manufacturer }) : '');
    }));
    note.textContent = !midi.supported ? 'This browser has no Web MIDI: use Chrome or Edge for MIDI. The MIDI instrument plays a tone.'
      : midi.error ?? (!midi.connected ? 'Not connected yet: choose the MIDI instrument, or press Refresh.'
        : midi.outputs.length ? `MIDI goes to ${midi.targets.length} of ${midi.outputs.length} port${midi.outputs.length === 1 ? '' : 's'}.`
          : 'No MIDI ports found. Connect a device or start a MIDI app, then press Refresh.');
  };
  midiView = { sync };
  sync();
  const refresh = controls.button('midi.refresh', async () => {
    const was = midi.connected;
    await midi.connect();
    sync();
    if (!was && midi.connected && state.inst?.kind === 'midi') midiHello();
  });
  refresh.disabled = !midi.supported;
  const panic = controls.button('midi.panic', () => midi.allNotesOff(), { className: 'danger' });
  const ports = controls.field('midi.ports', el('div', {}, list, note, el('div', { className: 'row' }, refresh, panic)));
  ports.classList.add('stack');
  // a program change, then middle C so you can hear it (AUMI playMIDIExample)
  const pick = async () => {
    if (!engine.sendMidi) return;
    if (!midi.connected) await midi.connect();
    if (!engine.midiOn) return;
    midi.program(s.midi.program);
    midi.noteOn(60, 0.75); midi.noteOff(60, 0.8);
  };
  return [
    toggle(controls, 'midi.send', engine.sendMidi, (v) => {
      if (!v) midi.allNotesOff();
      engine.sendMidi = v; midiPrefs.send = v; saveMidiPrefs();
      if (v) startMidi();
    }),
    slider(controls, 'midi.channel', { min: 1, max: 16, step: 1, value: (s.midi.channel ?? 0) + 1, fmt: (v) => `${v}`,
      onInput: (v) => { midi.releaseAll(); s.midi.channel = v - 1; midi.setChannel(v - 1); saveLastSetup(); } }),
    slider(controls, 'midi.offDelay', { min: 0, max: 2, step: 0.1, value: s.midi.offDelay ?? 0.2, fmt: (v) => `${v.toFixed(1)}s`,
      onInput: (v) => { s.midi.offDelay = v; engine.midiOffDelay = v; saveLastSetup(); } }),
    select(controls, 'midi.program', GM_PROGRAMS.map((_, i) => [i, gmProgramLabel(i)]), s.midi.program ?? 0, (v) => { s.midi.program = Number(v); saveLastSetup(); pick(); }),
    ports,
  ];
}

// ---- Sounds (SOViewController): number of notes, scale, sound order

/** Number of sounds: < slider > #n (on both the Instruments and Sound Order screens). */
function noteCountField() {
  const s = state.setup;
  const out = el('output');
  const range = el('input', { type: 'range', min: 1, max: 64, step: 1, value: s.scale.maxNotes });
  // the top of the slider is the instrument's own number of notes; "All" sets it
  const all = el('button', { type: 'button', className: 'ctl' });
  const top = () => maxNotesFor(state.inst, s);
  const show = () => {
    const max = top();
    range.max = String(max);
    range.value = String(Math.min(max, s.scale.maxNotes));
    out.textContent = `#${Math.min(max, s.scale.maxNotes)}`;
    range.setAttribute('aria-valuetext', `${Math.min(max, s.scale.maxNotes)} notes`);
    all.textContent = `All ${max}`;
    all.setAttribute('aria-label', `All ${max} notes of this instrument`);
    all.setAttribute('aria-pressed', String(s.scale.maxNotes >= max));
  };
  const setCount = (n) => { s.scale.maxNotes = Math.max(1, Math.min(top(), n)); show(); relayout(); };
  all.addEventListener('click', () => setCount(top()));
  range.addEventListener('input', () => setCount(Number(range.value)));
  const less = el('button', { type: 'button', className: 'ctl', textContent: '<' }); less.setAttribute('aria-label', 'One fewer sound');
  const more = el('button', { type: 'button', className: 'ctl', textContent: '>' }); more.setAttribute('aria-label', 'One more sound');
  less.addEventListener('click', () => setCount(s.scale.maxNotes - 1));
  more.addEventListener('click', () => setCount(s.scale.maxNotes + 1));
  range.style.flex = '1';
  show();
  const field = controls.field('scale.count', el('div', { className: 'row' }, less, range, more, out, all));
  field.sync = show; // after the instrument changes
  field.setCount = setCount;
  return field;
}

function buildSounds(body) {
  const s = state.setup;
  const original = [...s.instrument.assignment];
  let sel = -1;

  const count = noteCountField();

  const list = el('ul', { className: 'order-list' });
  list.setAttribute('role', 'listbox');
  const orderNote = el('div', { className: 'note' });
  const names = () => (state.inst ? orderedPool(state.inst, s.instrument.assignment).map((p) => p.name) : []);
  const commit = (arr) => { s.instrument.assignment = arr; relayout(); renderOrder(); };
  const btn = (id, fn) => controls.button(id, () => { fn(); list.querySelector('[aria-selected="true"]')?.focus(); });
  const buttons = el('div', { className: 'row' },
    btn('order.clear', () => { sel = -1; commit([]); }),
    btn('order.restore', () => commit([...original])),
    btn('order.silence', () => { const a = names(); const at = sel < 0 ? a.length : sel; a.splice(at, 0, 'Silence'); sel = at; commit(a); }),
    btn('order.remove', () => { const a = names(); if (a[sel] === 'Silence' || a.indexOf(a[sel]) !== a.lastIndexOf(a[sel])) { a.splice(sel, 1); sel = Math.min(sel, a.length - 1); commit(a); } }),
    btn('order.duplicate', () => { const a = names(); if (sel >= 0) { a.splice(sel + 1, 0, a[sel]); sel += 1; commit(a); } }),
    btn('order.scramble', () => { sel = -1; commit(scrambleOrder(names())); }),
    btn('order.up', () => { const a = names(); if (sel > 0) { [a[sel - 1], a[sel]] = [a[sel], a[sel - 1]]; sel -= 1; commit(a); } }),
    btn('order.down', () => { const a = names(); if (sel >= 0 && sel < a.length - 1) { [a[sel + 1], a[sel]] = [a[sel], a[sel + 1]]; sel += 1; commit(a); } }));

  function renderOrder() {
    count.sync(); // copies and silences change how many notes there are
    const inst = state.inst;
    // melodic instruments too, as in AUMI iOS (not multisample instruments, whose sounds cover key ranges)
    const orderable = inst && inst.kind !== 'midi' && !(inst.scalable && isMultisample(inst));
    list.hidden = !orderable; buttons.hidden = !orderable; pattern.hidden = !orderable;
    orderNote.textContent = !inst ? '' : orderable
      ? (inst.scalable
        ? `${inst.metadata.icon} ${inst.metadata.name} is melodic: the scale and base note pick places in this list (the lowest note is place 1), so reordering changes which sound each note plays.`
        : `${inst.metadata.icon} ${inst.metadata.name}: the first ${Math.min(s.scale.maxNotes, names().length)} are on the screen.`)
      : `${inst.metadata.icon} ${inst.metadata.name} is ${inst.scalable ? 'melodic, made of samples that each cover several keys; its order is fixed.' : `a ${inst.kind} instrument; its order is fixed.`}`;
    if (!orderable) return;
    list.replaceChildren(...names().map((n, i) => {
      const li = el('li', {}, el('span', { className: 'n', textContent: `${i + 1}` }), el('span', { className: n === 'Silence' ? 'silence' : '', textContent: n }));
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === sel));
      li.tabIndex = i === sel || (sel < 0 && i === 0) ? 0 : -1;
      if (i >= s.scale.maxNotes) li.style.opacity = '.5';
      li.addEventListener('click', () => { sel = i; renderOrder(); list.children[i]?.focus(); });
      li.addEventListener('keydown', (e) => {
        const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (d) { e.preventDefault(); sel = Math.max(0, Math.min(names().length - 1, (sel < 0 ? 0 : sel) + d)); renderOrder(); list.children[sel]?.focus(); }
      });
      return li;
    }));
  }
  // AUMI's pattern field: pick sounds by place, e.g. "1 3 5 6 8 10 12 *12" or a preset name
  const patternInput = el('input', { type: 'text', placeholder: 'ionian, jminor, space, pelog, or 1 3 5 *12' });
  const applyPattern = () => {
    const a = patternOrder(names(), patternInput.value);
    if (!a) { status('That pattern picks no sounds.'); return; }
    sel = -1; commit(a);
    // AUMI: the pattern's length becomes the number of notes (through the count field, so it shows)
    count.setCount(a.length);
  };
  patternInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') applyPattern(); });
  const pattern = el('div', { className: 'row' }, controls.label('order.pattern', patternInput), btn('order.patternize', applyPattern));
  const orderField = controls.field('order.list', el('div', { className: 'col' }, orderNote, list, buttons, pattern));
  orderField.classList.add('stack');
  body.append(cols([count, orderField]));
  renderOrder();
  return { rebuilt: renderOrder };
}

// ---- Video Camera and Trackers (VideoOptionsViewController)
// Camera settings first, then the tracker, showing only the settings that tracker uses.

function buildCamera(body) {
  const s = state.setup; const c = s.camera; const p = s.tracker.params;
  const cam = () => { applyCamera(); saveLastSetup(); };

  // source: front, back, any other camera the browser lists, or a test video file
  const fileInput = el('input', { type: 'file', accept: 'video/*', hidden: true });
  const source = select(controls, 'camera.source', [['user', 'Front camera'], ['environment', 'Back camera'], ['file', 'Video file…']],
    c.deviceId || c.facing, (v) => chooseSource(v));
  const listDevices = async () => {
    const devs = await Camera.listCameras();
    const sel = source.input;
    for (const o of [...sel.options]) if (o.dataset.device) o.remove();
    const fileOpt = sel.querySelector('option[value="file"]');
    for (const d of devs) { const o = new Option(d.label, d.id); o.dataset.device = '1'; sel.insertBefore(o, fileOpt); }
    sel.value = camera.source?.kind === 'file' ? 'file' : (c.deviceId || c.facing);
  };
  async function chooseSource(v) {
    if (v === 'file') { fileInput.click(); return; }
    if (v === 'user' || v === 'environment') { c.facing = v; c.deviceId = ''; c.label = ''; c.mirror = v === 'user'; mirror.set(c.mirror); } else {
      c.deviceId = v;
      try { c.label = (await Camera.listCameras()).find((d) => d.id === v)?.label ?? ''; } catch { c.label = ''; } // saved for other devices
    }
    cam();
    await startCamera();
    listDevices();
  }
  fileInput.addEventListener('change', async () => {
    if (!fileInput.files[0]) { source.set(c.deviceId || c.facing); return; }
    await camera.startFile(fileInput.files[0]);
    c.mirror = false; mirror.set(false); cam();
    if (s.tracker.type === 'pointer') setTrackerUI('motion');
    cameraChanged();
  });
  const camBtn = controls.button('camera.start', async () => { if (camera.running) camera.stop(); else await startCamera(); cameraChanged(); listDevices(); });

  const hide = toggle(controls, 'camera.hideVideo', c.hideVideo, (v) => { c.hideVideo = v; saveLastSetup(); });
  const resolution = segmented(controls, 'camera.resolution', RESOLUTIONS.map((r) => ({ value: String(r.id), label: r.label })), String(c.preset),
    async (v) => { c.preset = Number(v); cam(); if (camera.running && camera.source?.kind === 'camera') await startCamera(); }, { small: true });
  const zoom = slider(controls, 'camera.zoom', { min: 1, max: 4, step: 0.1, value: c.zoom, fmt: (v) => `${v.toFixed(1)}×`, onInput: (v) => { c.zoom = v; cam(); } });
  const rotate = segmented(controls, 'camera.rotate', [0, 90, 180, 270].map((d) => ({ value: String(d), label: `${d}°`, alt: `Rotate ${d} degrees` })), String(c.rotate ?? 0),
    (v) => { c.rotate = Number(v); cam(); }, { small: true });
  const mirror = toggle(controls, 'camera.mirror', c.mirror, (v) => { c.mirror = v; cam(); });
  const brightness = slider(controls, 'camera.brightness', { min: 0.3, max: 2, step: 0.05, value: c.brightness ?? 1, fmt: pct, onInput: (v) => { c.brightness = v; cam(); } });
  const contrast = slider(controls, 'camera.contrast', { min: 0.3, max: 3, step: 0.05, value: c.contrast ?? 1, fmt: pct, onInput: (v) => { c.contrast = v; cam(); } });

  // tracker + its own settings
  const spotsBtn = controls.button('tracker.showFeatures', () => { p.showFeatures = !p.showFeatures; syncSpots(); saveLastSetup(); });
  const syncSpots = () => {
    const area = ['color', 'distance'].includes(s.tracker.type);
    spotsBtn.querySelector('.ctl-title').textContent = `${p.showFeatures ? 'Hide' : 'Show'} ${area ? 'Areas' : s.tracker.type === 'pose' ? 'Poses' : 'Spots'}`;
    spotsBtn.setAttribute('aria-pressed', String(Boolean(p.showFeatures)));
    spotsBtn.hidden = s.tracker.type === 'pointer';
  };
  const tracker = segmented(controls, 'tracker.type', TRACKER_INFO.map((t) => ({ value: t.id, icon: t.icon, label: t.title, alt: t.alt })),
    s.tracker.type, (v) => setTrackerUI(v));
  const R = TRACKER_RANGES;
  let poseTrainSync = null;
  const optionFields = {
    multiplier: () => slider(controls, 'tracker.multiplier', { ...R.multiplier, value: c.multiplier, fmt: (v) => `${v.toFixed(1)}×`, onInput: (v) => { c.multiplier = v; configureTracker(); } }),
    smoothing: () => slider(controls, 'tracker.smoothing', { ...R.smoothing, value: p.smoothing ?? 0, fmt: pct, onInput: (v) => { p.smoothing = v; configureTracker(); } }),
    features: () => slider(controls, 'tracker.features', { ...R.features, value: p.features, fmt: (v) => `${v}`, onInput: (v) => { p.features = v; configureTracker(); } }),
    minDist: () => slider(controls, 'tracker.minDist', { ...R.minDist, value: p.minDist, fmt: (v) => `${v}`, onInput: (v) => { p.minDist = v; configureTracker(); } }),
    sensitivity: () => slider(controls, 'tracker.sensitivity', { ...R.sensitivity, value: Math.min(3, p.sensitivity), fmt: (v) => v.toFixed(1), onInput: (v) => { p.sensitivity = v; configureTracker(); } }),
    facePoint: () => segmented(controls, 'tracker.facePoint', [
      { value: 'nose', label: 'Nose', alt: 'The cursor is on the nose' },
      { value: 'forehead', label: 'Forehead', alt: 'The cursor is on the forehead, above the eyes' },
      { value: 'halo', label: 'Halo', alt: 'The cursor floats above the head' },
    ], p.facePoint ?? 'nose', (v) => { p.facePoint = v; configureTracker(); }),
    returnTime: () => slider(controls, 'tracker.returnTime', { ...R.returnTime, value: Math.min(0.2, p.returnTime ?? RELATIVE_DEFAULTS.returnTime), fmt: (v) => `${v.toFixed(2)} s`, onInput: (v) => { p.returnTime = v; configureTracker(); } }),
    stillLimit: () => slider(controls, 'tracker.stillLimit', { ...R.stillLimit, value: p.stillLimit ?? RELATIVE_DEFAULTS.stillLimit, fmt: (v) => `${(v * 100).toFixed(1)}%`, onInput: (v) => { p.stillLimit = v; configureTracker(); } }),
    colorRange: () => slider(controls, 'tracker.colorRange', { ...R.colorRange, value: p.colorRange ?? 4, fmt: (v) => `${v}`, onInput: (v) => { p.colorRange = v; configureTracker(); } }),
    poseTrain: () => {
      const b = controls.button('tracker.poseTrain', () => { setPoseTraining(!state.pose.training); syncTrain(); });
      const syncTrain = () => {
        b.querySelector('.ctl-title').textContent = state.pose.training ? 'Stop Training' : 'Train Poses';
        b.setAttribute('aria-pressed', String(state.pose.training));
      };
      syncTrain(); poseTrainSync = syncTrain;
      return el('div', { className: 'row' }, b, el('span', { className: 'note', textContent: 'or double-tap the play screen' }));
    },
    poseLearn: () => slider(controls, 'tracker.poseLearn', { ...POSE_RANGES.learning, value: p.pose?.learning ?? POSE_DEFAULTS.learning, fmt: (v) => `${Math.round(v * 1000)}`, onInput: (v) => { p.pose = { ...POSE_DEFAULTS, ...p.pose, learning: v }; configureTracker(); } }),
    poseMatch: () => slider(controls, 'tracker.poseMatch', { ...POSE_RANGES.matching, value: p.pose?.matching ?? POSE_DEFAULTS.matching, fmt: (v) => `${Math.round(v * 1000)}`, onInput: (v) => { p.pose = { ...POSE_DEFAULTS, ...p.pose, matching: v }; configureTracker(); } }),
    poseEnhance: () => toggle(controls, 'tracker.poseEnhance', Boolean(p.pose?.enhance), (v) => { p.pose = { ...POSE_DEFAULTS, ...p.pose, enhance: v }; configureTracker(); }),
    colorClear: () => el('div', { className: 'row' }, controls.button('tracker.colorClear', () => { p.colorCodes = []; state.tracker?.clear?.(); saveLastSetup(); status('Colors forgotten. Double-click the video to track a color.'); })),
  };
  const options = el('div', { className: 'col' });
  function renderOptions() {
    const info = TRACKER_INFO.find((t) => t.id === s.tracker.type) ?? TRACKER_INFO[0];
    const fields = info.options.filter((o) => optionFields[o]).map((o) => optionFields[o]());
    options.replaceChildren(
      el('h2', { textContent: `${info.icon} ${info.title} tracker` }),
      el('div', { className: 'note', textContent: info.help }),
      ...(fields.length ? fields : [el('div', { className: 'note', textContent: `The ${info.title} tracker has no settings.` })]),
    );
    syncSpots();
  }
  function setTrackerUI(v) { setTracker(v); tracker.set(v); renderOptions(); saveLastSetup(); }

  // a small live copy of the play screen while the camera runs, so zoom, rotation, brightness,
  // contrast and the tracker's spots can be seen while setting them
  const monitor = el('canvas');
  monitor.setAttribute('aria-hidden', 'true');
  const monitorBox = el('div', { className: 'camera-monitor', hidden: true, title: 'What the play screen shows now' }, monitor);
  let monitorRAF = 0;
  function drawMonitor() {
    monitorRAF = requestAnimationFrame(drawMonitor);
    monitorBox.hidden = !camera.running;
    if (!camera.running) return;
    const sw = surface.width; const sh = surface.height;
    if (!sw || !sh) return;
    const dpr = devicePixelRatio || 1;
    monitorBox.style.aspectRatio = `${sw} / ${sh}`;
    const W = monitorBox.clientWidth || 320; const H = monitorBox.clientHeight || Math.round(W * sh / sw);
    if (monitor.width !== Math.round(W * dpr) || monitor.height !== Math.round(H * dpr)) { monitor.width = Math.round(W * dpr); monitor.height = Math.round(H * dpr); }
    const m = monitor.getContext('2d');
    m.setTransform(1, 0, 0, 1, 0, 0);
    // the play screen shows the background instead of the video when it is hidden (or for Touch):
    // show the camera itself then, so its settings can still be seen
    if (c.hideVideo || s.tracker.type === 'pointer') {
      m.setTransform(dpr, 0, 0, dpr, 0, 0);
      m.clearRect(0, 0, W, H);
      camera.render(m, W, H);
    } else {
      m.drawImage(surface, 0, 0, monitor.width, monitor.height);
    }
  }
  drawMonitor();

  body.append(cols(
    [el('h2', { textContent: 'Video Camera' }), monitorBox, source, el('div', { className: 'row' }, camBtn, fileInput), hide, resolution, zoom, rotate, mirror, brightness, contrast],
    [el('h2', { textContent: 'Tracker' }), el('div', { className: 'row' }, tracker, spotsBtn), options],
  ));
  renderOptions();
  listDevices();
  const cameraChanged = () => { camBtn.setAttribute('aria-pressed', String(camera.running)); poseTrainSync?.(); };
  cameraChanged();
  return { cameraChanged, closed: () => cancelAnimationFrame(monitorRAF) };
}

// ---- More AUMI Instruments (MoreInstsViewController + WebAUMIInsts)

const more = { url: DEFAULT_CATALOG, sort: 'original', search: '', entries: null, sections: [], error: '' };

function buildMore(body) {
  const urlField = textField(controls, 'more.url', more.url, (v) => { more.url = catalogURL(v) || DEFAULT_CATALOG; urlField.set(more.url); prefsStore.put('moreCatalog', more.url).catch(() => {}); load(); });
  const reload = controls.button('more.reload', () => load());
  const sort = segmented(controls, 'more.sort', CATALOG_SORTS.map((o) => ({ value: o.id, label: o.title, alt: o.alt })), more.sort,
    (v) => { more.sort = v; render(); list.scrollTop = 0; }, { small: true });
  const search = el('input', { type: 'search', placeholder: 'Search names, descriptions, credits', value: more.search });
  search.setAttribute('aria-label', 'Search the instruments');
  search.addEventListener('input', () => { more.search = search.value; render(); list.scrollTop = 0; });
  const info = el('div', { className: 'note' });
  const list = el('ul', { className: 'sslist-items more-list' });
  list.setAttribute('aria-label', 'AUMI Instruments on the web');
  const busy = new Set();

  async function load() {
    more.entries = null; more.error = ''; render();
    try {
      const { entries, sections } = parseCatalog(new TextDecoder().decode(await fetchRemote(more.url)));
      Object.assign(more, { entries, sections });
    } catch (e) { more.error = e.message; more.entries = []; }
    render();
  }

  async function get(entry, li) {
    if (busy.has(entry.uiName)) return;
    busy.add(entry.uiName); render();
    try {
      const added = await installFromURL(entry.originURL, { name: entry.uiName });
      const pick = added.find((e) => e.kind !== 'loop') ?? added[0];
      if (pick) selectInstrument(pick);
    } catch (e) { status(`Could not install ${entry.uiName}: ${e.message}`, 15000); }
    busy.delete(entry.uiName); render();
    li?.isConnected && li.focus();
  }

  function row(e, found, i) {
    const loaded = isLoaded(e, installedInstruments());
    const li = el('li', { tabIndex: 0, className: `item${found ? ' found' : ''}` },
      el('span', { className: 'ic', textContent: entryIcon(e) }),
      el('span', {},
        el('div', { className: 'nm', textContent: `${e.uiName}${loaded ? ' ✓' : ''} (${niceSize(e.size)})` }),
        el('div', { className: 'sub', textContent: e.desc })),
      el('span', { className: 'meta', textContent: busy.has(e.uiName) ? 'Downloading…' : e.credit }));
    li.dataset.index = i;
    li.setAttribute('aria-label', `${e.uiName}, ${e.section}, ${niceSize(e.size)} bytes${loaded ? ', loaded' : ''}. ${e.desc}. By ${e.credit}.`);
    li.addEventListener('click', () => get(e, li));
    li.addEventListener('keydown', (k) => {
      if (k.key === 'Enter' || k.key === ' ') { k.preventDefault(); get(e, li); }
      if (k.key === 'ArrowDown' || k.key === 'ArrowUp') { k.preventDefault(); (k.key === 'ArrowDown' ? li.nextElementSibling : li.previousElementSibling)?.focus(); }
    });
    return li;
  }

  function render() {
    if (!more.entries) { info.textContent = `Loading the instrument list from ${more.url} …`; list.replaceChildren(); return; }
    if (more.error) { info.textContent = `Could not load the list: ${more.error}`; list.replaceChildren(); return; }
    const installed = installedInstruments();
    const sorted = sortCatalog(more.entries, more.sort, (e) => isLoaded(e, installed));
    const { entries, found } = searchCatalog(sorted, more.search);
    const loadedCount = more.entries.filter((e) => isLoaded(e, installed)).length;
    info.textContent = `${more.entries.length} instruments, ${loadedCount} loaded (✓)${more.search ? `; ${found} found` : ''}. Choose one to download it and keep it in this browser.`;
    const kids = [];
    let section = null;
    entries.forEach((e, i) => {
      if (more.sort === 'section' && !more.search && e.section !== section) {
        section = e.section;
        kids.push(el('li', { className: 'section-head', textContent: section || 'Other' }));
      }
      kids.push(row(e, i < found, i));
    });
    list.replaceChildren(...kids);
  }

  body.append(el('div', { className: 'col' },
    el('div', { className: 'row more-url' }, urlField, reload),
    sort, search, info, list));
  if (!more.entries?.length || more.error) {
    prefsStore.get('moreCatalog').then((u) => { if (u && u !== more.url) { more.url = u; urlField.set(u); } }).catch(() => {}).finally(load);
  } else render();
}

// ---- Timing and Chords (QuantOptionsViewController)

const ordinal = (n) => `${n}${n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;

function buildTiming(body) {
  const s = state.setup; const t = s.timing;
  t.arp ??= { on: false, division: 4, order: 'up' };
  t.chordNotes ??= [];
  const apply = () => { t.chord = chordToLegacy(t.chordNotes, t.arp); scheduler.setTiming(t); saveLastSetup(); sync(); };

  // ---- timing
  const styleHelp = el('div', { className: 'note' });
  const spm = el('div', { className: 'note' });
  const style = segmented(controls, 'timing.action', TIMING_STYLES.map((x) => ({ value: x.id, label: x.title, alt: x.help })), t.action,
    (v) => { t.action = v; apply(); }, { small: true });
  const bpm = slider(controls, 'timing.bpm', { min: 20, max: 300, step: 1, value: t.bpm, fmt: (v) => `${v}`, onInput: (v) => { t.bpm = v; apply(); } });
  const spb = slider(controls, 'timing.spb', { min: 1, max: 8, step: 1, value: t.spb ?? 1, fmt: (v) => `${v}`, onInput: (v) => { t.spb = v; apply(); } });
  const whole = toggle(controls, 'timing.whole', Boolean(t.whole), (v) => { t.whole = v; apply(); });
  const echos = slider(controls, 'timing.echos', { min: 1, max: 33, step: 1, value: t.echos ?? 1, fmt: (v) => (v >= 33 ? '∞' : `${v}`), // 33 = ∞ (AUMI HIGH_ECHOS)
    onInput: (v) => { t.echos = v; apply(); } });

  // ---- chords: presets set the toggles; toggles 2nd–12th are scale degrees above the note
  const preset = segmented(controls, 'chord.preset', CHORD_PRESETS.map((c) => ({ value: c.id, label: c.title })), '',
    (v) => { t.chordNotes = [...CHORD_PRESETS.find((c) => c.id === v).notes]; apply(); }, { small: true });
  const degreeButtons = CHORD_DEGREES.map((n) => {
    const b = el('button', { type: 'button', className: 'ctl degree', textContent: ordinal(n) });
    b.setAttribute('aria-label', `${ordinal(n)}: the note ${n - 1} scale step${n > 2 ? 's' : ''} above`);
    b.addEventListener('click', () => {
      t.chordNotes = t.chordNotes.includes(n) ? t.chordNotes.filter((x) => x !== n) : [...t.chordNotes, n].sort((x, y) => x - y);
      apply();
    });
    return b;
  });
  const degrees = controls.field('chord.degrees', el('div', { className: 'degrees' }, ...degreeButtons));
  degrees.classList.add('stack');

  // ---- arpeggio
  const arpOn = toggle(controls, 'arp.on', t.arp.on, (v) => { t.arp.on = v; apply(); });
  const arpDiv = segmented(controls, 'arp.division', ARP_DIVISIONS.map((d) => ({ value: String(d), label: `×${d}`, alt: `${d} times the BPM` })), String(t.arp.division),
    (v) => { t.arp.division = Number(v); apply(); }, { small: true });
  const arpOrder = segmented(controls, 'arp.order', ARP_ORDERS.map((o) => ({ value: o.id, label: o.title })), t.arp.order,
    (v) => { t.arp.order = v; apply(); }, { small: true });
  const chordInfo = el('div', { className: 'note' });

  function sync() {
    const st = TIMING_STYLES.find((x) => x.id === t.action) ?? TIMING_STYLES[0];
    styleHelp.textContent = st.help;
    echos.input.disabled = !st.steps;
    echos.querySelector('.ctl-field-label').textContent = st.fade ? 'Echos' : st.len ? 'Repeats' : 'Steps'; // AUMI QuantOptions echoVerb
    bpm.input.disabled = st.id === 'now' && !t.arp.on; spb.input.disabled = st.id === 'now';
    spm.textContent = st.id === 'now' ? '' : `${Math.round(t.bpm * (t.spb ?? 1))} sounds per minute`;
    for (const b of degreeButtons) b.setAttribute('aria-pressed', String(t.chordNotes.includes(CHORD_DEGREES[degreeButtons.indexOf(b)])));
    const match = CHORD_PRESETS.find((c) => c.notes.join() === [...t.chordNotes].sort((x, y) => x - y).join());
    preset.set(match?.id ?? '');
    arpDiv.input.querySelectorAll('button').forEach((b) => { b.disabled = !t.arp.on; });
    arpOrder.input.querySelectorAll('button').forEach((b) => { b.disabled = !t.arp.on; });
    const notes = [1, ...t.chordNotes];
    chordInfo.textContent = t.chordNotes.length
      ? `Each note plays with the ${notes.slice(1).map(ordinal).join(', ')} above it in the scale${t.arp.on ? `, arpeggiated at ${t.bpm * t.arp.division} BPM` : ''}. Chord notes above the top of the scale are left out; the rest of the chord still plays.`
      : 'No chord: single notes.';
  }

  body.append(cols(
    [el('h2', { textContent: 'Timing' }), style, styleHelp, bpm, spb, spm, echos, whole],
    [el('h2', { textContent: 'Chords' }), preset, degrees, chordInfo, el('h2', { textContent: 'Arpeggio' }), arpOn, arpDiv, arpOrder],
  ));
  sync();
}

// ---------------------------------------------------------------- Setup tab

let setupList; let setupNameField = null; let setupButtons = {}; let setupNote = null;
// the saved setup the current one was loaded from or last saved as (Save updates it; Rename and
// Delete act on it), or null when the current setup isn't saved in this browser
let savedAs = null;
function buildSetupView() {
  const v = $('#view-setup');
  const setupInput = el('input', { type: 'file', multiple: true, hidden: true, accept: '.aumi,.plist,.json' });
  setupInput.addEventListener('change', () => { openSetupFiles(setupInput.files); setupInput.value = ''; });
  setupList = new SearchSortList({
    label: 'Setups',
    key: (s) => s.metadata.name,
    searchFields: (s) => [s.metadata.name, s.people.userName, s.instrument.name ?? '', ...(s.metadata.tags ?? [])],
    sorts: [
      { id: 'modified', title: 'Recent', compare: (a, b) => String(b.metadata.modified).localeCompare(String(a.metadata.modified)) },
      { id: 'name', title: 'Name', compare: (a, b) => a.metadata.name.localeCompare(b.metadata.name) },
      { id: 'inst', title: 'Instrument', compare: (a, b) => String(a.instrument.name).localeCompare(String(b.instrument.name)) },
    ],
    render: (s) => el('div', { className: 'item' }, el('span', { className: 'ic', textContent: s.metadata.icon || '⚙️' }),
      el('span', {}, el('div', { className: 'nm', textContent: s.metadata.name }),
        el('div', { className: 'sub', textContent: [s.instrument.name, s.layout.macro, s.tracker.type, s.people.userName].filter(Boolean).join(' · ') }))),
    onSelect: (s) => { applySetup(structuredClone(s), { label: `Setup "${s.metadata.name}"` }); savedAs = s.metadata.name; syncSetupButtons(); },
  });
  // the setup's name: what Save saves it as (and, as in AUMI iOS, the player's name)
  setupNameField = textField(controls, 'people.userName', state.setup.metadata.name, (val) => {
    nameSetup(state.setup, val); saveLastSetup(); syncSetupButtons();
  });
  setupNameField.input.addEventListener('input', () => syncSetupButtons());
  setupNameField.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveCurrentSetup(); } });
  const ask = (q) => confirm(q);
  async function saveCurrentSetup() {
    nameSetup(state.setup, setupName(setupNameField.input.value));
    const r = await saveSetup(setupsStore, state.setup, { savedAs, confirm: ask });
    if (!r) return;
    savedAs = r.name; nameSetup(state.setup, r.name); saveLastSetup();
    await refreshSetupList(); refreshSetupView();
    status(`${r.created ? 'Saved' : 'Updated'} the setup "${r.name}" in this browser.`, 4000);
  }
  setupButtons = {
    create: controls.button('setup.new', () => {
      const s = defaultSetup(); nameSetup(s, 'New Setup');
      applySetup(s, { label: 'New setup (not saved yet): name it and press Save.', checkSaved: false });
      savedAs = null; refreshSetupView(); setupNameField.input.focus(); setupNameField.input.select();
    }),
    save: controls.button('setup.save', saveCurrentSetup),
    rename: controls.button('setup.rename', async () => {
      if (!savedAs) return;
      const from = savedAs;
      const to = await renameSetup(setupsStore, from, setupNameField.input.value, { confirm: ask });
      if (!to) { status(setupName(setupNameField.input.value) === from ? 'Type the new name in the Name field first, then press Rename.' : 'Not renamed.', 5000); return; }
      savedAs = to; nameSetup(state.setup, to); saveLastSetup();
      await refreshSetupList(); refreshSetupView();
      status(`Renamed "${from}" to "${to}".`, 4000);
    }),
    remove: controls.button('setup.delete', async () => {
      if (!savedAs) return;
      const name = savedAs;
      if (!confirm(`Delete the saved setup "${name}" from this browser? This can't be undone (a downloaded copy is not affected). The setup in use now stays as it is.`)) return;
      await deleteSetup(setupsStore, name);
      savedAs = null;
      await refreshSetupList(); refreshSetupView();
      status(`Deleted the saved setup "${name}".`, 4000);
    }),
    download: controls.button('setup.download', () => download(`${setupName(state.setup.metadata.name)}.aumi`, writeSetupJSON(state.setup), 'application/json')),
  };
  // what Save, Update, Rename, Delete and Open did (the play screen's status line is hidden here)
  setupNote = el('div', { className: 'setup-note' });
  setupNote.setAttribute('role', 'status'); setupNote.setAttribute('aria-live', 'polite');
  const logo = el('img', { className: 'logo', src: 'img/logo.png', alt: 'AUMI — Adaptive Use Musical Instruments' });
  const listField = controls.field('setup.list', setupList.el);
  listField.classList.add('stack');
  v.append(el('div', { className: 'scroll' },
    logo,
    el('div', { className: 'people' }, setupNameField),
    el('div', { className: 'row setup-crud', style: 'margin:14px 0 6px' },
      setupButtons.create, setupButtons.save, setupButtons.rename, setupButtons.remove),
    setupNote,
    el('div', { className: 'row', style: 'margin:0 0 14px' },
      controls.button('setup.open', () => setupInput.click()),
      setupButtons.download,
      controls.button('setup.saveLegacy', () => download(`${setupName(state.setup.metadata.name)}-ios.aumi`, writeLegacySetup(state.setup), 'application/x-plist')),
      setupInput),
    listField,
    el('div', { className: 'version', textContent: `AUMI Together prototype ${VERSION}` })));
  refreshSetupList();
}

/**
 * AUMI's Default: the setup saved as "Default" if there is one, otherwise the built-in defaults
 * (AUMI's defaultEnvironmentsDict plus safe camera and arpeggio settings). Who is playing is kept.
 */
async function loadDefaultSetup() {
  let saved = null;
  try { saved = (await setupsStore.values()).find((x) => x.metadata?.name?.trim().toLowerCase() === 'default'); } catch { /* no IDB */ }
  const setup = saved ? structuredClone(saved) : defaultSetup();
  if (!saved) { setup.metadata.name = 'Default'; setup.metadata.uinames = { ...setup.metadata.uinames, default: 'Default' }; }
  setup.people = { ...setup.people, ...state.setup.people };
  applySetup(setup, { label: saved ? 'Setup "Default"' : 'Built-in default setup' });
}

function refreshSetupView() {
  setupNameField?.set(state.setup.metadata.name);
  if (setupList) setupList.setSelected(savedAs);
  syncSetupButtons();
}

/** Save says Update when it would save over the setup in use; Rename and Delete need a saved one. */
function syncSetupButtons() {
  const b = setupButtons;
  if (!b.save) return;
  const updating = savedAs && setupName(setupNameField.input.value) === savedAs;
  b.save.querySelector('.ctl-title').textContent = updating ? 'Update' : 'Save';
  b.rename.disabled = !savedAs || setupName(setupNameField.input.value) === savedAs;
  b.remove.disabled = !savedAs;
  b.remove.title = savedAs ? `Delete the saved setup "${savedAs}"` : 'Choose a saved setup in the list to delete it';
  b.rename.title = savedAs ? `Rename "${savedAs}" to the name typed above` : 'Choose a saved setup in the list, type a new name above, then Rename';
}

async function refreshSetupList() {
  try { setupList?.setItems(await setupsStore.values()); } catch { /* no IDB */ }
}

// ---------------------------------------------------------------- Instructions tab

function renderHelp(q) {
  $('#help-body').replaceChildren(
    el('p', { className: 'note', textContent: 'Choose Play AUMI, then move the cursor (finger, mouse, or a camera tracker) into the sound areas. The buttons on the left of the play screen open the settings screens. Drop setup (.aumi) or instrument files anywhere on the window to open them.' }),
    ...controls.helpSections(q).map(({ group, items }) => el('section', {},
      el('h2', { textContent: group }),
      el('dl', {}, ...items.flatMap((d) => {
        const ic = el('span', { className: 'ctl-icon' }); ic.setAttribute('aria-hidden', 'true'); if (d.icon) setIcon(ic, d.icon);
        return [
          el('dt', {}, ic, localized(d.title), el('code', { textContent: d.id })),
          el('dd', {}, el('div', { className: 'alt', textContent: localized(d.alt) }), el('div', { textContent: localized(d.help) ?? '' })),
        ];
      })))));
}
$('#help-search').addEventListener('input', (e) => renderHelp(e.target.value));

// ---------------------------------------------------------------- keys

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (guiHidden()) { e.preventDefault(); setGuiHidden(false); return; }
    if (screen) { e.preventDefault(); closeScreen(); } else if (view === 'play') toggleSilence();
    return;
  }
  if (e.target.matches('input, select, textarea, [contenteditable]')) return;
  // the space bar toggles SILENCE (a focused button or list item keeps its own Space)
  if (e.key === ' ' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey
    && !e.target.closest('button, a[href], [role="radio"], [role="option"], [role="tab"], [role="switch"], [role="checkbox"], summary, li[tabindex]')) {
    e.preventDefault(); toggleSilence(); return;
  }
  if (e.key === '?') { selectView('help'); $('#help-search').focus(); }
});

// ---------------------------------------------------------------- start

async function main() {
  buildTabBar();
  buildPlayButtons();
  await loadCatalog();
  initInstrumentList();
  buildSetupView();
  let setup = defaultSetup();
  setup.tracker.type = 'pointer';
  setup.layout.showNames = true;
  try { const saved = await prefsStore.get('lastSetup'); if (saved) setup = saved; } catch { /* first run */ }
  try { Object.assign(midiPrefs, await prefsStore.get('midi') ?? {}); } catch { /* first run */ }
  midi.disabled = new Set(midiPrefs.disabled); engine.sendMidi = midiPrefs.send !== false;
  selectView('play');
  trackerWorker = startTrackerWorker();
  applySetup(setup);
  requestAnimationFrame(frame);
  status('Touch or click the sound areas to play. The buttons on the left change instruments, sounds and looks.', 8000);
  // drag & drop: setups and instruments
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => {
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    const setups = files.filter((f) => /\.(aumi|plist|json)$/i.test(f.name));
    const rest = files.filter((f) => !setups.includes(f));
    if (setups.length) openSetupFiles(setups);
    if (rest.length) importFiles(rest);
  });
}

// exposed for debugging in the console
window.aumi = { state, cache, engine, midi, scheduler, applySetup, camera, controls, srcKey, openScreen, selectView, get trackerWorker() { return trackerWorker; } };
main();
