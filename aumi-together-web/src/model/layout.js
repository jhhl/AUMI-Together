// Layout ("Looks") engine: macros that place N sound areas as quads in the unit square.
// Coordinates are ZO (0..1). The whole layout is then fitted into the setup's span
// (AUMI "targetSpan": the centered sub-rectangle the sound areas occupy).
//
// Each area: { index, quad:[x0,y0, x1,y1, ...], bbox:{x,y,w,h}, center:{x,y} }
// A "quad" is a polygon: 4 corners for boxes, more for ring segments with curved edges.

export const LAYOUT_MACROS = [
  { id: 'vertical', title: 'Vertical strips', icon: '▥', alt: 'Sound areas as vertical strips', legacy: 0 },
  { id: 'horizontal', title: 'Horizontal strips', icon: '▤', alt: 'Sound areas as horizontal strips', legacy: 1 },
  { id: 'grid', title: 'Grid', icon: '▦', alt: 'Sound areas in a grid, first sounds in the center', legacy: 2 },
  { id: 'circle', title: 'Circle', icon: '◯', alt: 'Sound areas as segments of a ring', legacy: 3 },
  { id: 'semicircle', title: 'Semicircle', icon: '◠', alt: 'Sound areas as segments of an arch' },
];

/** Layouts that are no longer offered, and what setups that used them get instead. */
export const RETIRED_LAYOUTS = { ring: 'circle', spiral: 'circle' };

/**
 * A ring segment between angles a0..a1 (radians, 0 = up, clockwise) and radii f0..f1 (fractions
 * of the outer radii rx, ry around cx, cy), with curved edges: one corner every ~6°.
 */
function segment(cx, cy, rx, ry, f0, f1, a0, a1) {
  const k = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 30)));
  const p = (f, a) => [cx + rx * f * Math.sin(a), cy - ry * f * Math.cos(a)];
  const pts = [];
  for (let i = 0; i <= k; i++) pts.push(...p(f1, a0 + ((a1 - a0) * i) / k)); // outer edge
  for (let i = k; i >= 0; i--) pts.push(...p(f0, a0 + ((a1 - a0) * i) / k)); // inner edge, back
  return pts;
}
const RING_INNER = 0.36; // inner radius as a fraction of the outer one

const rectQuad = (x, y, w, h) => [x, y, x + w, y, x + w, y + h, x, y + h];

// AUMISynth.m grid orders (offsets from the center, in cells), first sounds in the middle
const ORDER9 = [[-1, 0], [1, 0], [0, 1], [0, -1], [0, 0], [-1, -1], [-1, 1], [1, -1], [1, 1]];
const M15 = -1.5; const M05 = -0.5; const P05 = 0.5; const P15 = 1.5;
const ORDER16 = [[P05, P05], [P05, M05], [M05, M05], [M05, P05], [M15, M05], [M15, P05], [P15, P05], [P15, M05],
  [P05, M15], [M05, M15], [M05, P15], [P05, P15], [P15, P15], [P15, M15], [M15, M15], [M15, P15]];
const ORDER25 = [[0, 0], [0, 1], [0, -1], [1, 0], [-1, 0], [-1, -1], [1, -1], [1, 1], [-1, 1], [0, 2],
  [0, -2], [2, 0], [-2, 0], [-2, -2], [-2, 2], [2, -2], [2, 2], [1, 2], [-1, 2], [2, -1],
  [2, 1], [1, -2], [-1, -2], [-2, -1], [-2, 1]];

// AUMISynth.m order100 / order121: 26–121 sound areas (6×6 … 11×11 grids); even grids use the
// first table, odd ones the second. Flat x, y offsets from the center, in cells.
const pairs = (a) => a.reduce((o, v, i) => (i % 2 ? o[o.length - 1].push(v) : o.push([v]), o), []);
const ORDER100 = pairs([
  -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, -1.5, 0.5, -1.5, -0.5, 1.5, -0.5, 1.5, 0.5, 0.5, 1.5, -0.5, 1.5, -0.5, -1.5, 0.5, -1.5,
  1.5, -1.5, 1.5, 1.5, -1.5, 1.5, -1.5, -1.5, 2.5, -0.5, 2.5, 0.5, -2.5, 0.5, -2.5, -0.5, -0.5, -2.5, 0.5, -2.5, 0.5, 2.5, -0.5, 2.5,
  2.5, -2.5, 2.5, 2.5, -2.5, 2.5, -2.5, -2.5, 1.5, -2.5, 1.5, 2.5, -2.5, -1.5, 2.5, 1.5, -1.5, 2.5, -1.5, -2.5, 2.5, -1.5, -2.5, 1.5,
  0.5, 3.5, -0.5, 3.5, -0.5, -3.5, 0.5, -3.5, 3.5, -0.5, 3.5, 0.5, -3.5, 0.5, -3.5, -0.5, 3.5, 3.5, -3.5, 3.5, -3.5, -3.5, 3.5, -3.5,
  2.5, 3.5, 1.5, 3.5, -3.5, -1.5, -3.5, -2.5, 3.5, 1.5, 3.5, 2.5, -1.5, 3.5, -2.5, 3.5, -2.5, -3.5, -1.5, -3.5, 3.5, -2.5, 3.5, -1.5,
  -3.5, 2.5, -3.5, 1.5, 1.5, -3.5, 2.5, -3.5, 0.5, 4.5, -0.5, 4.5, 1.5, 4.5, -1.5, 4.5, -0.5, -4.5, 0.5, -4.5, -1.5, -4.5, 1.5, -4.5,
  -4.5, 0.5, -4.5, -0.5, -4.5, 1.5, -4.5, -1.5, 4.5, 0.5, 4.5, -0.5, 4.5, 1.5, 4.5, -1.5, 4.5, 4.5, 3.5, 4.5, 4.5, 3.5, -4.5, 4.5,
  -3.5, 4.5, -4.5, 3.5, -4.5, -4.5, -3.5, -4.5, -4.5, -3.5, 4.5, -4.5, 3.5, -4.5, 4.5, -3.5, 2.5, 4.5, -2.5, 4.5, -4.5, 2.5, -4.5, -2.5,
  -2.5, -4.5, 2.5, -4.5, 4.5, -2.5, 4.5, 2.5,
]);
const ORDER121 = pairs([
  0, 0, -1, 0, 1, 0, 0, 1, 0, -1, -1, 1, 1, 1, 1, -1, -1, -1, 2, 0, -2, 0, 0, -2,
  0, 2, -2, 2, -2, -2, 2, 2, 2, -2, 1, -2, -1, -2, 2, 1, 2, -1, -2, -1, -2, 1, -1, 2,
  1, 2, 3, 0, -3, 0, 0, -3, 0, 3, 3, 3, -3, -3, 3, -3, -3, 3, 3, 1, -3, 1, 1, -3,
  -1, 3, 3, -1, 1, 3, -3, -1, -1, -3, 3, 2, -2, 3, -3, -2, 2, -3, 3, -2, 2, 3, -3, 2,
  -2, -3, 4, 0, -4, 0, 0, -4, 0, 4, 4, -4, -4, 4, -4, -4, 4, 4, 4, -2, -4, 2, 2, 4,
  -2, -4, 4, 2, -4, -2, 2, -4, -2, 4, 4, 1, -1, 4, -4, -1, 1, -4, 4, -1, 1, 4, -4, 1,
  -1, -4, 4, 3, -3, 4, -4, 3, 3, -4, 3, 4, -4, -3, 4, -3, -3, -4, 5, 0, -5, 0, 0, -5,
  0, 5, 5, 3, -5, -3, -3, 5, 3, -5, 5, -3, 3, 5, -5, 3, -3, -5, 5, -1, 1, 5, -5, 1,
  -1, -5, 5, 1, -1, 5, -5, -1, 1, -5, 5, -2, 2, 5, -5, 2, -2, -5, 5, 2, -2, 5, -5, -2,
  2, -5, 5, 5, -5, -5, -5, 5, 5, -5, 4, 5, -5, 4, -4, -5, 5, -4, 5, 4, -4, 5, -5, -4,
  4, -5,
]);

/** Center-out order for any g×g grid (used beyond 121 cells). */
function centerOutOrder(g) {
  const c = (g - 1) / 2;
  const cells = [];
  for (let y = 0; y < g; y++) for (let x = 0; x < g; x++) cells.push([x - c, y - c]);
  return cells.sort((a, b) => {
    const ra = Math.max(Math.abs(a[0]), Math.abs(a[1])); const rb = Math.max(Math.abs(b[0]), Math.abs(b[1]));
    if (ra !== rb) return ra - rb;
    const da = Math.hypot(...a); const db = Math.hypot(...b);
    if (Math.abs(da - db) > 1e-6) return da - db;
    return Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]);
  });
}

function gridOrder(n) {
  if (n <= 1) return { g: 1, order: [[0, 0]] };
  if (n <= 9) return { g: 3, order: ORDER9 };
  if (n <= 16) return { g: 4, order: ORDER16 };
  if (n <= 25) return { g: 5, order: ORDER25 };
  const g = Math.ceil(Math.sqrt(n));
  if (g <= 11) return { g, order: g % 2 ? ORDER121 : ORDER100 };
  return { g, order: centerOutOrder(g) };
}

/**
 * @param {number} n number of areas
 * @param {{macro?:string, reverse?:boolean, gap?:number}} opts
 * @returns {number[][]} quads in the unit square
 */
export function layoutQuads(n, { macro = 'vertical', reverse = false, gap = 0.05 } = {}) {
  if (n <= 0) return [];
  const quads = [];
  switch (macro) {
    case 'horizontal': {
      // AUMI: first sound at the bottom unless reversed
      const pnc = 1 / n;
      for (let i = 0; i < n; i++) {
        const k = reverse ? i : n - 1 - i;
        quads.push(rectQuad(0, k * pnc, 1, pnc * (1 - gap)));
      }
      break;
    }
    case 'grid': {
      const { g, order } = gridOrder(n);
      const pnc = 1 / g;
      const shrunk = pnc * (1 - gap);
      for (let i = 0; i < n; i++) {
        let [ox, oy] = order[i];
        if (reverse) ox = -ox;
        quads.push(rectQuad(0.5 - shrunk / 2 + ox * pnc, 0.5 - shrunk / 2 + oy * pnc, shrunk, shrunk));
      }
      break;
    }
    case 'ring': // retired: same as circle
    case 'spiral': // retired
    case 'circle': {
      // segments of a ring, the first at the top, going clockwise (counterclockwise reversed)
      const inc = ((reverse ? -1 : 1) * 2 * Math.PI) / n;
      const pad = n === 1 ? 0 : Math.abs(inc) * Math.min(0.45, gap * 1.2) / 2;
      const span = Math.abs(inc) / 2 - pad;
      for (let i = 0; i < n; i++) {
        const a = i * inc;
        quads.push(segment(0.5, 0.5, 0.5, 0.5, RING_INNER, 1, a - span, a + span)); // n = 1: the whole ring
      }
      break;
    }
    case 'semicircle': {
      // segments of an arch standing on the bottom edge, left to right (right to left reversed)
      const inc = Math.PI / n;
      const pad = inc * Math.min(0.45, gap * 1.2) / 2;
      for (let i = 0; i < n; i++) {
        const k = reverse ? n - 1 - i : i;
        const a0 = -Math.PI / 2 + k * inc + pad; const a1 = a0 + inc - 2 * pad;
        quads.push(segment(0.5, 1, 0.5, 1, RING_INNER, 1, a0, a1));
      }
      break;
    }
    case 'vertical':
    default: {
      const pnc = 1 / n;
      for (let i = 0; i < n; i++) {
        const k = reverse ? n - 1 - i : i;
        quads.push(rectQuad(k * pnc + (pnc * gap) / 2, 0, pnc * (1 - gap), 1));
      }
    }
  }
  return quads;
}

/** Relative tracker: 4 areas around the center (up, right, down, left), as AUMI iOS REL instruments. */
export function relativeQuads() {
  const s = 0.25;
  return [[0.5, 0.25], [0.75, 0.5], [0.5, 0.75], [0.25, 0.5]].map(([cx, cy]) => rectQuad(cx - s / 2, cy - s / 2, s, s));
}

/**
 * The span whose corner is at (x, y) (AUMI iOS macCatalyst shift-click): the span stays centered,
 * so a corner at x is |x − 0.5| from the middle. Each side is at least 0.02, at most 1.
 */
export function spanFromCorner(x, y) {
  const side = (v) => 2 * Math.max(0.01, Math.min(0.5, Math.abs(v - 0.5)));
  return { w: side(x), h: side(y) };
}

/**
 * Two fingers (AUMI iOS touchDown/touchMoved with two touches): their distance apart sets the
 * span; the span stays centered, so they mark opposite corners of a region of that size.
 */
export function spanFromPoints(a, b) {
  const side = (v) => Math.max(0.01, Math.min(1, Math.abs(v)));
  return { w: side(a.x - b.x), h: side(a.y - b.y) };
}

/** A pinch (trackpad) scales the span by `factor`, within 1%–100% of the screen. */
export function scaleSpan(span, factor) {
  const side = (v) => Math.max(0.01, Math.min(1, v * factor));
  return { w: side(span.w), h: side(span.h) };
}

/** Map a unit-square quad into the span rectangle centered on the screen. */
export function fitToSpan(quad, span) {
  const ox = 0.5 - span.w / 2; const oy = 0.5 - span.h / 2;
  return quad.map((v, i) => (i % 2 === 0 ? ox + v * span.w : oy + v * span.h));
}

export function quadInfo(quad) {
  const xs = quad.filter((_, i) => i % 2 === 0); const ys = quad.filter((_, i) => i % 2 === 1);
  const x = Math.min(...xs); const y = Math.min(...ys);
  return {
    bbox: { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y },
    center: { x: xs.reduce((a, b) => a + b) / xs.length, y: ys.reduce((a, b) => a + b) / ys.length },
  };
}

/** Build screen areas for a list of slots. */
export function buildAreas(slots, setup, inst) {
  const quads = setup.tracker?.type === 'relative' && inst?.kind !== 'loop' && slots.length <= 4 // Relative tracker
    ? relativeQuads()
    : layoutQuads(slots.length, { macro: inst?.kind === 'loop' ? 'circle' : setup.layout.macro, reverse: setup.layout.reverse, gap: setup.layout.gap ?? 0.05 });
  return slots.map((slot, i) => {
    const quad = fitToSpan(quads[i], setup.layout.span);
    return { index: i, slot, quad, ...quadInfo(quad) };
  });
}

/**
 * Where a point is along a layout's "loudness" direction, 0 (low) to 1 (high), for velocity and
 * MIDI CC 1 when Speed = loudness is off; null where a layout has none (grid).
 * pos {x, y}: the point inside the sound areas' span (0..1, y down).
 * - vertical: bottom 0, top 1; horizontal: left 0, right 1 (AUMI iOS)
 * - circle and semicircle: the center is the bottom: the inner edge of the ring 0, the outer 1;
 *   reversed, the other way round
 */
export function loudnessPosition(pos, macro, reverse = false) {
  if (!pos) return null;
  const clamp = (v) => Math.max(0, Math.min(1, v));
  switch (macro) {
    case 'vertical': return clamp(1 - pos.y);
    case 'horizontal': return clamp(pos.x);
    case 'ring': case 'spiral': case 'circle': case 'semicircle': {
      const semi = macro === 'semicircle';
      // distance from the center as a fraction of the outer radius (the ring is an ellipse in the span)
      const r = semi ? Math.hypot((pos.x - 0.5) / 0.5, pos.y - 1) : Math.hypot((pos.x - 0.5) / 0.5, (pos.y - 0.5) / 0.5);
      const v = clamp((r - RING_INNER) / (1 - RING_INNER));
      return reverse ? 1 - v : v;
    }
    default: return null;
  }
}

/** Ray-casting point-in-polygon for a quad (any number of corners). */
export function pointInQuad(x, y, q) {
  let inside = false;
  const n = q.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = q[i * 2]; const yi = q[i * 2 + 1]; const xj = q[j * 2]; const yj = q[j * 2 + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Topmost area under a point (later areas overlay earlier ones). */
export function hitTest(areas, x, y) {
  for (let i = areas.length - 1; i >= 0; i--) if (!areas[i].slot.blank && pointInQuad(x, y, areas[i].quad)) return areas[i];
  return null;
}
