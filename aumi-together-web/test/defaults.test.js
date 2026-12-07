import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultSetup, makeSafe, normalizeSetup, SAFE_DEFAULTS } from '../src/formats/aumiSetup.js';

test('the built-in default setup is AUMI\'s defaults with a plain camera and no arpeggio', () => {
  const s = defaultSetup();
  assert.equal(s.instrument.name, 'Piano');
  assert.equal(s.scale.name, 'Chromatic');
  assert.equal(s.timing.action, 'now');
  for (const [k, v] of Object.entries(SAFE_DEFAULTS.camera)) assert.deepEqual(s.camera[k], v, `camera.${k}`);
  assert.deepEqual(s.timing.arp, { on: false, division: 4, order: 'up' });
  assert.deepEqual(s.timing.chordNotes, []);
  assert.equal(s.timing.whole, false);
});

test('unsafe camera and arpeggio values are brought back into range', () => {
  const s = makeSafe({
    camera: { zoom: 50, rotate: 45, brightness: 0, contrast: 'x', preset: 9, facing: 'environment' },
    timing: { action: 'boogie', bpm: 9000, spb: 0, echos: 99, chordNotes: [1, 3, 3, 13, 'x', 5], arp: { on: 1, division: 3, order: 'sideways' } },
  });
  assert.deepEqual([s.camera.zoom, s.camera.rotate, s.camera.brightness, s.camera.contrast, s.camera.preset, s.camera.mirror], [4, 0, 0.3, 1, 3, false]);
  assert.deepEqual([s.timing.action, s.timing.bpm, s.timing.spb, s.timing.echos], ['now', 300, 1, 33]); // 33 = ∞
  assert.deepEqual(s.timing.chordNotes, [3, 5]);
  assert.deepEqual(s.timing.arp, { on: true, division: 4, order: 'up' });
});

test('normalizing keeps good settings', () => {
  const s = normalizeSetup({ camera: { zoom: 2, rotate: 90 }, timing: { arp: { on: true, division: 16, order: 'downup' }, chordNotes: [3, 5] } });
  assert.deepEqual([s.camera.zoom, s.camera.rotate], [2, 90]);
  assert.deepEqual(s.timing.arp, { on: true, division: 16, order: 'downup' });
});
