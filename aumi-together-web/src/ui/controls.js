// Control registry: every button/control in AUMI Together is described once with
//   id      stable identifier (used for skins, customized UIs, analytics-free usage logs, tests)
//   title   short visible label
//   icon    optional emoji / unicode / image URL
//   alt     short accessible description (aria-label, tooltip)
//   help    longer text for the generated help page
//   group   help-page section;  tags  for customized/simplified UIs (e.g. ?simple=1 hides "advanced")
// Text fields may be plain strings or i18n dictionaries {default, es, de, ...}.

import { localized } from '../model/metadata.js';

export class ControlRegistry {
  constructor() { this.defs = new Map(); this.hiddenTags = new Set(); }

  define(...defs) {
    for (const d of defs) {
      if (!d.id || !d.title) throw new Error('Control needs id and title');
      this.defs.set(d.id, { group: 'General', tags: [], ...d });
    }
    return this;
  }

  get(id) {
    const d = this.defs.get(id);
    if (!d) throw new Error(`Unknown control "${id}"`);
    return d;
  }

  text(id, field) { return localized(this.get(id)[field]); }

  /** Hide every control carrying one of these tags (customized UI). */
  hideTags(tags) { this.hiddenTags = new Set(tags); }
  isHidden(id) { return this.get(id).tags.some((t) => this.hiddenTags.has(t)); }

  /** Create a <button> for a control. */
  button(id, onClick, { showTitle = true, className = '' } = {}) {
    const d = this.get(id);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `ctl ${className}`.trim();
    b.dataset.controlId = id;
    b.setAttribute('aria-label', localized(d.alt) || localized(d.title));
    b.title = localized(d.alt) || localized(d.title);
    if (d.shortcut) b.setAttribute('aria-keyshortcuts', d.shortcut);
    if (d.icon) {
      const i = document.createElement('span');
      i.className = 'ctl-icon';
      i.setAttribute('aria-hidden', 'true');
      setIcon(i, d.icon);
      b.append(i);
    }
    if (showTitle) {
      const t = document.createElement('span');
      t.className = 'ctl-title';
      t.textContent = localized(d.title);
      b.append(t);
    }
    if (this.isHidden(id)) b.hidden = true;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  /** Label element for a form control (select / range) with the same metadata. */
  label(id, control) {
    const d = this.get(id);
    const l = document.createElement('label');
    l.className = 'ctl-field';
    l.dataset.controlId = id;
    l.title = localized(d.alt);
    const span = document.createElement('span');
    span.className = 'ctl-field-label';
    if (d.icon) { const i = document.createElement('span'); i.className = 'ctl-icon'; i.setAttribute('aria-hidden', 'true'); setIcon(i, d.icon); span.append(i, ' '); }
    span.append(localized(d.title));
    control.setAttribute('aria-description', localized(d.alt));
    control.id ||= `f-${id}`;
    l.htmlFor = control.id;
    l.append(span, control);
    if (this.isHidden(id)) l.hidden = true;
    return l;
  }

  /** Labelled wrapper for a composite control (segmented control, list, picker). */
  field(id, control) {
    const d = this.get(id);
    const w = document.createElement('div');
    w.className = 'ctl-field';
    w.dataset.controlId = id;
    w.title = localized(d.alt);
    const span = document.createElement('span');
    span.className = 'ctl-field-label';
    span.id = `lbl-${id}`;
    span.textContent = localized(d.title);
    control.setAttribute('aria-labelledby', span.id);
    control.setAttribute('aria-description', localized(d.alt));
    w.append(span, control);
    if (this.isHidden(id)) w.hidden = true;
    return w;
  }

  /** Grouped, searchable help content (array of {group, items:[def]}) */
  helpSections(query = '') {
    const q = query.trim().toLowerCase();
    const groups = new Map();
    for (const d of this.defs.values()) {
      const hay = [d.id, d.title, d.alt, d.help].map((x) => localized(x)).join(' ').toLowerCase();
      if (q && !hay.includes(q)) continue;
      if (!groups.has(d.group)) groups.set(d.group, []);
      groups.get(d.group).push(d);
    }
    return [...groups].map(([group, items]) => ({ group, items }));
  }
}

export const isImageIcon = (icon) => /^(https?:|data:|\.?\/)/.test(icon ?? '');

/** Emoji/text icons as text; image icons (AUMI's template images) as a mask tinted with currentColor. */
export function setIcon(span, icon) {
  if (isImageIcon(icon)) {
    const m = document.createElement('span');
    m.className = 'ctl-img';
    m.style.setProperty('--img', `url("${new URL(icon, document.baseURI).href}")`);
    span.append(m);
  } else span.textContent = icon;
}
