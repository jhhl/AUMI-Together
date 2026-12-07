// Saved setups (the Setup page's list): save, rename and delete, keyed by the setup's name.
// `store` is a key/value store with get, put and delete (db.js setupsStore, or a Map-like stand-in
// in tests). `confirm(question)` asks before replacing a different saved setup.

/** The name a setup is saved under: its name, trimmed, or "Setup". */
export const setupName = (name) => String(name ?? '').trim() || 'Setup';

/** Give a setup a name (AUMI iOS: a setup is named after its player, so both change). */
export function nameSetup(setup, name) {
  setup.metadata.name = name;
  setup.metadata.uinames = { ...setup.metadata.uinames, default: name };
  setup.people = { ...setup.people, userName: name };
  return setup;
}

/**
 * Save `setup` under its name. Saving over the setup it was loaded from (`savedAs`) updates it;
 * saving over a different one asks first.
 * @returns {Promise<{name: string, created: boolean}|null>} null if not confirmed
 */
export async function saveSetup(store, setup, { savedAs = null, confirm = () => true } = {}) {
  const name = setupName(setup.metadata.name);
  const existing = await store.get(name);
  if (existing && name !== savedAs && !(await confirm(`Replace the saved setup "${name}"?`))) return null;
  const copy = nameSetup(structuredClone(setup), name);
  copy.metadata.modified = new Date().toISOString();
  await store.put(name, copy);
  return { name, created: !existing };
}

/**
 * Rename the saved setup `from` to `to` (asks before replacing another saved setup).
 * @returns {Promise<string|null>} the new name, or null if nothing was renamed
 */
export async function renameSetup(store, from, to, { confirm = () => true } = {}) {
  const name = setupName(to);
  const saved = await store.get(from);
  if (!saved || name === from) return null;
  if (await store.get(name) && !(await confirm(`Replace the saved setup "${name}"?`))) return null;
  const copy = nameSetup(structuredClone(saved), name);
  copy.metadata.modified = new Date().toISOString();
  await store.put(name, copy);
  await store.delete(from);
  return name;
}

/** Delete a saved setup. @returns {Promise<boolean>} whether it was there */
export async function deleteSetup(store, name) {
  if (!name || !(await store.get(name))) return false;
  await store.delete(name);
  return true;
}
