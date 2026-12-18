// Metadata object (wiki: "Metadata object"). Embedded in every persisted AUMI Together object.

export function makeMetadata(fields = {}) {
  const now = new Date().toISOString();
  const name = fields.name ?? 'Untitled';
  return {
    version: fields.version ?? 1,
    name,
    uinames: { default: name, ...(fields.uinames ?? {}) },
    icon: fields.icon ?? '',
    author: fields.author ?? '',
    description: typeof fields.description === 'string'
      ? { default: fields.description }
      : { default: '', ...(fields.description ?? {}) },
    credits: fields.credits ?? '',
    tags: [...(fields.tags ?? [])],
    created: fields.created ?? now,
    modified: fields.modified ?? now,
    source: fields.source ?? '',
    comment: fields.comment ?? '',
  };
}

/** Pick the best entry of an i18n dictionary for the given locales (e.g. navigator.languages). */
export function localized(dict, locales = defaultLocales()) {
  if (!dict) return '';
  if (typeof dict === 'string') return dict;
  for (const loc of locales) {
    if (dict[loc]) return dict[loc];
    const lang = loc.split('-')[0];
    if (dict[lang]) return dict[lang];
  }
  return dict.default ?? Object.values(dict)[0] ?? '';
}

function defaultLocales() {
  return typeof navigator !== 'undefined' && navigator.languages ? navigator.languages : ['en'];
}
