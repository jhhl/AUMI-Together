// Reader/writer for AUMI setup files (.aumi).
//
// Legacy AUMI iOS (Setup.m, versions 1.0 – 1.5) stores an NSDictionary as a plist:
//   { version, userName|user_name, institution, program, administrator,
//     (institution, program and administrator served AUMI iOS's statistics tools, which AUMI
//     Together doesn't have: they are not read, and written as empty strings)
//     instrumentName | instrument(index), instrumentDIT, originURL, assignment[],
//     environment: { version:"1.0"|"1.1"|"1.2", ...Environment.m pickleDict } }
// Following AUMI iOS rel2.2.3:
// Environment 1.1 replaced cameraFrontBack with cameraWhich (a camera's name), cameraRotation
// (0 = 0°, 1 = 180°) and cameraMirror (0 = on, 1 = off), and added smooth and boxFraction.
// Environment 1.2 added the pose tracker's pose_learning_sensitivity, pose_matching_sensitivity
// and pose_enhance. AUMI iOS ignores an environment whose version it doesn't know (it uses defaults).
//
// AUMI Together's own setups are JSON, { type:"aumi.setup", environmentVersion:"2.0", ... }.
// Environment 2.0 is also what AUMI Together writes for AUMI iOS (which is moving to 2.0): the
// Relative tracker is trackerType 6 (it replaces the "<name> REL" relative instruments), and it adds
// brightness, contrast, relativeReturnTime, relativeStillLimit and facePoint. The outer setup version stays 1.5 (Setup.m accepts
// only 1.0–1.5). Older setups are migrated to 2.0 on reading (migrateToV2).
// AUMI Together setups are JSON (wiki: "Setup object"). Both are normalized to the
// same Setup structure by parseSetup().

import { chordFromLegacy, chordToLegacy, ARP_ORDERS, ARP_DIVISIONS, TIMING_STYLES } from '../audio/scheduler.js';
import { parsePlist, plistKind, writeXmlPlist } from './plist.js';
import { toText } from './bytes.js';
import { makeMetadata } from '../model/metadata.js';
import { REL_SUFFIX } from '../model/instrument.js';
import { RELATIVE_DEFAULTS } from '../trackers/trackers.js';
import { LAYOUT_MACROS, RETIRED_LAYOUTS } from '../model/layout.js';
import {
  LAYOUTS, POLYPHONY, TRACKERS, ACTIONS, CHORDS, DITS, enumValue, enumIndex,
} from '../model/legacyEnums.js';

export const SETUP_TYPE = 'aumi.setup';
export const SETUP_FORMAT_VERSION = 1;
/** AUMI Together's environment version, written in every setup it makes (AUMI iOS rel2.2.3 is at 1.2). */
export const ENVIRONMENT_VERSION = '2.0';
/** Plist environment versions that can be read (AUMI iOS 1.x, and 2.0 as AUMI Together writes it). */
export const IOS_ENVIRONMENT_VERSIONS = ['1.0', '1.1', '1.2', '2.0'];
/** AUMI iOS PoseDetector.h defaults. */
export const POSE_DEFAULTS = Object.freeze({ learning: 0.05, matching: 0.15, enhance: false });
const LEGACY_VERSIONS = ['1.0', '1.1', '1.2', '1.3', '1.4', '1.5'];

/** Environments.m -defaultEnvironmentsDict, used to fill gaps in old files. */
export const LEGACY_ENV_DEFAULTS = Object.freeze({
  version: '1.0', name: 'Piano Env', volume: 1.0,
  zoom: 1, multiplier: 1, features: 64, minDist: 4.0, sensitivity: 1.5,
  colorDebug: 0, colorMap: '',
  baseMIDINote: 60, scaleName: 'Chromatic', maxNumberOfNotes: 5,
  instrumentLayout: 0, layoutLock: 0, layoutReverse: 0,
  targetSpanWidth: 0.95, targetSpanHeight: 0.40,
  targetRectBorderColor: ' 0.7,0.4,0.5,1.0', targetRectBorderWidth: 4.0,
  guideBorderColor: '0.000,1.000,0.800,0.602', guideBorderWidth: 1,
  cursorColor: '0.800,1.000,0.000,0.750', cursorSize: 70.0, cursorImageName: '',
  backgroundColor: '0.800,0.8000,0.000,1.0', backgroundImageName: '', backgroundHiImageName: '',
  midiChannel: 0, midiProgram: 0, midiOffDelay: 0.2,
  cutoffTime: 0.0, dwell: 0, monophonic: 0,
  useVelocity: 0, lowVelocity: 0.95, highVelocity: 1.0, // rel2.2.3 default low velocity 0.95
  recordMovementLog: 0, recordEventLog: 0,
  trackerType: 0, hideVideo: 0, cameraFrontBack: 0, cameraPreset: 1,
  actionType: 0, quantBPM: 120.0, quantSPB: 1, echos: 0, cNotes: 0,
  showNames: 0, showFeatures: 0,
});

// ---------------------------------------------------------------- colors

/** "r,g,b,a" floats (AUMI Globals -colorToString:) -> "#rrggbbaa" */
export function legacyColorToCss(s, fallback = '#000000ff') {
  if (typeof s !== 'string' || !s.trim()) return fallback;
  const parts = s.split(',').map((x) => Number.parseFloat(x));
  if (parts.length < 3 || parts.some((x) => Number.isNaN(x))) return fallback;
  const [r, g, b, a = 1] = parts;
  const h = (v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}${h(a)}`;
}

/** "#rgb" | "#rrggbb" | "#rrggbbaa" -> "r,g,b,a" with 3 decimals */
export function cssColorToLegacy(css) {
  let h = String(css).replace('#', '');
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  if (h.length === 6) h += 'ff';
  const n = [0, 2, 4, 6].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  return n.map((v) => v.toFixed(3)).join(',');
}

/** Legacy color-tracker map "0AF0B01C0..." (3 hex digits per rgb4 code) -> sorted list of codes */
export function parseColorMap(s) {
  const codes = [];
  if (typeof s !== 'string') return codes;
  for (let i = 0; i + 3 <= s.length; i += 3) {
    const v = parseInt(s.slice(i, i + 3), 16);
    if (Number.isNaN(v) || v >= 4096) return []; // AUMI gives up on incompatible maps
    codes.push(v);
  }
  return codes;
}
export function colorMapToString(codes) {
  return [...codes].sort((a, b) => a - b).map((c) => c.toString(16).toUpperCase().padStart(3, '0')).join('');
}

// ---------------------------------------------------------------- defaults

export function defaultSetup() {
  return makeSafe(legacyToSetup({ version: '1.5', instrumentName: 'Piano', environment: { ...LEGACY_ENV_DEFAULTS } }).setup);
}

/**
 * AUMI's built-in defaults (Environments defaultEnvironmentsDict), extended with safe values for
 * what AUMI iOS didn't have: a plain camera picture and no arpeggio or held patterns.
 */
export const SAFE_DEFAULTS = Object.freeze({
  camera: { facing: 'user', deviceId: '', label: '', preset: 1, zoom: 1, rotate: 0, mirror: true, brightness: 1, contrast: 1, multiplier: 1, hideVideo: false },
  timing: { chordNotes: [], arp: { on: false, division: 4, order: 'up' }, whole: false },
});

const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

/**
 * Keep camera, timing, arpeggio and layout settings in their safe ranges (the ranges of the controls),
 * so a hand-edited or damaged setup can't leave the picture black or the tempo absurd.
 */
export function makeSafe(setup) {
  const c = (setup.camera ??= {}); const d = SAFE_DEFAULTS.camera;
  c.facing = c.facing === 'environment' ? 'environment' : 'user';
  c.deviceId = typeof c.deviceId === 'string' ? c.deviceId : '';
  c.label = typeof c.label === 'string' ? c.label : '';
  c.preset = Math.round(clamp(c.preset, 0, 3, d.preset));
  c.zoom = clamp(c.zoom, 1, 4, d.zoom);
  c.rotate = [0, 90, 180, 270].includes(Number(c.rotate)) ? Number(c.rotate) : 0;
  c.mirror = typeof c.mirror === 'boolean' ? c.mirror : c.facing === 'user';
  c.brightness = clamp(c.brightness, 0.3, 2, d.brightness);
  c.contrast = clamp(c.contrast, 0.3, 3, d.contrast);
  c.multiplier = clamp(c.multiplier, 1, 4, d.multiplier);
  c.hideVideo = Boolean(c.hideVideo);

  const tp = ((setup.tracker ??= {}).params ??= {});
  if (!['nose', 'forehead', 'halo'].includes(tp.facePoint)) tp.facePoint = 'nose';

  const t = (setup.timing ??= {});
  if (!TIMING_STYLES.some((x) => x.id === t.action)) t.action = 'now';
  t.bpm = clamp(t.bpm, 20, 300, 120);
  t.spb = Math.round(clamp(t.spb, 1, 8, 1));
  t.echos = Math.round(clamp(t.echos, 1, 33, 1)); // 33 = ∞
  t.chordNotes = Array.isArray(t.chordNotes)
    ? [...new Set(t.chordNotes.map(Number).filter((n) => Number.isInteger(n) && n >= 2 && n <= 12))].sort((a, b) => a - b)
    : [];
  const a = t.arp && typeof t.arp === 'object' ? t.arp : {};
  t.arp = {
    on: Boolean(a.on),
    division: ARP_DIVISIONS.includes(Number(a.division)) ? Number(a.division) : 4,
    order: ARP_ORDERS.some((o) => o.id === a.order) ? a.order : 'up',
  };
  t.whole = Boolean(t.whole);
  if (t.polyphony === 'whole') t.polyphony = 'splice'; // the web's old "Monophonic whole" is now splice, as in AUMI iOS
  if (!['poly', 'mono', 'splice'].includes(t.polyphony)) t.polyphony = 'poly';

  // layouts that are no longer offered (ring, spiral) open as their replacement
  const l = (setup.layout ??= {});
  l.macro = RETIRED_LAYOUTS[l.macro] ?? l.macro;
  if (!LAYOUT_MACROS.some((m) => m.id === l.macro)) l.macro = 'vertical';
  return setup;
}

/**
 * Bring a setup from before environment 2.0 up to 2.0 (AUMI iOS 1.x plists, and AUMI Together
 * setups saved before the Relative tracker): camera brightness and contrast get their defaults,
 * and an AUMI "<name> REL" relative instrument becomes the instrument itself + the Relative tracker.
 */
export function migrateToV2(setup) {
  const c = (setup.camera ??= {});
  c.brightness ??= 1;
  c.contrast ??= 1;
  const ins = setup.instrument;
  if (ins && ((typeof ins.name === 'string' && ins.name.endsWith(REL_SUFFIX)) || /relative$/.test(ins.dit ?? ''))) {
    if (ins.name?.endsWith(REL_SUFFIX)) ins.name = ins.name.slice(0, -REL_SUFFIX.length);
    ins.dit = null; // melodic or percussive: found by name
    (setup.tracker ??= { params: {} }).type = 'relative';
  }
  setup.environmentVersion = ENVIRONMENT_VERSION;
  return setup;
}

// ---------------------------------------------------------------- reading

/**
 * Parse any setup file (legacy plist, binary plist, or JSON).
 * @returns {{ setup: object, format: string, warnings: string[], legacy?: object }}
 */
export function parseSetup(input, { fileName = '' } = {}) {
  const kind = plistKind(input);
  if (kind === 'json') {
    const obj = JSON.parse(toText(input));
    if (obj.type === SETUP_TYPE) {
      const warnings = [];
      const v = obj.environmentVersion;
      // setups saved before versions were recorded are early AUMI Together 2.0 setups
      if (v !== undefined && Number.parseInt(v, 10) !== Number.parseInt(ENVIRONMENT_VERSION, 10)) {
        warnings.push(`Setup environment version ${v} is not ${ENVIRONMENT_VERSION}; reading what is known.`);
      }
      const setup = normalizeSetup(obj);
      setup.environmentVersion = ENVIRONMENT_VERSION;
      return { setup, format: 'json', warnings };
    }
    // a legacy dictionary that someone converted to JSON
    return { ...legacyToSetup(obj, fileName), format: 'json-legacy' };
  }
  if (kind === 'xml-plist' || kind === 'binary-plist') {
    const dict = parsePlist(input);
    return { ...legacyToSetup(dict, fileName), format: kind };
  }
  throw new Error('Not an AUMI setup file (expected plist or JSON)');
}

/** Environment 1.0: cameraFrontBack; 1.1: a camera name (front unless it says back/rear). */
function cameraFacing(E, env11) {
  if (!env11) return num(E.cameraFrontBack, 0) === 0 ? 'user' : 'environment';
  return /back|rear/i.test(String(E.cameraWhich ?? '')) ? 'environment' : 'user';
}

const round4 = (v) => Math.round(v * 1e4) / 1e4;

function num(v, d) { const n = typeof v === 'boolean' ? Number(v) : Number(v); return Number.isFinite(n) ? n : d; }
function bool(v, d = false) { return v === undefined || v === null ? d : Boolean(num(v, 0)); }
function str(v, d = '') { return typeof v === 'string' ? v : d; }

/** Map a legacy Setup.m dictionary to an AUMI Together Setup object. */
export function legacyToSetup(dict, fileName = '') {
  const warnings = [];
  if (!dict || typeof dict !== 'object') throw new Error('Setup root is not a dictionary');
  const version = String(dict.version ?? '');
  if (!LEGACY_VERSIONS.includes(version)) warnings.push(`Unknown legacy setup version "${version}"; reading anyway.`);

  let envIn = dict.environment && typeof dict.environment === 'object' ? dict.environment : {};
  const envVersion = String(envIn.version ?? '1.0');
  if (!dict.environment) warnings.push('No environment dictionary; using AUMI defaults.');
  else if (!IOS_ENVIRONMENT_VERSIONS.includes(envVersion)) {
    // as AUMI iOS does (Environments -setCurrentWithPickleDict:), an unknown environment gets the defaults
    warnings.push(`Unknown environment version "${envVersion}"; using AUMI defaults for the environment.`);
    envIn = {};
  }
  const env11 = Boolean(dict.environment) && ['1.1', '1.2', '2.0'].includes(envVersion); // 1.1 camera fields and later
  const env20 = Boolean(dict.environment) && envVersion === '2.0';
  const env12 = Boolean(dict.environment) && (envVersion === '1.2' || env20);
  const E = { ...LEGACY_ENV_DEFAULTS, ...envIn };
  if (num(E.midiOffDelay, 0) === 0) E.midiOffDelay = 0.2; // Environment.m does this too

  const userName = str(dict.userName, str(dict.user_name));
  const instrumentName = typeof dict.instrumentName === 'string' ? dict.instrumentName : null;
  const ditIndex = dict.instrumentDIT !== undefined ? num(dict.instrumentDIT, null) : null;
  if (!instrumentName && dict.instrument !== undefined) {
    warnings.push(`Setup refers to instrument by list index (${dict.instrument}); AUMI 1.0–1.1 ordering is assumed.`);
  }
  const colorCodes = parseColorMap(E.colorMap);
  if (E.colorMap && !colorCodes.length) warnings.push('Color tracker map was not readable and was dropped.');

  const cursorSize = Math.max(10, Math.min(300, num(E.cursorSize, 70)));
  const baseName = fileName.replace(/\.[^.]+$/, '');

  const setup = {
    type: SETUP_TYPE,
    formatVersion: SETUP_FORMAT_VERSION,
    environmentVersion: ENVIRONMENT_VERSION,
    metadata: makeMetadata({
      name: userName || baseName || str(E.name, 'Setup'),
      icon: '⚙️',
      description: '',
      tags: ['imported', `aumi-ios-${version || 'unknown'}`],
      comment: `Converted from AUMI iOS setup version ${version}`,
    }),
    people: { userName },
    instrument: {
      name: instrumentName,
      legacyIndex: instrumentName ? null : (dict.instrument !== undefined ? num(dict.instrument, 0) : null),
      dit: ditIndex !== null ? enumValue(DITS, ditIndex, null) : null,
      originURL: str(dict.originURL),
      assignment: Array.isArray(dict.assignment) ? dict.assignment.map(String) : [],
    },
    scale: {
      name: str(E.scaleName, 'Chromatic'),
      baseNote: num(E.baseMIDINote, 60),
      maxNotes: num(E.maxNumberOfNotes, 5),
    },
    layout: {
      macro: enumValue(LAYOUTS, num(E.instrumentLayout, 0), 'vertical'),
      reverse: bool(E.layoutReverse),
      lock: bool(E.layoutLock),
      span: { w: num(E.targetSpanWidth, 0.95), h: num(E.targetSpanHeight, 0.4) },
      // space between sound areas; AUMI 1.1 boxFraction scales the 95%-wide bars
      gap: env11 && E.boxFraction ? round4(Math.min(0.9, Math.max(0, 1 - 0.95 * Math.min(1, Math.max(0.1, num(E.boxFraction, 1)))))) : 0.05,
      showNames: bool(E.showNames),
    },
    tracker: {
      type: enumValue(TRACKERS, num(E.trackerType, 0), 'motion'),
      params: {
        features: num(E.features, 64),
        minDist: num(E.minDist, 4),
        sensitivity: num(E.sensitivity, 1.5),
        colorCodes,
        colorDebug: bool(E.colorDebug),
        showFeatures: bool(E.showFeatures),
        // how gently the motion tracker's cursor follows motion (0 = not at all); AUMI 1.1 "smooth"
        smoothing: env11 && E.smooth !== undefined ? Math.min(0.95, Math.max(0, num(E.smooth, 0))) : 0, // off by default, as AUMI iOS
        colorRange: 4, // new: how close a color must be to a tracked color (1–8)
        // Relative tracker: seconds to glide back, and how little motion counts as still
        returnTime: env20 ? Math.min(0.2, Math.max(0.1, num(E.relativeReturnTime, RELATIVE_DEFAULTS.returnTime))) : RELATIVE_DEFAULTS.returnTime,
        facePoint: env20 && ['nose', 'forehead', 'halo'].includes(E.facePoint) ? E.facePoint : 'nose', // Face tracker: where the cursor goes
        stillLimit: env20 ? Math.min(0.05, Math.max(0.001, num(E.relativeStillLimit, RELATIVE_DEFAULTS.stillLimit))) : RELATIVE_DEFAULTS.stillLimit,
        // AUMI iOS pose tracker (environment 1.2); kept for setups, not used here yet. 0 means default.
        pose: {
          learning: env12 && num(E.pose_learning_sensitivity, 0) ? num(E.pose_learning_sensitivity, 0) : POSE_DEFAULTS.learning,
          matching: env12 && num(E.pose_matching_sensitivity, 0) ? num(E.pose_matching_sensitivity, 0) : POSE_DEFAULTS.matching,
          enhance: env12 ? bool(E.pose_enhance) : POSE_DEFAULTS.enhance,
        },
      },
    },
    camera: {
      facing: cameraFacing(E, env11),
      deviceId: '', // new: a specific camera, when there are more than front and back
      label: env11 && typeof E.cameraWhich === 'string' && !/^(default|front|back|rear) camera$/i.test(E.cameraWhich.trim()) ? E.cameraWhich : '', // AUMI 1.1 camera name, if specific
      preset: num(E.cameraPreset, 1),
      zoom: num(E.zoom, 1),
      multiplier: num(E.multiplier, 1),
      hideVideo: bool(E.hideVideo),
      rotate: env11 && num(E.cameraRotation, 0) === 1 ? 180 : 0, // 0, 90, 180, 270 (AUMI 1.1: 0 or 180)
      mirror: env11 ? num(E.cameraMirror, 0) === 0 : num(E.cameraFrontBack, 0) === 0, // 1.0: front camera only
      brightness: env20 ? num(E.brightness, 1) : 1, // environment 2.0
      contrast: env20 ? num(E.contrast, 1) : 1, // environment 2.0
    },
    timing: {
      action: enumValue(ACTIONS, num(E.actionType, 0), 'now'),
      bpm: num(E.quantBPM, 120),
      spb: num(E.quantSPB, 1),
      echos: num(E.echos, 1) > 32 ? 33 : Math.max(1, num(E.echos, 1)), // AUMI ∞ = INFINITE_ECHOS (256) → 33
      chord: enumValue(CHORDS, Math.max(0, num(E.cNotes, 0)), 'none'),
      // new: chord as toggles of scale degrees 2–12 (relative to the scale), and an arpeggiator
      ...chordFromLegacy(enumValue(CHORDS, Math.max(0, num(E.cNotes, 0)), 'none')),
      cutoffTime: num(E.cutoffTime, 0),
      dwell: num(E.dwell, 0),
      polyphony: enumValue(POLYPHONY, num(E.monophonic, 0), 'poly'),
      whole: false, // new: Finish pattern — new notes wait until the pattern is done
    },
    sound: {
      volume: num(E.volume, 1),
      useVelocity: bool(E.useVelocity),
      lowVelocity: num(E.lowVelocity, 0.15),
      highVelocity: num(E.highVelocity, 1),
    },
    midi: {
      channel: num(E.midiChannel, 0),
      program: num(E.midiProgram, 0),
      offDelay: num(E.midiOffDelay, 0.2),
    },
    skin: {
      soundArea: {
        edgeColor: legacyColorToCss(E.targetRectBorderColor, '#b36680ff'),
        edgeWidth: num(E.targetRectBorderWidth, 4),
      },
      guide: { color: legacyColorToCss(E.guideBorderColor, '#00ffcc99'), width: num(E.guideBorderWidth, 1) },
      cursor: { color: legacyColorToCss(E.cursorColor, '#ccff00bf'), size: cursorSize, image: str(E.cursorImageName) },
      background: { color: legacyColorToCss(E.backgroundColor, '#cccc00ff'), image: str(E.backgroundImageName) },
    },
    logging: { movement: false, events: false }, // AUMI never restores recording on load (Setup -adjustSetup)
  };
  if (setup.tracker.type === 'pose') {
    warnings.push('The Pose tracker (AUMI iOS 2.2.3) is not in AUMI Together yet; using the Motion tracker. Its pose settings are kept.');
    setup.tracker.type = 'motion';
  }
  if (!env20) migrateToV2(setup); // AUMI iOS 1.x
  return { setup: makeSafe(setup), warnings, legacy: dict };
}

/** Fill in any missing fields of a JSON setup with defaults. */
export function normalizeSetup(obj) {
  const d = defaultSetup();
  const merge = (a, b) => {
    if (Array.isArray(a) || typeof a !== 'object' || a === null) return b === undefined ? a : b;
    const out = { ...a };
    for (const k of Object.keys(b ?? {})) out[k] = merge(a[k], b[k]);
    return out;
  };
  // AUMI Together setups saved before the Relative tracker may name a "<name> REL" instrument;
  // migrating is harmless for 2.0 setups (no REL instruments are offered any more)
  const s = migrateToV2(merge(d, obj));
  s.people = { userName: str(s.people?.userName) }; // only the player's name (see the top of this file)
  return makeSafe(s);
}

// ---------------------------------------------------------------- writing

export function writeSetupJSON(setup) {
  const s = { ...setup, metadata: { ...setup.metadata, modified: new Date().toISOString() } };
  return JSON.stringify(s, null, 2);
}

/** Produce a setup 1.5 dictionary with an environment 2.0, then serialize as XML plist. */
export function setupToLegacyDict(setup) {
  const s = normalizeSetup(setup);
  const env = {
    version: ENVIRONMENT_VERSION,
    name: `${s.metadata.name} Env`,
    volume: s.sound.volume,
    multiplier: s.camera.multiplier,
    zoom: s.camera.zoom,
    features: s.tracker.params.features,
    minDist: s.tracker.params.minDist,
    sensitivity: s.tracker.params.sensitivity,
    colorMap: colorMapToString(s.tracker.params.colorCodes ?? []),
    colorDebug: s.tracker.params.colorDebug,
    showNames: s.layout.showNames,
    showFeatures: s.tracker.params.showFeatures,
    baseMIDINote: s.scale.baseNote,
    scaleName: s.scale.name,
    maxNumberOfNotes: s.scale.maxNotes,
    instrumentLayout: Math.max(0, LAYOUTS.indexOf(s.layout.macro)),
    boxFraction: round4(Math.min(1, Math.max(0.1, (1 - (s.layout.gap ?? 0.05)) / 0.95))),
    layoutLock: s.layout.lock,
    layoutReverse: s.layout.reverse,
    targetSpanWidth: s.layout.span.w,
    targetSpanHeight: s.layout.span.h,
    targetRectBorderColor: cssColorToLegacy(s.skin.soundArea.edgeColor),
    targetRectBorderWidth: s.skin.soundArea.edgeWidth,
    guideBorderColor: cssColorToLegacy(s.skin.guide.color),
    guideBorderWidth: s.skin.guide.width,
    cursorColor: cssColorToLegacy(s.skin.cursor.color),
    cursorSize: s.skin.cursor.size,
    cursorImageName: s.skin.cursor.image,
    backgroundColor: cssColorToLegacy(s.skin.background.color),
    backgroundImageName: s.skin.background.image,
    backgroundHiImageName: '',
    midiChannel: s.midi.channel,
    midiProgram: s.midi.program,
    midiOffDelay: s.midi.offDelay,
    cutoffTime: s.timing.cutoffTime,
    dwell: s.timing.dwell,
    monophonic: Math.max(0, POLYPHONY.indexOf(s.timing.polyphony)),
    useVelocity: s.sound.useVelocity,
    lowVelocity: s.sound.lowVelocity,
    highVelocity: s.sound.highVelocity,
    recordEventLog: false,
    recordMovementLog: false,
    trackerType: Math.max(0, TRACKERS.indexOf({ pointer: 'finger' }[s.tracker.type] ?? s.tracker.type)), // relative = 6 (2.0)
    relativeReturnTime: s.tracker.params.returnTime ?? RELATIVE_DEFAULTS.returnTime, // 2.0
    relativeStillLimit: s.tracker.params.stillLimit ?? RELATIVE_DEFAULTS.stillLimit, // 2.0
    facePoint: s.tracker.params.facePoint ?? 'nose', // 2.0: nose, forehead or halo
    brightness: s.camera.brightness ?? 1, // 2.0
    contrast: s.camera.contrast ?? 1, // 2.0
    hideVideo: s.camera.hideVideo,
    cameraFrontBack: s.camera.facing === 'user' ? 0 : 1, // for AUMI iOS before 2.2 (environment 1.0)
    cameraWhich: s.camera.label || (s.camera.facing === 'environment' ? 'Back Camera' : 'Front Camera'), // iOS camera names
    cameraRotation: s.camera.rotate === 180 ? 1 : 0, // AUMI iOS rotates 0° or 180° only
    cameraMirror: s.camera.mirror ? 0 : 1,
    smooth: s.tracker.params.smoothing ?? 0,
    pose_learning_sensitivity: s.tracker.params.pose?.learning ?? POSE_DEFAULTS.learning,
    pose_matching_sensitivity: s.tracker.params.pose?.matching ?? POSE_DEFAULTS.matching,
    pose_enhance: Boolean(s.tracker.params.pose?.enhance),
    cameraPreset: s.camera.preset,
    actionType: enumIndex(ACTIONS, s.timing.action),
    quantBPM: s.timing.bpm,
    quantSPB: s.timing.spb,
    echos: s.timing.echos >= 33 ? 256 : s.timing.echos, // ∞ → AUMI INFINITE_ECHOS
    cNotes: Math.max(0, CHORDS.indexOf(chordToLegacy(s.timing.chordNotes, s.timing.arp))),
  };
  // plist <true/> for booleans, as NSNumber bools come back from AUMI
  return {
    version: '1.5',
    userName: s.people.userName,
    institution: '', // AUMI iOS statistics fields, not used here
    program: '',
    administrator: '',
    instrumentName: s.instrument.name ?? 'Piano',
    instrumentDIT: s.instrument.dit ? Math.max(0, DITS.indexOf(s.instrument.dit)) : 0,
    environment: env,
    assignment: s.instrument.assignment ?? [],
    originURL: s.instrument.originURL ?? '',
  };
}

export function writeLegacySetup(setup) {
  return writeXmlPlist(setupToLegacyDict(setup));
}
