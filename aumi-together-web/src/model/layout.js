// Layout ("Looks") engine: macros that place N sound areas as quads in the unit square.
// Coordinates are ZO (0..1). The whole layout is then fitted into the setup's span
// (AUMI "targetSpan": the centered sub-rectangle the sound areas occupy).
//
// Each area: { index, quad:[x0,y0, x1,y1, x2,y2, x3,y3], bbox:{x,y,w,h}, center:{x,y} }

export const LAYOUT_MACROS = [
  { id: 'vertical', title: 'Vertical strips', icon: '▥', alt: 'Sound areas as vertical strips', legacy: 0 },
  { id: 'horizontal', title: 'Horizontal strips', icon: '▤', alt: 'Sound areas as horizontal strips', legacy: 1 },
  { id: 'grid', title: 'Grid', icon: '▦', alt: 'Sound areas in a grid, first sounds in the center', legacy: 2 },
  { id: 'circle', title: 'Circle', icon: '◯', alt: 'Sound areas around a circle', legacy: 3 },
  { id: 'ring', title: 'Ring segments', icon: '◔', alt: 'Sound areas as pie segments of a ring' },
  { id: 'semicircle', title: 'Semicircle', icon: '◠', alt: 'Sound areas along an arch' },
  { id: 'spiral', title: 'Spiral', icon: '🌀', alt: 'Sound areas along a spiral from the center' },
];

const rectQuad = (x, y, w, h) => [x, y, x + w, y, x + w, y + h, x, y + h];

// AUMISynth.m grid orders (offsets from the center, in cells), first sounds in the middle
const ORDER9 = [[-1, 0], [1, 0], [0, 1], [0, -1], [0, 0], [-1, -1], [-1, 1], [1, -1], [1, 1]];
const M15 = -1.5; const M05 = -0.5; const P05 = 0.5; const P15 = 1.5;
const ORDER16 = [[P05, P05], [P05, M05], [M05, M05], [M05, P05], [M15, M05], [M15, P05], [P15, P05], [P15, M05],
  [P05, M15], [M05, M15], [M05, P15], [P05, P15], [P15, P15], [P15, M15], [M15, M15], [M15, P15]];
const ORDER25 = [[0, 0], [0, 1], [0, -1], [1, 0], [-1, 0], [-1, -1], [1, -1], [1, 1], [-1, 1], [0, 2],
  [0, -2], [2, 0], [-2, 0], [-2, -2], [-2, 2], [2, -2], [2, 2], [1, 2], [-1, 2], [2, -1],
  [2, 1], [1, -2], [-1, -2], [-2, -1], [-2, 1]];

/** Center-out order for any g×g grid (used beyond 25 cells). */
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
    case 'circle': {
      const shrunk = Math.min(0.25, 2 / n);
      const r = 0.5 - shrunk / 2;
      const inc = ((reverse ? -1 : 1) * 2 * Math.PI) / n;
      for (let i = 0; i < n; i++) {
        const a = i * inc;
        quads.push(rectQuad(0.5 + r * Math.sin(a) - shrunk / 2, 0.5 - r * Math.cos(a) - shrunk / 2, shrunk, shrunk));
      }
      break;
    }
    case 'ring': {
      const r0 = 0.18; const r1 = 0.5;
      const inc = ((reverse ? -1 : 1) * 2 * Math.PI) / n;
      const pad = Math.abs(inc) * Math.min(0.45, gap * 1.2) / 2;
      for (let i = 0; i < n; i++) {
        const a0 = i * inc - inc / 2 + pad; const a1 = i * inc + inc / 2 - pad;
        const p = (r, a) => [0.5 + r * Math.sin(a), 0.5 - r * Math.cos(a)];
        quads.push([...p(r1, a0), ...p(r1, a1), ...p(r0, a1), ...p(r0, a0)]);
      }
      break;
    }
    case 'semicircle': {
      const s = Math.min(0.22, 2.4 / n);
      const r = 0.5 - s / 2;
      for (let i = 0; i < n; i++) {
        const t = n === 1 ? 0.5 : i / (n - 1);
        const a = Math.PI * (reverse ? t : 1 - t);
        quads.push(rectQuad(0.5 + r * Math.cos(a) - s / 2, 0.95 - s - r * Math.sin(a) * 1.6 + r * 0.1, s, s));
      }
      break;
    }
    case 'spiral': {
      const s = Math.min(0.2, 1.6 / Math.sqrt(n * 4));
      for (let i = 0; i < n; i++) {
        const t = n === 1 ? 0 : i / (n - 1);
        const a = (reverse ? -1 : 1) * t * Math.PI * 3.2;
        const r = t * (0.5 - s / 2);
        quads.push(rectQuad(0.5 + r * Math.sin(a) - s / 2, 0.5 - r * Math.cos(a) - s / 2, s, s));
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
  if (['circle', 'semicircle', 'spiral'].includes(macro)) return quads.map((q) => scaleQuad(q, Math.min(1, (1 - gap) / 0.95)));
  return quads;
}

/** Shrink a quad around its center (spacing for macros whose boxes don't tile). */
function scaleQuad(q, k) {
  if (k === 1) return q;
  const cx = (q[0] + q[2] + q[4] + q[6]) / 4; const cy = (q[1] + q[3] + q[5] + q[7]) / 4;
  return q.map((v, i) => (i % 2 === 0 ? cx + (v - cx) * k : cy + (v - cy) * k));
}

/** Relative instruments: 4 areas around the center (up, right, down, left). */
export function relativeQuads() {
  const s = 0.25;
  return [[0.5, 0.25], [0.75, 0.5], [0.5, 0.75], [0.25, 0.5]].map(([cx, cy]) => rectQuad(cx - s / 2, cy - s / 2, s, s));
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
    center: { x: xs.reduce((a, b) => a + b) / 4, y: ys.reduce((a, b) => a + b) / 4 },
  };
}

/** Build screen areas for a list of slots. */
export function buildAreas(slots, setup, inst) {
  const quads = inst?.kind === 'relative'
    ? relativeQuads()
    : layoutQuads(slots.length, { macro: inst?.kind === 'loop' ? 'circle' : setup.layout.macro, reverse: setup.layout.reverse, gap: setup.layout.gap ?? 0.05 });
  return slots.map((slot, i) => {
    const quad = fitToSpan(quads[i], setup.layout.span);
    return { index: i, slot, quad, ...quadInfo(quad) };
  });
}

/** Ray-casting point-in-polygon for a quad. */
export function pointInQuad(x, y, q) {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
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
