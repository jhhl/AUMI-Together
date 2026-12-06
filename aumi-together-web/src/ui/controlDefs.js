// The control definitions for the prototype. Text is i18n-ready (string or {default, es, ...}).

export const CONTROL_DEFS = [
  // ---- Play screen
  { id: 'panel.toggle', group: 'Play screen', icon: '☰', title: 'Menu', alt: 'Show or hide the settings panel',
    help: 'Opens the side panel with instruments, setups, trackers and layout. The play screen keeps working while it is open.', shortcut: 'M' },
  { id: 'panic', group: 'Play screen', icon: '⏹', title: 'Stop', alt: 'Stop all sounds now',
    help: 'Silences every playing sound and sends MIDI note-offs. Same as AUMI\'s panic button.', shortcut: 'Escape' },
  { id: 'camera.start', group: 'Play screen', icon: '📷', title: 'Camera', alt: 'Start or stop the camera',
    help: 'Turns the camera on or off. Camera trackers (Motion, Color, Face) need it; Touch/Mouse does not. The browser will ask for permission the first time.' },
  { id: 'help.open', group: 'Play screen', icon: '❓', title: 'Help', alt: 'Open the help page',
    help: 'Shows this page. Every button in AUMI Together has an entry here, searchable by name or description.', shortcut: 'Shift+?' },

  // ---- Instruments
  { id: 'inst.list', group: 'Instruments', icon: '🎹', title: 'Instruments', alt: 'Choose the instrument to play',
    help: 'Lists built-in AUMI instruments and anything you imported. Search by name, tag or type; sort by AUMI order, name, type or number of sounds. ♫ melodic, 🥁 percussive, 🔁 loops, ⇔ relative, 😀 your own instruments.' },
  { id: 'inst.import', group: 'Instruments', icon: '📥', title: 'Import instrument', alt: 'Import .aumiinst, SFZ, SoundFont, EXS or audio files',
    help: 'Accepts AUMI .aumiinst archives (tar.gz or zip), loose audio files named like NAME_60.mp3, SFZ files with their samples (select the folder or all files), SoundFont .sf2 files, and EXS24 .exs files with their samples (experimental). Imports are converted to the AUMI Together instrument format and saved in this browser.' },
  { id: 'inst.delete', group: 'Instruments', icon: '🗑', title: 'Remove', alt: 'Remove an imported instrument from this browser',
    help: 'Deletes an imported instrument and its stored samples from this browser. Built-in instruments cannot be removed.' },
  { id: 'cache.info', group: 'Instruments', icon: '💾', title: 'Sample cache', alt: 'How many sounds are loaded',
    help: 'Sounds are loaded only when an instrument needs them: the sounds on screen first, then the rest in the background. Loaded sounds are kept on disk so they work offline and load instantly next time. Memory use is capped; sounds not on screen are released first.' },
  { id: 'cache.clear', group: 'Instruments', icon: '🧹', title: 'Clear cache', alt: 'Forget downloaded built-in sounds',
    help: 'Deletes downloaded built-in sounds from disk. They will be downloaded again when needed. Imported instruments are not affected.', tags: ['advanced'] },

  // ---- Setups
  { id: 'setup.open', group: 'Setups', icon: '📂', title: 'Open setup', alt: 'Open an AUMI setup file (.aumi)',
    help: 'Opens setup files from AUMI iOS (versions 1.0–1.5, XML or binary plist) or AUMI Together (JSON). The setup chooses the instrument, scale, layout, tracker, timing and colors. Anything that could not be read is listed after loading.' },
  { id: 'setup.save', group: 'Setups', icon: '💾', title: 'Save setup', alt: 'Download the current setup as AUMI Together JSON',
    help: 'Saves the current state as an .aumi JSON file you can share.' },
  { id: 'setup.saveLegacy', group: 'Setups', icon: '📱', title: 'Save for AUMI iOS', alt: 'Download the setup in the old AUMI iOS format',
    help: 'Saves an XML plist that AUMI for iOS 1.5 can open. Features AUMI iOS does not have (new layouts, trackers) are approximated.', tags: ['advanced'] },
  { id: 'setup.list', group: 'Setups', icon: '🗂', title: 'Saved setups', alt: 'Setups saved in this browser',
    help: 'Setups you opened or saved are remembered in this browser. Search and sort them like instruments.' },

  // ---- Sound layout
  { id: 'layout.macro', group: 'Layout', icon: '▦', title: 'Layout', alt: 'How sound areas are arranged',
    help: 'Vertical and horizontal strips, grid (first sounds in the middle), circle, ring segments, semicircle and spiral. Loop instruments always use a circle; relative instruments use four areas around the center.' },
  { id: 'layout.reverse', group: 'Layout', icon: '⇆', title: 'Reverse', alt: 'Reverse the order of sound areas', help: 'Flips the direction sounds are laid out in.' },
  { id: 'layout.spanW', group: 'Layout', icon: '↔', title: 'Width', alt: 'Width of the sound area', help: 'How much of the screen width the sound areas use.' },
  { id: 'layout.spanH', group: 'Layout', icon: '↕', title: 'Height', alt: 'Height of the sound area', help: 'How much of the screen height the sound areas use.' },
  { id: 'layout.names', group: 'Layout', icon: '🔤', title: 'Show names', alt: 'Show sound or note names in the areas', help: 'Labels each area with its note name or sound name.' },
  { id: 'scale.name', group: 'Layout', icon: '🎼', title: 'Scale', alt: 'Scale for melodic instruments', help: 'Which notes melodic instruments offer, starting at the base note. Modal scales start on the base note.' },
  { id: 'scale.base', group: 'Layout', icon: '⚓', title: 'Base note', alt: 'Lowest note for melodic instruments', help: 'The first note of the scale.' },
  { id: 'scale.count', group: 'Layout', icon: '#', title: 'Number of sounds', alt: 'How many sound areas to show', help: 'Number of sound areas on the screen (up to 64; loops up to 16).' },

  // ---- Tracking
  { id: 'tracker.type', group: 'Tracking', icon: '🎯', title: 'Tracker', alt: 'How the cursor is controlled', help: 'Touch/Mouse, Motion, Color or Face. See each tracker below.' },
  { id: 'tracker.sensitivity', group: 'Tracking', icon: '🎚', title: 'Sensitivity', alt: 'How small a movement the tracker reacts to', help: 'Higher values react to smaller movements (Motion tracker).' },
  { id: 'tracker.colorClear', group: 'Tracking', icon: '🧽', title: 'Forget colors', alt: 'Clear the colors the color tracker follows', help: 'Clears learned colors. Double-click the video on an object to learn its color again.' },
  { id: 'camera.zoom', group: 'Tracking', icon: '🔍', title: 'Zoom', alt: 'Zoom the camera image', help: 'Crops into the middle of the camera image so smaller movements cover more of the screen.' },
  { id: 'camera.file', group: 'Tracking', icon: '🎞', title: 'Test video', alt: 'Use a video file instead of the camera', help: 'Plays a video file in a loop as the camera source, for testing trackers.', tags: ['advanced'] },

  // ---- Timing & sound
  { id: 'timing.polyphony', group: 'Timing', icon: '🎶', title: 'Polyphony', alt: 'Let sounds overlap or play one at a time', help: 'Poly: sounds overlap. Mono: a new sound stops the previous one. Splice: like mono with a short crossfade.' },
  { id: 'timing.action', group: 'Timing', icon: '⏱', title: 'Timing', alt: 'Play now or on the beat', help: 'Now: play immediately. On the beat: only the last sound touched in each beat plays, on the beat. Other AUMI iOS timing modes are read from setups but play as "on the beat" in this prototype.', tags: ['advanced'] },
  { id: 'timing.bpm', group: 'Timing', icon: '🥁', title: 'Tempo', alt: 'Beats per minute for timed play', help: 'Tempo used by "on the beat" timing.', tags: ['advanced'] },
  { id: 'timing.cutoff', group: 'Timing', icon: '✂️', title: 'Cutoff', alt: 'Stop sounds after this many seconds (0 = off)', help: 'Shortens long sounds.' },
  { id: 'sound.volume', group: 'Timing', icon: '🔊', title: 'Volume', alt: 'Overall volume', help: 'Master volume.' },
  { id: 'sound.velocity', group: 'Timing', icon: '💨', title: 'Speed = loudness', alt: 'Faster movement plays louder', help: 'When on, the speed the cursor enters an area sets how loud the sound is.' },
];
