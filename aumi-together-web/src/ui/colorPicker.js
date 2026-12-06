// The AUMI color picker: a port of PickAFewColorsView (AUMI iOS, Looks screen).
//
// A grid of tiles, `across` wide. First a row of grays, then for each brightness level
// (values 1..) and saturation step (1..) a row of `hues` hues. Saturation runs up on odd
// brightness rows and down on even ones, so neighbouring rows blend into each other.
// Brightness goes through warp(x) = 1-(1-x)^2, which favours light colors.
// Touching or dragging over the grid picks the tile under the finger.
//
// Colors are CSS hex strings. Opacity is separate (the Looks screen's Opacity slider), so
// picking a color keeps the target's current alpha, as in AUMI.

export const warp = (x) => 1 - (1 - x) * (1 - x);

/** HSV (0..1) → RGB (0..1), same as UIColor colorWithHue:saturation:brightness:. */
export function hsvToRgb(h, s, v) {
  const i = Math.floor((h % 1) * 6);
  const f = (h % 1) * 6 - i;
  const p = v * (1 - s); const q = v * (1 - f * s); const t = v * (1 - (1 - f) * s);
  return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][((i % 6) + 6) % 6];
}

/** The tile colors in picker order, as #rrggbb. */
export function pickAFewColors({ hues = 16, saturations = 4, values = 3 } = {}) {
  const out = [];
  for (let v = 0; v < hues; v++) out.push(rgbHex(hsvToRgb(0, 0, warp(v / (hues - 1)))));
  for (let v = 1; v < values; v++) {
    const vf = warp(v / (values - 1));
    for (let s = 1; s < saturations; s++) {
      const sf = v % 2 === 1 ? s / (saturations - 1) : (saturations - s) / (saturations - 1);
      for (let h = 0; h < hues; h++) out.push(rgbHex(hsvToRgb(h / (hues - 1), sf, vf)));
    }
  }
  return out;
}

const hex2 = (x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0');
export const rgbHex = ([r, g, b], a) => `#${hex2(r)}${hex2(g)}${hex2(b)}${a === undefined ? '' : hex2(a)}`;

/** '#rgb', '#rrggbb' or '#rrggbbaa' → {r,g,b,a} in 0..1 */
export function parseHex(css) {
  let h = String(css ?? '').replace('#', '');
  if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
  const n = (i) => parseInt(h.slice(i, i + 2), 16) / 255;
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return { r: 1, g: 1, b: 1, a: 1 };
  return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) : 1 };
}

export const withAlpha = (css, a) => { const c = parseHex(css); return rgbHex([c.r, c.g, c.b], a); };
export const withColor = (css, rgb) => { const c = parseHex(rgb); return rgbHex([c.r, c.g, c.b], parseHex(css).a); };

/**
 * DOM color picker. Accessible as a grid: arrow keys move, Enter/Space picks.
 *   const p = new ColorPicker({ label, onPick: (hex) => ... }); container.append(p.el);
 */
export class ColorPicker {
  constructor({ label = 'Colors', across = 16, onPick = () => {}, ...opts } = {}) {
    this.colors = pickAFewColors(opts);
    this.across = across;
    this.down = Math.floor(this.colors.length / across);
    this.onPick = onPick;
    this.selected = -1;
    const el = document.createElement('div');
    el.className = 'colorpick';
    el.setAttribute('role', 'grid');
    el.setAttribute('aria-label', label);
    el.style.gridTemplateColumns = `repeat(${across}, 1fr)`;
    el.tabIndex = 0;
    this.cells = this.colors.map((c, i) => {
      const cell = document.createElement('div');
      cell.className = 'colorpick-cell';
      cell.style.background = c;
      cell.dataset.index = i;
      cell.setAttribute('role', 'gridcell');
      cell.setAttribute('aria-label', describeColor(c));
      el.append(cell);
      return cell;
    });
    // touches pick continuously while dragging, like touchesMoved in AUMI
    const pickAt = (e) => {
      const t = document.elementFromPoint(e.clientX, e.clientY);
      if (t?.parentElement === el && t.dataset.index) this.pick(Number(t.dataset.index));
    };
    el.addEventListener('pointerdown', (e) => { el.setPointerCapture(e.pointerId); pickAt(e); });
    el.addEventListener('pointermove', (e) => { if (e.buttons) pickAt(e); });
    el.addEventListener('keydown', (e) => {
      const i = Math.max(0, this.selected);
      const move = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: across, ArrowUp: -across }[e.key];
      if (move) { e.preventDefault(); this.pick(Math.max(0, Math.min(this.colors.length - 1, i + move))); }
    });
    this.el = el;
  }

  pick(i) {
    this.mark(i);
    this.onPick(this.colors[i]);
  }

  /** Highlight a tile without calling onPick (e.g. to show the current color). */
  mark(i) {
    this.cells[this.selected]?.removeAttribute('aria-selected');
    this.selected = i;
    if (i >= 0) this.cells[i].setAttribute('aria-selected', 'true');
  }

  /** Highlight the tile nearest to a CSS color. */
  markNearest(css) {
    const c = parseHex(css);
    let best = -1; let bd = Infinity;
    this.colors.forEach((x, i) => {
      const k = parseHex(x);
      const d = (k.r - c.r) ** 2 + (k.g - c.g) ** 2 + (k.b - c.b) ** 2;
      if (d < bd) { bd = d; best = i; }
    });
    this.mark(bd < 0.002 ? best : -1);
  }
}

/** Rough spoken name for a color (screen readers). */
export function describeColor(css) {
  const { r, g, b } = parseHex(css);
  const max = Math.max(r, g, b); const min = Math.min(r, g, b);
  const light = max < 0.2 ? 'black' : max > 0.9 && min > 0.85 ? 'white' : null;
  if (light) return light;
  if (max - min < 0.08) return max > 0.6 ? 'light gray' : 'dark gray';
  let h = 0;
  if (max === r) h = ((g - b) / (max - min) + 6) % 6; else if (max === g) h = (b - r) / (max - min) + 2; else h = (r - g) / (max - min) + 4;
  const names = ['red', 'orange', 'yellow', 'yellow green', 'green', 'teal', 'cyan', 'sky blue', 'blue', 'violet', 'purple', 'magenta', 'pink'];
  const name = names[Math.round((h / 6) * 12) % 12];
  const sat = (max - min) / max;
  return `${max < 0.55 ? 'dark ' : ''}${sat < 0.4 ? 'pale ' : ''}${name}`;
}
