import test from 'node:test';
import assert from 'node:assert/strict';
import { SoundEngine } from '../src/audio/engine.js';

const fakeCtx = () => ({
  currentTime: 0, destination: {},
  createGain: () => ({ gain: { setTargetAtTime() {}, value: 1 }, connect() {} }),
});
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test('velocity (AUMI 2.2.3): low–high range along strips when velocity is off, by speed when on', () => {
  const e = new SoundEngine({ ctx: fakeCtx(), cache: {} });
  e.setOptions({ useVelocity: false, lowVelocity: 0.5, highVelocity: 1 });
  near(e.velocityFor(0, { x: 0.3, y: 1, macro: 'vertical' }), 0.5); // bottom of a vertical strip
  near(e.velocityFor(0, { x: 0.3, y: 0, macro: 'vertical' }), 1); // top
  near(e.velocityFor(0, { x: 0.25, y: 0.9, macro: 'horizontal' }), 0.625); // left part of a horizontal strip
  near(e.velocityFor(0, { x: 0.25, y: 0.9, macro: 'grid' }), 1); // other layouts: full
  near(e.velocityFor(0), 1);
  e.setOptions({ useVelocity: true, lowVelocity: 0, highVelocity: 1 });
  near(e.velocityFor(0), 2 / 127); // never quite silent
  near(e.velocityFor(1.25), 0.5);
  near(e.velocityFor(99), 1);
});

test('velocity with Speed = loudness off in circles and semicircles: the center is the bottom (the top, reversed)', async () => {
  const { loudnessPosition } = await import('../src/model/layout.js');
  const e = new SoundEngine({ ctx: fakeCtx(), cache: {} });
  e.setOptions({ useVelocity: false, lowVelocity: 0.2, highVelocity: 1 });
  const inner = 0.36; // RING_INNER
  // circle: center (0.5, 0.5); the inner edge of the ring at radius 0.36, the outer at 1 (of 0.5)
  near(e.velocityFor(0, { x: 0.5, y: 0.5 - 0.5 * inner, macro: 'circle' }), 0.2);
  near(e.velocityFor(0, { x: 0.5 + 0.5, y: 0.5, macro: 'circle' }), 1);
  near(e.velocityFor(0, { x: 0.5, y: 0.5 + 0.5 * (inner + 1) / 2, macro: 'circle' }), 0.6); // halfway across the ring
  near(e.velocityFor(0, { x: 0.5, y: 0.5 - 0.5 * inner, macro: 'circle', reverse: true }), 1);
  near(e.velocityFor(0, { x: 1, y: 0.5, macro: 'circle', reverse: true }), 0.2);
  // semicircle: center at the middle of the bottom edge, radius 0.5 across and 1 up
  near(e.velocityFor(0, { x: 0.5, y: 1 - inner, macro: 'semicircle' }), 0.2);
  near(e.velocityFor(0, { x: 0.5, y: 0, macro: 'semicircle' }), 1);
  near(e.velocityFor(0, { x: 0, y: 1, macro: 'semicircle', reverse: true }), 0.2);
  // inside the hole or beyond the edge: clamped; the grid has no direction
  near(loudnessPosition({ x: 0.5, y: 0.5 }, 'circle'), 0);
  assert.equal(loudnessPosition({ x: 0.5, y: 0.5 }, 'grid'), null);
  near(e.velocityFor(0, { x: 0.5, y: 0.5, macro: 'grid' }), 1);
});
