// SearchSortList: the standard AUMI Together list — search box, sort selector, optional
// filter chips, keyboard navigation (listbox pattern). Pure filtering/sorting logic is
// exported separately so it can be tested without a DOM.

/** Filter + sort items. */
export function querySortItems(items, { query = '', searchFields, sort, filter } = {}) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  let out = items.filter((it) => {
    if (filter && !filter(it)) return false;
    if (!terms.length) return true;
    const hay = searchFields(it).join(' ').toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
  if (sort) out = out.slice().sort(sort.desc ? (a, b) => sort.compare(b, a) : sort.compare);
  return out;
}

export class SearchSortList {
  /**
   * @param {object} o
   * @param {string} o.label accessible name
   * @param {(item)=>string[]} o.searchFields
   * @param {{id,title,compare,desc?}[]} o.sorts
   * @param {{id,title,test,row?}[]} [o.filters] chips, one row per `row` value, used like radio
   *   buttons: pressing one shows only its items and releases the others; pressing it again
   *   releases it, and with none pressed every item is shown
   * @param {(item)=>HTMLElement} o.render
   * @param {(item)=>string} o.key
   * @param {(item)=>void} o.onSelect
   */
  constructor(o) {
    this.o = o;
    this.items = [];
    this.selectedKey = null;
    this.state = { query: '', sort: o.sorts[0].id, filters: new Set(), desc: false };
    this.el = document.createElement('div');
    this.el.className = 'sslist';

    const bar = document.createElement('div');
    bar.className = 'sslist-bar';
    this.search = Object.assign(document.createElement('input'), { type: 'search', placeholder: `Search ${o.label.toLowerCase()}…` });
    this.search.setAttribute('aria-label', `Search ${o.label}`);
    this.search.addEventListener('input', () => { this.state.query = this.search.value; this.refresh(); });
    this.search.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); this.#focusRow(0); } });

    this.sortSel = document.createElement('select');
    this.sortSel.setAttribute('aria-label', `Sort ${o.label}`);
    for (const s of o.sorts) this.sortSel.append(new Option(`Sort: ${s.title}`, s.id));
    this.sortSel.addEventListener('change', () => { this.state.sort = this.sortSel.value; this.refresh(); });

    this.dirBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'sslist-dir', textContent: '↑' });
    this.dirBtn.setAttribute('aria-label', 'Reverse sort order');
    this.dirBtn.title = 'Reverse sort order';
    this.dirBtn.addEventListener('click', () => {
      this.state.desc = !this.state.desc;
      this.dirBtn.textContent = this.state.desc ? '↓' : '↑';
      this.refresh();
    });
    bar.append(this.search, this.sortSel, this.dirBtn);
    this.el.append(bar);

    if (o.filters?.length) {
      const rows = [...new Set(o.filters.map((f) => f.row ?? ''))];
      for (const row of rows) {
        const chips = document.createElement('div');
        chips.className = 'sslist-chips';
        chips.setAttribute('role', 'group');
        chips.setAttribute('aria-label', row ? `Show ${row}` : `Filter ${o.label}`);
        for (const f of o.filters.filter((x) => (x.row ?? '') === row)) {
          const c = Object.assign(document.createElement('button'), { type: 'button', textContent: f.title, className: 'chip' });
          c.dataset.filter = f.id;
          c.setAttribute('aria-pressed', 'false');
          c.addEventListener('click', () => {
            const on = !this.state.filters.has(f.id);
            this.state.filters.clear();
            if (on) this.state.filters.add(f.id);
            this.el.querySelectorAll('.sslist-chips .chip').forEach((b) => b.setAttribute('aria-pressed', String(on && b === c)));
            this.refresh();
          });
          chips.append(c);
        }
        this.el.append(chips);
      }
    }

    this.list = document.createElement('ul');
    this.list.className = 'sslist-items';
    this.list.setAttribute('role', 'listbox');
    this.list.setAttribute('aria-label', o.label);
    this.list.addEventListener('keydown', (e) => this.#onKey(e));
    this.count = document.createElement('div');
    this.count.className = 'sslist-count';
    this.count.setAttribute('aria-live', 'polite');
    this.el.append(this.list, this.count);
  }

  setItems(items) { this.items = items; this.refresh(); }
  setSelected(key) { this.selectedKey = key; this.refresh(); }

  refresh() {
    const sort = this.o.sorts.find((s) => s.id === this.state.sort);
    const tests = (this.o.filters ?? []).filter((f) => this.state.filters.has(f.id)).map((f) => f.test);
    const filter = tests.length ? (it) => tests.some((t) => t(it)) : null;
    const shown = querySortItems(this.items, {
      query: this.state.query, searchFields: this.o.searchFields, sort: { ...sort, desc: this.state.desc }, filter,
    });
    this.list.replaceChildren(...shown.map((it) => {
      const li = document.createElement('li');
      const k = this.o.key(it);
      li.setAttribute('role', 'option');
      li.tabIndex = -1;
      li.dataset.key = k;
      li.setAttribute('aria-selected', String(k === this.selectedKey));
      li.append(this.o.render(it));
      li.addEventListener('click', () => this.#select(it));
      return li;
    }));
    this.shown = shown;
    this.count.textContent = `${shown.length} of ${this.items.length}`;
  }

  #select(it) { this.selectedKey = this.o.key(it); this.refresh(); this.o.onSelect(it); }
  #focusRow(i) { const rows = this.list.children; if (rows.length) rows[Math.max(0, Math.min(rows.length - 1, i))].focus(); }
  #onKey(e) {
    const rows = [...this.list.children];
    const i = rows.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); this.#focusRow(i + 1); }
    if (e.key === 'ArrowUp') { e.preventDefault(); if (i <= 0) this.search.focus(); else this.#focusRow(i - 1); }
    if (e.key === 'Home') { e.preventDefault(); this.#focusRow(0); }
    if (e.key === 'End') { e.preventDefault(); this.#focusRow(rows.length - 1); }
    if ((e.key === 'Enter' || e.key === ' ') && i >= 0) { e.preventDefault(); this.#select(this.shown[i]); }
  }
}
