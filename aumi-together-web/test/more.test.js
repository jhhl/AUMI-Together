import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCatalog, sortCatalog, searchCatalog, isLoaded, niceSize, catalogURL, archiveURL, entryIcon, DEFAULT_CATALOG,
} from '../src/formats/webAumiInsts.js';
import { proxyTarget } from '../tools/serve.mjs';
import { applyAIMetadata } from '../src/formats/aumiInst.js';
import {
  parseSetup, legacyToSetup, setupToLegacyDict, writeSetupJSON, defaultSetup, ENVIRONMENT_VERSION,
} from '../src/formats/aumiSetup.js';

// a slice of aumiapp.com/aumiinst-json.php
const CATALOG = `{
"Airteq 01":{"desc":"Airteq Organ","credit":"H. Lowengard","file":"Airteq01","mtime":"20260409142709","section":"Melodic","size":"1275313","source":"aumiinst://aumiapp.com/AUMIInsts/Airteq01.aumiinst"},
"Flexatone":{"desc":"Fun old boing-y sound effect","credit":"H. Lowengard","file":"Flexatone","mtime":"20210614031490","section":"Percussive","size":"609247","source":"aumiinst://aumiapp.com/AUMIInsts/Flexatone.aumiinst"},
"Cat Meows":{"desc":"Cats","credit":"A. Cat","file":"Cat%20Meows","mtime":"20230101000000","section":"Percussive","size":"2000","source":"aumiinst://aumiapp.com/AUMIInsts/Cat%20Meows.aumiinst"}
}`;

test('the More list reads the AUMI instrument catalog', () => {
  const { entries, sections } = parseCatalog(CATALOG);
  assert.deepEqual(entries.map((e) => e.uiName), ['Airteq 01', 'Flexatone', 'Cat Meows']);
  assert.deepEqual(sections, ['Melodic', 'Percussive']);
  assert.equal(entries[1].size, 609247);
  assert.deepEqual(entries.map(entryIcon), ['♬', '🥁', '🥁']);
  assert.equal(archiveURL(entries[1].originURL), 'https://aumiapp.com/AUMIInsts/Flexatone.aumiinst');
  assert.equal(catalogURL('jhhl'), 'https://jhhl.net/iPhone/AUMI/aumiinst-json.php');
  assert.equal(catalogURL(' AUMI '), DEFAULT_CATALOG);
  assert.throws(() => parseCatalog('[1,2]'));
});

test('sorting, search to the top, and loaded (✓) like AUMI iOS', () => {
  const { entries } = parseCatalog(CATALOG);
  const names = (a) => a.map((e) => e.uiName);
  assert.deepEqual(names(sortCatalog(entries, 'name')), ['Airteq 01', 'Cat Meows', 'Flexatone']);
  assert.deepEqual(names(sortCatalog(entries, 'newest')), ['Airteq 01', 'Cat Meows', 'Flexatone']);
  assert.deepEqual(names(sortCatalog(entries, 'size')), ['Airteq 01', 'Flexatone', 'Cat Meows']);
  assert.deepEqual(names(sortCatalog(entries, 'section')), ['Airteq 01', 'Cat Meows', 'Flexatone']);
  const installed = [{ name: 'Airteq 1', source: 'http://aumiapp.com/AUMIInsts/Flexatone.aumiinst' }];
  assert.equal(isLoaded(entries[1], installed), true, 'same archive, any scheme');
  assert.equal(isLoaded(entries[0], installed), false);
  assert.deepEqual(names(sortCatalog(entries, 'loaded', (e) => isLoaded(e, installed))), ['Flexatone', 'Airteq 01', 'Cat Meows']);
  const s = searchCatalog(sortCatalog(entries, 'name'), 'BOING');
  assert.equal(s.found, 1);
  assert.deepEqual(names(s.entries), ['Flexatone', 'Airteq 01', 'Cat Meows']);
  assert.equal(niceSize(609247), '609.2K');
  assert.equal(niceSize(3044704), '3.0M');
});

test('the download relay only fetches from AUMI instrument hosts', () => {
  assert.equal(proxyTarget('aumiinst://aumiapp.com/AUMIInsts/Flexatone.aumiinst').href, 'https://aumiapp.com/AUMIInsts/Flexatone.aumiinst');
  assert.ok(proxyTarget('https://jhhl.net/iPhone/AUMI/aumiinst-json.php'));
  assert.equal(proxyTarget('https://example.com/x'), null);
  assert.equal(proxyTarget('file:///etc/passwd'), null);
  assert.equal(proxyTarget('https://aumiapp.com.evil.net/x'), null);
});

test('metadata.json (AIMetadata) names the instrument and chooses its kinds', () => {
  const mk = (kind) => ({ id: `aumiinst:A:A:${kind}`, kind: kind === 'loop' ? 'loop' : 'sampler', metadata: { name: 'A', description: 'x', tags: ['user'] }, source: {} });
  const out = applyAIMetadata([mk('melodic'), mk('perc'), mk('loop')], new Map([['A', {
    uiname: 'Airteq 1', 'uiname-sp': 'Airteq uno', desc: 'Organ', icon: '💒', author: 'jhhl', types: ['melodic', 'loop'], source: 'https://aumiapp.com/A.aumiinst',
  }]]));
  assert.deepEqual(out.map((i) => i.id.split(':').pop()), ['melodic', 'loop']);
  assert.deepEqual([out[0].metadata.name, out[0].metadata.uinames.es, out[0].metadata.description.default, out[0].metadata.icon, out[0].source.url],
    ['Airteq 1', 'Airteq uno', 'Organ', '💒', 'https://aumiapp.com/A.aumiinst']);
  assert.equal(out[0].noRelative, true);
  // percl / melodicl: the percussive instrument's sounds loop while held (AUMI Instrument.looping)
  const perc = { ...mk('perc'), pool: [{ id: 's0', name: 'a', src: {} }] };
  const [looped] = applyAIMetadata([perc], new Map([['A', { types: ['perc', 'percl'] }]]));
  assert.deepEqual(looped.pool[0].loop, { start: 0, end: 0 });
  const [plain] = applyAIMetadata([{ ...mk('perc'), pool: [{ id: 's0', name: 'a', src: {} }] }], new Map([['A', { types: ['perc'] }]]));
  assert.equal(plain.pool[0].loop, undefined);
});

test('setups record and check their environment version', () => {
  assert.equal(ENVIRONMENT_VERSION, '2.0');
  const s = defaultSetup();
  assert.equal(s.environmentVersion, '2.0');
  assert.equal(JSON.parse(writeSetupJSON(s)).environmentVersion, '2.0');
  assert.deepEqual(parseSetup(writeSetupJSON(s)).warnings, []);
  const future = JSON.parse(writeSetupJSON(s)); future.environmentVersion = '3.0';
  assert.match(parseSetup(JSON.stringify(future)).warnings.join(), /3\.0/);
  // AUMI iOS ignores environments it doesn't know, and so does this
  const odd = legacyToSetup({ version: '1.5', instrumentName: 'Piano', environment: { version: '9.9', quantBPM: 200 } });
  assert.match(odd.warnings.join(), /9\.9/);
  assert.equal(odd.setup.timing.bpm, 120);
});

test('AUMI iOS environment 1.1: camera name, rotation, mirror, smooth, box size, semicircle', () => {
  const { setup, warnings } = legacyToSetup({
    version: '1.5', instrumentName: 'Piano',
    environment: { version: '1.1', cameraWhich: 'Back Camera', cameraRotation: 1, cameraMirror: 1, smooth: 0.5, boxFraction: 0.5, instrumentLayout: 4 },
  });
  assert.deepEqual(warnings, []);
  assert.deepEqual([setup.camera.facing, setup.camera.rotate, setup.camera.mirror, setup.camera.label], ['environment', 180, false, '']);
  assert.equal(setup.tracker.params.smoothing, 0.5);
  assert.equal(defaultSetup().tracker.params.smoothing, 0, 'smoothing is off by default');
  assert.equal(legacyToSetup({ version: '1.5', environment: { version: '1.0' } }).setup.tracker.params.smoothing, 0);
  assert.equal(setup.layout.gap, 0.525);
  assert.equal(setup.layout.macro, 'semicircle');
  const back = setupToLegacyDict(setup);
  assert.equal(back.environment.version, '2.0');
  assert.deepEqual([back.environment.instrumentLayout, back.environment.cameraRotation, back.environment.cameraMirror, back.environment.cameraWhich, back.environment.boxFraction],
    [4, 1, 1, 'Back Camera', 0.5]);
  const named = legacyToSetup({ version: '1.5', environment: { version: '1.1', cameraWhich: 'FaceTime HD Camera' } }).setup;
  assert.equal(named.camera.label, 'FaceTime HD Camera');
  const v10 = legacyToSetup({ version: '1.4', environment: { version: '1.0', cameraFrontBack: 1, cameraRotation: 1 } }).setup;
  assert.deepEqual([v10.camera.facing, v10.camera.rotate, v10.camera.mirror], ['environment', 0, false], '1.0 has no rotation field');
});

test('AUMI iOS rel2.2.3 environment 1.2: the pose tracker and its settings load', () => {
  const { setup, warnings } = legacyToSetup({
    version: '1.5', instrumentName: 'Piano',
    environment: { version: '1.2', trackerType: 5, pose_learning_sensitivity: 0.1, pose_matching_sensitivity: 0, pose_enhance: 1, cameraRotation: 1 },
  });
  assert.deepEqual(warnings, []);
  assert.equal(setup.tracker.type, 'pose');
  assert.deepEqual(setup.tracker.params.pose, { learning: 0.1, matching: 0.15, enhance: true }, '0 means the default');
  assert.equal(setup.camera.rotate, 180, '1.2 keeps the 1.1 camera fields');
  const env = setupToLegacyDict(setup).environment;
  assert.equal(env.trackerType, 5);
  assert.deepEqual([env.version, env.pose_learning_sensitivity, env.pose_matching_sensitivity, env.pose_enhance], ['2.0', 0.1, 0.15, true]);
  assert.equal(defaultSetup().sound.lowVelocity, 0.95, 'rel2.2.3 default');
  assert.deepEqual(legacyToSetup({ version: '1.5', environment: { version: '1.1' } }).setup.tracker.params.pose, { learning: 0.05, matching: 0.15, enhance: false });
});

test('the old web "Monophonic whole" polyphony loads as splice (AUMI iOS splice)', () => {
  const s = defaultSetup(); s.timing.polyphony = 'whole';
  assert.equal(parseSetup(writeSetupJSON(s)).setup.timing.polyphony, 'splice');
});
