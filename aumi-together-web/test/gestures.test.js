import test from 'node:test';
import assert from 'node:assert/strict';
import { MultiTap, TwoFingerHold } from '../src/ui/gestures.js';
import { spanFromPoints, scaleSpan } from '../src/model/layout.js';

test('two fingers set the span from their distance apart (AUMI iOS)', () => {
  assert.deepEqual(spanFromPoints({ x: 0.2, y: 0.9 }, { x: 0.8, y: 0.3 }), { w: 0.6000000000000001, h: 0.6000000000000001 });
  assert.deepEqual(spanFromPoints({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }), { w: 0.01, h: 0.01 }); // at least 1%
  assert.deepEqual(spanFromPoints({ x: -0.1, y: 0 }, { x: 1.2, y: 1 }), { w: 1, h: 1 });
});

test('a pinch scales the span within 1%–100%', () => {
  assert.deepEqual(scaleSpan({ w: 0.5, h: 0.4 }, 2), { w: 1, h: 0.8 });
  assert.deepEqual(scaleSpan({ w: 0.5, h: 0.02 }, 0.25), { w: 0.125, h: 0.01 });
});

test('a triple tap is three quick taps in one place', () => {
  const m = new MultiTap({ count: 3 });
  const tap = (t, x = 0.5, y = 0.5, press = 80) => { m.down(x, y, t); return m.up(x, y, t + press); };
  assert.equal(tap(0), false); assert.equal(tap(200), false); assert.equal(tap(400), true);
  assert.equal(tap(600), false); // counting starts over
  // too slow between taps
  assert.equal(tap(5000), false); assert.equal(tap(5200), false); assert.equal(tap(6000), false);
  // a long press is not a tap
  assert.equal(tap(9000), false); assert.equal(tap(9200, 0.5, 0.5, 900), false); assert.equal(tap(10300), false);
  // taps far apart
  assert.equal(tap(20000), false); assert.equal(tap(20200, 0.9, 0.9), false); assert.equal(tap(20400), false);
  // a second finger cancels
  tap(30000); tap(30200); m.cancel(); assert.equal(tap(30400), false);
});

function fakeTimers() {
  const t = { now: 0, list: new Map(), id: 0 };
  t.setTimeout = (f, ms) => { t.list.set(++t.id, { f, at: t.now + ms }); return t.id; };
  t.clearTimeout = (id) => t.list.delete(id);
  t.advance = (ms) => { t.now += ms; for (const [id, x] of [...t.list]) if (x.at <= t.now) { t.list.delete(id); x.f(); } };
  return t;
}

test('two fingers held still for 3 seconds toggle the lock once', () => {
  const timers = fakeTimers(); let holds = 0;
  const h = new TwoFingerHold({ holdMs: 3000, slop: 0.02, timers, onHold: () => holds++ });
  const at = (dx = 0) => [{ x: 0.2 + dx, y: 0.2 }, { x: 0.8, y: 0.8 }];
  h.update(at()); timers.advance(2000);
  h.update(at(0.01)); timers.advance(999); assert.equal(holds, 0); // a wobble doesn't restart it
  timers.advance(1); assert.equal(holds, 1);
  h.update(at(0.3)); timers.advance(5000); assert.equal(holds, 1); // only once per hold
  h.end();
  // moving restarts the wait, so a slow resize doesn't toggle
  h.update(at()); timers.advance(2500); h.update(at(0.1)); timers.advance(2500); assert.equal(holds, 1);
  timers.advance(500); assert.equal(holds, 2);
  h.end();
  // lifting a finger stops it
  h.update(at()); timers.advance(2000); h.end(); timers.advance(5000); assert.equal(holds, 2);
});
