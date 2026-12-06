<script lang="ts">
  /**
   * Chord mode: JIT-MPE listens, and the chord being played is named, large, in the middle: its symbol, its name
   * in words, its inversion, its numeral in the key, other names for the same keys, and the keys themselves. It
   * stays until another chord is played. *Possible chords* also names two keys and keys that are no chord, and
   * lists the chords the keys could become with one or two more notes (tap one to see its keys outlined). The
   * score shows the last chords played, a bar each; the keyboard shows the chord's keys with fingers per hand.
   */
  import { onDestroy, untrack } from 'svelte';
  import { app } from '../../state/app.svelte';
  import { LiveMpe, trackerFrame, type LiveFrame } from '../../mpe/live';
  import { NoteTracker } from '../../mpe/tracker';
  import { ChordFollower, placeMissing, type ChordModeState } from '../../practice/chordMode';
  import { chordLabel, chordNumeral, chordWords, inversionOf, missingWords } from '../../music/chordId';
  import { fingerChord } from '../../music/fingering';
  import { keyName, noteNamesFor, type Key } from '../../music/key';
  import { noteName } from '../../music/notes';
  import { errorMessage } from '../../platform/tauri';
  import Icon from '../Icon.svelte';
  import MetronomeButton from '../MetronomeButton.svelte';
  import Sheet from '../Sheet.svelte';
  import ScoreView from './ScoreView.svelte';
  import FingerKeyboard from './FingerKeyboard.svelte';

  const STORE = 'earbud.practice.chords.v1';
  interface Prefs {
    possible: boolean;
    key: string;
    split: number;
  }
  const DEFAULTS: Prefs = { possible: false, key: 'auto', split: 60 };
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

  function keyOf(value: string): Key | null {
    if (value === 'auto') return null;
    const [tonic, mode] = value.split(':');
    return { tonic: Number(tonic), mode: mode === 'minor' ? 'minor' : 'major' };
  }

  let viewWidth = $state(0);
  let scoreWidth = $state(0);
  const follower = new ChordFollower();
  let tracker = new NoteTracker();
  let live: LiveMpe | null = null;
  let raf = 0;
  let modelReady = false;
  /** The audio clock at the last update (the history is drawn again from there when a setting changes). */
  let lastNow = 0;

  let status = $state<'idle' | 'starting' | 'loading' | 'listening'>('idle');
  let problem = $state<string | null>(null);
  let overloaded = $state(false);
  let chordState = $state<ChordModeState | null>(null);
  let showSettings = $state(false);
  let level = $state(-120);
  /** The possible chord picked (its index in the list), or null for none. */
  let picked = $state<number | null>(0);

  $effect(() => {
    follower.setOptions({ possible: prefs.possible, key: keyOf(prefs.key), split: prefs.split, historyShown: scoreWidth > 700 ? 8 : 4 });
    // Draw the history again with the new key and split, also when not listening.
    untrack(() => {
      if (chordState) chordState = follower.update(live?.context?.currentTime ?? lastNow);
    });
  });

  function onFrames(frames: LiveFrame[]) {
    if (!live) return;
    for (const f of frames) {
      for (const e of tracker.push(trackerFrame(f))) {
        const at = live.clockTime(e.type === 'on' ? e.note.start : (e.note.end ?? f.time));
        if (at === null) continue;
        if (e.type === 'on') follower.noteOn(e.note.pitch, at);
        else follower.noteOff(e.note.pitch, at);
      }
    }
  }

  async function start() {
    problem = null;
    overloaded = false;
    status = 'starting';
    modelReady = false;
    tracker = new NoteTracker();
    const mpe = new LiveMpe({
      deviceId: app.settings.audioInput,
      onFrames,
      onReady: (ms) => {
        app.logCapture(`[chords] pitch model ready (${ms.toFixed(1)} ms per 20 ms frame)`);
        modelReady = true;
        if (status === 'loading') begin();
      },
      onError: (message) => {
        problem = `The pitch model stopped: ${message}`;
        stop();
      },
      onLoad: (load, skipped) => {
        if (skipped > 0 || load > 0.95) overloaded = true;
      },
      log: (m) => app.logCapture(`[chords] ${m}`),
    });
    live = mpe;
    try {
      // Inside the tap: the audio context starts here.
      await mpe.start();
    } catch (e) {
      live = null;
      status = 'idle';
      problem =
        e instanceof DOMException && e.name === 'NotAllowedError'
          ? 'Earbud needs the microphone to hear you. Allow it in the system settings, then try again.'
          : `Could not start listening: ${errorMessage(e)}`;
      return;
    }
    if (modelReady) begin();
    else status = 'loading';
  }

  function begin() {
    if (!live?.context) return;
    status = 'listening';
    const tick = () => {
      if (!live || !live.context) return;
      level = live.levelDb;
      lastNow = live.context.currentTime;
      chordState = follower.update(lastNow);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  function stop() {
    cancelAnimationFrame(raf);
    live?.stop();
    live = null;
    status = 'idle';
  }

  function toggle() {
    if (status === 'idle') void start();
    else stop();
  }

  function clear() {
    follower.reset();
    chordState = null;
  }

  onDestroy(stop);

  const KEYS: { value: string; label: string }[] = [];
  for (const mode of ['major', 'minor'] as const) for (let t = 0; t < 12; t++) KEYS.push({ value: `${t}:${mode}`, label: keyName({ tonic: t, mode }) });

  const shown = $derived(chordState?.shown ?? null);
  const reading = $derived(shown?.reading ?? null);
  const key = $derived(chordState?.key ?? null);
  const names = $derived(noteNamesFor(key));
  const spelled = (p: number) => `${names[((p % 12) + 12) % 12]}${Math.floor(p / 12) - 1}`;

  // A new chord picks its likeliest possible chord again.
  let pickedFor: unknown = null;
  $effect(() => {
    if (shown !== pickedFor) {
      pickedFor = shown;
      picked = 0;
    }
  });

  const possible = $derived(prefs.possible && reading ? reading.possible : []);
  const ghost = $derived(reading && picked !== null && possible[picked] ? placeMissing(reading.pitches, possible[picked].missing) : []);

  const play = $derived.by(() => {
    if (!reading) return [];
    const left = reading.pitches.filter((p) => p < prefs.split);
    const right = reading.pitches.filter((p) => p >= prefs.split);
    const lf = fingerChord(left, 'left').fingers;
    const rf = fingerChord(right, 'right').fingers;
    return [...left.map((pitch, i) => ({ pitch, finger: lf[i] ?? 0 })), ...right.map((pitch, i) => ({ pitch, finger: rf[i] ?? 0 }))];
  });

  /** The keyboard: two and a half octaves on a phone, four wider, centred on the chord's keys (from a C or an F). */
  const keyboardRange = $derived.by((): [number, number] => {
    const span = viewWidth > 640 ? 48 : 30;
    const keys = [...(reading?.pitches ?? []), ...ghost];
    if (keys.length === 0) return viewWidth > 640 ? [36, 84] : [48, 77];
    const low = Math.min(...keys);
    const high = Math.max(...keys);
    let from = Math.min(Math.round((low + high) / 2 - span / 2), low - 1);
    if (from + span < high + 1) from = high + 1 - span;
    while (from % 12 !== 0 && from % 12 !== 5) from--;
    from = Math.max(21, from);
    return [from, Math.min(108, Math.max(from + span, high + 1))];
  });

  const labels = $derived.by(() => {
    if (!reading?.chord) return [] as string[];
    const c = reading.chord;
    const out: string[] = [];
    if (key && (chordState?.keyFound || prefs.key !== 'auto')) out.push(`${chordNumeral(c, key)} in ${keyName(key)}`);
    if (c.quality !== '5') out.push(inversionOf(c, key));
    if (c.omitsFifth) out.push('no fifth');
    for (const other of reading.also.slice(0, 2)) out.push(`also ${chordLabel(other, key)}`);
    return out;
  });
  const levelWidth = $derived(Math.max(0, Math.min(100, ((level + 60) / 60) * 100)));
</script>

<div class="mode-view" bind:clientWidth={viewWidth}>
  <header class="bar">
    <button class="icon-button" onclick={() => app.back()} aria-label="Back"><Icon name="back" /></button>
    <h1 class="serif">Chords</h1>
    <span class="spacer"></span>
    <button class="toggle" aria-pressed={prefs.possible} onclick={() => (prefs.possible = !prefs.possible)}>
      <span class="switch" aria-hidden="true"><span class="knob"></span></span>
      Possible chords
    </button>
    <MetronomeButton />
    <button class="icon-button" onclick={() => (showSettings = true)} aria-label="Key and hands"><Icon name="settings" /></button>
  </header>

  <main class="body">
    {#if problem}
      <p class="error" role="alert">{problem}</p>
    {/if}

    <section class="display" aria-live="polite">
      {#if reading?.chord}
        <div class="symbol serif">{chordLabel(reading.chord, key)}</div>
        <div class="words">{chordWords(reading.chord, key)}</div>
      {:else if reading}
        <div class="symbol serif keys-only">{reading.pcs.map((pc) => names[pc]).join('–')}</div>
        <div class="words">
          {#if reading.interval}
            {reading.interval}
          {:else if reading.closest}
            not a named chord · closest: {chordLabel(reading.closest, key)} (with {reading.closest.extra.map((pc) => names[pc]).join(', ')})
          {:else}
            not a named chord
          {/if}
        </div>
      {:else}
        <div class="symbol serif dim">—</div>
        <div class="words">{status === 'idle' ? 'Start, then play a chord.' : 'Play a chord.'}</div>
      {/if}
      {#if labels.length}
        <div class="labels">
          {#each labels as l (l)}
            <span class="chip">{l}</span>
          {/each}
        </div>
      {/if}
      {#if reading}
        <div class="keys-line">{reading.pitches.map(spelled).join(' ')}</div>
      {/if}
      {#if !chordState?.keyFound && prefs.key === 'auto' && chordState?.history.length}
        <div class="key-note">Finding the key…</div>
      {:else if key && chordState?.keyFound}
        <div class="key-note">Key: {keyName(key)}</div>
      {/if}
    </section>

    {#if prefs.possible && reading}
      <section class="possible" aria-label="Possible chords">
        <span class="label">{reading.chord ? 'Could become' : 'Could be part of'}</span>
        {#if possible.length}
          <div class="options">
            {#each possible as p, i (`${p.root}:${p.quality}:${p.bass}`)}
              <button class="option" aria-pressed={picked === i} onclick={() => (picked = picked === i ? null : i)}>
                <b>{chordLabel(p, key)}</b>
                <span>{missingWords(p, key)}</span>
              </button>
            {/each}
          </div>
        {:else}
          <span class="hint">No chord with one or two more notes.</span>
        {/if}
      </section>
    {/if}

    <section class="score-card" bind:clientWidth={scoreWidth}>
      <ScoreView
        abc={chordState?.abc ?? ''}
        highlightBar={chordState?.history.length ? Math.min(chordState.history.length, scoreWidth > 700 ? 8 : 4) - 1 : null}
        placeholder="The chords you play appear here, a bar each."
        label="The last chords played"
      />
    </section>

    {#if overloaded}
      <p class="hint">This device is not keeping up with the pitch model, so some sound was skipped.</p>
    {/if}
  </main>

  <footer class="bottom">
    <FingerKeyboard low={keyboardRange[0]} high={keyboardRange[1]} {play} heard={chordState?.sounding ?? []} {ghost} label="The chord's keys, with finger numbers" />
    <div class="transport">
      <button class="listen" class:on={status !== 'idle'} onclick={toggle} aria-label={status === 'idle' ? 'Start listening' : 'Stop listening'}>
        <Icon name={status === 'idle' ? 'mic' : 'stop'} size={24} />
      </button>
      <span class="status">
        {status === 'idle' ? 'Not listening' : status === 'starting' ? 'Starting…' : status === 'loading' ? 'Loading the pitch model…' : 'Listening'}
      </span>
      {#if status !== 'idle'}
        <div class="meter" aria-hidden="true"><div class="meter-fill" style:width="{levelWidth}%"></div></div>
      {/if}
      <span class="spacer"></span>
      {#if chordState?.history.length}
        <button class="pill-button" onclick={clear}>Clear</button>
      {/if}
    </div>
  </footer>
</div>

{#if showSettings}
  <Sheet title="Key and hands" onclose={() => (showSettings = false)}>
    <div class="settings">
      <label class="field">
        <span class="label">Key (for the numerals)</span>
        <select bind:value={prefs.key}>
          <option value="auto">Find it from what I play</option>
          {#each KEYS as k (k.value)}
            <option value={k.value}>{k.label}</option>
          {/each}
        </select>
      </label>
      <div class="field">
        <span class="label">Hands split at</span>
        <div class="stepper">
          <button class="icon-button" aria-label="Lower" onclick={() => (prefs.split = Math.max(48, prefs.split - 1))}><Icon name="minus" size={18} /></button>
          <span class="tabular value">{noteName(prefs.split, true)}</span>
          <button class="icon-button" aria-label="Higher" onclick={() => (prefs.split = Math.min(72, prefs.split + 1))}><Icon name="plus" size={18} /></button>
        </div>
        <span class="hint">Keys from here up go on the treble staff and are fingered with the right hand.</span>
      </div>
    </div>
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
    padding: calc(var(--safe-top) + 8px) calc(var(--safe-right) + 8px) 8px calc(var(--safe-left) + 6px);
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
  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border-radius: 999px;
    font-size: 0.88rem;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .switch {
    position: relative;
    width: 32px;
    height: 18px;
    border-radius: 9px;
    background: var(--rule-strong);
    transition: background 120ms ease;
  }
  .knob {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--paper-raised);
    transition: transform 120ms ease;
  }
  .toggle[aria-pressed='true'] {
    color: var(--ink);
  }
  .toggle[aria-pressed='true'] .switch {
    background: var(--chord);
  }
  .toggle[aria-pressed='true'] .knob {
    transform: translateX(14px);
  }
  .body {
    flex: 1;
    overflow-y: auto;
    padding: 14px calc(var(--safe-right) + 16px) 14px calc(var(--safe-left) + 16px);
    display: grid;
    align-content: start;
    gap: 12px;
  }
  .display {
    display: grid;
    justify-items: center;
    gap: 8px;
    padding: 22px 12px 18px;
    text-align: center;
  }
  .symbol {
    font-size: clamp(4.2rem, 20vw, 8rem);
    font-weight: 700;
    line-height: 1;
    color: var(--chord);
    overflow-wrap: anywhere;
  }
  .symbol.keys-only {
    font-size: clamp(2.6rem, 12vw, 5rem);
    color: var(--ink-2);
  }
  .symbol.dim {
    color: var(--ink-3);
  }
  .words {
    font-size: 1.15rem;
    color: var(--ink-2);
  }
  .labels {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
  }
  .labels .chip {
    font-size: 0.85rem;
    padding: 3px 10px;
  }
  .keys-line {
    color: var(--ink-3);
    font-size: 0.95rem;
    letter-spacing: 0.02em;
  }
  .key-note {
    color: var(--ink-3);
    font-size: 0.8rem;
  }
  .possible {
    display: grid;
    gap: 8px;
  }
  .label {
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .options {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
    gap: 6px;
  }
  .option {
    display: grid;
    gap: 2px;
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--rule);
    background: var(--paper-raised);
    text-align: left;
  }
  .option b {
    color: var(--chord);
    font-size: 1.05rem;
  }
  .option span {
    font-size: 0.78rem;
    color: var(--ink-3);
  }
  .option[aria-pressed='true'] {
    border-color: var(--chord);
    border-style: dashed;
    border-width: 2px;
    padding: 7px 9px;
  }
  .score-card {
    padding: 6px 4px;
    border: 1px solid var(--rule);
    border-radius: var(--radius);
    background: var(--paper-raised);
    min-width: 0;
  }
  .error {
    margin: 0;
    padding: 10px 14px;
    border-radius: var(--radius-sm);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .hint {
    margin: 0;
    color: var(--ink-3);
    font-size: 0.85rem;
  }
  .bottom {
    border-top: 1px solid var(--rule);
    background: var(--paper-raised);
    padding: 8px calc(var(--safe-right) + 8px) calc(var(--safe-bottom) + 8px) calc(var(--safe-left) + 8px);
  }
  .transport {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 8px;
  }
  .listen {
    display: grid;
    place-items: center;
    width: 50px;
    height: 50px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--accent-ink);
    flex: none;
  }
  .listen.on {
    background: var(--ink);
    color: var(--paper);
  }
  .status {
    font-size: 0.9rem;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .meter {
    width: 80px;
    height: 6px;
    border-radius: 3px;
    background: var(--paper-sunk);
    overflow: hidden;
  }
  .meter-fill {
    height: 100%;
    background: var(--ok);
  }
  .settings {
    display: grid;
    gap: 18px;
  }
  .field {
    display: grid;
    gap: 8px;
  }
  .stepper {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .value {
    min-width: 4ch;
    text-align: center;
    font-weight: 600;
  }
  select {
    min-height: 40px;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--rule-strong);
    background: var(--paper);
    color: var(--ink);
    font: inherit;
  }
  @media (max-width: 420px) {
    .toggle {
      padding: 6px 4px;
      font-size: 0.8rem;
    }
  }
</style>
