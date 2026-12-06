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
import { extname } from './formats/bytes.js';
import { DITS, DIT_ICONS } from './model/legacyEnums.js';
import { localized } from './model/metadata.js';
import { SCALES } from './model/scales.js';
import { buildSlots, orderedPool } from './model/soundOrder.js';
import { buildAreas, hitTest, LAYOUT_MACROS } from './model/layout.js';
import { midiNoteName, relativeOf, canBeRelative, REL_SUFFIX } from './model/instrument.js';
import { SampleCache, browserByteLoader, clearDiskCache, srcKey } from './audio/sampleCache.js';
import { SoundEngine, EventScheduler } from './audio/engine.js';
import { TRACKER_INFO, makeTracker } from './trackers/trackers.js';
import { Camera } from './camera/camera.js';
import {
  instrumentsStore, blobStore, setupsStore, prefsStore, saveImport, requestPersistence,
} from './storage/db.js';
import { ControlRegistry, setIcon } from './ui/controls.js';
import { CONTROL_DEFS } from './ui/controlDefs.js';
import { SearchSortList } from './ui/searchList.js';
import { ColorPicker, parseHex, withAlpha, withColor } from './ui/colorPicker.js';
import { el, segmented, slider, toggle, select, textField } from './ui/widgets.js';

const $ = (s) => document.querySelector(s);
const VERSION = '0.2.0';

// ---------------------------------------------------------------- state

const params = new URLSearchParams(location.search);
const controls = new ControlRegistry().define(...CONTROL_DEFS, ...TRACKER_INFO.map((t) => ({ ...t, id: `tracker.${t.id}`, group: 'Tracking' })));
if (params.get('simple') === '1') controls.hideTags(['advanced']);

const audioCtx = new AudioContext({ latencyHint: 'interactive' });
const cache = new SampleCache({
  loadBytes: browserByteLoader({ blobStore }),
  decode: (bytes) => audioCtx.decodeAudioData(bytes),
});
const engine = new SoundEngine({ ctx: audioCtx, cache });
const scheduler = new EventScheduler((ev) => engine.enter(ev.slot, ev));
const camera = new Camera({ video: $('#video'), trackWidth: 128 });

const state = {
  setup: defaultSetup(),
  builtins: [],
  imported: [],
  inst: null,
  slots: [],
  areas: [],
  tracker: null,
  cursor: { x: -1, y: -1, visible: false },
  relCursor: { x: 0.5, y: 0.5 },
  activeArea: null,
  lastMove: { x: 0, y: 0, t: 0, speed: 0 },
  debug: null,
  lastFrame: null,
};
const allInstruments = () => [...state.builtins, ...state.imported];

function status(msg, ms = 5000) {
  const s = $('#status');
  s.textContent = msg;
  clearTimeout(status.t);
  if (ms) status.t = setTimeout(() => { s.textContent = ''; }, ms);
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

/** Entry + its derived relative (⇔) entry. */
function withRelative(entry) {
  if (!canBeRelative(entry)) return [entry];
  const name = entry.metadata.name + REL_SUFFIX;
  return [entry, {
    ...entry, id: `${entry.id}~rel`, kind: 'relative', scalable: false, order: entry.order + 300,
    dit: entry.user ? 'user-relative' : 'relative', derived: true,
    metadata: { ...entry.metadata, name, uinames: { default: name } },
    load: async () => relativeOf(await entry.load()),
  }];
}

const importedEntry = (inst) => ({ ...summarize(inst, null), user: true, load: async () => inst, instrument: inst });

async function loadCatalog() {
  try {
    const res = await fetch(new URL('index.json', SOUNDS_URL));
    const index = await res.json();
    if (index.type !== INDEX_TYPE) throw new Error('not an instrument index');
    state.builtins = index.instruments
      .flatMap((sum) => withRelative({ ...sum, user: false, load: () => loadInstrumentFile(new URL(encodePath(sum.path), SOUNDS_URL).href) }))
      .sort(byOrderThenName);
  } catch (e) {
    status(`Instrument index not found (${e.message}). Run: node tools/instruments.mjs index`, 0);
  }
  try { state.imported = (await instrumentsStore.values()).flatMap((i) => withRelative(importedEntry(i))).sort(byOrderThenName); } catch { state.imported = []; }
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
  setTimeout(() => engine.prefetchRest(), 1500);
  status(`${state.inst.metadata.icon} ${localized(state.inst.metadata.uinames)} — ${state.slots.filter((s) => !s.blank).length} sounds`);
  screen?.rebuilt?.();
}

// ---------------------------------------------------------------- setup

function applySetup(input, { warnings = [], label = '' } = {}) {
  const setup = normalizeSetup(input); // setups saved by older versions lack newer fields (e.g. layout.gap)
  state.setup = setup;
  const s = setup;
  engine.setOptions({
    volume: s.sound.volume, polyphony: s.timing.polyphony, cutoffTime: s.timing.cutoffTime,
    useVelocity: s.sound.useVelocity, lowVelocity: s.sound.lowVelocity, highVelocity: s.sound.highVelocity,
  });
  scheduler.setTiming({ action: s.timing.action, bpm: s.timing.bpm, spb: s.timing.spb });
  camera.zoom = s.camera.zoom;
  s.tracker.type = { finger: 'pointer', distance: 'color' }[s.tracker.type] ?? s.tracker.type;
  setTracker(s.tracker.type, { fromSetup: true });
  const inst = findInstrument(s.instrument) ?? state.builtins[0];
  const msgs = [...warnings];
  if (!findInstrument(s.instrument) && s.instrument.name) {
    msgs.push(`Instrument "${s.instrument.name}" is not available here${s.instrument.originURL ? ` (origin: ${s.instrument.originURL})` : ''}; using ${inst?.metadata.name}.`);
  }
  if (inst) selectInstrument(inst, { keepAssignment: true });
  $('#video').classList.toggle('hidden', s.camera.hideVideo);
  refreshUI();
  if (label || msgs.length) status([label, ...msgs].filter(Boolean).join('\n'), msgs.length ? 12000 : 4000);
}

async function openSetupFiles(files) {
  for (const f of files) {
    try {
      const { setup, warnings, format } = parseSetup(new Uint8Array(await f.arrayBuffer()), { fileName: f.name });
      await setupsStore.put(setup.metadata.name, setup);
      applySetup(setup, { warnings, label: `Opened "${setup.metadata.name}" (${format})` });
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
  state.imported = (await instrumentsStore.values()).flatMap((i) => withRelative(importedEntry(i))).sort(byOrderThenName);
  instList.setItems(allInstruments());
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
  instList.setItems(allInstruments());
  if (state.inst?.id === inst.id || state.inst?.id === `${inst.id}~rel`) selectInstrument(state.builtins[0]);
}

// ---------------------------------------------------------------- trackers & cursor

function setTracker(type, { fromSetup = false } = {}) {
  state.setup.tracker.type = type;
  state.tracker = makeTracker(type, state.setup.tracker.params);
  if (type !== 'pointer' && !camera.running && !fromSetup) startCamera();
  if (type === 'pointer') state.cursor.visible = false;
  screen?.cameraChanged?.();
}

async function startCamera() {
  try {
    await camera.startCamera({ facing: state.setup.camera.facing });
    $('#video').classList.toggle('mirrored', camera.mirrored);
    $('#video').classList.toggle('hidden', state.setup.camera.hideVideo);
    state.tracker?.reset?.();
  } catch (e) {
    status(`Camera unavailable: ${e.message}`, 8000);
  }
  screen?.cameraChanged?.();
}

function moveCursor(x, y, t = performance.now()) {
  const lm = state.lastMove;
  const dt = Math.max(1, t - lm.t) / 1000;
  lm.speed = Math.hypot(x - lm.x, y - lm.y) / dt;
  Object.assign(lm, { x, y, t });
  let cx = x; let cy = y;
  if (state.inst?.kind === 'relative') {
    // relative motion moves the cursor away from the center; idle returns it (wiki: relative trackers)
    state.relCursor.x = Math.max(0, Math.min(1, state.relCursor.x + (x - (state.cursor.rawX ?? x)) * 1.5));
    state.relCursor.y = Math.max(0, Math.min(1, state.relCursor.y + (y - (state.cursor.rawY ?? y)) * 1.5));
    cx = state.relCursor.x; cy = state.relCursor.y;
  }
  state.cursor = { x: cx, y: cy, rawX: x, rawY: y, visible: true };
  updateHits();
}

function updateHits() {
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
    if (hit) scheduler.submit({ slot: hit.slot, speed: state.lastMove.speed });
  }
}

// relative cursor drifts back to the center when idle
setInterval(() => {
  if (state.inst?.kind !== 'relative') return;
  state.relCursor.x += (0.5 - state.relCursor.x) * 0.08;
  state.relCursor.y += (0.5 - state.relCursor.y) * 0.08;
  state.cursor.x = state.relCursor.x; state.cursor.y = state.relCursor.y;
  updateHits();
}, 50);

const surface = $('#surface');
surface.addEventListener('pointerdown', (e) => {
  surface.setPointerCapture(e.pointerId);
  if (audioCtx.state === 'suspended') audioCtx.resume();
  if (state.setup.tracker.type === 'pointer') { state.activeArea = null; moveCursor(...norm(e)); }
});
surface.addEventListener('pointermove', (e) => {
  if (state.setup.tracker.type === 'pointer' && (e.buttons || e.pointerType === 'mouse')) moveCursor(...norm(e));
});
surface.addEventListener('pointerup', () => {
  if (state.setup.tracker.type === 'pointer' && state.activeArea) { engine.exit(state.activeArea.slot); state.activeArea = null; }
});
surface.addEventListener('dblclick', (e) => {
  if (state.setup.tracker.type !== 'color' || !state.lastFrame) return;
  const [x, y] = norm(e);
  state.setup.tracker.params.colorCodes = state.tracker.learnAt(state.lastFrame, x, y);
  status(`Color tracker knows ${state.setup.tracker.params.colorCodes.length} color codes.`);
});
const norm = (e) => { const r = surface.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };

// ---------------------------------------------------------------- render loop

const g = surface.getContext('2d');
let lastTrack = 0;
function frame(t) {
  requestAnimationFrame(frame);
  if (state.tracker && camera.running && t - lastTrack > 33) {
    lastTrack = t;
    const f = camera.grab(t);
    if (f) {
      state.lastFrame = f;
      const r = state.tracker.process(f);
      state.debug = r.debug ?? null;
      if (r.objects?.length) moveCursor(r.objects[0].x, r.objects[0].y, t);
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
  if (cursorImg.complete && cursorImg.naturalWidth) ctx.drawImage(cursorImg, x - 32, y - 25.5, 64, 51);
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
    for (let i = 2; i < 8; i += 2) ctx.lineTo(q[i] * W, q[i + 1] * H);
    ctx.closePath();
    const on = a === active;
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

function draw() {
  if ($('#view-play').hidden) return;
  const dpr = devicePixelRatio || 1;
  const W = surface.clientWidth; const H = surface.clientHeight;
  if (surface.width !== Math.round(W * dpr) || surface.height !== Math.round(H * dpr)) { surface.width = Math.round(W * dpr); surface.height = Math.round(H * dpr); }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const skin = state.setup.skin;
  if (!camera.running || state.setup.camera.hideVideo) { g.fillStyle = withAlpha(skin.background.color, 1); g.fillRect(0, 0, W, H); }

  drawAreas(g, W, H, state.areas, skin, {
    active: state.activeArea,
    showNames: state.setup.layout.showNames,
    loadedFor: (a) => { const e = state.inst?.pool.find((p) => p.id === a.slot.sources[0]); return !e || e.src?.silence || cache.has(e.src); },
  });

  // tracker debug ("Show Spots")
  if (state.setup.tracker.params.showFeatures) {
    if (state.debug?.points) { g.fillStyle = 'rgba(79,195,247,.8)'; for (const [x, y] of state.debug.points) g.fillRect(x * W - 1.5, y * H - 1.5, 3, 3); }
    if (state.debug?.box) { const b = state.debug.box; g.strokeStyle = 'rgba(79,195,247,.9)'; g.lineWidth = 2; g.strokeRect(b.x * W, b.y * H, b.w * W, b.h * H); }
  }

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

const PLAY_BUTTONS = ['looks', 'instruments', 'sounds', 'video', 'timing'];
function buildPlayButtons() {
  const nav = $('#playbuttons');
  for (const id of PLAY_BUTTONS) nav.append(controls.button(`play.${id}`, () => openScreen(id)));
  nav.append(controls.button('panic', () => engine.panic(), { className: 'danger' }));
}

// ---------------------------------------------------------------- full screens
// Each screen is built fresh when opened from the current setup (AUMI's viewWillAppear/synchUI)
// and may return hooks: rebuilt() after the instrument changes, cameraChanged().

let screen = null; // { id, el, ...hooks }
const SCREENS = {
  looks: { title: 'Looks', build: buildLooks },
  instruments: { title: 'Instruments', build: buildInstruments },
  sounds: { title: 'Sounds', build: buildSounds },
  video: { title: 'Video', build: buildVideo },
  timing: { title: 'Timing', build: buildTiming },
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
  const lock = toggle(controls, 'layout.lock', s.layout.lock, (v) => { s.layout.lock = v; });
  const video = toggle(controls, 'looks.video', !s.camera.hideVideo, (v) => { s.camera.hideVideo = !v; $('#video').classList.toggle('hidden', !v); });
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
  return { closed: () => rebuild() };
}

// ---- Instruments (ConfigViewiPad)

let instList; let cacheInfo;
function initInstrumentList() {
  const dits = [...new Set(DITS.map((d) => d.replace('user-', '')))];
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
    filters: [...dits.map((d) => ({ id: d, title: d === 'midi' ? 'MIDI' : `${DIT_ICONS[DITS.indexOf(d)]} ${d}`, test: (i) => i.dit.replace('user-', '') === d })),
      { id: 'mine', title: '😀 mine', test: (i) => i.user }],
    // AUMI iOS rows: "icon name" (the icon from instrumentslist.plist), type underneath
    render: (i) => el('div', { className: 'item' },
      el('span', { className: 'ic', textContent: i.metadata.icon || typeIcon(i) }),
      el('span', {}, el('div', { className: 'nm', textContent: localized(i.metadata.uinames) || i.metadata.name }),
        el('div', { className: 'sub', textContent: `${typeIcon(i)} ${i.dit}${i.user ? ' · yours' : ''}${localized(i.metadata.description) ? ` · ${localized(i.metadata.description)}` : ''}` })),
      el('span', { className: 'meta', textContent: `${i.count}` })),
    onSelect: (i) => selectInstrument(i),
  });
  instList.setItems(allInstruments());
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

  body.append(cols(
    [listField, el('div', { className: 'row' }, controls.button('inst.import', () => importInput.click()),
      controls.button('inst.importFolder', () => folderInput.click()), del), importInput, folderInput],
    [
      slider(controls, 'sound.volume', { min: 0, max: 2, step: 0.01, value: s.sound.volume, fmt: pct, onInput: (v) => { s.sound.volume = v; opts(); } }),
      slider(controls, 'timing.cutoff', { min: 0, max: 3, step: 0.05, value: s.timing.cutoffTime, fmt: (v) => (v ? `${v.toFixed(2)}s` : 'off'), onInput: (v) => { s.timing.cutoffTime = v; opts(); } }),
      segmented(controls, 'timing.polyphony', [
        { value: 'poly', label: '♫♫', alt: 'Poly: sounds overlap' }, { value: 'mono', label: '♪', alt: 'Mono: one sound at a time' },
        { value: 'splice', label: '|♪|', alt: 'Splice: one at a time with a crossfade' },
      ], s.timing.polyphony, (v) => { s.timing.polyphony = v; opts(); }),
      toggle(controls, 'sound.velocity', s.sound.useVelocity, (v) => { s.sound.useVelocity = v; opts(); }),
      slider(controls, 'sound.lowVelocity', { min: 0, max: 1, step: 0.01, value: s.sound.lowVelocity, fmt: pct, onInput: (v) => { s.sound.lowVelocity = v; opts(); } }),
      slider(controls, 'sound.highVelocity', { min: 0, max: 1, step: 0.01, value: s.sound.highVelocity, fmt: pct, onInput: (v) => { s.sound.highVelocity = v; opts(); } }),
      toggle(controls, 'midi.enable', Boolean(engine.midiOut), async (v) => {
        if (v) status((await engine.enableMidi()) ? 'MIDI output connected.' : 'No MIDI output found; MIDI instruments play a tone.');
        else engine.midiOut = null;
      }),
      slider(controls, 'midi.channel', { min: 1, max: 16, step: 1, value: (s.midi.channel ?? 0) + 1, fmt: (v) => `${v}`, onInput: (v) => { s.midi.channel = v - 1; engine.midiChannel = v - 1; } }),
      cacheInfo,
      el('div', { className: 'row' }, controls.button('cache.clear', async () => { await clearDiskCache(); status('Disk cache cleared.'); })),
    ],
  ));
  return { rebuilt: () => { instList.setSelected(state.entry?.id); syncDelete(); } };
}

// ---- Sounds (SOViewController): number of notes, scale, sound order

function buildSounds(body) {
  const s = state.setup;
  const original = [...s.instrument.assignment];
  let sel = -1;

  const countOut = el('output');
  const range = el('input', { type: 'range', min: 1, max: 64, step: 1, value: s.scale.maxNotes });
  const setCount = (n) => { s.scale.maxNotes = Math.max(1, Math.min(64, n)); range.value = s.scale.maxNotes; countOut.textContent = `#${s.scale.maxNotes}`; range.setAttribute('aria-valuetext', `${s.scale.maxNotes} notes`); relayout(); };
  range.addEventListener('input', () => setCount(Number(range.value)));
  const less = el('button', { type: 'button', className: 'ctl', textContent: '<' }); less.setAttribute('aria-label', 'One fewer note');
  const more = el('button', { type: 'button', className: 'ctl', textContent: '>' }); more.setAttribute('aria-label', 'One more note');
  less.addEventListener('click', () => setCount(s.scale.maxNotes - 1));
  more.addEventListener('click', () => setCount(s.scale.maxNotes + 1));
  countOut.textContent = `#${s.scale.maxNotes}`;
  const countRow = el('div', { className: 'row' }, less, range, more, countOut);
  range.style.flex = '1';
  const count = controls.field('scale.count', countRow);

  const scale = select(controls, 'scale.name', SCALES.map((x) => [x.name, x.name + (x.modal ? ' (mode)' : '')]), s.scale.name, (v) => { s.scale.name = v; relayout(); });
  const base = select(controls, 'scale.base', Array.from({ length: 61 }, (_, i) => [36 + i, `${midiNoteName(36 + i)} (${36 + i})`]), s.scale.baseNote, (v) => { s.scale.baseNote = Number(v); relayout(); });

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
    btn('order.remove', () => { const a = names(); if (a[sel] === 'Silence') { a.splice(sel, 1); sel = Math.min(sel, a.length - 1); commit(a); } }),
    btn('order.up', () => { const a = names(); if (sel > 0) { [a[sel - 1], a[sel]] = [a[sel], a[sel - 1]]; sel -= 1; commit(a); } }),
    btn('order.down', () => { const a = names(); if (sel >= 0 && sel < a.length - 1) { [a[sel + 1], a[sel]] = [a[sel], a[sel + 1]]; sel += 1; commit(a); } }));

  function renderOrder() {
    const inst = state.inst;
    const orderable = inst && !inst.scalable && !['midi', 'relative'].includes(inst.kind);
    list.hidden = !orderable; buttons.hidden = !orderable;
    scale.input.disabled = !inst?.scalable; base.input.disabled = !inst?.scalable;
    orderNote.textContent = !inst ? '' : orderable
      ? `${inst.metadata.icon} ${inst.metadata.name}: the first ${Math.min(s.scale.maxNotes, names().length)} are on the screen.`
      : `${inst.metadata.icon} ${inst.metadata.name} is ${inst.scalable ? 'melodic: its notes come from the scale and base note.' : `a ${inst.kind} instrument; its order is fixed.`}`;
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
  const orderField = controls.field('order.list', el('div', { className: 'col' }, orderNote, list, buttons));
  orderField.classList.add('stack');
  body.append(cols([count, scale, base], [orderField]));
  renderOrder();
  return { rebuilt: renderOrder };
}

// ---- Video (VideoOptions): tracker and camera

function buildVideo(body) {
  const s = state.setup;
  const camBtn = controls.button('camera.start', () => (camera.running ? (camera.stop(), screen?.cameraChanged?.()) : startCamera()));
  const fileInput = el('input', { type: 'file', accept: 'video/*', hidden: true });
  fileInput.addEventListener('change', async () => {
    if (!fileInput.files[0]) return;
    await camera.startFile(fileInput.files[0]);
    $('#video').classList.remove('mirrored');
    if (s.tracker.type === 'pointer') { setTracker('motion'); tracker.set('motion'); }
    screen?.cameraChanged?.();
  });
  const tracker = segmented(controls, 'tracker.type', TRACKER_INFO.map((t) => ({ value: t.id, icon: t.icon, label: t.title, alt: t.alt })),
    s.tracker.type, (v) => setTracker(v));
  body.append(cols(
    [
      tracker,
      segmented(controls, 'camera.facing', [{ value: 'user', label: 'Front' }, { value: 'environment', label: 'Back' }], s.camera.facing,
        (v) => { s.camera.facing = v; if (camera.running) { camera.stop(); startCamera(); } }),
      el('div', { className: 'row' }, camBtn, controls.button('camera.file', () => fileInput.click()), fileInput),
      toggle(controls, 'looks.video', !s.camera.hideVideo, (v) => { s.camera.hideVideo = !v; $('#video').classList.toggle('hidden', !v); }),
      slider(controls, 'camera.zoom', { min: 1, max: 4, step: 0.1, value: s.camera.zoom, fmt: (v) => `${v.toFixed(1)}×`, onInput: (v) => { s.camera.zoom = v; camera.zoom = v; } }),
    ],
    [
      slider(controls, 'tracker.sensitivity', { min: 0.3, max: 4, step: 0.1, value: s.tracker.params.sensitivity, fmt: (v) => v.toFixed(1), onInput: (v) => { s.tracker.params.sensitivity = v; state.tracker?.configure?.(s.tracker.params); } }),
      toggle(controls, 'tracker.showFeatures', s.tracker.params.showFeatures, (v) => { s.tracker.params.showFeatures = v; }),
      el('div', { className: 'row' }, controls.button('tracker.colorClear', () => { s.tracker.params.colorCodes = []; state.tracker?.clear?.(); status('Colors forgotten. Double-click the video to learn a color.'); })),
      el('div', { className: 'log', textContent: TRACKER_INFO.map((t) => `${t.icon} ${t.title}: ${t.help}`).join('\n\n') }),
    ],
  ));
  const cameraChanged = () => camBtn.setAttribute('aria-pressed', String(camera.running));
  cameraChanged();
  return { cameraChanged };
}

// ---- Timing (QuantOptions)

const TIMING_STYLES = [['now', 'None'], ['last', 'Last'], ['dotty', 'Dotted'], ['echo', 'Echo'], ['scaleUp', 'Up'], ['mordent', 'Mordent'], ['walk', 'Walk'], ['bach', 'Bach'], ['saron', 'Saron']];
function buildTiming(body) {
  const s = state.setup;
  body.append(cols([
    segmented(controls, 'timing.action', TIMING_STYLES.map(([value, label]) => ({ value, label })), s.timing.action,
      (v) => { s.timing.action = v; scheduler.setTiming(s.timing); }, { small: true }),
    slider(controls, 'timing.bpm', { min: 30, max: 240, step: 1, value: s.timing.bpm, fmt: (v) => `${v}`, onInput: (v) => { s.timing.bpm = v; scheduler.setTiming(s.timing); } }),
    el('div', { className: 'note', textContent: 'Dotted, Echo, Up, Mordent, Walk, Bach and Saron play like Last in this prototype.' }),
  ]));
}

// ---------------------------------------------------------------- Setup tab

let setupList; let peopleFields = [];
function buildSetupView() {
  const v = $('#view-setup');
  const setupInput = el('input', { type: 'file', multiple: true, hidden: true, accept: '.aumi,.plist,.json' });
  setupInput.addEventListener('change', () => { openSetupFiles(setupInput.files); setupInput.value = ''; });
  setupList = new SearchSortList({
    label: 'Setups',
    key: (s) => s.metadata.name,
    searchFields: (s) => [s.metadata.name, s.people.userName, s.people.institution, s.instrument.name ?? '', ...(s.metadata.tags ?? [])],
    sorts: [
      { id: 'modified', title: 'Recent', compare: (a, b) => String(b.metadata.modified).localeCompare(String(a.metadata.modified)) },
      { id: 'name', title: 'Name', compare: (a, b) => a.metadata.name.localeCompare(b.metadata.name) },
      { id: 'inst', title: 'Instrument', compare: (a, b) => String(a.instrument.name).localeCompare(String(b.instrument.name)) },
    ],
    render: (s) => el('div', { className: 'item' }, el('span', { className: 'ic', textContent: s.metadata.icon || '⚙️' }),
      el('span', {}, el('div', { className: 'nm', textContent: s.metadata.name }),
        el('div', { className: 'sub', textContent: [s.instrument.name, s.layout.macro, s.tracker.type, s.people.userName, s.people.institution].filter(Boolean).join(' · ') }))),
    onSelect: (s) => applySetup(structuredClone(s), { label: `Setup "${s.metadata.name}"` }),
  });
  peopleFields = ['userName', 'institution', 'program', 'administrator'].map((k) => {
    const f = textField(controls, `people.${k}`, state.setup.people[k], (val) => { state.setup.people[k] = val; saveLastSetup(); });
    f.key = k;
    return f;
  });
  const logo = el('img', { className: 'logo', src: 'img/logo.png', alt: 'AUMI — Adaptive Use Musical Instruments' });
  const listField = controls.field('setup.list', setupList.el);
  listField.classList.add('stack');
  v.append(el('div', { className: 'scroll' },
    logo,
    el('div', { className: 'people' }, ...peopleFields),
    el('div', { className: 'row', style: 'margin:14px 0' },
      controls.button('setup.open', () => setupInput.click()),
      controls.button('setup.save', async () => {
        const name = prompt('Setup name', state.setup.metadata.name);
        if (!name) return;
        state.setup.metadata.name = name; state.setup.metadata.uinames.default = name;
        await setupsStore.put(name, structuredClone(state.setup)); refreshSetupList();
        download(`${name}.aumi`, writeSetupJSON(state.setup), 'application/json');
      }),
      controls.button('setup.saveLegacy', () => download(`${state.setup.metadata.name}-ios.aumi`, writeLegacySetup(state.setup), 'application/x-plist')),
      setupInput),
    listField,
    el('div', { className: 'version', textContent: `AUMI Together prototype ${VERSION}` })));
  refreshSetupList();
}

function refreshSetupView() {
  for (const f of peopleFields) f.set(state.setup.people[f.key]);
  if (setupList) setupList.setSelected(state.setup.metadata.name);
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
    if (screen) { e.preventDefault(); closeScreen(); } else if (view === 'play') engine.panic();
    return;
  }
  if (e.target.matches('input, select, textarea')) return;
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
  selectView('play');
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
window.aumi = { state, cache, engine, controls, srcKey, openScreen, selectView };
main();
