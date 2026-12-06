// AUMI Together prototype — app shell. Wires the modules together:
//   formats/*  readers for setups and instruments     model/*  slots, layouts, scales
//   audio/*    lazy sample cache + sound engine        trackers/*, camera/*  cursor sources
//   ui/*       control registry (id/title/icon/alt/help) and search/sort lists

import { parseSetup, defaultSetup, writeSetupJSON, writeLegacySetup } from './formats/aumiSetup.js';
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
import { buildSlots } from './model/soundOrder.js';
import { buildAreas, hitTest, LAYOUT_MACROS } from './model/layout.js';
import { midiNoteName, relativeOf, canBeRelative, REL_SUFFIX } from './model/instrument.js';
import { SampleCache, browserByteLoader, clearDiskCache, srcKey } from './audio/sampleCache.js';
import { SoundEngine, EventScheduler } from './audio/engine.js';
import { TRACKER_INFO, makeTracker } from './trackers/trackers.js';
import { Camera } from './camera/camera.js';
import {
  instrumentsStore, blobStore, setupsStore, prefsStore, saveImport, requestPersistence,
} from './storage/db.js';
import { ControlRegistry } from './ui/controls.js';
import { CONTROL_DEFS } from './ui/controlDefs.js';
import { SearchSortList } from './ui/searchList.js';

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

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
}

// ---------------------------------------------------------------- setup

function applySetup(setup, { warnings = [], label = '' } = {}) {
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
  renderPanels();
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
  toolbarButtons.camera?.setAttribute('aria-pressed', String(camera.running));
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
  toolbarButtons.camera?.setAttribute('aria-pressed', String(camera.running));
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

function draw() {
  const dpr = devicePixelRatio || 1;
  const W = surface.clientWidth; const H = surface.clientHeight;
  if (surface.width !== W * dpr || surface.height !== H * dpr) { surface.width = W * dpr; surface.height = H * dpr; }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const skin = state.setup.skin;
  if (!camera.running || state.setup.camera.hideVideo) { g.fillStyle = skin.background.color; g.globalAlpha = 0.25; g.fillRect(0, 0, W, H); g.globalAlpha = 1; }

  // span guide
  const sp = state.setup.layout.span;
  g.strokeStyle = skin.guide.color; g.lineWidth = skin.guide.width; g.setLineDash([6, 6]);
  g.strokeRect((0.5 - sp.w / 2) * W, (0.5 - sp.h / 2) * H, sp.w * W, sp.h * H);
  g.setLineDash([]);

  const showNames = state.setup.layout.showNames;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const a of state.areas) {
    if (a.slot.blank) continue;
    const q = a.quad;
    g.beginPath();
    g.moveTo(q[0] * W, q[1] * H);
    for (let i = 2; i < 8; i += 2) g.lineTo(q[i] * W, q[i + 1] * H);
    g.closePath();
    const active = a === state.activeArea;
    const even = a.index % 2 === 0;
    g.fillStyle = skin.soundArea.edgeColor;
    g.globalAlpha = active ? 0.65 : even ? 0.25 : 0.18;
    g.fill();
    g.globalAlpha = 1;
    // dashed edge while the sample is not loaded yet: lazy loading made visible
    const entry = state.inst.pool.find((p) => p.id === a.slot.sources[0]);
    const loaded = !entry || entry.src?.silence || cache.has(entry.src);
    g.setLineDash(loaded ? [] : [4, 4]);
    g.lineWidth = active ? skin.soundArea.edgeWidth + 2 : skin.soundArea.edgeWidth;
    g.strokeStyle = active ? '#ffffff' : skin.soundArea.edgeColor;
    g.stroke();
    g.setLineDash([]);
    if (showNames) {
      g.fillStyle = '#fff';
      g.font = `${Math.max(11, Math.min(18, a.bbox.w * W / 6))}px system-ui`;
      g.fillText(a.slot.uiname, a.center.x * W, a.center.y * H, a.bbox.w * W - 4);
    }
  }

  // tracker debug
  if (state.debug?.points && state.setup.tracker.params.showFeatures !== false) {
    g.fillStyle = 'rgba(79,195,247,.7)';
    for (const [x, y] of state.debug.points) g.fillRect(x * W - 1.5, y * H - 1.5, 3, 3);
  }
  if (state.debug?.box) {
    const b = state.debug.box;
    g.strokeStyle = 'rgba(79,195,247,.9)'; g.lineWidth = 2; g.strokeRect(b.x * W, b.y * H, b.w * W, b.h * H);
  }

  // cursor
  if (state.cursor.visible) {
    const c = skin.cursor;
    g.beginPath();
    g.arc(state.cursor.x * W, state.cursor.y * H, c.size / 2, 0, Math.PI * 2);
    g.fillStyle = c.color; g.fill();
    g.lineWidth = 2; g.strokeStyle = 'rgba(0,0,0,.5)'; g.stroke();
  }
}

// ---------------------------------------------------------------- toolbar

const toolbarButtons = {};
function buildToolbar() {
  const tb = $('#toolbar');
  toolbarButtons.menu = controls.button('panel.toggle', () => togglePanel());
  toolbarButtons.panic = controls.button('panic', () => engine.panic(), { className: 'danger' });
  toolbarButtons.camera = controls.button('camera.start', () => (camera.running ? (camera.stop(), toolbarButtons.camera.setAttribute('aria-pressed', 'false')) : startCamera()));
  toolbarButtons.help = controls.button('help.open', () => openHelp());
  toolbarButtons.camera.setAttribute('aria-pressed', 'false');
  tb.append(toolbarButtons.menu, toolbarButtons.panic, toolbarButtons.camera, toolbarButtons.help);
}

function togglePanel(force) {
  const p = $('#panel');
  p.hidden = force !== undefined ? !force : !p.hidden;
  toolbarButtons.menu.setAttribute('aria-expanded', String(!p.hidden));
  if (!p.hidden) p.querySelector('[aria-selected="true"]')?.focus();
}

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea')) return;
  if (e.key === 'Escape') engine.panic();
  if (e.key === 'm' || e.key === 'M') togglePanel();
  if (e.key === '?') openHelp();
});

// ---------------------------------------------------------------- help

function openHelp() {
  const d = $('#help');
  renderHelp('');
  d.showModal();
  $('#help-search').focus();
}
function renderHelp(q) {
  const body = $('#help-body');
  body.replaceChildren(...controls.helpSections(q).map(({ group, items }) => el('section', {},
    el('h2', { textContent: group }),
    el('dl', {}, ...items.flatMap((d) => [
      el('dt', {}, `${d.icon ?? ''} ${localized(d.title)}`, el('code', { textContent: d.id })),
      el('dd', {}, el('div', { className: 'alt', textContent: localized(d.alt) }), el('div', { textContent: localized(d.help) ?? '' })),
    ])))));
}
$('#help-search').addEventListener('input', (e) => renderHelp(e.target.value));
$('#help-close').addEventListener('click', () => $('#help').close());

// ---------------------------------------------------------------- panels

let instList; let setupList;
const TABS = [
  { id: 'inst', title: '🎹 Instruments' },
  { id: 'setup', title: '🗂 Setups' },
  { id: 'layout', title: '▦ Layout' },
  { id: 'track', title: '🎯 Tracking' },
  { id: 'timing', title: '⏱ Sound' },
];

function buildPanel() {
  const tabs = $('#tabs'); const panels = $('#tabpanels');
  for (const t of TABS) {
    const b = el('button', { type: 'button', textContent: t.title, id: `tab-${t.id}` });
    b.setAttribute('role', 'tab'); b.setAttribute('aria-controls', `panel-${t.id}`);
    b.addEventListener('click', () => selectTab(t.id));
    tabs.append(b);
    const p = el('section', { id: `panel-${t.id}`, className: 'tabpanel' });
    p.setAttribute('role', 'tabpanel'); p.setAttribute('aria-labelledby', `tab-${t.id}`);
    panels.append(p);
  }
  selectTab('inst');

  // instruments
  const dits = [...new Set(DITS.map((d) => d.replace('user-', '')))];
  instList = new SearchSortList({
    label: 'Instruments',
    key: (i) => i.id,
    searchFields: (i) => [i.metadata.name, localized(i.metadata.description), i.dit, ...(i.metadata.tags ?? [])],
    sorts: [
      { id: 'order', title: 'AUMI order', compare: byOrderThenName },
      { id: 'name', title: 'Name', compare: (a, b) => a.metadata.name.localeCompare(b.metadata.name) },
      { id: 'type', title: 'Type', compare: (a, b) => DITS.indexOf(a.dit) - DITS.indexOf(b.dit) || byOrderThenName(a, b) },
      { id: 'size', title: 'Number of sounds', compare: (a, b) => a.count - b.count },
    ],
    filters: [...dits.map((d) => ({ id: d, title: d === 'midi' ? 'MIDI' : `${DIT_ICONS[DITS.indexOf(d)]} ${d}`, test: (i) => i.dit.replace('user-', '') === d })),
      { id: 'mine', title: '😀 mine', test: (i) => i.user }],
    render: (i) => {
      const row = el('div', { className: 'item' },
        el('span', { className: 'ic', textContent: i.metadata.icon || DIT_ICONS[DITS.indexOf(i.dit)] }),
        el('span', {}, el('div', { className: 'nm', textContent: localized(i.metadata.uinames) || i.metadata.name }),
          el('div', { className: 'sub', textContent: `${DIT_ICONS[DITS.indexOf(i.dit)]} ${i.dit}${localized(i.metadata.description) ? ` · ${localized(i.metadata.description)}` : ''}` })),
        el('span', { className: 'meta', textContent: `${i.count} sounds` }));
      if (i.instrument && !i.derived) {
        const del = controls.button('inst.delete', (e) => { e.stopPropagation(); deleteInstrument(i); }, { showTitle: false });
        row.append(del);
        row.style.gridTemplateColumns = '2.2em 1fr auto auto';
      }
      return row;
    },
    onSelect: (i) => selectInstrument(i),
  });
  instList.setItems(allInstruments());

  const importInput = el('input', { type: 'file', multiple: true, hidden: true, accept: '.aumiinst,.zip,.tgz,.gz,.tar,.sfz,.sf2,.exs,audio/*' });
  importInput.addEventListener('change', () => { importFiles(importInput.files); importInput.value = ''; });
  const folderInput = el('input', { type: 'file', multiple: true, hidden: true, webkitdirectory: true });
  folderInput.addEventListener('change', () => { importFiles(folderInput.files); folderInput.value = ''; });
  const cacheInfo = el('div', { className: 'log' });
  const updateCacheInfo = () => { const s = cache.summary(); cacheInfo.textContent = `💾 ${s.entries} sounds in memory (${s.mb} MB) · ${s.loading} loading · ${s.queued} queued · ${s.hits} hits / ${s.misses} loads`; };
  cache.onChange(() => { clearTimeout(updateCacheInfo.t); updateCacheInfo.t = setTimeout(updateCacheInfo, 100); });
  updateCacheInfo();
  const folderBtn = el('button', { type: 'button', className: 'ctl', textContent: '📁 Folder…', title: 'Import a whole folder (SFZ/EXS with samples, or audio files)' });
  folderBtn.setAttribute('aria-label', 'Import a folder of instrument files');
  folderBtn.addEventListener('click', () => folderInput.click());
  $('#panel-inst').append(
    instList.el,
    el('div', { className: 'row' }, controls.button('inst.import', () => importInput.click()), folderBtn,
      controls.button('cache.clear', async () => { await clearDiskCache(); status('Disk cache cleared.'); })),
    importInput, folderInput, cacheInfo,
  );

  // setups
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
        el('div', { className: 'sub', textContent: [s.instrument.name, s.layout.macro, s.tracker.type, s.people.institution].filter(Boolean).join(' · ') }))),
    onSelect: (s) => applySetup(structuredClone(s), { label: `Setup "${s.metadata.name}"` }),
  });
  $('#panel-setup').append(
    el('div', { className: 'row' },
      controls.button('setup.open', () => setupInput.click()),
      controls.button('setup.save', async () => {
        const name = prompt('Setup name', state.setup.metadata.name) ?? state.setup.metadata.name;
        state.setup.metadata.name = name; state.setup.metadata.uinames.default = name;
        await setupsStore.put(name, structuredClone(state.setup)); refreshSetupList();
        download(`${name}.aumi`, writeSetupJSON(state.setup), 'application/json');
      }),
      controls.button('setup.saveLegacy', () => download(`${state.setup.metadata.name}-ios.aumi`, writeLegacySetup(state.setup), 'application/x-plist'))),
    setupInput, el('h2', { textContent: 'Saved in this browser' }), setupList.el,
  );
  refreshSetupList();
}

async function refreshSetupList() {
  try { setupList?.setItems(await setupsStore.values()); } catch { /* no IDB */ }
}

function selectTab(id) {
  for (const t of TABS) {
    const sel = t.id === id;
    $(`#tab-${t.id}`).setAttribute('aria-selected', String(sel));
    $(`#tab-${t.id}`).tabIndex = sel ? 0 : -1;
    $(`#panel-${t.id}`).hidden = !sel;
  }
}

/** Form controls bound to setup paths; rebuilt when a setup is applied. */
function renderPanels() {
  const s = state.setup;
  const sel = (id, options, value, onChange) => {
    const e = el('select');
    for (const [v, label] of options) e.append(new Option(label, v));
    e.value = String(value);
    e.addEventListener('change', () => onChange(e.value));
    return controls.label(id, e);
  };
  const range = (id, min, max, step, value, onInput, fmt = (v) => v) => {
    const e = el('input', { type: 'range', min, max, step, value });
    const out = el('output', { textContent: fmt(value) });
    e.addEventListener('input', () => { out.textContent = fmt(Number(e.value)); onInput(Number(e.value)); });
    const l = controls.label(id, e); l.append(out); l.style.gridTemplateColumns = '9.5em 1fr 3.5em'; return l;
  };
  const check = (id, value, onChange) => {
    const e = el('input', { type: 'checkbox', checked: value });
    e.addEventListener('change', () => onChange(e.checked));
    return controls.label(id, e);
  };
  const relayout = () => { rebuild(); prefsStore.put('lastSetup', s).catch(() => {}); };

  $('#panel-layout').replaceChildren(
    sel('layout.macro', LAYOUT_MACROS.map((m) => [m.id, `${m.icon} ${m.title}`]), s.layout.macro, (v) => { s.layout.macro = v; relayout(); }),
    check('layout.reverse', s.layout.reverse, (v) => { s.layout.reverse = v; relayout(); }),
    range('layout.spanW', 0.1, 1, 0.01, s.layout.span.w, (v) => { s.layout.span.w = v; relayout(); }, (v) => `${Math.round(v * 100)}%`),
    range('layout.spanH', 0.1, 1, 0.01, s.layout.span.h, (v) => { s.layout.span.h = v; relayout(); }, (v) => `${Math.round(v * 100)}%`),
    check('layout.names', s.layout.showNames, (v) => { s.layout.showNames = v; }),
    el('h2', { textContent: 'Notes' }),
    sel('scale.name', SCALES.map((x) => [x.name, x.name + (x.modal ? ' (mode)' : '')]), s.scale.name, (v) => { s.scale.name = v; relayout(); }),
    sel('scale.base', Array.from({ length: 61 }, (_, i) => [36 + i, `${midiNoteName(36 + i)} (${36 + i})`]), s.scale.baseNote, (v) => { s.scale.baseNote = Number(v); relayout(); }),
    range('scale.count', 1, 64, 1, s.scale.maxNotes, (v) => { s.scale.maxNotes = v; relayout(); }),
  );

  $('#panel-track').replaceChildren(
    sel('tracker.type', TRACKER_INFO.map((t) => [t.id, `${t.icon} ${t.title}`]), s.tracker.type === 'finger' ? 'pointer' : s.tracker.type, (v) => setTracker(v)),
    range('tracker.sensitivity', 0.3, 4, 0.1, s.tracker.params.sensitivity, (v) => { s.tracker.params.sensitivity = v; state.tracker?.configure?.(s.tracker.params); }),
    range('camera.zoom', 1, 4, 0.1, s.camera.zoom, (v) => { s.camera.zoom = v; camera.zoom = v; }, (v) => `${v}×`),
    el('div', { className: 'row' },
      controls.button('tracker.colorClear', () => { s.tracker.params.colorCodes = []; state.tracker?.clear?.(); status('Colors forgotten. Double-click the video to learn a color.'); }),
      (() => { const inp = el('input', { type: 'file', accept: 'video/*', hidden: true }); inp.addEventListener('change', async () => { if (inp.files[0]) { await camera.startFile(inp.files[0]); $('#video').classList.remove('mirrored'); if (s.tracker.type === 'pointer') setTracker('motion'); } }); const b = controls.button('camera.file', () => inp.click()); b.append(inp); return b; })()),
    el('div', { className: 'log', textContent: TRACKER_INFO.map((t) => `${t.icon} ${t.title}: ${t.help}`).join('\n\n') }),
  );

  const opts = () => engine.setOptions({
    volume: s.sound.volume, polyphony: s.timing.polyphony, cutoffTime: s.timing.cutoffTime,
    useVelocity: s.sound.useVelocity, lowVelocity: s.sound.lowVelocity, highVelocity: s.sound.highVelocity,
  });
  $('#panel-timing').replaceChildren(
    range('sound.volume', 0, 1.5, 0.01, s.sound.volume, (v) => { s.sound.volume = v; opts(); }, (v) => `${Math.round(v * 100)}%`),
    sel('timing.polyphony', [['poly', 'Poly'], ['mono', 'Mono'], ['splice', 'Splice']], s.timing.polyphony, (v) => { s.timing.polyphony = v; opts(); }),
    check('sound.velocity', s.sound.useVelocity, (v) => { s.sound.useVelocity = v; opts(); }),
    range('timing.cutoff', 0, 4, 0.05, s.timing.cutoffTime, (v) => { s.timing.cutoffTime = v; opts(); }, (v) => (v ? `${v}s` : 'off')),
    sel('timing.action', [['now', 'Now'], ['last', 'On the beat']], s.timing.action === 'now' ? 'now' : 'last', (v) => { s.timing.action = v; scheduler.setTiming(s.timing); }),
    range('timing.bpm', 30, 240, 1, s.timing.bpm, (v) => { s.timing.bpm = v; scheduler.setTiming(s.timing); }),
  );
}

// ---------------------------------------------------------------- start

async function main() {
  buildToolbar();
  await loadCatalog();
  buildPanel();
  let setup = defaultSetup();
  setup.tracker.type = 'pointer';
  setup.layout.showNames = true;
  try { const saved = await prefsStore.get('lastSetup'); if (saved) setup = saved; } catch { /* first run */ }
  applySetup(setup);
  requestAnimationFrame(frame);
  status('Click or touch the sound areas to play. ☰ Menu for instruments and setups, ❓ for help.', 8000);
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
window.aumi = { state, cache, engine, controls, srcKey };
main();
