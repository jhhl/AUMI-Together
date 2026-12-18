// iOS-style form widgets, each labelled from the control registry (id/title/alt/help):
// segmented control, slider with value read-out, switch, select.
// Each returns the labelled field element, with `.input` (the control) and `.set(value)`.

import { setIcon } from './controls.js';

export const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

/**
 * Segmented control (radio group).
 * @param {{value:string,label?:string,icon?:string,alt?:string}[]} options
 */
export function segmented(controls, id, options, value, onChange, { small = false } = {}) {
  const group = el('div', { className: `seg${small ? ' small' : ''}` });
  group.setAttribute('role', 'radiogroup');
  const buttons = options.map((o) => {
    const b = el('button', { type: 'button' });
    b.setAttribute('role', 'radio');
    b.dataset.value = o.value;
    if (o.icon) { const i = el('span', { className: 'ctl-icon' }); i.setAttribute('aria-hidden', 'true'); setIcon(i, o.icon); b.append(i); }
    if (o.label) b.append(o.label);
    b.setAttribute('aria-label', o.alt ?? o.label ?? o.value);
    b.title = o.alt ?? o.label ?? '';
    b.addEventListener('click', () => { set(o.value); onChange(o.value); });
    return b;
  });
  group.append(...buttons);
  // arrow keys move within the group (roving tabindex)
  group.addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    const i = buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true');
    const next = buttons[(i + d + buttons.length) % buttons.length];
    next.click(); next.focus();
  });
  function set(v) {
    for (const b of buttons) {
      const on = b.dataset.value === String(v);
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    if (!buttons.some((b) => b.tabIndex === 0) && buttons[0]) buttons[0].tabIndex = 0;
  }
  set(value);
  const field = controls.field(id, group);
  return Object.assign(field, { input: group, set });
}

/** Slider with an <output>. fmt formats the shown value. */
export function slider(controls, id, { min, max, step = 0.01, value, fmt = (v) => v, onInput }) {
  const input = el('input', { type: 'range', min, max, step, value });
  const out = el('output', { textContent: fmt(Number(value)) });
  input.addEventListener('input', () => { out.textContent = fmt(Number(input.value)); onInput(Number(input.value)); });
  const field = controls.label(id, input);
  field.classList.add('has-out');
  field.append(out);
  input.setAttribute('aria-valuetext', out.textContent);
  input.addEventListener('input', () => input.setAttribute('aria-valuetext', out.textContent));
  const set = (v) => { input.value = v; out.textContent = fmt(Number(input.value)); input.setAttribute('aria-valuetext', out.textContent); };
  return Object.assign(field, { input, out, set });
}

/** iOS-style on/off switch. */
export function toggle(controls, id, value, onChange) {
  const input = el('input', { type: 'checkbox', className: 'switch', checked: Boolean(value) });
  input.setAttribute('role', 'switch');
  input.addEventListener('change', () => onChange(input.checked));
  const field = controls.label(id, input);
  return Object.assign(field, { input, set: (v) => { input.checked = Boolean(v); } });
}

/** <select>; options are [value, label] pairs. */
export function select(controls, id, options, value, onChange) {
  const input = el('select');
  for (const [v, label] of options) input.append(new Option(label, v));
  input.value = String(value);
  input.addEventListener('change', () => onChange(input.value));
  const field = controls.label(id, input);
  return Object.assign(field, { input, set: (v) => { input.value = String(v); } });
}

/** Plain text input. */
export function textField(controls, id, value, onChange) {
  const input = el('input', { type: 'text', value: value ?? '' });
  input.addEventListener('change', () => onChange(input.value));
  const field = controls.label(id, input);
  return Object.assign(field, { input, set: (v) => { input.value = v ?? ''; } });
}
