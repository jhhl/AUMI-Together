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
