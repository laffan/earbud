<script lang="ts">
  /**
   * Left hand mode: JIT-MPE listens to the right hand's melody (in a worker, on the microphone) and the chord for
   * the left hand is suggested live: its name, its numeral in the key and the next one likely, the score (the
   * melody heard and the left hand in the chosen style, with chord symbols) and the keys to press, with finger
   * numbers, on a keyboard across the bottom. Keys the left hand plays are marked; the chord turns green when its
   * notes are all heard.
   */
  import { onDestroy } from 'svelte';
  import { app } from '../../state/app.svelte';
  import { LiveMpe, trackerFrame, type LiveFrame } from '../../mpe/live';
  import { NoteTracker } from '../../mpe/tracker';
  import { ClickTrack } from '../../practice/click';
  import { LeftHandCoach, type CoachOptions, type CoachState } from '../../practice/leftHand';
  import { STYLES, type AccompanimentStyle } from '../../music/accompany';
  import { PALETTES, type Palette } from '../../music/harmony';
  import { keyName, chordInWords, noteNamesFor, type Key } from '../../music/key';
  import { noteName } from '../../music/notes';
  import { errorMessage } from '../../platform/tauri';
  import Icon from '../Icon.svelte';
  import Sheet from '../Sheet.svelte';
  import ScoreView from './ScoreView.svelte';
  import FingerKeyboard from './FingerKeyboard.svelte';

  const STORE = 'earbud.practice.lefthand.v1';

  interface Prefs {
    mode: 'beat' | 'free';
    key: string;
    palette: Palette;
    style: AccompanimentStyle;
    rootPosition: boolean;
    split: number;
    bpm: number;
    beats: number;
    perBar: 1 | 2;
    click: boolean;
  }
  const DEFAULTS: Prefs = { mode: 'beat', key: 'auto', palette: 'diatonic', style: 'block', rootPosition: false, split: 60, bpm: 72, beats: 4, perBar: 1, click: true };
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
  function coachOptions(): Partial<CoachOptions> {
    return {
      mode: prefs.mode,
      key: keyOf(prefs.key),
      palette: prefs.palette,
      style: prefs.style,
      rootPosition: prefs.rootPosition,
      split: prefs.split,
      bpm: prefs.bpm,
      meter: { beats: prefs.beats },
      perBar: prefs.beats === 3 ? 1 : prefs.perBar,
      barsShown: scoreWidth > 700 ? 4 : 2,
    };
  }

  let scoreWidth = $state(0);
  let viewWidth = $state(0);
  const coach = new LeftHandCoach();
  let tracker = new NoteTracker();
  let live: LiveMpe | null = null;
  let clicks: ClickTrack | null = null;
  let raf = 0;

  let status = $state<'idle' | 'starting' | 'loading' | 'listening'>('idle');
  let problem = $state<string | null>(null);
  let overloaded = $state(false);
  let coachState = $state<CoachState | null>(null);
  let showSettings = $state(false);
  let level = $state(-120);

  // Options that do not need a new start take effect at once; tempo, time and mode restart the count.
  $effect(() => {
    void prefs.key;
    void prefs.palette;
    void prefs.style;
    void prefs.rootPosition;
    void prefs.split;
    void scoreWidth;
    coach.setOptions({
      key: keyOf(prefs.key),
      palette: prefs.palette,
      style: prefs.style,
      rootPosition: prefs.rootPosition,
      split: prefs.split,
      barsShown: scoreWidth > 700 ? 4 : 2,
    });
  });

  function onFrames(frames: LiveFrame[]) {
    if (!live) return;
    for (const f of frames) {
      for (const e of tracker.push(trackerFrame(f))) {
        const at = live.clockTime(e.type === 'on' ? e.note.start : (e.note.end ?? f.time));
        if (at === null) continue;
        if (e.type === 'on') coach.noteOn(e.note.pitch, at);
        else coach.noteOff(e.note.pitch, at);
      }
    }
  }

  let modelReady = false;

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
        app.logCapture(`[left hand] pitch model ready (${ms.toFixed(1)} ms per 20 ms frame)`);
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
      log: (m) => app.logCapture(`[left hand] ${m}`),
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

  /** The model is ready: count in (with a beat) and follow. */
  function begin() {
    const mpe = live;
    const ctx = mpe?.context;
    if (!mpe || !ctx) return;
    status = 'listening';
    coach.setOptions(coachOptions());
    if (prefs.mode === 'beat') {
      const period = 60 / prefs.bpm;
      const t0 = ctx.currentTime + 0.3;
      clicks = new ClickTrack(ctx, prefs.bpm, prefs.beats, t0, true);
      clicks.run();
      const downbeat = t0 + prefs.beats * period;
      coach.start(downbeat);
      if (!prefs.click) window.setTimeout(() => clicks?.setAudible(false), Math.max(0, (downbeat - ctx.currentTime) * 1000));
    } else {
      coach.start(null);
    }
    const tick = () => {
      if (!live || !live.context) return;
      level = live.levelDb;
      coachState = coach.update(live.context.currentTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  function stop() {
    cancelAnimationFrame(raf);
    clicks?.stop();
    clicks = null;
    live?.stop();
    live = null;
    status = 'idle';
  }

  function toggle() {
    if (status === 'idle') void start();
    else stop();
  }

  /** Tempo, time signature or mode changed while listening: count in again. */
  function restartCount() {
    if (status !== 'listening') return;
    clicks?.stop();
    clicks = null;
    cancelAnimationFrame(raf);
    begin();
  }

  onDestroy(stop);

  const KEYS: { value: string; label: string }[] = [];
  for (const mode of ['major', 'minor'] as const) for (let t = 0; t < 12; t++) KEYS.push({ value: `${t}:${mode}`, label: keyName({ tonic: t, mode }) });
  const leftStyles = STYLES.filter((s) => s.hands.includes('left'));

  const current = $derived(coachState?.current ?? null);
  const done = $derived(!!current && current.matched === current.needed);
  const keyboardRange = $derived<[number, number]>(viewWidth > 640 ? [36, 84] : [36, 72]);
  const play = $derived(current ? current.keys.map((pitch, i) => ({ pitch, finger: current.fingering.fingers[i] ?? 0 })) : []);
  const levelWidth = $derived(Math.max(0, Math.min(100, ((level + 60) / 60) * 100)));
</script>

<div class="mode-view" bind:clientWidth={viewWidth}>
  <header class="bar">
    <button class="icon-button" onclick={() => app.back()} aria-label="Back"><Icon name="back" /></button>
    <h1 class="serif">Left hand</h1>
    <span class="spacer"></span>
    <div class="segmented" role="group" aria-label="Timing">
      <button aria-pressed={prefs.mode === 'beat'} onclick={() => { prefs.mode = 'beat'; restartCount(); }}>With a beat</button>
      <button aria-pressed={prefs.mode === 'free'} onclick={() => { prefs.mode = 'free'; restartCount(); }}>Free</button>
    </div>
    <button class="icon-button" onclick={() => (showSettings = true)} aria-label="Chords and style"><Icon name="settings" /></button>
  </header>

  <main class="body">
    {#if problem}
      <p class="error" role="alert">{problem}</p>
    {/if}

    <section class="chord-card" class:done aria-live="polite">
      {#if current}
        <div class="symbol serif">{current.symbol}</div>
        <div class="words">
          {#if coachState && (coachState.keyFound || prefs.key !== 'auto')}
            {current.chord.numeral} in {keyName(coachState.key)} · {chordInWords(current.chord, coachState.key)}
          {:else}
            {chordInWords(current.chord, null)} · finding the key…
          {/if}
        </div>
        <div class="keys-line">
          Left hand: {current.keys.map((p) => `${noteNamesFor(coachState?.key ?? null)[p % 12]}${Math.floor(p / 12) - 1}`).join(' ')}
          {#if current.fingering.stretch}<span class="chip warn">stretch</span>{/if}
          {#if status === 'listening'}
            <span class="chip" class:accent={!done} class:ok={done}>{done ? 'Playing it ✓' : `${current.matched} of ${current.needed} notes`}</span>
          {/if}
        </div>
      {:else if status === 'listening' && prefs.mode === 'beat' && coachState && coachState.bar < 0}
        <div class="symbol serif count">{coachState.beat + 1 + prefs.beats * (coachState.bar + 1)}</div>
        <div class="words">Count-in{coachState.next ? ` · first chord likely ${coachState.next.symbol}` : ''}</div>
      {:else if status === 'listening'}
        <div class="symbol serif dim">…</div>
        <div class="words">Play a melody above {noteName(prefs.split)}.</div>
      {:else}
        <div class="symbol serif dim">—</div>
        <div class="words">Start, then play a melody with your right hand. The chord for your left hand appears here.</div>
      {/if}
      {#if coachState?.next && current}
        <div class="next">Next, likely: <b>{coachState.next.symbol}</b> ({coachState.next.chord.numeral})</div>
      {/if}
      {#if prefs.mode === 'beat' && status === 'listening' && coachState}
        <div class="beats" aria-hidden="true">
          {#each Array.from({ length: prefs.beats }) as _, i}
            <span class="dot" class:on={coachState.beat === i} class:down={i === 0}></span>
          {/each}
          <span class="bar-number tabular">{coachState.bar >= 0 ? `Bar ${coachState.bar + 1}` : ''}</span>
        </div>
      {/if}
    </section>

    <section class="score-card" bind:clientWidth={scoreWidth}>
      <ScoreView abc={coachState?.abc ?? ''} placeholder="The melody you play and the left hand under it appear here." label="Melody heard and left-hand chords" />
    </section>

    {#if overloaded}
      <p class="hint">This device is not keeping up with the pitch model, so some sound was skipped. Close other apps, or try a shorter session.</p>
    {/if}
  </main>

  <footer class="bottom">
    <FingerKeyboard low={keyboardRange[0]} high={keyboardRange[1]} {play} heard={[...(coachState?.leftHeld ?? []), ...(coachState?.rightHeld ?? [])]} melody={coachState?.rightHeld ?? []} label="Keys for the left hand, with finger numbers" />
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
      {#if prefs.mode === 'beat'}
        <div class="stepper" role="group" aria-label="Tempo">
          <button class="icon-button" aria-label="Slower" onclick={() => { prefs.bpm = Math.max(40, prefs.bpm - 4); restartCount(); }}><Icon name="minus" size={18} /></button>
          <span class="tabular value">♩ {prefs.bpm}</span>
          <button class="icon-button" aria-label="Faster" onclick={() => { prefs.bpm = Math.min(160, prefs.bpm + 4); restartCount(); }}><Icon name="plus" size={18} /></button>
        </div>
      {/if}
    </div>
  </footer>
</div>

{#if showSettings}
  <Sheet title="Chords and style" onclose={() => (showSettings = false)}>
    <div class="settings">
      <label class="field">
        <span class="label">Key</span>
        <select bind:value={prefs.key}>
          <option value="auto">Find it from the melody</option>
          {#each KEYS as k (k.value)}
            <option value={k.value}>{k.label}</option>
          {/each}
        </select>
      </label>
      <div class="field">
        <span class="label">Chords</span>
        <div class="options">
          {#each PALETTES as p (p.id)}
            <button class="option" aria-pressed={prefs.palette === p.id} onclick={() => (prefs.palette = p.id)}>
              <b>{p.label}</b><span>{p.description}</span>
            </button>
          {/each}
        </div>
      </div>
      <div class="field">
        <span class="label">Left-hand style</span>
        <div class="options">
          {#each leftStyles as s (s.id)}
            <button class="option" aria-pressed={prefs.style === s.id} onclick={() => (prefs.style = s.id)}>
              <b>{s.label}</b><span>{s.description}</span>
            </button>
          {/each}
        </div>
      </div>
      <div class="field">
        <span class="label">Voicing</span>
        <div class="segmented" role="group" aria-label="Voicing">
          <button aria-pressed={!prefs.rootPosition} onclick={() => (prefs.rootPosition = false)}>Nearest inversion</button>
          <button aria-pressed={prefs.rootPosition} onclick={() => (prefs.rootPosition = true)}>Root position</button>
        </div>
      </div>
      <div class="field">
        <span class="label">With a beat</span>
        <div class="row-wrap">
          <div class="segmented" role="group" aria-label="Time signature">
            {#each [4, 3, 2] as b}
              <button aria-pressed={prefs.beats === b} onclick={() => { prefs.beats = b; restartCount(); }}>{b}/4</button>
            {/each}
          </div>
          <div class="segmented" role="group" aria-label="Chord changes">
            <button aria-pressed={prefs.perBar === 1} onclick={() => { prefs.perBar = 1; restartCount(); }}>Chord each bar</button>
            <button aria-pressed={prefs.perBar === 2} disabled={prefs.beats === 3} onclick={() => { prefs.perBar = 2; restartCount(); }}>Twice a bar</button>
          </div>
          <label class="check"><input type="checkbox" bind:checked={prefs.click} /> Click</label>
        </div>
      </div>
      <div class="field">
        <span class="label">Hands split at</span>
        <div class="stepper">
          <button class="icon-button" aria-label="Lower" onclick={() => (prefs.split = Math.max(48, prefs.split - 1))}><Icon name="minus" size={18} /></button>
          <span class="tabular value">{noteName(prefs.split, true)}</span>
          <button class="icon-button" aria-label="Higher" onclick={() => (prefs.split = Math.min(72, prefs.split + 1))}><Icon name="plus" size={18} /></button>
        </div>
        <span class="hint">Notes from here up are the melody; below, the left hand.</span>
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
    white-space: nowrap;
  }
  .spacer {
    flex: 1;
  }
  .body {
    flex: 1;
    overflow-y: auto;
    padding: 14px calc(var(--safe-right) + 16px) 14px calc(var(--safe-left) + 16px);
    display: grid;
    align-content: start;
    gap: 12px;
  }
  .chord-card {
    display: grid;
    gap: 6px;
    padding: 16px 18px;
    border-radius: var(--radius);
    border: 1px solid var(--rule);
    background: var(--paper-raised);
    transition: border-color 150ms ease;
  }
  .chord-card.done {
    border-color: var(--ok);
  }
  .symbol {
    font-size: 3.2rem;
    font-weight: 700;
    line-height: 1;
    color: var(--chord);
  }
  .symbol.dim {
    color: var(--ink-3);
  }
  .symbol.count {
    color: var(--ink);
  }
  .words {
    color: var(--ink-2);
  }
  .keys-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    color: var(--ink-2);
    font-size: 0.95rem;
  }
  .chip.ok {
    background: color-mix(in srgb, var(--ok) 18%, transparent);
    color: var(--ok);
  }
  .next {
    color: var(--ink-3);
    font-size: 0.9rem;
  }
  .beats {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 2px;
  }
  .dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--paper-sunk);
    border: 1px solid var(--rule-strong);
  }
  .dot.down {
    width: 14px;
    height: 14px;
  }
  .dot.on {
    background: var(--accent);
    border-color: var(--accent);
  }
  .bar-number {
    margin-left: 6px;
    color: var(--ink-3);
    font-size: 0.85rem;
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
  .settings {
    display: grid;
    gap: 18px;
  }
  .field {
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
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 6px;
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
  .row-wrap {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 12px;
    align-items: center;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 6px;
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
  @media (max-width: 480px) {
    .bar .segmented button {
      padding: 0 8px;
      font-size: 0.8rem;
    }
    .symbol {
      font-size: 2.6rem;
    }
  }
</style>
