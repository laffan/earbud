# Architecture

Earbud is split into five parts with narrow interfaces between them, so that
platform code and AI models can be replaced independently.

```
┌──────────────────────────── UI (Svelte) ────────────────────────────┐
│ Main screen · Notebook canvas · Recorder · Rhythm pads · Sketch view │
│ Reference · Sample library · Practice modes (src/lib/practice, mpe) │
└──────┬───────────────────────┬──────────────────────┬───────────────┘
       │ app state / capture flow (src/lib/state)     │
┌──────▼──────────┐  ┌─────────▼─────────┐  ┌─────────▼────────────────┐
│ Capture Engine  │  │ Processing queue  │  │ Music Engine             │
│ src/lib/capture │  │ src/lib/pipeline  │  │ src/lib/music            │
│  ├ native (iOS) │  │ audio → notes →   │  │ chords · key · voicings  │
│  └ web          │  │ chords → MIDI     │  │ MIDI · summary · synth   │
└──────┬──────────┘  └──┬──────────────┬─┘  └──────────────────────────┘
       │                │              │
┌──────▼──────────┐  ┌──▼────────────┐ │   ┌───────────────────────────┐
│ tauri-plugin-   │  │ Transcription │ └──►│ Sketch Library            │
│ capture (Swift) │  │ Engine        │     │ src/lib/library (client)  │
│ AVFoundation    │  │ Basic Pitch   │     │ src-tauri (Rust, SQLite,  │
│                 │  │ in a Worker   │     │ filesystem)               │
└─────────────────┘  └───────────────┘     └───────────────────────────┘
```

## 1. Capture Engine (`src/lib/capture`, `plugins/tauri-plugin-capture`)

Contract: `CaptureEngine` in `src/lib/capture/types.ts`.

| Backend | Where | How |
| --- | --- | --- |
| `NativeCaptureEngine` (`ios-avfoundation`) | iOS | Swift plugin: `AVCaptureSession` + `AVCaptureMovieFileOutput` → `.mov` written straight into the sketch folder |
| `WebCaptureEngine` (`web-mediarecorder`) | desktop, browser | `getUserMedia` + `MediaRecorder`, chunks streamed to disk every second over raw-byte IPC |

The backend is chosen at startup from `plugin:capture|capabilities` (implemented in Rust on every platform, so
the answer never depends on the Swift side being reachable).

Design rules:

- **No continuous frames over the bridge.** On iOS the preview is a native layer behind a transparent webview;
  JS gets only ~10 small events per second (level meter) through a Tauri `Channel`.
- **One clock.** Audio and video come from one capture session and one muxer, so they are synchronized by
  construction rather than aligned afterwards.
- **Write-ahead reservation.** `create_sketch` inserts a `recording` row and creates the folder *before* capture
  starts. If the app dies mid-take, `recover_sketches` on the next launch keeps whatever media reached disk.
- **Recording never depends on transcription.** The capture flow finishes (`finalize_sketch`) before anything is
  queued for analysis.
- **Count-in after the recorder starts.** Starting a camera can take a moment, so the three-beat count-in
  (`src/lib/capture/countIn.ts`) runs once the recorder is going, and the take keeps it at its start. The
  downbeat's position in the recording (`count_in_ms`) is taken from the recorder's own clock (the elapsed time in
  its level events) and stored with the take. The ticks are 25 ms bursts of filtered noise: unpitched and far
  shorter than Basic Pitch's minimum note length, so the microphone hearing them does not add notes. The audio
  context is created inside the tap that starts recording (iOS only starts audio during a gesture); without it the
  count-in is visual only. Stopping during the count-in discards the take.

Native-only extra: `extractAnalysisAudio` decodes the recording's audio to a 22.05 kHz mono WAV with
`AVAssetReader`. Backends without it fall back to Web Audio `decodeAudioData` plus a windowed-sinc resampler
(`src/lib/audio`).

## 2. Transcription Engine (`src/lib/transcription`)

The contract required by the brief, plus optional extras that do not break it:

```ts
interface PianoNote {
  pitch: number;      // MIDI
  startTime: number;  // seconds
  endTime: number;
  velocity: number;   // 0–127
  confidence?: number;
}

interface TranscriptionEngine {
  readonly id: string;            // stored with results, e.g. "basic-pitch"
  readonly version: string;
  readonly params: Record<string, unknown>;
  transcribe(audioPath: string, options?: { onProgress?; signal? }): Promise<PianoNote[]>;
}
```

`audioPath` is the derived analysis WAV on disk. The UI never imports a concrete model. `getTranscriptionEngine()`
in `src/lib/transcription/index.ts` is the single place that picks one.

**Basic Pitch implementation**

- `basicPitchCore.ts`: environment-agnostic runner over `@spotify/basic-pitch` (TF.js 4). It reimplements the
  windowing loop of `BasicPitch.evaluateModel` with per-window tensor disposal (the upstream loop keeps every
  intermediate tensor alive, which exhausts GPU memory on long takes) and cancellation between windows. Note
  creation uses upstream `outputToNotesPoly` / `noteFramesToTime`; velocity = 127 × mean activation (Basic Pitch's
  own MIDI mapping), and confidence = mean activation.
- `basicPitch.worker.ts`: runs the core in a Web Worker (WebGL via OffscreenCanvas, else CPU).
- `basicPitchEngine.ts`: worker client. If the worker cannot get WebGL but the page can (iOS < 17), it runs on the
  main thread with WebGL instead, because CPU inference would be several times slower.
- The model (`model.json` + one 742 KB weight shard) is copied from `node_modules` into `public/models/` at install
  time and loaded from the app bundle, so nothing is fetched from the network.
- `noteCleanup.ts` runs after Basic Pitch's own decoding (`outputToNotesPoly`), on its frame indices:
  - **Held notes.** A note held under other notes loses frame activation (masking) and comes back as separate
    notes. A later note of the same pitch within `joinMaxGapMs` is joined to the earlier one unless it is a new
    strike: onset activation ≥ `restrikeOnset` within ±2 frames of its start and, in *Join more*, frame
    activation ≥ `restrikeAttack` in its first ~140 ms (an octave struck above a held note produces an onset at
    the held pitch but no attack).
  - **Background sounds.** `dropUnstruck` removes notes whose start has no onset ≥ `strikeOnset` (voices and hum
    swell in). The level gate (`noiseGateDb`) measures each note in the analysis audio (Goertzel on its first
    three partials, about a semitone wide, during the attack) and drops notes that many dB below the 80th
    percentile of struck notes, so it adapts to how loud the take is.
- `settings.ts` maps the user's choices (environment *quiet* / *room* / *noisy* / *custom*, held notes *off* /
  *join* / *strong*) to those parameters. They are stored with each transcription (`params.environment`,
  `params.heldNotes`) and shown under the sketch's details.
- Engines for different settings share one runner (worker + loaded model). The runner keeps the last take's
  activations and audio (`TakeCache`, takes up to 5 minutes, keyed by the analysis WAV path and its length), so
  *Transcribe again* with other settings only repeats the decoding.
- Tests: `noteCleanup.test.ts` covers the rules on painted activations and on activations recorded from the
  model for a held note under chords and for repeated notes (`fixtures/`), so joining is checked against what
  the model really outputs.

**Adding another engine** (e.g. a newer piano-specific model): implement `TranscriptionEngine`, return it from
`getTranscriptionEngine`, and bump `id`/`version`. Stored transcriptions record which engine produced them.

**Native Core ML backend (deferred).** If WebGL inference is too slow on device, add a `transcribeNative`
command to the Swift plugin that runs Basic Pitch's Core ML export (`nmp.mlpackage` from the Python package)
on the analysis WAV. Return either finished notes or the raw `frames`/`onsets` matrices, written to a binary
file next to the recording, and feed them to the existing `notesFromModelOutput` so note creation stays
identical. Expose it as `NativeCoreMLEngine implements TranscriptionEngine`.

## 3. Music Engine (`src/lib/music`)

Pure TypeScript, no UI or platform dependencies, unit tested.

- `chords.ts`: chord identification. Time is split at onset clusters (notes within 70 ms count as one strike).
  Each span gets a 12-bin pitch-class profile weighted by sounding time, velocity, engine confidence and attack.
  Templates for 19 chord qualities come from tonal's `ChordType` dictionary and are scored for how much of the
  profile they explain and how complete they are, with small priors for simpler chords and root-position bass. A
  window keeps growing while its chord still explains the music and no new three-note chord is struck, so melody
  over a held chord does not fragment it. Results below a confidence threshold are not shown.
- `midi.ts`: Standard MIDI File export via `@tonejs/midi`.
- `summary.ts`: per-sketch digest (note count, chord progression, pitch range, ≤240 preview notes) stored in
  SQLite so the list can draw mini piano rolls without loading every note.
- `synth.ts`: Web Audio piano-ish voice, or a library sample (`setSampler`: every note, preview and audition is then
  `scheduleSampleNote`; `renderNotesBuffer` / `renderNotesToWav` take the same `sampler` for the canvas and the
  *Notes audio* export). `playChord` takes an instrument: the note voice, the piano, or the guitar. `NoteSynth` plays notes in step with playback by following the playback
  engine's clock mapping (`cue(mapping)`, then `pump()` every frame) on the engine's own audio context, so notes and
  recordings share one clock and need no drift correction. A mapping that takes over in the future (the next pass of
  a loop) lets the notes before the switch play out; notes never start past the pass's end (`until`). At most 48
  voices sound at once (the oldest fades out), so dense passages from several tracks cannot overload the audio
  thread. `renderNotesToWav` renders the same voice in an `OfflineAudioContext` for the *Notes audio* export.
  WebKit (Safari, the iOS and macOS web views) only lets an audio context start inside a user gesture and leaves
  `resume()` pending outside one, so the taps that lead to sound call `unlock()` synchronously.
- `key.ts`: key finding (Krumhansl–Schmuckler). A pitch-class profile of the notes, each weighted by how long it
  sounds (capped at 2 s, so a pedal tone does not swamp the rest), its loudness and the engine's confidence, is
  correlated with the Krumhansl–Kessler major and minor profiles for all 24 keys. A runner-up within 0.08
  correlation is reported as an alternative (usually the relative major or minor). Also roman numerals in a key
  (♭ for roots outside the scale; in minor, ♯ for the raised third and sixth and a plain vii for the leading tone),
  chord spelling with the key's sharps or flats, and chord names in words.
- `voicings.ts`: how to play a chord. Piano: the bass (root, or the slash chord's bass) in the left hand, the chord
  tones in root position in the right hand, rooted between G3 and F♯4. Guitar (standard tuning): searched rather
  than looked up, so all 19 qualities × 12 roots and any bass get shapes. For each position up the neck, each
  string is muted, open (near the nut) or fretted on a chord tone within a four-fret span. A shape is kept when its
  lowest note is the bass, it has every chord tone (a four- or five-note chord may leave out its fifth), at least
  four strings sound with no muted string between them (and no open string between fretted ones past the third
  fret), it needs at most four fingers (a barre counts as one), and no two fingers on one fret straddle a finger
  further up the neck. Shapes are ranked by position, fingers, muted strings, open strings and stretch. The usual
  open shapes (C, G, D, A, E, Am, Em, Dm, G7, E7, Am7, Cmaj7, C/E, C/G) and barre chords (F, Bm, B♭, F♯m) come out
  first (`voicings.test.ts`); up to three alternatives further up the neck are offered. About 1 ms per chord, cached.
- `notes.ts`: naming, normalization (used by the editor), ranges.
- `rhythm.ts` (rhythm sketches): `patternFromTaps` turns pad taps into a step pattern. The taps go through
  `detectTempo` as notes (a fit with confidence ≥ 0.25 is used, lower than for a recording, since taps are meant
  to keep time); with too few for it, the median gap between onsets, folded into 70–160 BPM, is the beat. The beat
  nearest the first tap is bar 1; taps go to the nearest 16th, then tempo and downbeat are refitted by least
  squares to those steps and the taps placed again (so a slightly-off tempo does not drift over the bars). The
  pattern is whole 4/4 bars; a last bar holding only its downbeat is dropped (the loop coming round). A
  `RhythmPattern` is `{ bpm, stepsPerBeat, beatsPerBar, bars, lengthBars, pads[pad][step] }`: `lengthBars` is how
  long it plays on the canvas, the pattern repeating (and the last repeat cut) to fill it (`rhythmHits`).
- `chordTaps.ts`: chords tapped on the circle of fifths (Reference) as notes: each tap's pitches from its tap to the
  next, the last until recording stops (at most 8 s), from the first tap at 0; and a title from the chords in order.
- `rhythmPlayer.ts`: plays a pattern in a loop on any audio context with a 25 ms look-ahead scheduler that reads the
  pattern on every tick (edits, tempo and swing are heard at the next step); it keeps when each step was scheduled,
  for the step sounding now and for `nearestStep()`, where a pad struck while recording belongs (output latency
  taken off). Used by the rhythm panel and the rhythm view; unit tested with a fake clock.
- Swing (`swing` in the pattern, 0–0.5): every second 16th is that fraction of a step late (`stepTime`), in playback,
  on the canvas, in the rendered audio and in the MIDI export.
- `drums.ts`: the four pads' sounds (kick: a sine falling 150 → 45 Hz with a click; snare: high-passed noise over a
  short triangle; hat: high-passed noise; clap: three quick bursts of band-passed noise and a short tail), each
  rendered once per sample rate into a 0.6 s one-shot with an `OfflineAudioContext`. A pad can play a library sample
  instead (`RhythmPattern.samples[pad]`, a sample id; `padSounds` asks a `PadSampleSource` for its rendered sound and
  falls back to the pad's own when it is gone). `DrumKit` strikes the one-shots live (no synthesis on the hit;
  `setPadSound` replaces a pad's), and `mixRhythm` renders a rhythm by adding the pads' sounds at its hits in plain
  JS (unit tested), so what is heard while tapping is what the canvas plays. `rhythmToWav` is the same mix as a WAV
  for export (scaled down only if it would clip); `rhythmToMidi` (`midi.ts`) writes the hits as General MIDI drums
  (36, 38, 42, 39; a pad playing a sample keeps its note) on channel 10 at the rhythm's tempo. Patterns from before
  the fourth pad are read with an empty fourth row (`normalizePattern`).
- `guitar.ts`: guitar shapes played as a guitar: eleven recorded steel-string notes (`public/sounds/guitar/<midi>.mp3`,
  E2–A♭5 a major third apart; Fluid R3, see its README), fetched and decoded once (the buffers belong to no
  context), the encoder's leading silence cut. `strumGuitar` plays each chord note from the nearest recording
  (`nearestZone`, at most two semitones away) through `scheduleSampleNote`, lowest string first, 28 ms apart.
  `NoteSynth.playChord(…, 'guitar')` uses it once loaded (`preloadGuitar` on opening the sketch view and the
  Reference section) and the piano until then.
- `tempo.ts`: tempo and beat from notes. Note starts within 50 ms are one onset, weighted by loudness and count.
  Candidate beat periods (50–200 BPM) come from the autocorrelation of a 10 ms onset-strength signal, supported by
  the repeat at twice the period and weighted towards moderate tempos (log-normal around 100 BPM, 0.9 octaves wide)
  against double / half errors. Tempo (±4 %) and phase are then searched together for the grid the onsets fit best
  (on beats fully, on half beats half). Confidence is the share of onset weight within 45 ms of a beat or half beat,
  rescaled so that randomly placed notes score about 0: steady synthesized playing scores about 1, random notes
  0.2–0.3, and under 0.5 counts as no tempo.

- `selection.ts` also has `auditionNotes`: what to play when selected notes move (those sounding at the playhead,
  else those struck within 70 ms of the selection's start; one per pitch, at most ten).

## 3b. Samples (`src/lib/samples`, `src/lib/audio/pitch.ts`)

- `settings.ts`: a sample's settings (`SampleSettings`: trim, level, attack, decay, release, reverb amount and room,
  low- and high-pass, transposition, reverse, normalize, root note and its cents), read defensively
  (`normalizeSampleSettings`). The JS half of rendering is here and unit tested: `shapeSample` trims, reverses,
  normalizes (to −1 dBFS) and applies the envelope (`envelopeAt`: linear attack, an exponential decay to about
  −35 dB over `decay` seconds, a linear release at the end) and the level. `playedRoot` is the pitch notes are played
  from (root + cents + transposition); `rateFor(root, pitch) = 2^((pitch − root)/12)`.
- `render.ts`: reading a sample's stored audio (a mono WAV, decoded in JS and cached), rendering it with its
  settings (`renderSampleData`: `shapeSample`, then, only if needed, an `OfflineAudioContext` for transposition by
  `playbackRate` (which also converts the rate), the filters and the reverb, a convolution with a fixed-seed noise
  burst decaying over the room's length), cached per (id, `updatedAt`, rate); `pitchedSample` (a buffer and its
  root); `scheduleSampleNote` (one note: resampled, held for its length then released over 0.12 s, or until the
  sample ends) and `playOnce`.
- `extract.ts`: cutting [from, to) of a take's decoded sound to mono, a 16-bit WAV, with first settings: its root
  note from `detectPitch`.
- `audio/pitch.ts`: YIN on frames (decimated to ≤ 24 kHz) across the loudest part after a 30 ms attack; frames
  agreeing within a semitone of the median vote, their share is the confidence (< 0.4: no pitch). Unit tested on
  synthesized plucked tones from E2 to C6 (within 3 cents), at other rates, detuned, and on noise and silence.

## 3c. Practice modes (`src/lib/practice`, `src/lib/mpe`)

Three modes reached from the main screen (`HomeView`), each a view in `src/lib/ui/practice/`. None touches the
library until a result is saved, and neither uses the capture engine: they read the microphone through
`LiveInput` (getUserMedia with echo cancellation, noise suppression and gain control off; an audio worklet, or a
ScriptProcessorNode, passing blocks of 1024 samples to the page and/or a MessagePort). The worklet also reports the
audio-clock time of its first sample, so what is heard and the beat grid share a clock. (Left hand's count-in is
silent: no click plays in the practice modes.)

**Music modules** (pure TypeScript, unit tested in `practice.test.ts`):

- `quantize.ts`: the melody line of a transcription (top or bottom note at each onset, each note cut at the next;
  overtones of a louder note struck with it dropped), the downbeat refined by up to half a beat, notes snapped to a
  grid of steps (16ths) from it.
- `harmony.ts`: chord palettes in a key (templates per degree with a function and a preference), `toneFit` and
  `segmentFit` (a melody against a chord over a span, weighted by duration and metre, passing notes discounted),
  `transitionScore` (function, root motion, keeping the chord, secondary dominants), `harmonize` (Viterbi over the
  segments, start and cadence bonuses), `suggestChord` and `likelyNext` (one step, for live use), and
  `suggestKeyless` (all major and minor triads, before a key is known).
- `accompany.ts`: styles as patterns of slots per bar (chord, bass, alternate bass, fifths, an arpeggio tone),
  laid over chord spans (an event cut where the chord changes is struck again with the new chord); close voicings
  led from the previous chord inside the hand's range, clear of the melody; the hand position per span.
- `fingering.ts`: every ordered choice of fingers scored against comfortable spans per finger pair.
- `notation.ts`: spelling for the key, the key signature, accidentals per bar and staff position, note values split
  and tied by metre, chord events, beaming by beat, and the two-voice grand-staff ABC (`%%score {RH | LH}`).
- `chordId.ts` (Chord mode): every root × quality of `chords.ts` against the pitch classes of the keys: exact names
  (no extra and no missing tone, or only the fifth of a seventh or ninth chord; root played), ranked by quality
  rarity and root in the bass; possible chords (no extra tone, one or two missing); the closest chord when none is
  exact; intervals and power chords for two keys; inversion, words and numeral helpers (tested in `chordId.test.ts`).

**Metronome** (`practice/metronome.ts`, `state/metronome.svelte.ts`, `ui/MetronomeOverlay.svelte`): not a mode but
an overlay any screen can open (`MetronomeButton`). One `Metronome` for the app's life, on its own `LiveContext`,
schedules `scheduleClick` 150 ms ahead from a 25 ms timer; a tempo change re-anchors the grid so the beat goes on from
the same phase. The wand is drawn each frame from `beats()` (`wandAngle`: cos(π·beats)).

**Left hand**: `LiveMpe` (`mpe/live.ts`) starts `LiveInput` with a MessageChannel whose other end goes to
`mpe/jitMpe.worker.ts`, so audio blocks reach the worker without the page's thread. The worker resamples them to
44.1 kHz (`resampler.ts`, a windowed sinc), runs `JitMpeStream` and posts frames (notes, their onset logits, level,
and the time since the first input sample, counting audio dropped while loading or skipped when behind). On the
page, `NoteTracker` turns frames into notes (2 frames on, 3 off, a rise of the onset head above 0.8 restrikes) and
`LeftHandCoach` (`practice/leftHand.ts`) holds the notes on the audio clock, splits the hands, finds the key, chooses
chords per segment (with a beat) or by a sliding window with hysteresis (free), voices and fingers them, and writes
the ABC of the bars in view. The view polls the coach every animation frame.

**Chords**: the same `LiveMpe` and `NoteTracker` feed `ChordFollower` (`practice/chordMode.ts`), which reads the keys
held now with `readChord` every animation frame and keeps the chord shown until a different one appears that
contains a key struck after the shown one and stays for 0.1 s; keys of the shown chord still ringing are left out
when the keys struck since make a chord alone (a held pedal). It also finds the key (`KeyFollower`, shared with the
Left hand coach) and writes the last chords as a bar each. `chordMode.test.ts` covers letting keys go, rolled
chords, the pedal and possible chords.

**JIT-MPE in TypeScript** (`src/lib/mpe`, port of [Frieve-A/jit-mpe](https://github.com/Frieve-A/jit-mpe), MIT):

- `frontend.ts`: the two asymmetric windows of system S (3763 and 15053 samples at 44.1 kHz, falls of 10 and
  20 ms), normalised by their sums, a real FFT (`fft.ts`, 4096 and 16384 points) and the 300 log-frequency bands
  (a third of a semitone, MIDI 20⅔ up) as sparse rows, then log(1 + 10⁴·a).
- `model.ts`: the harmonic encoder (a 3 × 7 convolution from 2 to 24 channels, seven separable layers with
  frequency dilations 1–64 and residual ReLU, each caching its two previous input frames; a gather of 18 harmonics
  from the 300 bands to 64 features per note; an interval aggregation over 15 pitch offsets to rank 16; LayerNorm),
  a GRU per note (64 units, shared weights) and the heads: presence for delays 0, 1, 2, 4, 8 frames, onset for 1,
  2, 4. Each stage is its own function over typed arrays; about 9 M multiply–adds per frame.
- `stream.ts`: the audio history, the silence floor (−96 dBFS short-window variance), the calibrated decision
  biases per register, and the published head (delay 4, 80 ms, by default). Nothing is published for the first
  `delay` frames.
- `safetensors.ts` reads the released weights (`public/models/jit-mpe/S-s1.safetensors`, 424 KB).
- `mpe.test.ts` compares the port with the PyTorch model on a synthesized signal: features (≤ 2·10⁻⁴), presence
  and onset logits (≤ 2·10⁻³), and the calibrated decisions of a head on every frame (all equal).
  `scripts/jit-mpe-reference.py` writes that fixture. `tracker.test.ts` checks a melody with repeated notes over
  chords, synthesized as piano-like tones.

## 4. Sketch Library (`src-tauri/src/library`, `src/lib/library`)

Rust owns storage. The frontend talks to it through typed commands (`src-tauri/src/commands.rs`); the TS mirror is
`src/lib/library/types.ts`.

```
<app data>/library/
  earbud.sqlite3                 WAL mode, migrations via PRAGMA user_version
  sketches/<32-hex id>/
    recording.<mov|mp4|webm|…>   original capture — immutable once saved
    analysis.wav                 derived audio for transcription (re-creatable)
    transcription.mid            current notes as MIDI (re-creatable)
    take-audio.m4a|wav           the take's audio track, written on share (re-creatable)
    notes-audio.wav              the notes rendered by the synth, written on share (re-creatable)
    exports/                     friendly-named hard links for sharing
```

Tables:

- `sketches`: title, timestamps, recording status (`recording` | `saved`), duration, media info, free-text notes,
  transcription status (`pending` | `running` | `done` | `failed`) and error, capture backend, recovery flag.
- `transcriptions`: engine id, version and parameters; `original_notes_json` (engine output, never overwritten by
  edits); `edited_notes_json` (user corrections, nullable); `summary_json`.
- `tracks` (schema v3): a sketch's tracks in order (`position`), each with a name, mute, solo, collapsed, and
  `take_id`, the take it plays.
- `notebooks` (schema v5): title, timestamps and the repeat range (`loop_start_ms`, `loop_end_ms`; NULL = from the
  first sketch to the end of the last). On the sketch row: `notebook_id`, `canvas_x_ms` (where the recording's
  time 0 lies on the notebook's timeline), `canvas_y` (canvas pixels, free placement), `kind` (`audio` or
  `rhythm`) and `rhythm_json`. A rhythm sketch has no media file and nothing to transcribe (`transcription_status`
  is `done`); `create_rhythm` / `update_rhythm` store its pattern and its length on the canvas (`duration_ms`).
  `create_sketch` takes a notebook and a position for a new sketch, `finalize_sketch` the exact `canvas_x_ms`
  once the downbeat is known, and `place_sketch` moves one. `delete_notebook` deletes its sketches with their
  files. Sketches from before v5 have no notebook and are on no canvas.
- `canvas_w`, `canvas_h` (schema v7): the box of a text note (kind `text`, its markdown in `text_notes`), in canvas
  pixels; NULL fits the text. `create_text_note` / `update_text_note` (text, size, or back to fitting); notes have no
  recording, nothing to transcribe, and are copied by `duplicate_sketch` like any canvas item.
- `canvas_volume` (schema v9, on the sketch row): how loud a sketch plays on the canvas, 0–1 (`set_sketch_volume`;
  a CHECK keeps it in range). Copied by `duplicate_sketch`.
- `canvas_repeats` (schema v6, on the sketch row): how many times a recording's playing part plays in a row on the
  canvas (`set_sketch_repeats`, 1–128). Rhythms repeat by bars in their pattern instead.
- `duplicate_sketch(id, notebook, position)`: a copy of a saved sketch on a canvas. The files in its folder are
  hard-linked (copied where links fail), which is safe because a recording is never written again and derived files
  are only ever replaced by rename; `exports/` and half-written files are left out. The row is copied with a new
  id (keeping the recording date), with its transcription (edits included) and, for a recording, a new track; a
  transcription that was running is copied as pending. Only the sketch's own recording is copied, not takes of other
  tracks. `prepare_export` reports a missing recording (a rhythm has none) instead of failing.
- The sample library (schema v10, `samples.rs`): a `samples` table (title, timestamps, `duration_ms`, where it was cut
  from, `settings_json`, opaque to Rust, at most 16 KB) and `library/samples/<id>/sample.wav`, written once by
  `write_sample_audio` (raw IPC body with an `x-sample-id` header; it must be a RIFF/WAVE file under 24 MB). The
  asset protocol's scope includes `$APPDATA/library/samples/**`. `note_sample_id` on the sketch row is the sample its
  notes play with (`set_note_sample`; copied by `duplicate_sketch`); `delete_sample` clears it on every sketch and
  removes the folder. Rhythm patterns name their pads' samples inside `rhythm_json`. `MemoryLibrary` mirrors all of it
  with blob URLs. The `samples` table and `note_sample_id` are also ensured on every open (`schema::ensure`), whatever
  `user_version` says: builds developed side by side share the database file and number their migrations on their
  own (`midi-support` has a different v10), so a database could be at 10 without this build's v10.
- Tempo (schema v4, on the sketch row): `tempo_bpm`, `beat_ms` (where one beat falls on the timeline) and
  `tempo_source`: `count-in` (set when a new sketch is recorded with a count-in: its tempo, a beat on the
  downbeat), `detected` (by `tempo.ts` from the first recording's notes after each transcription of it, replacing
  `count-in` when confident) or `user` (never replaced). Sketches from before v4 get a detected tempo when opened.

**Tracks and takes.** Every recording is a `sketches` row with its own folder, media, analysis audio and
transcription, so capture, the processing queue, editing and export work on a take exactly as on a sketch. A
sketch is a row without `parent_id`; it is also the first take of its first track. Further takes have
`parent_id` (the sketch) and `track_id`, and `offset_ms`, where their time 0 lies on the sketch's timeline
(negative when the recording started before it, during its count-in). `create_sketch` with a `parentId` reserves
a take: with a `trackId` for that track (it starts playing once finalized, the earlier takes stay), without one
on a new track (created at once, so a crash mid-take is recovered into it). `delete_take` makes the track play its
latest other take and removes a track left empty; `delete_track` removes a track with its takes. The sketch's own
recording and the track holding it cannot be deleted on their own (that is deleting the sketch), which keeps every
sketch row backed by a recording. `list_sketches` returns takes too (the queue needs them); the home list shows
rows without a parent. Migration v3 gives every existing sketch one track named *Track 1*.

**Sketches from notes** (`notesSketch` in `importTrack.ts`): a MIDI import and the Reference section's chord
recordings (capture backend and engine `chord-taps`) both go through it: the synth renders the notes as the
recording (44.1 kHz) and analysis audio (22.05 kHz), the notes are saved as the transcription, and a MIDI file is
written (the imported file, or `notesToMidi`). A failure removes the half-made sketch.

**Imported tracks** (`src/lib/library/importTrack.ts`) use the same calls as a recording: a take reserved on a new
track (capture backend `import`), the file uploaded in 4 MB `media-chunk`s, finalize, then the track renamed after
the file; a failure discards the take, which removes the new track. An audio file is kept untouched as the take's
recording and goes through the processing queue (on iOS through the native decoder first, like the app's own
recordings, then the webview's). A MIDI file is read with `midiFileToNotes` (every channel but percussion, times
from its tempo map) and is not transcribed: its notes are saved as the take's transcription (engine
`midi-import`), the synth renders them at 44.1 kHz as the take's recording and at 22.05 kHz as its analysis audio
(from which its waveform is drawn), and the file itself is kept as the take's `transcription.mid`.

Guarantees, enforced in Rust and covered by `cargo test`:

- The media file can only be appended to while the sketch is `recording`. After `finalize_sketch` nothing writes
  to it again; `discard_sketch` refuses saved sketches.
- Edits are stored beside the original transcription; *Revert* simply clears them. Re-transcribing replaces both
  (the UI asks first).
- Uploads carry only a sketch id and a file *kind* (`media-chunk` | `analysis` | `midi` | `notes-audio` |
  `take-audio`), never a path, and ids
  are validated as 32-hex strings, so the frontend cannot write outside a sketch folder.
- Binary uploads use Tauri's raw IPC body (no base64/JSON).
- Recovery on launch: interrupted recordings with data are kept (flagged *Recovered*), empty ones removed, and
  transcriptions left `running` go back to `pending` and are re-queued.

Outside Tauri (`npm run dev` in a browser), `MemoryLibrary` implements the same interface in memory with blob URLs,
which makes the whole UI testable in Chromium.

## 5. UI (`src/lib/ui`, `src/lib/state`)

- `state/app.svelte.ts`: a single reactive `app` object (Svelte 5 runes) with the capture flow
  (`startRecording` → permissions → `create_sketch` → engine start; `stopRecording` → `finalize_sketch` → queue),
  navigation (hash routes, so back gestures work), settings (localStorage), toasts, and the notebooks (the open
  one is remembered in localStorage; `canvasSketches` is what its canvas shows). `startRecording({ canvas })`
  records a new sketch onto a canvas: like a take into a sketch, `onDownbeat` starts the canvas from the held point
  and returns the position heard, and the sketch's `canvas_x_ms` is that position minus where the downbeat fell in
  the recording. A rhythm under the held point gives the count-in its tempo. Received Watch recordings are placed
  at the end of the open notebook.
- `NotebookView.svelte` (this branch's home): the canvas. Horizontal is the notebook's timeline (`pps` pixels per
  second), vertical free pixels; geometry is in `canvasGeometry.ts` (unit tested): a recording's span runs from its
  downbeat (`count_in_ms`) or crop start to its crop end or its end, a rhythm's for `lengthBars`. Tiles sit in one
  translated layer, so scrolling moves one transform. Gestures are pointer events on the canvas (one code path for
  touch, pen and mouse): a press becomes a pan once it moves 8 px; held 480 ms without moving it opens the create
  menu (empty canvas) or picks a tile up (drag to move; let go for its menu); a tap seeks (empty) or, after 280 ms
  without a second tap, plays the tile alone (two taps open it); a second finger turns the gesture into a pinch;
  `wheel` scrolls and, with ctrl/⌘, zooms. All sound goes through one `AudioEngine`: each sketch is a track
  (`offset` = `canvas_x_ms`, trimmed to its span with the engine's `start`/`end`), prepared with `canvasAudio.ts` or,
  for a rhythm, rendered by `drums.ts` (again when its pattern changes). A recording with repeats is one track per
  repeat on the same buffer, each a part's length later (`#k` ids), so the repeats are sample-locked like any
  tracks. Holding a sketch opens its menu at once and picks it up; moving closes the menu and drags. The right-edge
  grip stretches a rhythm by bars or a recording by whole repeats, relative to where the drag began. *Copy* keeps
  the sketch's id in `app.clipboard`; *Paste* and *Duplicate* call `duplicate_sketch`. Playing a sketch alone sets the engine's
  range to it and the others' gain to 0; repeat sets the range to the loop itself, [loop start, loop end], with every
  pass starting at the loop start, so the engine keeps the playhead inside the loop (play from outside it, or a seek
  outside it, lands on its start or edge) and nothing outside it plays; the engine's duration reaches at least the
  loop's end. The loop's edges can be dragged on the ruler (`.ruler-handle`, which keep their pointer events from
  the canvas) and on the minimap. Scroll, zoom and repeat are kept per notebook.
- Recording onto the canvas happens in place: `App.svelte` neither covers the canvas nor shows `Recorder.svelte` for
  a recording with a `canvas` target (the full-screen recorder stays for takes into a sketch), and such a recording
  asks for no native camera preview (`nativePreview` false, so the page stays opaque). `RecordingStrip.svelte`, in
  the canvas's world layer at the held point, shows the phase (starting, count-in with its beat and pips, the
  time, saving), the beat dot (`pulse`) over a rhythm, warnings, and the input level: each `level` event (about
  10 a second) adds a sample at the canvas's playhead position since the start, drawn as bars (only the visible part
  is drawn). It is as wide as the canvas has played (at least 168 px). Its stop button, the dock's play button
  (a stop button meanwhile) and the space bar call `app.stopRecording()`. While recording, presses on the canvas
  can only pan or pinch.
- Volume: each canvas track carries the sketch's `canvasVolume` as `EngineTrack.volume`, multiplied into the gain
  that mute and solo already move (a smooth change, no restart). `app.setVolume` updates the sketch at once and saves
  250 ms after the slider rests, without bumping the sketch's revision, so the canvas keeps its decoded sound.
  `CanvasTile` draws a bar on the sketch's left below 100 %.
- Slice (`slice.ts`, unit tested): `sliceRange` / `snapSlice` say where a sketch can be cut (a recording inside its
  first pass, 0.15 s from either end; a rhythm on a bar line, a bar from either end). While slicing, a press on the
  sketch moves the cut (press mode `slice`); the bar with *Cancel* / *Slice* stops its own pointer events from
  reaching the canvas. `app.sliceSketch` duplicates the sketch (the copy is the second half, titled "… (2)") and
  then, for a recording, sets complementary crops (`sliceCrops`: the first half's crop end and the second half's crop
  start are the cut, in the recording's own time; repeats go back to 1), or, for a rhythm, sets each half's
  `lengthBars` and turns the second half's pattern by whole bars (`rotatePattern`) and places it where the first
  ends. If a step fails, the copy is removed.
- Each sketch's `listen_mode` (schema v8, default `recording`) stores Take / Notes / Both. The sketch view and
  canvas share this setting; duplicates preserve it. `canvasAudio.ts` loads the active, audible takes and current
  edited notes, renders the notes with the same synth voice as the sketch view, and mixes Both through Web Audio
  (including sample-rate conversion for analysis WAVs). Track offsets are translated to the original recording's
  coordinates so the canvas's crop/count-in and repeats still apply. Mode and library revisions invalidate the
  prepared sound; stale async results are discarded. Rapid mode changes are saved in order.
- Canvas audio is renewable: after a recording onto the canvas (the canvas stays mounted, hidden, while the
  recorder has the audio session), after the page was hidden, when the context is closed or `interrupted`, and when
  a play got no sound within 2 s, the next tap that leads to sound (`wakeAudio`) disposes the engine and makes a new
  one, inside the tap so WebKit lets it start; decoded buffers belong to no context and are handed over. Each play
  logs the context state and how many tracks are ready (`[canvas]` in the diagnostics).
- Text notes (`CanvasNote.svelte`): drawn in the world layer above the tiles, at their time (`canvas_x_ms`) and
  height, with a box in pixels (so zoom moves them but does not stretch them). A double tap on empty canvas (a second
  tap within 340 ms and 30 px; the first tap's seek is undone) opens an unsaved note being written, saved when it
  is left with text; editing happens in place in a textarea that keeps its pointer events from the canvas. The
  corner (`data-resize`) resizes the box. `markdown.ts` renders a safe subset (everything escaped, then a fixed set
  of tags; links only to http(s) and mailto) and `isEmojiOnly` picks the notes shown at 50 px and drawn on the
  minimap as their emoji.
- Audio devices (`src/lib/audio/devices.ts`, Settings → Audio in `AudioSettings.svelte`): the web backend opens
  the chosen microphone with `getUserMedia({ audio: { deviceId: { exact } } })` (a missing one: the default, and a
  warning). Every AudioContext that plays (the playback engine, the synth, the metronome, the rhythm view) is made
  through `routeOutput`, which calls `setSinkId` with the chosen output where it exists (Chromium) and again when
  the choice changes (`setOutputDevice`, from `app.updateSettings`). On iOS the settings are kinds, passed to the
  native recorder as `audioInput` / `audioOutput` (see `docs/IOS.md`).
- The space bar (`transport.ts`): one capture-phase listener installed by `App.svelte`. Views register a toggle while
  shown (`registerTransport`; the last registered wins: the rhythm panel over the canvas, the sample editor over the
  library). Space typed into text entry (`isTextEntry`: text-like inputs, text areas, editable content) is left
  alone; otherwise the key's default is prevented on key down and key up, so a focused button is not also clicked
  (which made play toggle twice), and repeats are ignored.
- Page zoom (`blockPageZoom`, also from `App.svelte`): the viewport's `maximum-scale=1, user-scalable=no`,
  `touch-action: pan-x pan-y` on the page, and prevented defaults for WebKit's `gesture*` events, two-finger
  `touchmove`, ctrl + wheel (a trackpad pinch) and ⌘/Ctrl with + − = 0. The canvas and the piano roll zoom with their
  own pointer and wheel handlers, which still receive these events.
- Audio contexts that may be stuck: WebKit can leave a context that the system suspended or interrupted (background,
  a call, the native recorder) silent for good. `AudioEngine.needsRenewal` (closed, interrupted, suspended after it
  had run, or `markStale()`d) tells the canvas and the sketch view to make a new engine inside the tap that plays
  (decoded buffers are handed over; the sketch view's synth is `rebind()`ed to the new context and keeps its sampler);
  both mark their engine stale when the page is hidden and after 2 s of asking to play without a running context.
  `LiveContext` (`audio/liveContext.ts`) does the same for views with their own context (the rhythm view, the rhythm
  panel, the sample library): `wake()` in a tap renews when needed and calls `onRenew` to rebuild the graph (kit,
  player, limiter).
- Text selection: `body` sets `user-select: none` (and `-webkit-touch-callout: none`), so taps, holds and drags
  never select UI text or open the iOS callout; inputs, text areas and `.selectable` (the diagnostics log) opt back in.
- `RhythmView.svelte`: a rhythm opened full size (the app routes a sketch of kind `rhythm` here instead of the sketch
  view). Its own `LiveContext` and `DrumKit` through a limiter, a `RhythmPlayer`; edits go through an undo stack
  and are saved 0.5 s after the last one (`update_rhythm`). The bars are a full-width horizontal carousel (CSS scroll
  snapping, each bar `min(440px, 100vw − 64px)` wide, padded so the first and last can sit in the middle); the bar
  nearest the middle is the one edited (`page`), found on scroll; swiping stops it following playback, and the
  overview, ← →, a tap on a side bar's step and playback scroll it there. Steps have `touch-action: pan-x`: a sideways
  swipe scrolls (the browser cancels the press, which changes nothing), a vertical drag of 6 px sets the velocity
  (160 px from silent to full, one undo step per drag), otherwise a tap toggles it. *Sound* picks the pad's sample
  (`withPadSample`); the kit loads the samples' renderings when the pattern or a sample changes.
- `CanvasTile.svelte`: a sketch on the canvas, its title over its waveform (Take/Both), a miniature piano roll
  (Notes), or its rhythm hits. The waveform uses recording-only peaks, 100 per second. Notes reflect edits, crop,
  count-in and repeats; repeats after the first are lighter. Only the part in view is drawn.
- `Minimap.svelte`: the whole notebook, the view (the rest faded by laying the background over it, even-odd fill),
  the playhead and, with repeat on, the loop's handles (and, for a set range, the *Looper* tab over it). The canvas draws the loop's edges as dashed lines
  (`.loop-edge`) from the ruler to the bottom.
- `LooperView.svelte` and `looper.ts`: the looper over a notebook. The session (origin, length, top lane, the loops'
  sketch ids) lives in `NotebookView`, which records each loop with the canvas recording flow (`recordAudio`, the
  canvas playing from the loop's start at the downbeat), stops later loops after one cycle, crops them to it
  (`loopCrop`), sets the notebook's loop range from the first, and moves other items out of the stack's way
  (`makeRoom`: everything over the range that reaches into or below the stack, moved together, plus what they would
  land on).
- `ReferenceView.svelte` (route `#/reference`, from the book button in the notebook's header): *Chords* lists the
  roots in a sidebar and shows the root's 19 chord qualities on one page, each card with `chordInWords`,
  `chordTones` and a `PianoDiagram` or every `GuitarDiagram` from `guitarVoicings` (up to four) side by side, each
  playable. *Circle of fifths* reuses `CircleOfFifths.svelte` with the tapped chord as its one "used" chord (lit)
  and its key's wedge; the chord's guitar shapes are stacked below it, and the shape last heard is what a
  recording plays for that chord. Its own `NoteSynth`
  (own audio context, unlocked in each tap). Recording collects `{ time, pitches, symbol }` per tap
  (`performance.now()`), then `app.saveChordSketch` turns them into a sketch at the end of the open notebook. Spelling:
  flats for roots named flat, else the names of the chord's key.
- `RhythmModal.svelte`: the draggable rhythm panel: four pads (pointer-down strikes, so taps are timed by the event's
  timestamp), then the step sequencer, previewed with a 25 ms look-ahead scheduler that reads the pattern on every
  tick (edits play at once). Its own `LiveContext` (it used to borrow the canvas's context).
- `SampleLibraryView.svelte` (route `#/samples`, from the button between Reference and Settings): a grid of samples
  (`SampleWave.svelte` draws the trimmed part of each one's stored audio). A tap plays the rendered sample
  (`sampleBuffer`, `playOnce`) through a limiter in its own `LiveContext`; a 500 ms hold or a right-click opens its
  menu (edit, delete). `SampleEditor.svelte`: the settings as sliders and the trim handles, saved 400 ms after the last
  change (`app.updateSample`, which bumps the revision of every sketch playing the sample so the canvas renders it
  again); play renders the current settings directly.
- `Waveform.svelte` with `onaddsample`: Ctrl held (tracked from key events, or on the press) turns a press into a
  selection drag; a press held 2 s without moving (8 px) starts one from its point (the magnifier closes). The
  selection is clamped to the take's sound and 60 s, has draggable edges, and a fixed-position tooltip (play, *Add
  to library*, length, ×). `SketchView` cuts the take's decoded buffer (`cutSample`) and calls `app.addSample`.
- `TrackPanel.svelte`: the roll is always editing once there are notes and none are being transcribed; *Use sample…*
  in its menu opens the sketch view's picker (`app.setNoteSample`; choosing a sample while *Take* is selected
  switches to *Notes*). `PianoRoll` reports `onaudition` with `auditionNotes(moved, playhead)` whenever what that
  would play changes during a drag (or once at the drop), and on every keyboard nudge; a tap on empty space clears
  the selection and seeks.
- `pipeline/processingQueue.ts`: one job at a time, paused while recording, and cancellable. Each job runs analysis
  audio, then `engine.transcribe`, then `summarize` + `save_transcription`, then the MIDI file. Failures only set
  `transcription_status = failed`.
- `PianoRoll.svelte`: canvas renderer and gesture handling (seek, pan, pinch/ctrl-wheel zoom, select, move,
  resize, double-tap to add, keyboard editing; the sketch view's roll is always in edit mode). It follows the playhead and lights sounding notes and keys (chord
  names are in the track's chord strip, not on the roll). In edit mode the selection is a list of note indices: a one-finger drag on empty space draws a
  selection rectangle (Shift adds; the view scrolls when the rectangle reaches an edge), dragging a selected note
  moves or resizes the whole selection rigidly, and panning moves to two fingers, the wheel and the time ruler.
  Group operations (`shiftNotes`, `joinNotes`) live in `src/lib/music/selection.ts`.
- `SwipeRow.svelte`: list row gestures. A horizontal drag reveals *Share* / *Delete*; vertical drags stay with the
  browser (`touch-action: pan-y`) so the list scrolls natively. A 500 ms press (or right-click) enters selection mode.
- `Waveform.svelte`: overview of the take drawn from peaks of the analysis WAV (`src/lib/audio/peaks.ts`, cached per
  file). Tap or drag to scrub. Outside the crop handles is dimmed; between them only the waveform is drawn.
- `Waveform.svelte`: draws on the sketch's timeline, so a take that starts later is drawn further right. Pressing
  and holding (350 ms without moving) opens a magnifier: a fixed-position canvas above the finger that draws the
  waveform about eight times closer from `Peaks.detail` (150 buckets per second) and follows the finger,
  including on the crop handles.
- `PianoRoll.svelte` details for tracks: notes are in their take's time and the view in sketch time (`offset`);
  rolls share a `RollViewport` (zoom, scroll, "user is scrolling") so all tracks stay lined up; `compact` draws a
  short strip of the notes (not used at the moment). While editing with a finger, a drag scrolls as in review (the canvas keeps
  `touch-action: pan-y`), and a press held for 300 ms turns the drag into a selection rectangle (on an unselected
  note, picks the note up); a non-passive `touchmove` listener stops the page from scrolling during those drags.
  A mouse drag selects at once.
- `TrackPanel.svelte` (on this branch only the menu with *Transcribe again* and *Revert note edits* is left of the
  title bar): one track. Title bar (collapse, name, take number, M / S / ● toggles, menu with the takes,
  transcribe again, revert, *Line up* nudge, delete). Expanded: the piano roll (the pencil in its top-left corner,
  the editing toolbar above it), the chord strip, then the waveform, as one block. Collapsed: the waveform only.
  Editing state (notes, selection, undo/redo, debounced autosave) lives here, per take.
- `ChordStrip.svelte`: a track's chords between its roll and its waveform. It scrolls and zooms with the roll (the
  shared `RollViewport`, with the same 40 px left margin as the roll's keyboard), so a chord sits under the notes
  that make it; a chord that began off to the left keeps its name in view. The chord at the playhead is lit; tap
  one to hear it (and, when stopped, to go there).
- `ChordsPanel.svelte`: the *Chords* section under the tracks. It analyses the notes of the tracks being heard (mute
  and solo apply) together on the sketch's timeline: `detectChords` on the merged notes (so a bass track and a
  chord track make one harmony) and `detectKey`. The header shows the key (with the alternative when it is close).
  Tab *Chords*: the progression as chips with roman numerals (tap: go there and hear it), then a card per chord
  used, in order of appearance, with its symbol, numeral, name in words, how often and how long it is played, and
  how to play it: a keyboard (`PianoDiagram.svelte`) or a guitar box (`GuitarDiagram.svelte`, with alternative
  shapes). The chord at the playhead is outlined; a card's play button plays the voicing shown. Tab *Circle of
  fifths* (`CircleOfFifths.svelte`): three rings (major outside, relative minor in the middle, the key's
  diminished chord inside, so each key's chords form a wedge), the key's wedge shaded and its tonic outlined, the
  chords used filled by how long they sound (so the areas a recording covers stand out; the order they come in is
  not drawn), the chord at the playhead lit; any chord can be tapped to hear it. The tab and instrument are remembered in `localStorage`. Chord symbols are spelled
  for the key everywhere (the strips too).
- `SketchView.svelte` (on this branch without *Record track* / *Import track*, arming, mute/solo or *Separate*;
  the rest of this paragraph describes `main`): the tracks, *Record track* / *Import track*, the *Chords* section, the video, text notes and
  details, and the transport fixed to the bottom. All sound goes through one `AudioEngine` (section 6): each take
  is decoded into a buffer as it appears (`takeBuffers.ts`); the video, the first take with video, is muted and
  follows the engine (`VideoFollower`; `TakeSource` gives it an in-memory copy when WebKit cannot seek the file
  URL). Also
  the listen mode (take / synthesized notes of the audible tracks / both), playback rate and crop. Recording into
  the sketch (*Record track*, or the armed track's record button) pauses playback, records with
  `app.startRecording({ take })`, and at the downbeat starts the other tracks from the playhead (not before the
  first track's downbeat, and on a beat when the sketch has a tempo); the take is placed with
  `offset = playFrom − downbeat`, where `playFrom` is the position heard at the downbeat (the start position minus
  the engine's 50 ms lead and the reported output latency). With a tempo, the count-in runs at it, and the recording screen flashes a dot on
  the sketch's beats (worked out at the downbeat; nothing audible). Crop, loop and slowed playback are off while
  recording.
  Listening is *Take*, *Notes*, *Both*, or, with several tracks, *Separate*: each track then has its own choice,
  so a track's recording is muted in the mixer when it plays notes only, and the synth plays the notes of the
  tracks set to *Notes* or *Both*.
- `TempoSheet.svelte`: the tempo editor (typed value, − / +, slider, tap tempo, *Detect again*, playback speed).
  While it is open and the sketch plays, `ClickTrack` (`src/lib/capture/countIn.ts`) ticks on the beat grid,
  scheduled ahead on the audio clock from a smooth mapping of media time, so the tempo can be matched by ear. A
  tempo changed by hand keeps the beat nearest the playhead in place; a tapped one puts a beat at the last tap.

## 6. Playback (`src/lib/playback`)

**Why Web Audio and not media elements.** Until this version each track played through its own `<audio>` /
`<video>` element, with one element as the clock and the others kept in step by changing their `playbackRate`
(with pitch correction on) and seeking them. On WebKit each element is its own AVFoundation player, and every rate
change or seek is an audible discontinuity; the summed output of several loud takes was not limited either. With
three or more tracks (and the synth, in *Separate*) this produced static, stopped playheads and crashes. In desktop
Chromium the old mixer stayed in step (4 tracks, also with 6× CPU throttling), so the failure was specific to
WebKit, where it could not be reproduced here; the redesign removes the mechanisms rather than tuning them.

`AudioEngine` (`audioEngine.ts`) plays every track from a decoded `AudioBuffer`, one buffer source per track,
scheduled against one `AudioContext` clock:

- **Sample-locked tracks.** A pass starts all sources at the same audio time (50 ms ahead of the clock), each at
  its place on the timeline (a track that starts later is scheduled later; one that began before time 0 starts
  inside its buffer). Nothing drifts, so nothing is corrected. A track can be trimmed (`start`/`end`, seconds of its
  own time): only that part plays, ending with the usual 8 ms fade. Mute, solo and the listen mode only move a track's
  gain. A track whose buffer arrives while playing joins in step; one whose take or offset changes restarts alone.
- **One output, limited.** Tracks and the synth (which plays into `engine.input` on the same context) are summed
  through a limiter (threshold −2 dBFS, ratio 20), so several loud takes cannot clip.
- **Clock mapping.** A `ClockMapping` says which timeline position sounds at which audio time; the synth follows it
  exactly. The position reported to the UI is the one being heard: the audio clock minus `baseLatency` +
  `outputLatency` (up to 0.5 s).
- **Crop and loop.** Playback is limited to a range (the sketch's crop, stored as `crop_start_ms` / `crop_end_ms`).
  `setLoop(true, from)` makes each next pass start at `from` instead of the range start.
  The end of a pass is scheduled 0.3 s before it: the sources stop exactly there (8 ms fade), and with loop on the
  next pass is scheduled to start at that same audio time, so loops are gapless. Without loop, playback stops and
  returns to the crop start (or stays at the end of the sketch).
- **Slowed playback** (0.75×, 0.5×) plays stretched copies of the buffers, made once per speed in a worker by WSOLA
  (`stretch.ts`: 25 ms Hann frames, 50 % overlap, each frame moved by up to ±10 ms to where its waveform best
  continues the previous one, searched on a 4× decimated signal and refined). This is the family of algorithm
  Chromium uses for `preservesPitch`; AVFoundation's own time-pitch (which WebKit used before) is spectral and
  likely smoother. Four 40 s tracks took about 0.6 s to prepare in desktop Chromium.
- **Waiting.** Play waits (shown as *loading…*) until at least one track is decoded and the audio context runs;
  WebKit only starts an audio context inside a tap, so the play and record buttons call `engine.unlock()`.

`takeBuffers.ts` decodes a take: on iOS, a take with video is read from its audio track written by AVFoundation
(`exportAudio` → `take-audio.m4a`, also used by export), so a video file is never read into memory; otherwise the
recording itself is decoded with `decodeAudioData` (files over 400 MB are not); the last resort is the 22.05 kHz
analysis WAV. Decoded buffers are cached by file for reopening sketches, up to about ten minutes of mono audio
(~115 MB; least recently used first out): an iOS web view is ended when it uses too much memory, and decoding
again is quick. `videoFollower.ts` keeps the muted video on the frame for the position: it starts and
pauses with playback, follows speed changes, seeks when the picture is more than 0.15 s off (at most once a
second), and parks it while paused. A video that stalls or drops a seek can only delay the picture.

`audioEngine.test.ts` drives the engine with a fake context: placement of tracks on the clock, heard position and
latency, mute without restart, seeks, tracks that finish decoding while playing, waiting for audio, crop stop,
gapless loop passes, stretched buffers, and WebKit's gesture-gated start. `stretch.test.ts` checks pitch, length,
level steadiness and timing. `npm run smoke:playback` checks the same in Chromium by recording every buffer source
the page starts.

## 7. Export (`src/lib/export`)

`prepareExports(ids, kinds)` handles one or many sketches. `kinds` is any of `recording` | `audio` | `notes-audio` | `midi`:

- A rhythm sketch offers `audio` and `midi` only: `rhythmToWav` writes its mix as the take audio
  (`take-audio.wav`), `rhythmToMidi` its hits as `transcription.mid`, both as it plays on the canvas (named
  `Title.wav`, `Title.mid`).
- `midi` and `notes-audio` are rendered from the current notes (edits included) and written into the sketch folder
  (`transcription.mid`, `notes-audio.wav`).
- A sketch with several tracks (or whose only track plays a later take): MIDI gets one MIDI track per track, notes
  moved onto the sketch's timeline; *notes audio* renders the audible tracks; *audio* mixes the audible tracks'
  recordings (each decoded at 44.1 kHz mono with Web Audio, or its analysis audio, placed at its offset, scaled
  down only if the sum would clip) into `take-audio.wav`; the *recording* is the take the sketch view shows.
  `prepare_export` picks whichever of `take-audio.m4a` / `.wav` is newer.
- `audio` is the take's sound on its own. On iOS it comes from the native `exportAudio` command (`take-audio.m4a`).
  Elsewhere it is decoded with Web Audio at full quality (`take-audio.wav`), falling back to the analysis WAV.
- Rust's `prepare_export(id, baseName, kinds)` then hard-links the chosen files into `exports/` under friendly
  names (`Title.mov`, `Title (audio).m4a`, `Title (notes).wav`, `Title.mid`) and reports kinds it could not find.
- `deliverExports` hands the files to the iOS share sheet, a desktop folder picker (with name de-duplication), or
  browser downloads.

## 8. Apple Watch link (`src-tauri/src/watch_link`, `plugins/tauri-plugin-watch-link`, `src/lib/watch`, `watch-app/`)

A second way in for recordings: the Watch app records AAC audio and sends it to one paired device
running Earbud. The protocol comes from Woods Whisper (5-digit pairing code → receiver name, stable
device id and secret); `watch-app/README.md` specifies it.

```
Watch (watch-app/EarbudWatch + Packages/EarbudLink)
   │ Wi-Fi (TCP 50720)          │ Bluetooth LE            │ WatchConnectivity
   ▼                            ▼                         ▼
src-tauri/src/watch_link    tauri-plugin-watch-link (Swift, iOS only)
 server.rs (std::net)        BluetoothReceiver · PhoneSessionLink
   │                            │                         │
   └──────────► library/inbox/<id>.m4a + <id>.json ◄──────┘
                         │ WatchLink::import_inbox
                         ▼
                Library::import_recording → sketch (capture backend "apple-watch")
                         │ "watch-link" event / import_watch_inbox
                         ▼
                src/lib/watch/receiver.svelte.ts → AppState.addReceived → processing queue
```

- **Identity** (name, device id, secret, paired watches) lives in Rust (`library/watch-link.json`). The
  iOS plugin is (re)started with it whenever it changes, so every transport answers with the same name and
  id and checks the same secret.
- **The inbox** decouples transports from the library: Swift writes files, Rust imports them. A sidecar
  written last marks an entry complete. The sketch id is the recording's UUID, so duplicates collapse.
- **Transcription** of Watch recordings goes through the usual queue. On iOS the native extractor
  (AVAssetReader) decodes the `.m4a`; elsewhere, or if that fails, the webview's decoder does.
- `WatchLinkClient` (`src/lib/watch/types.ts`) is the seam for tests: `receiver.test.ts` drives the
  receiver with a fake client. The Rust tests run pairing and transfers over real sockets and decode the
  same JSON fixtures as the Swift package's tests.

## Platform isolation

| Concern | iOS | Desktop | Browser (dev) |
| --- | --- | --- | --- |
| Capture | Swift plugin | MediaRecorder | MediaRecorder |
| Analysis audio | AVAssetReader | Web Audio decode | Web Audio decode |
| Storage | Rust + SQLite | Rust + SQLite | in memory |
| Share/export | `UIActivityViewController` | folder picker + copy | download |
| Transcription | Basic Pitch (worker, WebGL) | same | same |

Everything platform-specific sits behind `CaptureEngine`, `SketchLibrary` or `src/lib/platform/tauri.ts`.

## Future: visual key and finger tracking

`src/lib/vision/types.ts` defines `VisualAnalysisEngine` (video → `KeyboardObservation[]`) and `FusionEngine`
(audio notes + observations → notes with hand/finger). On iOS the plan is a native `analyzeVideo` command that
reads the saved `.mov` with `AVAssetReader`, runs Apple Vision (`VNDetectHumanHandPoseRequest` plus keyboard
geometry) on-device, and writes a compact JSON result next to the recording. This follows the same pattern as
`extractAnalysisAudio`. Because the original video is kept untouched and every transcription records its engine,
fused results can be added later and compared with audio-only ones. The 720p capture preset leaves enough
resolution for hand pose while keeping files small.

## Future: cloud processing

A remote engine would be another `TranscriptionEngine` that uploads `analysis.wav` (small: ~2.6 MB/min) and
returns `PianoNote[]`. Because results record `engine`/`version`/`params`, local and remote transcriptions can
coexist. Nothing in the capture or storage path assumes a network.

## Ask mode (`src/lib/ai`, `src/lib/state/ask.svelte.ts`)

The one feature that uses the network. `providers.ts` calls Anthropic's Messages API or OpenAI's Chat Completions
with `fetch` and the user's key (kept in local storage under `earbud.ai.v1`, never logged), and lists models to
check a key. `answer.ts` holds the system prompt and splits an answer into Markdown and pictures (`keyboard`,
`fretboard` and `abc` fenced blocks, drawn by `PianoDiagram`, `GuitarDiagram` and `ScoreView`). `played.ts` writes a
take (from `ChordFollower` and the JIT-MPE tracker, as in Chord mode) as text for the model. The conversation lives in
memory (`askState`).
