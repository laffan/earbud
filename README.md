# Earbud — Dettato test branch

Recordings and audio imports use Basic Pitch by default. To try Dettato on one take, open **Recording actions → Transcribe again**, select **Dettato**, then confirm.

## Main screen and practice modes

The app now opens on a main screen: your notebooks, and three practice modes along the bottom.

- **Left hand**: play a melody with your right hand. Earbud listens with [JIT-MPE](https://github.com/Frieve-A/jit-mpe),
  a real-time pitch model running on the device, and suggests the left-hand chord as you play. It shows the chord's
  name, the sheet music, and the keys with finger numbers on a keyboard at the bottom. Its chords, style, key and
  timing (with a silent beat or free) are set from its sliders button.
- **Chords**: play a chord and Earbud names it, large, with its inversion, its numeral in the key and other names
  for the same keys. It stays on screen until you play another chord. Turn on *Possible chords* to see what the
  keys could become with one or two more notes (three notes of a seventh chord, say), with the missing keys
  outlined on the keyboard. The chords you play are written below as sheet music.
- **Ask**: chat about music with Claude or ChatGPT, using your own Anthropic or OpenAI API key (added in
  Settings). Press the microphone and play to send what you played with your question. Answers can show keys on a
  keyboard, guitar chord boxes, and sheet music when you ask for it. This is the one part of Earbud that sends
  anything off the device.

All three use the browser's microphone and have only been tried in Chromium with a recorded file as the microphone.
Details: [README-TECHNICAL.md](README-TECHNICAL.md#the-main-screen-and-the-practice-modes-this-branch).

In a notebook, **Create looper** (press and hold the canvas) opens a simple looper: a grid of circles, each one a
loop. The first loop sets the length; each new one records one cycle over the others. The loops are ordinary
recordings, stacked on the canvas with the loop range set, so they are there when you close it. A **Looper** tab
above the minimap opens it on any loop range you set. [Details](README-TECHNICAL.md#looper).

A **metronome** is always at hand: the button beside Settings opens it over any screen, with a dial, a tap pad, a
swinging wand and a silent setting. [Details](README-TECHNICAL.md#metronome).

## Standalone iPhone and iPad

The iOS app bundles Dettato’s pitched-note network and runs it on the device in a Web Worker. You can record, transcribe, edit and export MIDI in airplane mode. The branch includes the model weights. Build and sign the app on your Mac. [Build and device test instructions](docs/IOS.md#bundle-dettato-for-offline-transcription)

## Try it on a computer

Basic Pitch requires Node.js 22.12+. For optional Dettato transcription on desktop, start the helper in a Python 3.10+ virtual environment:

```sh
python -m pip install "git+https://github.com/kobimusic/dettato@9b724251794f2bbd5eaa43e54734e5a251829130"
python scripts/dettato-server.py
```

Leave the helper running. In a second terminal:

```sh
npm ci
npm run dev
```

Open http://localhost:1420, record or import a short piano phrase, then open its piano roll and export MIDI. The first Dettato transcription downloads its model weights from Hugging Face. CPU inference can take a minute or more. After the weights are cached, you can run offline. Browser sketches disappear on reload. Desktop Tauri builds also require the local helper.

Earbud sends its mono analysis WAV to the loopback helper and combines all pitched instruments into its editable piano roll. Instrument assignments and drums are omitted from the sketch and exported MIDI. Cancelling discards the result. An inference already running in Python finishes before the next take starts.

## Main branch and released builds

Download the installer for your system from the
[Releases](../../releases) page: `.dmg` (macOS), `.msi` or `.exe` (Windows),
`.AppImage` or `.deb` (Linux).

The builds are not code-signed. On macOS, if the app is blocked on first
launch, move it to Applications and run:

```sh
xattr -cr "/Applications/Earbud.app"
```

On Windows, choose "More info" then "Run anyway" when SmartScreen warns.

### Build from source

Requires [Node.js](https://nodejs.org/), [Rust](https://rustup.rs/) and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

```sh
npm install
npm run tauri build    # installers end up in src-tauri/target/release/bundle/
npm run tauri dev      # run in development
```

## More detail

[README-TECHNICAL.md](README-TECHNICAL.md) covers every feature, the status of
each, the project layout, testing and known limitations.
[docs/IOS.md](docs/IOS.md) has the iPhone and iPad build steps.
