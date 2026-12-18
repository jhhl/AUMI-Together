import test from 'node:test';
import assert from 'node:assert/strict';
import { setupName, nameSetup, saveSetup, renameSetup, deleteSetup } from '../src/storage/setupLibrary.js';
import { defaultSetup } from '../src/formats/aumiSetup.js';

function fakeStore() {
  const m = new Map();
  return { m, get: async (k) => m.get(k), put: async (k, v) => { m.set(k, structuredClone(v)); }, delete: async (k) => { m.delete(k); } };
}
const named = (name) => nameSetup(defaultSetup(), name);

test('a setup is named after its player (AUMI iOS)', () => {
  const s = named('Robin');
  assert.equal(s.metadata.name, 'Robin'); assert.equal(s.metadata.uinames.default, 'Robin'); assert.equal(s.people.userName, 'Robin');
  assert.equal(setupName('  '), 'Setup'); assert.equal(setupName(' Ann '), 'Ann');
});

test('save creates, updates the setup in use, and asks before replacing another', async () => {
  const store = fakeStore(); const asked = [];
  const answer = (yes) => (q) => { asked.push(q); return yes; };
  assert.deepEqual(await saveSetup(store, named(' Ann '), { confirm: answer(false) }), { name: 'Ann', created: true });
  assert.equal(store.m.get('Ann').metadata.name, 'Ann');
  assert.ok(store.m.get('Ann').metadata.modified);
  // the setup in use is "Ann": updated without asking
  const ann = named('Ann'); ann.layout.gap = 0.3;
  assert.deepEqual(await saveSetup(store, ann, { savedAs: 'Ann', confirm: answer(false) }), { name: 'Ann', created: false });
  assert.equal(store.m.get('Ann').layout.gap, 0.3);
  assert.deepEqual(asked, []);
  // another setup named "Ann": asks; "no" keeps the saved one
  const other = named('Ann'); other.layout.gap = 0.1;
  assert.equal(await saveSetup(store, other, { savedAs: 'Bob', confirm: answer(false) }), null);
  assert.equal(store.m.get('Ann').layout.gap, 0.3);
  assert.match(asked[0], /Replace the saved setup "Ann"/);
  assert.deepEqual(await saveSetup(store, other, { savedAs: 'Bob', confirm: answer(true) }), { name: 'Ann', created: false });
  assert.equal(store.m.get('Ann').layout.gap, 0.1);
});

test('rename moves a saved setup to a new name', async () => {
  const store = fakeStore();
  await saveSetup(store, named('Ann')); await saveSetup(store, named('Bob'));
  assert.equal(await renameSetup(store, 'Ann', 'Annie'), 'Annie');
  assert.deepEqual([...store.m.keys()].sort(), ['Annie', 'Bob']);
  assert.equal(store.m.get('Annie').people.userName, 'Annie');
  assert.equal(await renameSetup(store, 'Annie', 'Annie'), null, 'same name');
  assert.equal(await renameSetup(store, 'Nobody', 'X'), null, 'not saved');
  assert.equal(await renameSetup(store, 'Annie', 'Bob', { confirm: () => false }), null, 'declined');
  assert.deepEqual([...store.m.keys()].sort(), ['Annie', 'Bob']);
  assert.equal(await renameSetup(store, 'Annie', 'Bob', { confirm: () => true }), 'Bob');
  assert.deepEqual([...store.m.keys()], ['Bob']);
});

test('delete removes a saved setup', async () => {
  const store = fakeStore();
  await saveSetup(store, named('Ann'));
  assert.equal(await deleteSetup(store, 'Ann'), true);
  assert.equal(store.m.size, 0);
  assert.equal(await deleteSetup(store, 'Ann'), false);
  assert.equal(await deleteSetup(store, null), false);
});
