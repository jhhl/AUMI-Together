import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { parsePlist, writeXmlPlist } from '../src/formats/plist.js';
import {
  parseSetup, writeLegacySetup, writeSetupJSON, defaultSetup, normalizeSetup, setupToLegacyDict, legacyColorToCss, cssColorToLegacy, parseColorMap, colorMapToString,
} from '../src/formats/aumiSetup.js';
import { readArchive, archiveKind } from '../src/formats/archive.js';
import { readAumiInst, harvestUserInstruments, instrumentsFromLegacyPlist } from '../src/formats/aumiInst.js';
import { toInstrumentFile, readInstrumentFile, summarize, encodePath } from '../src/formats/instrumentFile.js';
import { sfzToInstrument, sfzNote } from '../src/formats/sfz.js';
import { parseSoundFont, soundFontPresetToInstrument } from '../src/formats/soundfont.js';
import { parseExs, exsToInstrument } from '../src/formats/exs.js';

const fx = (name) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));

// ---------------------------------------------------------------- plist

test('XML plist round trip', () => {
  const v = { a: 1, b: 2.5, c: 'x & <y>', d: [true, false, 'z'], e: {}, f: [] };
  assert.deepEqual(parsePlist(writeXmlPlist(v)), v);
});

test('binary plist written by plutil matches XML plist', () => {
  assert.deepEqual(parsePlist(fx('legacy-1.5-binary.aumi')), parsePlist(fx('legacy-1.5.aumi')));
});

// ---------------------------------------------------------------- setups

test('legacy 1.5 setup maps every environment field', () => {
  const { setup, warnings, format } = parseSetup(fx('legacy-1.5.aumi'), { fileName: 'legacy-1.5.aumi' });
  assert.equal(format, 'xml-plist');
  assert.deepEqual(warnings, []);
  assert.equal(setup.metadata.name, 'Test Player');
  assert.deepEqual(setup.people, { userName: 'Test Player' }); // institution, program, administrator: iOS statistics only
  assert.equal(setup.instrument.name, 'Cats');
  assert.equal(setup.instrument.dit, 'percussive');
  assert.deepEqual(setup.instrument.assignment, ['Kitten 2', 'Silence', 'Aeow']);
  assert.equal(setup.scale.name, 'Penta');
  assert.equal(setup.scale.baseNote, 48);
  assert.equal(setup.scale.maxNotes, 9);
  assert.equal(setup.layout.macro, 'grid');
  assert.equal(setup.layout.lock, true);
  assert.deepEqual(setup.layout.span, { w: 0.9, h: 0.6 });
  assert.equal(setup.tracker.type, 'color');
  assert.deepEqual(setup.tracker.params.colorCodes, [0x0af, 0x0b0, 0xf00]);
  assert.equal(setup.camera.facing, 'environment');
  assert.equal(setup.camera.zoom, 2);
  assert.equal(setup.timing.action, 'echo');
  assert.equal(setup.timing.chord, '135');
  assert.equal(setup.timing.polyphony, 'mono');
  assert.equal(setup.timing.bpm, 96);
  assert.equal(setup.timing.cutoffTime, 0.5);
  assert.equal(setup.midi.offDelay, 0.2, 'zero midiOffDelay becomes 0.2 like Environment.m');
  assert.equal(setup.sound.useVelocity, true);
  assert.equal(setup.skin.soundArea.edgeColor, '#b36680ff');
  assert.equal(setup.logging.events, false, 'recording is never restored on load');
});

test('binary legacy setup parses identically', () => {
  const a = parseSetup(fx('legacy-1.5.aumi')).setup;
  const b = parseSetup(fx('legacy-1.5-binary.aumi')).setup;
  assert.deepEqual({ ...b, metadata: null }, { ...a, metadata: null });
});

test('legacy 1.0 setup: user_name, instrument index, default environment', () => {
  const { setup, warnings } = parseSetup(fx('legacy-1.0.aumi'));
  assert.equal(setup.people.userName, 'Old Timer');
  assert.equal(setup.instrument.name, null);
  assert.equal(setup.instrument.legacyIndex, 3);
  assert.equal(setup.scale.name, 'Chromatic');
  assert.ok(warnings.some((w) => /environment/.test(w)));
});

test('setup survives JSON and legacy-plist export', () => {
  const { setup } = parseSetup(fx('legacy-1.5.aumi'));
  const viaJson = parseSetup(writeSetupJSON(setup)).setup;
  assert.deepEqual({ ...viaJson, metadata: null }, { ...setup, metadata: null });
  const viaPlist = parseSetup(writeLegacySetup(setup)).setup;
  for (const k of ['instrument', 'scale', 'layout', 'tracker', 'camera', 'timing', 'sound', 'midi', 'skin']) {
    assert.deepEqual(viaPlist[k], setup[k], k);
  }
});

test('color helpers', () => {
  assert.equal(legacyColorToCss('1,0,0,1'), '#ff0000ff');
  assert.equal(cssColorToLegacy('#ff000080'), '1.000,0.000,0.000,0.502');
  assert.deepEqual(parseColorMap('FFF000'), [0xfff, 0]);
  assert.deepEqual(parseColorMap('XYZ'), []);
  assert.equal(colorMapToString([0xfff, 0x0a]), '00AFFF');
});

// ---------------------------------------------------------------- .aumiinst

for (const [file, kind] of [['Frogs.aumiinst', 'gzip'], ['Frogs-finder.aumiinst', 'zip']]) {
  test(`aumiinst ${kind}: archive + naming convention`, async () => {
    const bytes = fx(file);
    assert.equal(archiveKind(bytes), kind);
    const entries = await readArchive(bytes);
    assert.ok(entries.some((e) => e.path === 'Frogs/Frogs_60.mp3'));
    const { instruments, files, warnings } = await readAumiInst(bytes, { fileName: file });
    const byKind = Object.fromEntries(instruments.map((i) => [`${i.metadata.name}/${i.dit}`, i]));
    assert.deepEqual(Object.keys(byKind).sort(), ['Frogs/user-loop', 'Frogs/user-melodic', 'Frogs/user-percussive']);
    const mel = byKind['Frogs/user-melodic'];
    assert.equal(mel.midiLow, 60);
    assert.equal(mel.midiHigh, 62);
    assert.deepEqual(mel.pool.map((p) => p.rootNote), [60, 61, 62]);
    assert.equal(byKind['Frogs/user-percussive'].pool.length, 4);
    assert.equal(files.length, 4);
    assert.ok(files.every((f) => f.data.length > 1000 && f.data[0] === 0x49), 'mp3 data (ID3) intact');
    assert.ok(warnings.some((w) => /non-audio/.test(w)));
  });
}

test('harvest: holes disqualify melodic; root files use My Instrument', () => {
  const inst = harvestUserInstruments(['Bell_60.mp3', 'Bell_62.mp3', 'boing.wav'], { srcFor: (p) => ({ blob: p }) });
  const names = inst.map((i) => `${i.metadata.name}/${i.dit}`).sort();
  assert.deepEqual(names, ['Bell/user-percussive', 'My Instrument/user-percussive']);
});

test('migration: instrumentslist.plist -> one instrument file per sound folder', () => {
  const dict = {
    Piano: { icon: '🎹', type: 'samples', file: 'Sounds/Piano', order: 10, midiLow: 36, midiHi: '38', scalable: true, filenames: ['036', '037', '038'] },
    Fifths: { type: 'samples', file: 'Sounds/Fifth Loops', order: 16, scalable: true, looping: true, filenames: ['036'] },
    'Fifth Loops': { type: 'proximity', file: 'Sounds/Fifth Loops', order: 252, translateMIDIName: true, filenames: ['060', '067'] },
    Cats: { type: 'samples', file: 'Sounds/Cats', order: 40, filenames: ['Aeow', 'Kitten 1', 'Gone'] },
    MIDI: { type: 'midi', file: 'Sounds/MusicBox', order: 90 },
  };
  const { files, warnings } = instrumentsFromLegacyPlist(dict, (dir, name) => (name === 'Gone' ? null : `${name}.mp3`));
  const by = Object.fromEntries(files.map((f) => [f.instrument.metadata.name, f]));
  assert.deepEqual(files.map((f) => `${f.dir}/${f.fileName}`).sort(),
    ['Cats/Cats.aumiinst.json', 'Fifth Loops/Fifth Loops.aumiinst.json', 'Fifth Loops/Fifths.aumiinst.json', 'Piano/Piano.aumiinst.json']);
  assert.ok(warnings.some((w) => /Gone/.test(w)));
  assert.ok(warnings.some((w) => /MIDI/.test(w)));
  assert.equal(by.Piano.instrument.midiHigh, 38);
  assert.deepEqual(by.Fifths.instrument.pool[0].loop, { start: 0, end: 0 }, 'AUMI "looping" sustains');
  assert.equal(by['Fifth Loops'].instrument.translatesMIDIName, true);

  // written file has relative paths and no runtime fields
  const file = toInstrumentFile(by.Cats.instrument);
  assert.equal(file.dit, undefined);
  assert.equal(file.user, undefined);
  assert.deepEqual(file.pool.map((p) => p.file), ['Aeow.mp3', 'Kitten 1.mp3']);
  assert.ok(file.pool.every((p) => !p.src));

  // read back from a server folder: sounds resolve next to the file
  const base = 'https://x.test/aumi/Sounds/Cats/Cats.aumiinst.json';
  const inst = readInstrumentFile(JSON.stringify(file), { srcFor: (f) => ({ url: new URL(encodePath(f), base).href }) });
  assert.equal(inst.dit, 'percussive');
  assert.equal(inst.pool[1].src.url, 'https://x.test/aumi/Sounds/Cats/Kitten%201.mp3');
  const sum = summarize(inst, 'Cats/Cats.aumiinst.json');
  assert.equal(sum.count, 2);
  assert.equal(sum.pool, undefined);
});

test('AUMI/Web (AUMI-o) aumi-manifest.json is accepted', () => {
  const toy = readInstrumentFile({ version: '1.0', name: 'Toy Piano', sounds: ['49.mp3', '48.mp3', '50.mp3'] }, { srcFor: (f) => ({ file: f }) });
  assert.equal(toy.dit, 'melodic');
  assert.deepEqual([toy.midiLow, toy.midiHigh], [48, 50]);
  assert.deepEqual(toy.pool.map((p) => p.src.file), ['48.mp3', '49.mp3', '50.mp3']);
  const kitchen = readInstrumentFile({ version: '1.0', name: 'Kitchen', sounds: ['Pot 01.mp3', 'Skillet 05.mp3'] }, { srcFor: (f) => ({ file: f }) });
  assert.equal(kitchen.dit, 'percussive');
  assert.deepEqual(kitchen.pool.map((p) => p.name), ['Pot 01', 'Skillet 05']);
});

test('self-describing .aumiinst uses its instrument file, not naming rules', async () => {
  const { instruments, files, warnings } = await readAumiInst(fx('Peepers-manifest.aumiinst'), { fileName: 'Peepers-manifest.aumiinst' });
  assert.equal(instruments.length, 1);
  const inst = instruments[0];
  assert.equal(inst.metadata.name, 'Spring Peepers');
  assert.equal(inst.metadata.description.es, 'Dos pitidos');
  assert.equal(inst.dit, 'user-percussive');
  assert.deepEqual(inst.pool.map((p) => p.src.blob), [
    'aumiinst:Peepers-manifest/Peepers/high peep.mp3', 'aumiinst:Peepers-manifest/Peepers/low peep.mp3', 'aumiinst:Peepers-manifest/Peepers/missing.mp3']);
  assert.equal(files.length, 2);
  assert.ok(warnings.some((w) => /missing\.mp3/.test(w)));
  assert.ok(!warnings.some((w) => /non-audio/.test(w)));
});

// ---------------------------------------------------------------- SFZ

test('sfz: inheritance, note names, spaces in sample paths, round robin', () => {
  const text = `
// test
<control> default_path=samples/
<global> ampeg_release=0.4
<group> lovel=0 hivel=63 seq_length=2
<region> sample=Soft A.wav lokey=c4 hikey=e4 pitch_keycenter=d4 seq_position=1
<region> sample=Soft B.wav lokey=c4 hikey=e4 pitch_keycenter=d4 seq_position=2
<group> lovel=64 hivel=127
<region> sample=Loud.wav key=62 loop_mode=loop_continuous loop_start=10 loop_end=2000 tune=-12 pan=50
`;
  const { instrument: inst, samplePaths } = sfzToInstrument(text, { fileName: 'pad.sfz', srcFor: (p) => ({ blob: p }) });
  assert.equal(sfzNote('c4'), 60);
  assert.equal(sfzNote('C#4'), 61);
  assert.deepEqual(samplePaths, ['samples/Soft A.wav', 'samples/Soft B.wav', 'samples/Loud.wav']);
  assert.deepEqual(inst.pool[0].keyRange, [60, 64]);
  assert.equal(inst.pool[0].rootNote, 62);
  assert.deepEqual(inst.pool[1].seq, { length: 2, position: 2 });
  assert.deepEqual(inst.pool[2].velRange, [64, 127]);
  assert.equal(inst.pool[2].pan, 0.5);
  assert.equal(inst.pool[2].loopFrames.end, 2000);
  assert.deepEqual(inst.envelope, { attack: 0, release: 0.4 });
  assert.equal(inst.midiLow, 60);
});

// ---------------------------------------------------------------- SoundFont

/** Build a tiny but valid SF2: 1 preset -> 1 instrument -> 2 zones -> 2 samples */
function makeSf2() {
  const enc = new TextEncoder();
  const chunk = (id, body) => {
    const pad = body.length & 1;
    const out = new Uint8Array(8 + body.length + pad);
    out.set(enc.encode(id)); new DataView(out.buffer).setUint32(4, body.length, true); out.set(body, 8);
    return out;
  };
  const cat = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0); const o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; };
  const list = (type, ...chunks) => chunk('LIST', cat(enc.encode(type), ...chunks));
  const rec = (size, fill) => { const b = new Uint8Array(size); fill(new DataView(b.buffer), b); return b; };
  const name20 = (b, s) => b.set(enc.encode(s).slice(0, 19));
  // samples: 100 frames each + 46 zero guard
  const pcm = new Int16Array(100 + 46 + 100 + 46);
  for (let i = 0; i < 100; i++) { pcm[i] = i * 100; pcm[146 + i] = -i * 100; }
  const smpl = new Uint8Array(pcm.buffer);
  const shdr = (name, start, end, root) => rec(46, (dv, b) => {
    name20(b, name); dv.setUint32(20, start, true); dv.setUint32(24, end, true);
    dv.setUint32(28, start + 10, true); dv.setUint32(32, start + 90, true); dv.setUint32(36, 22050, true);
    b[40] = root;
  });
  const gen = (op, amt, lo, hi) => rec(4, (dv) => { dv.setUint16(0, op, true); if (lo !== undefined) { dv.setUint8(2, lo); dv.setUint8(3, hi); } else dv.setInt16(2, amt, true); });
  const bag = (g) => rec(4, (dv) => dv.setUint16(0, g, true));
  const phdr = (name, preset, bagIx) => rec(38, (dv, b) => { name20(b, name); dv.setUint16(20, preset, true); dv.setUint16(24, bagIx, true); });
  const inst = (name, bagIx) => rec(22, (dv, b) => { name20(b, name); dv.setUint16(20, bagIx, true); });
  const pdta = list('pdta',
    chunk('phdr', cat(phdr('Test Pad', 3, 0), phdr('EOP', 0, 1))),
    chunk('pbag', cat(bag(0), bag(1))),
    chunk('pmod', new Uint8Array(10)),
    chunk('pgen', cat(gen(41, 0), gen(0, 0))),
    chunk('inst', cat(inst('Pad', 0), inst('EOI', 2))),
    chunk('ibag', cat(bag(0), bag(3), bag(6))),
    chunk('imod', new Uint8Array(10)),
    chunk('igen', cat(gen(43, 0, 0, 59), gen(54, 1), gen(53, 0), gen(43, 0, 60, 127), gen(48, 60), gen(53, 1), gen(0, 0))),
    chunk('shdr', cat(shdr('Low', 0, 100, 48), shdr('High', 146, 246, 72), shdr('EOS', 0, 0, 0))));
  const body = cat(enc.encode('sfbk'), list('INFO', chunk('INAM', enc.encode('Tiny\0'))), list('sdta', chunk('smpl', smpl)), pdta);
  return chunk('RIFF', body);
}

test('soundfont: presets, zones, PCM extraction to WAV', () => {
  const sf = parseSoundFont(makeSf2());
  assert.equal(sf.info.INAM, 'Tiny');
  assert.equal(sf.presets.length, 1);
  assert.equal(sf.presets[0].name, 'Test Pad');
  const { instrument: inst, files } = soundFontPresetToInstrument(sf, 0, { fileName: 'tiny.sf2' });
  assert.equal(inst.pool.length, 2);
  assert.deepEqual(inst.pool[0].keyRange, [0, 59]);
  assert.equal(inst.pool[0].rootNote, 48);
  assert.ok(inst.pool[0].loop, 'sampleModes 1 => loop');
  assert.ok(Math.abs(inst.pool[0].loop.start - 10 / 22050) < 1e-9);
  assert.equal(inst.pool[1].gain, -6, '60 cB attenuation => -6 dB');
  assert.equal(files.length, 2);
  const wav = files[1].data;
  assert.equal(new TextDecoder().decode(wav.slice(0, 4)), 'RIFF');
  const dv = new DataView(wav.buffer, wav.byteOffset);
  assert.equal(dv.getUint32(24, true), 22050);
  assert.equal(dv.getUint32(40, true), 200, '100 frames * 2 bytes');
  assert.equal(dv.getInt16(44 + 2 * 5, true), -500);
});

// ---------------------------------------------------------------- EXS (synthetic; layout per exs2sfz)

function makeExs() {
  const chunks = [];
  const chunk = (type, size, name, fill) => {
    const b = new Uint8Array(84 + size);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, (type << 24) | 0x101, true);
    dv.setUint32(4, size, true);
    b.set(new TextEncoder().encode('SOBT'), 16);
    b.set(new TextEncoder().encode(name), 20);
    fill?.(dv, b, 84);
    chunks.push(b);
  };
  chunk(0, 0, 'Strings');
  chunk(1, 104, 'zone1', (dv, b, o) => {
    b[o + 1] = 60; b[o + 6] = 48; b[o + 7] = 72; b[o + 0] = 0x08; b[o + 9] = 1; b[o + 10] = 100;
    dv.setInt8(o + 2, -10); dv.setUint32(o + 20, 100, true); dv.setUint32(o + 24, 4410, true); b[o + 33] = 1;
    dv.setUint32(o + 92, 0, true);
  });
  chunk(3, 600, 'Violin C4', (dv, b, o) => {
    dv.setUint32(o + 8, 44100, true); b[o + 12] = 16;
    b.set(new TextEncoder().encode('Violin C4.wav'), o + 336);
  });
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total); let i = 0; for (const c of chunks) { out.set(c, i); i += c.length; }
  return out;
}

test('exs (experimental): zones and external sample references', () => {
  const bytes = makeExs();
  const exs = parseExs(bytes);
  assert.equal(exs.name, 'Strings');
  assert.equal(exs.zones.length, 1);
  assert.equal(exs.samples[0].fileName, 'Violin C4.wav');
  const { instrument, requiredFiles } = exsToInstrument(bytes, { srcFor: (f) => ({ blob: `exs/${f}` }) });
  assert.deepEqual(requiredFiles, ['Violin C4.wav']);
  assert.deepEqual(instrument.pool[0].keyRange, [48, 72]);
  assert.deepEqual(instrument.pool[0].velRange, [1, 100]);
  assert.equal(instrument.pool[0].tune, -10);
  assert.ok(Math.abs(instrument.pool[0].loop.end - 0.1) < 1e-9);
});

test('AUMI iOS 1.x "REL" relative instruments migrate to 2.0: the instrument + the Relative tracker', () => {
  const { setup, warnings } = parseSetup(writeXmlPlist({ version: '1.5', instrumentName: 'Frogs REL', instrumentDIT: 8, environment: { version: '1.2', trackerType: 0 } }));
  assert.deepEqual(warnings, []);
  assert.equal(setup.environmentVersion, '2.0');
  assert.equal(setup.instrument.name, 'Frogs');
  assert.equal(setup.tracker.type, 'relative');
  assert.deepEqual([setup.camera.brightness, setup.camera.contrast], [1, 1], 'defaults');
  // an older AUMI Together setup that chose a ⇔ instrument
  const web = defaultSetup(); web.instrument = { ...web.instrument, name: 'Piano REL', dit: 'relative' }; delete web.camera.brightness;
  const old = parseSetup(writeSetupJSON(web)).setup;
  assert.deepEqual([old.instrument.name, old.tracker.type, old.camera.brightness], ['Piano', 'relative', 1]);
});

test('setups AUMI Together writes for iOS have environment 2.0, with Relative as tracker 6', () => {
  const s = defaultSetup();
  Object.assign(s.instrument, { name: 'Frogs', dit: 'user-percussive' });
  s.tracker.type = 'relative'; s.tracker.params.returnTime = 0.12; s.tracker.params.stillLimit = 0.02; s.tracker.params.facePoint = 'halo';
  Object.assign(s.camera, { brightness: 1.4, contrast: 0.8 });
  const dict = parsePlist(writeLegacySetup(s));
  assert.equal(dict.version, '1.5', 'the outer Setup.m version AUMI iOS accepts');
  const e = dict.environment;
  assert.equal(e.relativeStillLimit, 0.02);
  assert.equal(e.facePoint, 'halo');
  assert.equal(parseSetup(writeLegacySetup(s)).setup.tracker.params.facePoint, 'halo');
  assert.equal(defaultSetup().tracker.params.facePoint, 'nose');
  assert.deepEqual([e.version, e.trackerType, e.relativeReturnTime, e.brightness, e.contrast], ['2.0', 6, 0.12, 1.4, 0.8]);
  assert.deepEqual([dict.instrumentName, dict.instrumentDIT], ['Frogs', 6], 'no REL instrument');
  const back = parseSetup(writeLegacySetup(s));
  assert.deepEqual(back.warnings, []);
  const b = back.setup;
  assert.deepEqual([b.tracker.type, b.tracker.params.returnTime, b.camera.brightness, b.camera.contrast, b.instrument.name, b.instrument.dit],
    ['relative', 0.12, 1.4, 0.8, 'Frogs', 'user-percussive']);
  s.tracker.type = 'pointer';
  assert.equal(parsePlist(writeLegacySetup(s)).environment.trackerType, 3, 'Touch is finger');
});

test('institution, program and administrator are dropped, and written empty for AUMI iOS', () => {
  const { setup } = parseSetup(fx('legacy-1.5.aumi'), { fileName: 'legacy-1.5.aumi' });
  const old = normalizeSetup({ ...setup, people: { userName: 'P', institution: 'School', program: 'Class', administrator: 'Pat' } });
  assert.deepEqual(old.people, { userName: 'P' });
  const dict = setupToLegacyDict(old);
  assert.equal(dict.userName, 'P');
  assert.equal(dict.institution, ''); assert.equal(dict.program, ''); assert.equal(dict.administrator, '');
});
