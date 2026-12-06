import test from 'node:test';
import assert from 'node:assert/strict';
import { pickAFewColors, warp, parseHex, withAlpha, withColor, describeColor } from '../src/ui/colorPicker.js';
import { layoutQuads, quadInfo } from '../src/model/layout.js';

test('AUMI color picker: 16 grays then 2 brightness × 3 saturation rows of 16 hues', () => {
  const c = pickAFewColors();
  assert.equal(c.length, 16 + 2 * 3 * 16);
  assert.equal(c[0], '#000000');
  assert.equal(c[15], '#ffffff');
  // warp favours light values: gray #8 of 16 is lighter than linear
  assert.ok(parseHex(c[8]).r > 8 / 15);
  // first hue row: brightness warp(1/2) = 0.75, saturation 1/3, hue 0 → light red-ish
  const r = parseHex(c[16]);
  assert.ok(Math.abs(r.r - warp(0.5)) < 0.01 && r.g < r.r);
  // last row (even brightness row) runs saturation downwards: ends at saturation 1/3, full brightness
  const last = parseHex(c.at(-16));
  assert.ok(Math.abs(last.r - 1) < 0.01 && last.g > 0.6);
});

test('color helpers keep alpha separate from the picked color', () => {
  assert.equal(withAlpha('#ff0000', 0.5), '#ff000080');
  assert.equal(withColor('#ff000040', '#00ff00'), '#00ff0040');
  assert.deepEqual(parseHex('#0f08'), { r: 0, g: 1, b: 0, a: 0x88 / 255 });
  assert.equal(describeColor('#000000'), 'black');
  assert.match(describeColor('#0000ff'), /blue/);
});

test('layout spacing (gap) widens or closes the space between sound areas', () => {
  const width = (gap) => quadInfo(layoutQuads(4, { macro: 'vertical', gap })[0]).bbox.w;
  assert.equal(width(0), 0.25);
  assert.ok(Math.abs(width(0.05) - 0.25 * 0.95) < 1e-9); // AUMI iOS default
  assert.ok(width(0.5) < width(0.05));
  const box = (gap) => quadInfo(layoutQuads(8, { macro: 'circle', gap })[0]).bbox.w;
  assert.ok(box(0.4) < box(0.05));
  assert.equal(box(0), box(0.05)); // circles never grow past AUMI's size
});
