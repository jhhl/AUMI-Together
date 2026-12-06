# AUMI Together — web prototype

First stage of AUMI Together (see the [project wiki](https://github.com/jhhl/AUMI-Together/wiki)):
a browser version of AUMI that reads old AUMI iOS setups and instruments. Networking comes later.

No build step and no dependencies: plain ES modules that run in the browser and, for everything
except audio/camera/DOM, in Node (which is how they are tested).

## Run

```bash
npm run serve        # then open http://localhost:8765/public/index.html
npm test             # 29 tests, Node 18+
```

The built-in AUMI sounds are included in `public/Sounds/`. To rebuild the catalog from an
AUMI iOS checkout: `node tools/build-catalog.mjs /path/to/AUMI/AUMI --copy`.

On your own server, serve the whole `aumi-together-web/` folder (the page loads `../src/`),
from any subdirectory, and use HTTPS so the camera and the on-disk sound cache work.

`?simple=1` hides controls tagged `advanced` (the "customized UI" idea from *User Workflows*).

## Module map

| Area | File | What it does |
|---|---|---|
| Formats | `src/formats/plist.js` | XML **and binary** plist reader, XML writer |
| | `src/formats/aumiSetup.js` | `.aumi` setups: AUMI iOS 1.0–1.5 (plist) and new JSON → one `Setup` object; export back to JSON or iOS 1.5 plist |
| | `src/formats/archive.js` | `.aumiinst` containers: tar.gz (`tar -czf`), zip (Finder Compress), tar |
| | `src/formats/aumiInst.js` | `instrumentslist.plist` catalog; AUMI file naming rules (`NAME_60.mp3`, melodic needs no gaps, loops and relative versions when there are more than 3 files) |
| | `src/formats/sfz.js` | SFZ (sforzando) → instrument: inheritance, note names, velocity layers, `seq_position` round robin, loops, attack/release |
| | `src/formats/soundfont.js` | SF2 → one instrument per preset; PCM extracted to WAV blobs |
| | `src/formats/exs.js` | EXS24 — **experimental**, offsets from community reverse engineering |
| Model | `src/model/instrument.js` | Internal instrument format (sample pool + metadata; samples referenced by `src`, not embedded) |
| | `src/model/soundOrder.js` | Instrument + setup → slots (port of `configAsSampler/Proximity/Relative/MIDI`) |
| | `src/model/layout.js` | Layout macros that output quads: vertical, horizontal, grid (AUMI center-out order), circle, ring segments, semicircle, spiral; span fitting; hit-testing |
| | `src/model/scales.js`, `metadata.js`, `legacyEnums.js` | AUMI scales, the Metadata object (i18n), legacy enum ↔ string ids |
| Audio | `src/audio/sampleCache.js` | Lazy loading: on-screen sounds first, the rest in the background; duplicate requests share one load; LRU memory budget; on-screen sounds kept loaded; Cache Storage on disk |
| | `src/audio/engine.js` | Web Audio: velocity layers, round robin, pitch from root note, poly/mono/splice, cutoff, envelopes, loops whose volume follows distance, Web MIDI out, "on the beat" timing |
| Tracking | `src/trackers/trackers.js` | Tracker interface + Motion (frame difference), Color (AUMI rgb4 codes, so old `colorMap` strings still work), Face (Shape Detection API) |
| | `src/camera/camera.js` | Camera or test video → small mirrored/zoomed frames for trackers |
| UI | `src/ui/controls.js`, `controlDefs.js` | Every control has `id`, `title`, `icon`, `alt` (aria/tooltip), `help` (help page), `group`, `tags` |
| | `src/ui/searchList.js` | Search + sort + filter list with keyboard navigation |
| | `src/storage/db.js` | IndexedDB: imported instruments, sample blobs, setups |

## Known gaps

- Timing modes other than "now" and "last on the beat" (echo, mordent, walk, bach, saron) and chords are read from setups but not played yet.
- Built-in instruments found by name; AUMI 1.0/1.1 setups that use a numeric index map to this catalog's order, which may differ.
- Downloading an instrument from a setup's `originURL` isn't wired up yet.
- The EXS reader has only been tested against a synthetic file, not a real Logic instrument.
- Trackers run on the main thread; they are DOM-free so they can move into a Worker (*WebWorker structure*).
- Skins only cover sound areas, guide, cursor and background.
