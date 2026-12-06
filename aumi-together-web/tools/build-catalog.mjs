#!/usr/bin/env node
// Build the built-in instrument catalog from an AUMI iOS checkout.
//
//   node tools/build-catalog.mjs /path/to/AUMI/AUMI [--copy]
//
// Reads instrumentslist.plist, checks which sound files exist (AUMI tries mp3, aif, aiff,
// wav, m4a), writes public/catalog/instruments.json, and with --copy copies Sounds/ into
// public/Sounds/ so the dev server can serve them. Sounds are fetched lazily by the app.

import { readFileSync, writeFileSync, mkdirSync, existsSync, cpSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePlist } from '../src/formats/plist.js';
import { catalogFromInstrumentList } from '../src/formats/aumiInst.js';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const aumiDir = process.argv[2];
if (!aumiDir || !existsSync(join(aumiDir, 'instrumentslist.plist'))) {
  console.error('usage: node tools/build-catalog.mjs /path/to/AUMI/AUMI [--copy]');
  process.exit(1);
}
const dict = parsePlist(readFileSync(join(aumiDir, 'instrumentslist.plist')));
const exts = ['mp3', 'aif', 'aiff', 'wav', 'm4a'];
const { instruments, warnings } = catalogFromInstrumentList(dict, {
  soundsBaseURL: '.',
  resolveFile: (dir, name) => {
    const ext = exts.find((e) => existsSync(join(aumiDir, dir, `${name}.${e}`)));
    return ext ? `${name}.${ext}` : null;
  },
});
const out = join(root, 'public', 'catalog');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'instruments.json'), JSON.stringify({
  type: 'aumi.catalog', formatVersion: 1, generated: new Date().toISOString(), instruments,
}, null, 1));
console.log(`${instruments.length} instruments -> public/catalog/instruments.json`);
for (const w of warnings) console.warn('  warning:', w);
if (process.argv.includes('--copy')) {
  cpSync(join(aumiDir, 'Sounds'), join(root, 'public', 'Sounds'), { recursive: true });
  console.log('copied Sounds/ -> public/Sounds/');
}
