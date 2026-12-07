# AUMI Together — web prototype

First stage of AUMI Together (see the [project wiki](https://github.com/jhhl/AUMI-Together/wiki)):
a browser version of AUMI that reads old AUMI iOS setups and instruments. Networking comes later.

No build step and no npm dependencies: plain ES modules that run in the browser and, for everything
except audio/camera/DOM, in Node (which is how they are tested). The Face tracker uses MediaPipe's
BlazeFace face detector, kept in `public/vendor/mediapipe/` (Apache 2.0; see its README) so it works
offline. A server must send `.wasm` files as `application/wasm`.

## Run

```bash
npm run serve        # then open http://localhost:8765/public/index.html
npm test             # Node 18+
```

`npm run serve` is `tools/serve.mjs`: it serves the folder without caching and relays AUMI
instrument downloads (`/aumiinst-proxy`), because aumiapp.com doesn't send CORS headers, so a web
page from another site can't read its instrument list or archives. The relay only fetches from
aumiapp.com and jhhl.net. On your own server, serve the whole `aumi-together-web/` folder (the page
loads `../src/`), from any subdirectory, and use HTTPS so the camera and the on-disk sound cache
work; for *More…*, give it the same relay, or have the instrument site send
`Access-Control-Allow-Origin` (then the page reads it directly).

## Versions

AUMI Together's setups are JSON with `environmentVersion: "2.0"` (`ENVIRONMENT_VERSION`), since
they are very different from AUMI iOS environments. Reading a setup checks its version:
- AUMI Together JSON: 2.x; another major version is read as far as possible, with a warning.
- AUMI iOS plist (AUMI Together follows AUMI iOS branch `rel2.2.3`): setup versions 1.0–1.5,
  environment 1.0 (`cameraFrontBack`), 1.1 (`cameraWhich`, `cameraRotation` 0°/180°,
  `cameraMirror`, `smooth`, `boxFraction`) or 1.2 (adds the pose tracker's
  `pose_learning_sensitivity`, `pose_matching_sensitivity`, `pose_enhance`). As AUMI iOS does,
  an unknown environment version gets the default environment. Setups using the Pose tracker
  open with it (see *Pose* below), with their Learn, Match and Enhance settings.
- *Save for AUMI iOS* writes setup 1.5 with environment 2.0, the version AUMI iOS is moving to
  (AUMI iOS 2.2.3 and earlier ignore environments they don't know): it adds the Relative tracker
  (`trackerType` 6), `relativeReturnTime`, `relativeStillLimit`, `brightness` and `contrast`, plus
  `cameraFrontBack` for older AUMI versions. Older setups are migrated to 2.0 when read.

## Screens, like AUMI for iOS

The interface is screen based, not menu based, following the iOS app:

- **Tab bar:** *Setup* (who is playing; load, save and choose setups), *Play AUMI*, *Instructions*
  (the help page, generated from the control registry). The tab images are AUMI's own.
- **Setup page:** the *Name* field is the setup's name (and, as in AUMI iOS, its player's); there
  is no separate name prompt. *New* starts from AUMI's defaults; *Save* saves under the Name in
  this browser (it reads *Update* when that is the saved setup in use, and asks before replacing a
  different one); *Rename* gives the saved setup in use the name typed; *Delete* removes it after
  asking. What each did shows under the buttons. Choosing a setup in the list opens it. *Load Setup*, *Download* (.aumi JSON) and
  *Save for AUMI iOS* work with files. (`src/storage/setupLibrary.js`)
- **Play AUMI:** the sound areas over the camera image, with AUMI's button column on the left:
  *Looks*, *Instruments*, *Sound Order* (only for instruments whose sounds can be reordered),
  *Camera & Trackers*, *Timing & Chords* open full screens (each with **Done**; Escape also closes them).
  The red **SILENCE** button is a toggle, as in AUMI iOS: a tap silences everything (trackers and
  loops too) and it reads **RESUME**; a tap plays again. It also sends MIDI all notes off to every
  MIDI port that is on, starts patterns (such as Happy Birthday) from the beginning again, and
  empties the Memory loop. With the MIDI instrument it reads **CLEAR MIDI**.
  Under it, the red **Reset** button (AUMI's default button) loads the setup saved as "Default",
  or else AUMI's built-in defaults (`defaultEnvironmentsDict`) plus safe camera and arpeggio
  settings; who is playing is kept. Setups are also kept within the controls' safe ranges when loaded.
  A single touch puts the cursor anywhere, whatever the tracker.
  With a mouse (AUMI iOS's macCatalyst code in VideoViewController):
  - **Shift-click or Shift-drag** puts a corner of the active area (the centered region that holds
    the sound areas) at the pointer: width = 2·|x − ½|, height = 2·|y − ½|. Not while the layout is locked.
  - **Control-click** (or Option-click, iOS's key) hides or shows the buttons and the tab bar
    with a half-second fade. Escape also shows them again.
  - **Holding a Shift-click for 3 seconds** (without moving) locks or unlocks the layout, so it
    can't be resized by accident (also the *Lock* switch on Looks).
    The Looks button shows a closed, solid padlock while locked and an open, hollow one while
    unlocked (the default). They are drawn, not emoji: Apple's 🔓 looks almost like 🔒 when small.
  With touch (an iPad, a touch screen; AUMI iOS touchDown/touchMoved with two touches):
  - **Two fingers** set the size of the active area: |x₁ − x₂| wide and |y₁ − y₂| high, still
    centered, so the fingers mark opposite corners. Not while the layout is locked; the first
    finger stops playing while two are down.
  - **Holding two fingers still for 3 seconds** locks or unlocks the layout (iOS: 5 s).
  - **A triple tap** (or a triple click) hides or shows the buttons and the tab bar.
  - Mac trackpads: browsers don't report trackpad fingers, so two-finger corners and holds can't
    work there; a **pinch** scales the active area instead (Control-wheel in Chrome and Firefox,
    gesture events in Safari). A touch-screen Mac would work like an iPad.
- **Looks** (ColoringViewController): choose *Cursor*, *Boxes* or *Backgr.*, then pick a color with
  AUMI's color picker (a port of PickAFewColorsView: grays, then hue rows at 3 saturations ×
  2 brightness levels, brightness warped toward light), and set *Opacity* (25–100%) and *Size*
  (cursor 70–300 pt, box border 1–20 pt). Also the layout (AUMI's: vertical, horizontal, grid, circle, semicircle;
  circle and semicircle areas are segments of a ring or an arch with curved edges, and loop
  instruments use the ring; setups from earlier prototypes with ring or spiral open as circle), *Reverse*, **Spacing** between sound areas (new; iOS was fixed at 5%),
  names, lock, and video on/off. A preview shows all three colors and the cursor.
- **Instruments** (ConfigViewiPad): the list with each instrument's AUMI icon, number of sounds,
  scale and base note (melodic instruments), names, volume, cutoff, ♫♫ / ♪ / |♪| / ♪… polyphony
  (♪… *Monophonic whole* is new: a sound is never cut off; new notes wait until it has finished,
  then the last sound box chosen plays),
  velocity range, MIDI, import and delete, and **More…**.
- **MIDI** (MIDIConfigViewController, on the Instruments screen): **Play: Sounds / MIDI** at the
  top. MIDI hides the instrument list (and cutoff, import and the cache) and shows the MIDI
  settings; Sounds brings back the instrument you had. The built-in **MIDI** instrument
  (AUMI's, order 400; not in the list) plays MIDI notes on a scale through Web MIDI (Chrome, Edge; not Safari,
  where it plays a simple tone). As in AUMI iOS it sends note on/off (the note off the **Off
  Delay** after the cursor leaves; mono ends the other notes), CC 1 from where the cursor is
  (up in vertical layouts, right in horizontal ones) when Speed = loudness is on, at most 30 a
  second, CC 7 volume, and Program Change from the 128 General MIDI names (choosing one plays
  middle C). **Send MIDI**, **Channel**, **Off Delay**, **Program**, and **MIDI Ports**: MIDI goes
  to every port, as iOS does; a port can be switched off (remembered by name in this browser;
  new ports are on). **Refresh** rereads the ports (they also update when the browser notices a
  change). **MIDI Panic** sends all notes off: CC 123 and note offs 36–95 on all 16 channels.
- **More AUMI Instruments** (MoreInstsViewController, WebAUMIInsts): the list from aumiapp.com
  (or another list: type a URL, or "aumi" / "jhhl"), with ♬ / 🥁 / 😀, size, description and
  credit; ✓ for instruments already here. Sorts: Original, Name, Section, Credits, Newest,
  Loaded, Biggest. Search brings matching names, descriptions and credits to the top,
  highlighted. Choose one to download it: it is kept in this browser (IndexedDB; AUMI iOS keeps
  it in Documents), selected, and a newer download replaces it. A `metadata.json` in the
  instrument (AIMetadata) sets its name (and Spanish name), description, icon, author, tags,
  canonical source and which kinds (melodic, perc, loop, rel) to make. A setup whose instrument
  isn't here downloads it from the setup's `originURL`, as AUMI 1.5 does.
- **Sound Order** (SOViewController): number of sounds (< slider >) and the order (Clear,
  Restore, Silence, 🚫, ⬆︎, ⬇︎).
- **Video Camera and Trackers** (VideoOptions), organized as in AUMI's instructions:
  - *Camera:* source (front, back, any other camera the browser lists, or a video file),
    on/off, Hide Video, resolution (AUMI's four presets), digital zoom, and new: rotate
    0/90/180/270, mirror (on for front cameras, as AUMI), brightness and contrast. The camera
    image is drawn by the play canvas through the same transform the trackers see, so they line up.
  - *Tracker:* Motion, Relative, Face, Color, Distance, Pose, Touch, with **Show Spots / Show Areas / Show Poses**, and only
    the settings that tracker has. Motion: Multiply Motion (1–4×), Smoothing (new), Track Spots
    (32–400), Closeness (1–8 px), Sensitivity (0–3 px). Color and Distance: Color Range (1–8),
    Forget colors. Face and Touch: none.
  - *Pose* (AUMI iOS 2.2.3 Pose Detector, `src/trackers/pose.js`, runs in the tracker worker):
    a **double tap** on the play screen (or *Train Poses*) swaps training and playing.
    Each frame becomes a 64×48 thumbnail in the color tracker's 4096 colors (*Enhance*: an
    ends-in contrast stretch first). Training: when the newest thumbnail is within *Learn* of
    the 29 before it, the picture has held still; unless it matches a learned pose (within half
    of *Match*) it is learned as the next pose. Pose 0 is **No Pose** (training plays a chord),
    pose n is sound box n, up to 32. Playing: the closest pose within *Match* moves the cursor
    onto its sound box (a hit, as if the cursor went there); No Pose parks the cursor in the
    corner. The cursor shows AUMI's pose pictures (yellow ring, green numbers while training;
    eye, yellow numbers, NO POSE while playing, from `public/img/pose`). Comparison is iOS's:
    pixels differing by more than 16 in a channel are counted, and the result is their average
    difference. **Show Poses** draws the thumbnails at the top right with match bars. SILENCE
    stops training. Poses are not saved with the setup (as in iOS).
- **Timing and Chords** (QuantOptions). Every note goes through a scheduler (a port of AUMI's
  EventQueue), so one sound box entered can play many notes:
  - *Timing:* None (play now), Last (on the beat; the last box passed in a beat wins), Dotted,
    Echo (repeats on the following beats, each quieter), and AUMI's hard-coded micro-melodies
    Up, Mordent, Walk (random), Bach (BWV 846's first 8 notes) and Saron (a 16-step gamelan
    pattern). BPM 20–300, sounds per beat 1–8, Echos/Steps 1–32. Notes past the end of the
    scale are skipped and the pattern goes on.
  - *Chords:* toggles for the 2nd to the 12th, counted in steps **of the current scale** above
    the note (a 4th is 3 scale steps up), with AUMI's chord types as presets (3rd, 4th, 5th, 8ve,
    Triad, Tetrad). A chord plays only if all its notes fit. Chords also work with None timing
    (new; iOS played them only with a timing style).
  - *Arpeggio* (new): plays the chord notes one after another at ×2, ×4, ×8 or ×16 the BPM
    (at 120 BPM, ×4 is 480 notes a minute), Up, Down, Up & Down, Down & Up or Random.
    AUMI's "arpeggio 1-3-5" chord type opens as Triad + arpeggio ×4 Up.
  - *Finish pattern* (new): everything one sound box sets off (a pattern, its echoes, a chord,
    an arpeggio) is one gesture. With this on, new boxes don't start another gesture until it
    is done; the scheduler remembers the last box chosen and plays it then, on the beat.
    Monophonic whole does the same, waiting for the gesture's sounds to finish playing.

The cursor is AUMI's: a colored dot with a black edge, and `radio-t.png` in the middle (DotView).
Light and dark mode use the iOS app's color sets. AUMI's images are in `public/img/`.

## Instruments are folders

The built-in AUMI sounds (1,330 files, 48 MB) are in `public/Sounds/`.
Each instrument is a folder of sounds plus one instrument file, `<Name>.aumiinst.json`, in
the AUMI Together instrument format (sound paths relative to the file). A folder may hold
several instruments that share sounds (e.g. `Waterphone/` has *Waterphone* and *Waterphone Loops*).
`public/Sounds/index.json` lists them with just enough to show the list; an instrument file and
its sounds are fetched only when the instrument is chosen. Relative (⇔) versions are derived at
run time, not stored.

```bash
node tools/instruments.mjs index                                  # rebuild Sounds/index.json
node tools/instruments.mjs migrate /path/to/AUMI/AUMI [--copy]    # one-time: instrumentslist.plist -> instrument files
```

To add an instrument to the server, drop a folder into `public/Sounds/` and run `index`. If it
has no instrument file, one is written from AUMI's file-naming rules (numbered notes such as
`60.mp3` make a melodic instrument). AUMI/Web `aumi-manifest.json` files are read as well.
An `.aumiinst` archive that contains an instrument file uses it instead of the naming rules.

`?simple=1` hides controls tagged `advanced` (the "customized UI" idea from *User Workflows*).

## Module map

| Area | File | What it does |
|---|---|---|
| Formats | `src/formats/plist.js` | XML **and binary** plist reader, XML writer |
| | `src/formats/aumiSetup.js` | `.aumi` setups: AUMI iOS 1.0–1.5 (plist, environment 1.0/1.1) and JSON (environment 2.0) → one `Setup` object; export back to JSON or iOS 1.5 plist (environment 1.1) |
| | `src/formats/webAumiInsts.js` | *More…*: the AUMI instrument catalog (WebAUMIInsts port): parsing, sorts, search, loaded check |
| | `src/formats/archive.js` | `.aumiinst` containers: tar.gz (`tar -czf`), zip (Finder Compress), tar |
| | `src/formats/instrumentFile.js` | Instrument files (`*.aumiinst.json`), AUMI/Web manifests, folder index |
| | `src/formats/aumiInst.js` | `.aumiinst` archives; AUMI file naming rules (`NAME_60.mp3`, melodic needs no gaps, loops when there are more than 3 files); `instrumentslist.plist` migration |
| | `src/formats/sfz.js` | SFZ (sforzando) → instrument: inheritance, note names, velocity layers, `seq_position` round robin, loops, attack/release |
| | `src/formats/soundfont.js` | SF2 → one instrument per preset; PCM extracted to WAV blobs |
| | `src/formats/exs.js` | EXS24 — **experimental**, offsets from community reverse engineering |
| Model | `src/model/instrument.js` | Internal instrument format (sample pool + metadata; samples referenced by `src`, not embedded) |
| | `src/model/soundOrder.js` | Instrument + setup → slots (port of `configAsSampler/Proximity/Relative/MIDI`) |
| | `src/model/layout.js` | Layout macros that output polygons: vertical, horizontal, grid (AUMI center-out order), circle (ring segments), semicircle (arch segments); span fitting; hit-testing |
| | `src/model/scales.js`, `metadata.js`, `legacyEnums.js` | AUMI scales, the Metadata object (i18n), legacy enum ↔ string ids |
| Audio | `src/audio/sampleCache.js` | Lazy loading: on-screen sounds first, the rest in the background; duplicate requests share one load; LRU memory budget; on-screen sounds kept loaded; Cache Storage on disk |
| | `src/audio/engine.js` | Web Audio: velocity layers, round robin, pitch from root note, poly/mono/splice, cutoff, envelopes, loops whose volume follows distance, MIDI through `midi.js`; scheduled notes carry their own velocity and length |
| | `src/audio/midi.js`, `src/model/gmPrograms.js` | Web MIDI out (MIDIUtils/AUMISynth port): every port unless switched off, note on/off with off delay, CC 1 (30/s), CC 7, Program Change, all notes off; the General MIDI program names |
| | `src/audio/scheduler.js` | Note scheduler (AUMI EventQueue port): timing styles, patterns, echo fades, chords in scale steps, arpeggiator, the queue ("last" replaces, mono clears waiting notes), holding gestures (Finish pattern, Monophonic whole) and keeping the last box chosen. Pure, tested without audio |
| Tracking | `src/trackers/trackers.js` | Tracker interface; each tracker lists its settings. Motion: AUMI-style spot tracker (Shi–Tomasi corners at least *closeness* apart, block-matched frame to frame; spots moving more than *sensitivity* move the cursor by their average × *multiply*, smoothed; 2 s at an edge recenters; still spots are recycled). Color/Distance (AUMI rgb4 codes, so old `colorMap` strings still work, plus a color range). Face (MediaPipe BlazeFace, `blazeface.js`: Nose, Forehead or Halo) |
| | `src/trackers/trackerWorker.js`, `remote.js` | The Web Worker that runs Motion/Relative/Color/Distance, and its page-side proxy |
| | `src/camera/camera.js` | Camera sources, resolution presets, rotate → zoom → fit → mirror → brightness/contrast, shared by the display and the tracker frames |
| UI | `src/ui/controls.js`, `controlDefs.js` | Every control has `id`, `title`, `icon` (emoji or one of AUMI's images), `alt` (aria/tooltip), `help` (help page), `group` (the screen it is on), `tags` |
| | `src/ui/widgets.js` | iOS-style segmented controls, sliders, switches and selects, labelled from the registry |
| | `src/ui/colorPicker.js` | AUMI's color picker (PickAFewColorsView port) and color helpers |
| | `src/ui/searchList.js` | Search + sort + filter list with keyboard navigation |
| | `src/storage/db.js` | IndexedDB: imported and downloaded instruments, sample blobs, setups |
| Tools | `tools/serve.mjs` | Development server: no caching, and the `/aumiinst-proxy` relay (aumiapp.com and jhhl.net only) |

## Known gaps

- The Setup tab's Reports, Listen for Setups and Send Setup (networking) are not there yet.
- Setups find instruments by name; AUMI 1.0/1.1 setups that use a numeric index map to this list's order, which may differ.
- `Solfeggio/` was in AUMI's `Sounds/` but not in `instrumentslist.plist`; the index tool generated a melodic instrument file for it.
- *More…* needs the download relay (`npm run serve`) unless the instrument site sends CORS headers.
- AIMetadata `notes` (remapping files to notes and names) is not read yet.
- AUMI Together is based on AUMI iOS branch `rel2.2.3`. The earlier ports (timing, chords,
  layouts, trackers) followed the 2021 `master` and still need checking against `rel2.2.3`
  (memory sequencer, new sound-order patterns, Slendro scale, velocity, pose tracker).
- The EXS reader has only been tested against a synthetic file, not a real Logic instrument.
- Motion, Relative, Color, Distance and Pose run in a Web Worker (`src/trackers/trackerWorker.js`, page side `src/trackers/remote.js`), on every new camera frame (`requestVideoFrameCallback`), one frame in flight, so a slow device skips frames instead of falling behind. Face (MediaPipe) and Touch run on the page; if the worker can't start or fails, the page tracks instead, about 30 times a second. As in AUMI iOS, the trackers keep working buffers big enough for the largest frame (320×320) and reuse them; the camera image itself is still a new `ImageData` each frame (browsers can't read pixels into an existing buffer). The motion tracker takes about 0.2–1.4 ms per frame with 64 spots and 5 ms with 400.
- AUMI's 12 color-set preset buttons and the "Color Box" color-reduction view are not there yet.
- Face "Show Spots" draws a box; AUMI's eye and mouth icons are not drawn yet.
- Skins only cover sound areas, guide, cursor and background.
