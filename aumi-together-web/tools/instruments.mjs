#!/usr/bin/env node
// Instrument folder tool.
//
//   node tools/instruments.mjs migrate /path/to/AUMI/AUMI [--copy]
//       One-time conversion of AUMI iOS instrumentslist.plist into an instrument file
//       (<Name>.aumiinst.json) inside each sound folder of public/Sounds, then builds the index.
//       --copy first copies the AUMI Sounds/ folder into public/Sounds.
//
//   node tools/instruments.mjs index [folder]          (default: public/Sounds)
//       Scans each sub-folder for instrument files (*.aumiinst.json or AUMI/Web
//       aumi-manifest.json) and writes <folder>/index.json. A folder of sounds without an
//       instrument file gets one generated from AUMI's file-naming rules — so adding an
//       instrument to the server is: drop in a folder, run `index`.

import { readFileSync, writeFileSync, existsSync, cpSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePlist } from '../src/formats/plist.js';
import { instrumentsFromLegacyPlist, harvestUserInstruments, isAudioPath, byOrderThenName } from '../src/formats/aumiInst.js';
import {
  toInstrumentFile, readInstrumentFile, isInstrumentFile, summarize, makeIndex, INSTRUMENT_FILE_SUFFIX,
} from '../src/formats/instrumentFile.js';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const [cmd, arg] = process.argv.slice(2);
const write = (path, obj) => writeFileSync(path, `${JSON.stringify(obj, null, 1)}\n`);

function migrate(aumiDir) {
  if (!aumiDir || !existsSync(join(aumiDir, 'instrumentslist.plist'))) usage();
  const sounds = join(root, 'public', 'Sounds');
  if (process.argv.includes('--copy')) { cpSync(join(aumiDir, 'Sounds'), sounds, { recursive: true }); console.log('copied Sounds/'); }
  const dict = parsePlist(readFileSync(join(aumiDir, 'instrumentslist.plist')));
  const exts = ['mp3', 'aif', 'aiff', 'wav', 'm4a'];
  const { files, warnings } = instrumentsFromLegacyPlist(dict, (dir, name) => {
    const ext = exts.find((e) => existsSync(join(sounds, dir.replace(/^Sounds\/?/, ''), `${name}.${e}`)));
    return ext ? `${name}.${ext}` : null;
  });
  for (const f of files) write(join(sounds, f.dir, f.fileName), toInstrumentFile(f.instrument));
  console.log(`wrote ${files.length} instrument files`);
  for (const w of warnings) console.warn('  note:', w);
  index(sounds);
}

function index(folder = join(root, 'public', 'Sounds')) {
  const summaries = [];
  for (const dir of readdirSync(folder).sort()) {
    const abs = join(folder, dir);
    if (dir.startsWith('.') || !statSync(abs).isDirectory()) continue;
    const names = readdirSync(abs).filter((n) => !n.startsWith('.'));
    let manifests = names.filter(isInstrumentFile);
    if (!manifests.length) {
      const audio = names.filter(isAudioPath).map((n) => `${dir}/${n}`);
      if (!audio.length) continue;
      const made = harvestUserInstruments(audio, { srcFor: (p) => ({ file: p.slice(dir.length + 1) }), idPrefix: 'server', sourceFormat: 'audio-files' })
        .map((i) => ({ ...i, user: false }))
        // a folder of numbered notes is one melodic instrument (AUMI also offers it as percussive
        // and loops for user files; for server folders that is just noise)
        .filter((i, _, all) => !all.some((x) => x.scalable) || i.scalable);
      for (const inst of made) {
        const fileName = `${inst.metadata.name}${made.length > 1 ? ` ${inst.dit.replace('user-', '')}` : ''}${INSTRUMENT_FILE_SUFFIX}`;
        write(join(abs, fileName), toInstrumentFile(inst, (p) => p.src.file));
        console.log(`generated ${dir}/${fileName}`);
      }
      manifests = readdirSync(abs).filter(isInstrumentFile);
    }
    for (const m of manifests) {
      const inst = readInstrumentFile(readFileSync(join(abs, m)), { fileName: m, srcFor: (f) => ({ file: f }) });
      const missing = inst.pool.filter((p) => p.src.file && !existsSync(join(abs, p.src.file)));
      if (missing.length) console.warn(`  ${dir}/${m}: ${missing.length} missing sound(s), e.g. ${missing[0].src.file}`);
      summaries.push(summarize(inst, `${relative(folder, abs)}/${m}`));
    }
  }
  summaries.sort(byOrderThenName);
  write(join(folder, 'index.json'), makeIndex(summaries));
  console.log(`${summaries.length} instruments -> ${relative(root, join(folder, 'index.json'))}`);
}

function usage() {
  console.error('usage: node tools/instruments.mjs migrate /path/to/AUMI/AUMI [--copy]\n       node tools/instruments.mjs index [folder]');
  process.exit(1);
}

if (cmd === 'migrate') migrate(arg);
else if (cmd === 'index') index(arg);
else usage();
