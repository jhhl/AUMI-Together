// "More" AUMI Instruments from the web — a port of AUMI iOS WebAUMIInsts.
//
// A catalog URL (aumiinst-json.php) returns a JSON dictionary, in the site's order:
//   "Flexatone": { "desc": "…", "credit": "…", "file": "Flexatone", "mtime": "20210614031490",
//                  "section": "Percussive", "size": "609247",
//                  "source": "aumiinst://aumiapp.com/AUMIInsts/Flexatone.aumiinst" }
// "source" is the instrument's archive; the aumiinst: scheme stands for http(s).
// Pure: no DOM, no fetching.

/** Catalog URLs, and the short names that can be typed instead (AInstURLs). */
export const CATALOG_URLS = {
  '': 'https://aumiapp.com/aumiinst-json.php',
  aumi: 'https://aumiapp.com/aumiinst-json.php',
  jhhl: 'https://jhhl.net/iPhone/AUMI/aumiinst-json.php',
};
export const DEFAULT_CATALOG = CATALOG_URLS.aumi;

/** The sort orders, as on the iOS More screen. */
export const CATALOG_SORTS = [
  { id: 'original', title: 'Original', alt: 'The order of the instrument website' },
  { id: 'name', title: 'Name', alt: 'By name, A–Z' },
  { id: 'section', title: 'Section', alt: 'By section (melodic, percussive …), then name' },
  { id: 'credit', title: 'Credits', alt: 'By credit, A–Z' },
  { id: 'newest', title: 'Newest', alt: 'Newest first' },
  { id: 'loaded', title: 'Loaded', alt: 'Loaded instruments (✓) first' },
  { id: 'size', title: 'Biggest', alt: 'Biggest first' },
];

/** A typed short name ("aumi", "jhhl") becomes its URL. */
export const catalogURL = (typed) => CATALOG_URLS[String(typed ?? '').trim().toLowerCase()] ?? String(typed).trim();

/** aumiinst://host/path → https://host/path (http stays http only if asked). */
export function archiveURL(source, { secure = true } = {}) {
  return String(source ?? '').replace(/^aumiinst:\/\//i, secure ? 'https://' : 'http://');
}

/** Read a catalog. @returns {{entries: object[], sections: string[]}} */
export function parseCatalog(json) {
  const dict = typeof json === 'string' ? JSON.parse(json) : json;
  if (!dict || typeof dict !== 'object' || Array.isArray(dict)) throw new Error('Not an AUMI instrument list');
  const entries = []; const sections = [];
  Object.entries(dict).forEach(([name, e], order) => {
    if (!e || typeof e !== 'object') return;
    const section = String(e.section ?? '');
    if (!sections.includes(section)) sections.push(section);
    entries.push({
      uiName: name, // may need some safety (iOS): kept as text, never as markup
      fileName: String(e.file ?? ''),
      desc: String(e.desc ?? ''),
      credit: String(e.credit ?? ''),
      mtime: String(e.mtime ?? ''),
      section,
      size: Number.parseInt(e.size, 10) || 0,
      originURL: String(e.source ?? ''),
      order,
    });
  });
  return { entries, sections };
}

/** ♬ melodic, 🥁 percussive, 😀 others (WebAUMIInst -icon). */
export function entryIcon(entry) {
  const s = entry.section.toLowerCase();
  return s === 'melodic' ? '♬' : s === 'percussive' ? '🥁' : '😀';
}

const sameOrigin = (a, b) => {
  const norm = (u) => String(u ?? '').trim().replace(/^(aumiinst|https?):\/\//i, '//').toLowerCase();
  return Boolean(a) && Boolean(b) && norm(a) === norm(b);
};

/**
 * Is it installed already? Like WebAUMIInst -isLoaded: a user instrument with the same name, or
 * from the same archive (whatever the scheme).
 * @param {{name:string, source?:string}[]} installed
 */
export function isLoaded(entry, installed) {
  return installed.some((i) => i.name === entry.uiName || sameOrigin(i.source, entry.originURL));
}

const cmp = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });

/** Sorted copy (instKeysSorted). `loaded(entry)` is used by the Loaded sort. */
export function sortCatalog(entries, sort, loaded = () => false) {
  const a = [...entries];
  switch (sort) {
    case 'name': return a.sort((x, y) => cmp(x.uiName, y.uiName));
    case 'section': return a.sort((x, y) => cmp(x.section, y.section) || cmp(x.uiName, y.uiName));
    case 'credit': return a.sort((x, y) => cmp(x.credit, y.credit) || cmp(x.uiName, y.uiName));
    case 'newest': return a.sort((x, y) => y.mtime.localeCompare(x.mtime));
    case 'loaded': return a.sort((x, y) => Number(loaded(y)) - Number(loaded(x)) || cmp(x.uiName, y.uiName));
    case 'size': return a.sort((x, y) => y.size - x.size);
    default: return a.sort((x, y) => x.order - y.order);
  }
}

/**
 * Search (instKeysSearch): matches in name, description or credit (any case) move to the top,
 * the rest follow, each group keeping the sort. @returns {{entries: object[], found: number}}
 */
export function searchCatalog(sorted, needle) {
  const n = String(needle ?? '').trim().toLowerCase();
  if (!n) return { entries: sorted, found: 0 };
  const hit = (e) => `${e.uiName}\t${e.desc}\t${e.credit}`.toLowerCase().includes(n);
  const top = sorted.filter(hit);
  return { entries: [...top, ...sorted.filter((e) => !hit(e))], found: top.length };
}

/** 609247 → "609.2K" (niceSize). */
export function niceSize(s) {
  if (s < 1000) return String(s);
  if (s < 1e6) return `${(s / 1000).toFixed(1)}K`;
  if (s < 1e9) return `${(s / 1e6).toFixed(1)}M`;
  return '!!!';
}

/** "20210614031490" → a Date (or null). */
export function mtimeDate(mtime) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?/.exec(mtime ?? '');
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0))) : null;
}
