<script lang="ts">
  /**
   * Accompaniment mode: record a short melody (after a bar of count-in, with a click if wanted) or take one from
   * a sketch; then choose which hand played it, the accompaniment's style, the chords and how often they change.
   * The score shows the melody, the chord symbols and the accompaniment on a grand staff; it plays, and it can be
   * saved to the open notebook as a sketch.
   */
  import { onDestroy } from 'svelte';
  import { app } from '../../state/app.svelte';
  import { LiveInput } from '../../practice/liveInput';
  import { ClickTrack } from '../../practice/click';
  import { arrange, arrangementAbc, arrangementNotes, chordMarks, type MelodyHand } from '../../practice/arrange';
  import { STYLES, type AccompanimentStyle } from '../../music/accompany';
  import { PALETTES, chordSymbol, type Palette } from '../../music/harmony';
  import { keyName, type Key } from '../../music/key';
  import { detectTempo } from '../../music/tempo';
  import { NoteSynth } from '../../music/synth';
  import { resample } from '../../audio/resample';
  import { encodeWav16 } from '../../audio/wav';
  import { routeOutput } from '../../audio/devices';
  import { getTranscriptionEngine, type PianoNote } from '../../transcription';
  import { errorMessage } from '../../platform/tauri';
  import Icon from '../Icon.svelte';
  import Sheet from '../Sheet.svelte';
  import ScoreView from './ScoreView.svelte';

  const STORE = 'earbud.practice.accompaniment.v1';
  const MAX_SECONDS = 60;

  interface Prefs {
    bpm: number;
    beats: number;
    click: boolean;
    hand: MelodyHand;
    style: AccompanimentStyle;
    palette: Palette;
    perBar: 1 | 2;
    grid: 1 | 2;
  }
  const DEFAULTS: Prefs = { bpm: 80, beats: 4, click: true, hand: 'right', style: 'block', palette: 'diatonic', perBar: 1, grid: 2 };
  function loadPrefs(): Prefs {
    try {
      const raw = localStorage.getItem(STORE);
      if (raw) return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Prefs>) };
    } catch {
      // storage unavailable
    }
    return { ...DEFAULTS };
  }
  let prefs = $state<Prefs>(loadPrefs());
  $effect(() => {
    const snapshot = JSON.stringify(prefs);
    try {
      localStorage.setItem(STORE, snapshot);
    } catch {
      // storage unavailable
    }
  });

  type Phase = 'setup' | 'counting' | 'recording' | 'transcribing' | 'result';
  let phase = $state<Phase>('setup');
  let error = $state<string | null>(null);
  let beatShown = $state(0);
  let elapsed = $state(0);
  let level = $state(-120);
  let progress = $state(0);

  /** The melody's transcription, its tempo and its downbeat (seconds into it). */
  let source = $state<{ notes: PianoNote[]; bpm: number; downbeat: number; title: string } | null>(null);
  /** The key chosen ('auto': found from the melody), as `tonic:mode`. */
  let keyChoice = $state('auto');

  let input: LiveInput | null = null;
  let clicks: ClickTrack | null = null;
  let chunks: Float32Array[] = [];
  let downbeatAt = 0;
  let raf = 0;
  let abort: AbortController | null = null;

  const meter = $derived({ beats: prefs.beats });
  const chosenKey = $derived.by((): Key | null => {
    if (keyChoice === 'auto') return null;
    const [tonic, mode] = keyChoice.split(':');
    return { tonic: Number(tonic), mode: mode === 'minor' ? 'minor' : 'major' };
  });
  const styles = $derived(STYLES.filter((s) => s.hands.includes(prefs.hand === 'right' ? 'left' : 'right')));
  $effect(() => {
    if (!styles.some((s) => s.id === prefs.style)) prefs.style = 'block';
  });

  const arrangement = $derived.by(() => {
    if (!source || source.notes.length === 0) return null;
    return arrange(source.notes, {
      bpm: source.bpm,
      downbeat: source.downbeat,
      meter,
      grid: prefs.grid,
      hand: prefs.hand,
      style: prefs.style,
      palette: prefs.palette,
      perBar: prefs.perBar,
      key: chosenKey,
    });
  });

  let scoreWidth = $state(0);
  const barsPerLine = $derived(scoreWidth > 900 ? 4 : scoreWidth > 560 ? 3 : 2);
  const abc = $derived(
    arrangement && source ? arrangementAbc(arrangement, { meter, bpm: source.bpm, hand: prefs.hand, barsPerLine }) : '',
  );
  const marks = $derived(arrangement ? chordMarks(arrangement) : []);

  const KEYS: { value: string; label: string }[] = [];
  for (const mode of ['major', 'minor'] as const) for (let t = 0; t < 12; t++) KEYS.push({ value: `${t}:${mode}`, label: keyName({ tonic: t, mode }) });

  // ------------------------------------------------------------- recording

  function concat(parts: Float32Array[]): Float32Array {
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Float32Array(total);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  async function record() {
    error = null;
    stopPlayback();
    chunks = [];
    const live = new LiveInput({ deviceId: app.settings.audioInput, onChunk: (s) => chunks.push(s), log: (m) => app.logCapture(`[accompaniment] ${m}`) });
    input = live;
    // Made inside the tap (WebKit starts audio only then).
    const started = live.start();
    phase = 'counting';
    beatShown = 0;
    try {
      await started;
    } catch (e) {
      input = null;
      phase = 'setup';
      error = e instanceof DOMException && e.name === 'NotAllowedError' ? 'Earbud needs the microphone to hear your melody. Allow it in the system settings, then try again.' : `Could not start the microphone: ${errorMessage(e)}`;
      return;
    }
    const ctx = live.context!;
    const period = 60 / prefs.bpm;
    const start = ctx.currentTime + 0.2;
    downbeatAt = start + prefs.beats * period;
    clicks = new ClickTrack(ctx, prefs.bpm, prefs.beats, start, true);
    clicks.run();
    const tick = () => {
      if (!input || !clicks) return;
      const now = ctx.currentTime;
      level = input.levelDb;
      const beat = clicks.beatAt(now);
      if (now < downbeatAt) {
        phase = 'counting';
        beatShown = beat < 0 ? 0 : Math.floor(beat) + 1;
      } else {
        if (phase === 'counting') {
          phase = 'recording';
          if (!prefs.click) clicks.setAudible(false);
        }
        elapsed = now - downbeatAt;
        beatShown = Math.floor(beat - prefs.beats);
        if (elapsed > MAX_SECONDS) {
          void stopRecording();
          return;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  function cancelRecording() {
    cancelAnimationFrame(raf);
    clicks?.stop();
    clicks = null;
    input?.stop();
    input = null;
    phase = source ? 'result' : 'setup';
  }

  async function stopRecording() {
    cancelAnimationFrame(raf);
    const live = input;
    if (!live) return;
    const rate = live.sampleRate;
    const startTime = live.startTime ?? downbeatAt - prefs.beats * (60 / prefs.bpm);
    clicks?.stop();
    clicks = null;
    live.stop();
    input = null;
    const samples = concat(chunks);
    chunks = [];
    const downbeat = downbeatAt - startTime;
    if (samples.length / rate < downbeat + 0.5) {
      phase = source ? 'result' : 'setup';
      error = 'That was too short: play a bar or more after the count-in.';
      return;
    }
    phase = 'transcribing';
    progress = 0;
    abort = new AbortController();
    const wav = encodeWav16([resample(samples, rate, 22050)], 22050);
    const url = URL.createObjectURL(new Blob([wav.slice().buffer], { type: 'audio/wav' }));
    try {
      const engine = getTranscriptionEngine('basic-pitch', app.settings.transcription);
      const notes = await engine.transcribe(url, { onProgress: (f) => (progress = f), signal: abort.signal });
      if (notes.length === 0) {
        error = 'No notes were heard. Play closer to the microphone, or a little louder.';
        phase = source ? 'result' : 'setup';
        return;
      }
      source = { notes, bpm: prefs.bpm, downbeat, title: 'Melody' };
      keyChoice = 'auto';
      phase = 'result';
    } catch (e) {
      if (!abort.signal.aborted) error = `Could not transcribe the melody: ${errorMessage(e)}`;
      phase = source ? 'result' : 'setup';
    } finally {
      URL.revokeObjectURL(url);
      abort = null;
    }
  }

  // ------------------------------------------------------------ from a sketch

  let picking = $state(false);
  let showOptions = $state(false);
  const candidates = $derived(
    app.sketches.filter((s) => s.parentId === null && s.kind === 'audio' && s.transcriptionStatus === 'done' && s.status === 'saved'),
  );

  async function useSketch(id: string) {
    picking = false;
    error = null;
    try {
      const detail = await app.library.get(id);
      const notes = detail.transcription?.editedNotes ?? detail.transcription?.originalNotes ?? [];
      if (notes.length === 0) {
        error = 'That sketch has no notes.';
        return;
      }
      const first = Math.min(...notes.map((n) => n.startTime));
      let bpm = detail.tempoBpm;
      let beat = detail.beatMs !== null ? detail.beatMs / 1000 : null;
      if (!bpm || beat === null) {
        const found = detectTempo(notes);
        bpm = found?.bpm ?? prefs.bpm;
        beat = found?.beat ?? first;
      }
      // The beat at or just before the first note is bar 1.
      const period = 60 / bpm;
      const downbeat = beat + Math.floor((first + period / 4 - beat) / period) * period;
      source = { notes, bpm, downbeat, title: detail.title || 'Sketch' };
      keyChoice = 'auto';
      phase = 'result';
    } catch (e) {
      error = `Could not read the sketch: ${errorMessage(e)}`;
    }
  }

  // --------------------------------------------------------------- playback

  let ctx: AudioContext | null = null;
  let synth: NoteSynth | null = null;
  let playing = $state(false);
  let playBar = $state<number | null>(null);
  let parts = $state({ melody: true, accompaniment: true });
  let speed = $state(1);
  let playRaf = 0;

  function stopPlayback() {
    cancelAnimationFrame(playRaf);
    synth?.stop();
    playing = false;
    playBar = null;
  }

  function togglePlay() {
    if (playing) {
      stopPlayback();
      return;
    }
    const a = arrangement;
    if (!a || !source) return;
    if (!ctx || ctx.state === 'closed') {
      ctx = routeOutput(new (window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)({ latencyHint: 'playback' }));
      const shared = ctx;
      synth = new NoteSynth({ context: () => shared });
    }
    synth!.unlock();
    const notes = arrangementNotes(a, source.bpm, parts);
    if (notes.length === 0) return;
    synth!.setNotes(notes);
    const start = ctx.currentTime + 0.12;
    const rate = speed;
    synth!.cue({ position: 0, time: start, rate, until: null });
    playing = true;
    const barSeconds = (prefs.beats * 60) / source.bpm;
    const end = a.bars * barSeconds;
    const step = () => {
      if (!ctx || !synth) return;
      synth.pump();
      const position = (ctx.currentTime - start) * rate;
      if (position >= end + 0.3) {
        stopPlayback();
        return;
      }
      playBar = position < 0 ? 0 : Math.min(a.bars - 1, Math.floor(position / barSeconds));
      playRaf = requestAnimationFrame(step);
    };
    playRaf = requestAnimationFrame(step);
  }

  $effect(() => {
    // Changing what is arranged stops what plays.
    void arrangement;
    void parts.melody;
    void parts.accompaniment;
    stopPlayback();
  });

  async function save() {
    const a = arrangement;
    if (!a || !source) return;
    const notes = arrangementNotes(a, source.bpm, { melody: true, accompaniment: true });
    const progression = marks.map((m) => m.symbol).slice(0, 6).join(' – ');
    await app.savePracticeSketch(notes, `${STYLES.find((s) => s.id === prefs.style)?.label ?? 'Accompaniment'}: ${progression}`, {
      mode: 'accompaniment',
      hand: prefs.hand,
      style: prefs.style,
      palette: prefs.palette,
      perBar: prefs.perBar,
      key: keyName(a.key),
      chords: marks.map((m) => m.symbol),
    }, source.bpm);
  }

  onDestroy(() => {
    cancelAnimationFrame(raf);
    abort?.abort();
    clicks?.stop();
    input?.stop();
    stopPlayback();
    synth?.dispose();
    void ctx?.close().catch(() => {});
  });

  const levelWidth = $derived(Math.max(0, Math.min(100, ((level + 60) / 60) * 100)));
</script>

<div class="mode-view">
  <header class="bar">
    <button class="icon-button" onclick={() => app.back()} aria-label="Back"><Icon name="back" /></button>
    <h1 class="serif">Accompaniment</h1>
    <span class="spacer"></span>
    {#if phase === 'result'}
      <button class="pill-button" onclick={() => { stopPlayback(); phase = 'setup'; }}><Icon name="mic" size={18} /> New melody</button>
    {/if}
  </header>

  <main class="body">
    {#if error}
      <p class="error" role="alert">{error}</p>
    {/if}

    {#if phase === 'setup'}
      <section class="panel">
        <h2>Record a short melody</h2>
        <p class="hint">A bar of count-in, then play. Stop when you are done (at most a minute).</p>
        <div class="controls">
          <div class="control">
            <span class="label">Tempo</span>
            <div class="stepper">
              <button class="icon-button" aria-label="Slower" onclick={() => (prefs.bpm = Math.max(40, prefs.bpm - 4))}><Icon name="minus" size={18} /></button>
              <span class="tabular value">{prefs.bpm}</span>
              <button class="icon-button" aria-label="Faster" onclick={() => (prefs.bpm = Math.min(200, prefs.bpm + 4))}><Icon name="plus" size={18} /></button>
            </div>
          </div>
          <div class="control">
            <span class="label">Time</span>
            <div class="segmented" role="group" aria-label="Time signature">
              {#each [4, 3, 2] as b}
                <button aria-pressed={prefs.beats === b} onclick={() => (prefs.beats = b)}>{b}/4</button>
              {/each}
            </div>
          </div>
          <label class="control check">
            <input type="checkbox" bind:checked={prefs.click} />
            <span>Click while I play</span>
          </label>
        </div>
        <button class="record-button" onclick={record} aria-label="Record a melody">
          <Icon name="record" size={34} />
        </button>
        {#if candidates.length > 0}
          <button class="pill-button" onclick={() => (picking = true)}><Icon name="open" size={18} /> Use a sketch instead</button>
        {/if}
      </section>
    {:else if phase === 'counting' || phase === 'recording'}
      <section class="panel live" aria-live="polite">
        {#if phase === 'counting'}
          <div class="big tabular">{beatShown || '…'}</div>
          <p class="hint">Count-in: {prefs.beats} beats at {prefs.bpm}</p>
        {:else}
          <div class="big tabular">{Math.floor(beatShown / prefs.beats) + 1}<span class="beat">.{(beatShown % prefs.beats) + 1}</span></div>
          <p class="hint">Bar and beat · {Math.floor(elapsed)} s</p>
        {/if}
        <div class="meter" aria-hidden="true"><div class="meter-fill" style:width="{levelWidth}%"></div></div>
        <div class="row">
          {#if phase === 'recording'}
            <button class="pill-button primary" onclick={stopRecording}><Icon name="stop" size={18} /> Done</button>
          {/if}
          <button class="pill-button" onclick={cancelRecording}>Cancel</button>
        </div>
      </section>
    {:else if phase === 'transcribing'}
      <section class="panel live">
        <p class="hint">Listening to the melody…</p>
        <div class="meter"><div class="meter-fill" style:width="{Math.round(progress * 100)}%"></div></div>
        <button class="pill-button" onclick={() => abort?.abort()}>Cancel</button>
      </section>
    {:else if phase === 'result' && arrangement && source}
      <section class="choices">
        <div class="segmented" role="group" aria-label="Melody played with">
          <button aria-pressed={prefs.hand === 'right'} onclick={() => (prefs.hand = 'right')}>Right-hand melody</button>
          <button aria-pressed={prefs.hand === 'left'} onclick={() => (prefs.hand = 'left')}>Left-hand melody</button>
        </div>
        <button class="pill-button options-button" onclick={() => (showOptions = true)}>
          <Icon name="settings" size={18} /> {PALETTES.find((p) => p.id === prefs.palette)?.label} · {keyName(arrangement.key)}
        </button>
      </section>
      <div class="chips" role="group" aria-label="Accompaniment style ({prefs.hand === 'right' ? 'left' : 'right'} hand)">
        {#each styles as s (s.id)}
          <button class="style-chip" aria-pressed={prefs.style === s.id} title={s.description} onclick={() => (prefs.style = s.id)}>{s.label}</button>
        {/each}
      </div>

      <section class="progression" aria-label="Chords">
        {#each arrangement.spans as span, i (i)}
          {#if i === 0 || chordSymbol(span.chord, arrangement.key) !== chordSymbol(arrangement.spans[i - 1].chord, arrangement.key)}
            <span class="chord-pill"><b>{chordSymbol(span.chord, arrangement.key)}</b> <span class="numeral">{span.chord.numeral}</span></span>
          {/if}
        {/each}
      </section>

      <section class="score-card" bind:clientWidth={scoreWidth}>
        <ScoreView {abc} highlightBar={playBar} label="Melody with chords and accompaniment" />
      </section>
    {/if}
  </main>

  {#if phase === 'result' && arrangement}
    <footer class="transport">
      <button class="play" onclick={togglePlay} aria-label={playing ? 'Stop' : 'Play'}>
        <Icon name={playing ? 'stop' : 'play'} size={26} />
      </button>
      <div class="segmented" role="group" aria-label="What plays">
        <button aria-pressed={parts.melody} onclick={() => (parts = { ...parts, melody: !parts.melody })}>Melody</button>
        <button aria-pressed={parts.accompaniment} onclick={() => (parts = { ...parts, accompaniment: !parts.accompaniment })}>Accompaniment</button>
      </div>
      <div class="segmented" role="group" aria-label="Speed">
        {#each [1, 0.75, 0.5] as r}
          <button aria-pressed={speed === r} onclick={() => { speed = r; stopPlayback(); }}>{r === 1 ? '1×' : `${r}×`}</button>
        {/each}
      </div>
      <span class="spacer"></span>
      <button class="pill-button" onclick={save} disabled={!app.notebook}><Icon name="plus" size={18} /> Save to notebook</button>
    </footer>
  {/if}
</div>

{#if showOptions && arrangement}
  <Sheet title="Chords and rhythm" onclose={() => (showOptions = false)}>
    <div class="sheet-options">
      <div class="control">
        <span class="label">Chords</span>
        <div class="options">
          {#each PALETTES as p (p.id)}
            <button class="option" aria-pressed={prefs.palette === p.id} onclick={() => (prefs.palette = p.id)}>
              <b>{p.label}</b><span>{p.description}</span>
            </button>
          {/each}
        </div>
      </div>
      <div class="control">
        <span class="label">Chord changes</span>
        <div class="segmented" role="group" aria-label="Chord changes">
          <button aria-pressed={prefs.perBar === 1} onclick={() => (prefs.perBar = 1)}>Each bar</button>
          <button aria-pressed={prefs.perBar === 2} disabled={prefs.beats === 3} onclick={() => (prefs.perBar = 2)}>Twice a bar</button>
        </div>
      </div>
      <label class="control">
        <span class="label">Key</span>
        <select bind:value={keyChoice}>
          <option value="auto">Found from the melody: {keyName(arrangement.key)}{arrangement.keyFound ? '' : ' (a guess)'}</option>
          {#each KEYS as k (k.value)}
            <option value={k.value}>{k.label}</option>
          {/each}
        </select>
      </label>
      <div class="control">
        <span class="label">Melody rhythm</span>
        <div class="segmented" role="group" aria-label="Rhythm grid">
          <button aria-pressed={prefs.grid === 2} onclick={() => (prefs.grid = 2)}>Eighths</button>
          <button aria-pressed={prefs.grid === 1} onclick={() => (prefs.grid = 1)}>Sixteenths</button>
        </div>
      </div>
    </div>
  </Sheet>
{/if}

{#if picking}
  <Sheet title="Use a sketch" onclose={() => (picking = false)}>
    <ul class="pick">
      {#each candidates as s (s.id)}
        <li>
          <button onclick={() => useSketch(s.id)}>
            <span class="pick-title">{s.title || 'Untitled sketch'}</span>
            <span class="pick-meta">{app.notebooks.find((n) => n.id === s.notebookId)?.title ?? ''}{s.tempoBpm ? ` · ♩ ${Math.round(s.tempoBpm)}` : ''}</span>
          </button>
        </li>
      {/each}
    </ul>
  </Sheet>
{/if}

<style>
  .mode-view {
    position: fixed;
    inset: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: calc(var(--safe-top) + 8px) calc(var(--safe-right) + 10px) 8px calc(var(--safe-left) + 6px);
    border-bottom: 1px solid var(--rule);
  }
  h1 {
    margin: 0;
    font-size: 1.35rem;
    font-weight: 700;
  }
  .spacer {
    flex: 1;
  }
  .body {
    flex: 1;
    overflow-y: auto;
    padding: 16px calc(var(--safe-right) + 16px) 24px calc(var(--safe-left) + 16px);
    display: grid;
    align-content: start;
    gap: 14px;
  }
  .panel {
    display: grid;
    justify-items: center;
    gap: 14px;
    max-width: 560px;
    width: 100%;
    margin: 24px auto 0;
    padding: 22px 18px;
    border: 1px solid var(--rule);
    border-radius: var(--radius);
    background: var(--paper-raised);
    text-align: center;
  }
  h2 {
    margin: 0;
    font-size: 1.15rem;
  }
  .hint {
    margin: 0;
    color: var(--ink-3);
    font-size: 0.9rem;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 14px 20px;
  }
  .control {
    display: grid;
    gap: 6px;
    justify-items: start;
  }
  .control.check {
    display: flex;
    align-items: center;
    gap: 8px;
    align-self: end;
    min-height: 38px;
  }
  .label {
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .stepper {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .value {
    min-width: 3ch;
    text-align: center;
    font-size: 1.15rem;
    font-weight: 600;
  }
  .record-button {
    display: grid;
    place-items: center;
    width: 84px;
    height: 84px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--accent-ink);
    box-shadow: var(--shadow);
  }
  .live .big {
    font-size: 4rem;
    font-weight: 700;
    line-height: 1;
  }
  .beat {
    font-size: 2rem;
    color: var(--ink-3);
  }
  .meter {
    width: min(320px, 100%);
    height: 8px;
    border-radius: 4px;
    background: var(--paper-sunk);
    overflow: hidden;
  }
  .meter-fill {
    height: 100%;
    background: var(--ok);
    transition: width 80ms linear;
  }
  .row {
    display: flex;
    gap: 10px;
  }
  .error {
    margin: 0;
    padding: 10px 14px;
    border-radius: var(--radius-sm);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .choices {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 10px;
    align-items: center;
  }
  .options-button {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chips {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    margin: 0 calc(-16px - var(--safe-right)) 0 calc(-16px - var(--safe-left));
    padding: 2px calc(16px + var(--safe-right)) 4px calc(16px + var(--safe-left));
    scrollbar-width: none;
  }
  .chips::-webkit-scrollbar {
    display: none;
  }
  .style-chip {
    flex: none;
    padding: 7px 12px;
    border-radius: 999px;
    border: 1px solid var(--rule-strong);
    font-size: 0.88rem;
    white-space: nowrap;
  }
  .sheet-options {
    display: grid;
    gap: 18px;
  }
  .options {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 6px;
    width: 100%;
  }
  .option {
    display: grid;
    gap: 2px;
    padding: 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--rule);
    text-align: left;
  }
  .option span {
    font-size: 0.8rem;
    color: var(--ink-3);
  }
  .option[aria-pressed='true'] {
    border-color: var(--ink);
    background: var(--paper-sunk);
  }
  .style-chip[aria-pressed='true'] {
    background: var(--ink);
    border-color: var(--ink);
    color: var(--paper);
  }
  select {
    min-height: 36px;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--rule-strong);
    background: var(--paper-raised);
    color: var(--ink);
    font: inherit;
    font-size: 0.9rem;
  }
  .progression {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chord-pill {
    padding: 4px 10px;
    border-radius: 999px;
    background: var(--paper-sunk);
    color: var(--chord);
    font-size: 0.95rem;
  }
  .numeral {
    color: var(--ink-3);
    font-size: 0.8rem;
  }
  .score-card {
    padding: 8px 4px;
    border: 1px solid var(--rule);
    border-radius: var(--radius);
    background: var(--paper-raised);
    min-width: 0;
  }
  .transport {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    padding: 10px calc(var(--safe-right) + 14px) calc(var(--safe-bottom) + 10px) calc(var(--safe-left) + 14px);
    border-top: 1px solid var(--rule);
    background: var(--paper-raised);
  }
  .play {
    display: grid;
    place-items: center;
    width: 52px;
    height: 52px;
    border-radius: 50%;
    background: var(--ink);
    color: var(--paper);
  }
  .pick {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 4px;
  }
  .pick button {
    display: grid;
    width: 100%;
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    text-align: left;
  }
  .pick button:hover {
    background: var(--paper-sunk);
  }
  .pick-title {
    font-weight: 600;
  }
  .pick-meta {
    font-size: 0.85rem;
    color: var(--ink-3);
  }
</style>
