<script lang="ts">
  /**
   * The looper: a full-screen grid of circles, two to a row, over the notebook. An empty circle (dashed, with a
   * +) records the next loop. The first loop is recorded until it is stopped, and sets the length; every later one
   * starts at the top of the loop and stops on its own after one cycle, while the others play. Each loop is a
   * recording on the canvas, stacked under the first, and the notebook's loop range is set to them. Tap a loop's
   * circle to mute or unmute it.
   */
  import { onMount } from 'svelte';
  import { circleCount, type LoopCircle, type LoopRecording } from './looper';
  import Icon from './Icon.svelte';
  import MetronomeButton from './MetronomeButton.svelte';

  interface Props {
    loops: LoopCircle[];
    /** The loop's length (s), once the first loop is recorded. */
    length: number | null;
    playing: boolean;
    recording: LoopRecording | null;
    /** Where the playhead is in the cycle now (0–1). */
    phase: () => number;
    onrecord: () => void;
    onstop: () => void;
    ontoggleplay: () => void;
    onmute: (id: string) => void;
    onclose: () => void;
  }

  let { loops, length, playing, recording, phase, onrecord, onstop, ontoggleplay, onmute, onclose }: Props = $props();

  const R = 46;
  const CIRCUMFERENCE = 2 * Math.PI * R;

  let now = $state(performance.now());
  let cycle = $state(0);
  onMount(() => {
    let raf = 0;
    const step = () => {
      now = performance.now();
      cycle = phase();
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !recording) onclose();
    };
    window.addEventListener('keydown', key);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', key);
    };
  });

  const count = $derived(circleCount(loops.length));
  /** The circle being recorded into: the first empty one. */
  const next = $derived(loops.length);
  const elapsed = $derived(recording?.downbeatAt != null ? Math.max(0, (now - recording.downbeatAt) / 1000) : 0);
  const recordProgress = $derived(length ? Math.min(1, elapsed / length) : null);

  function emptyLabel(i: number): string {
    if (i !== next) return 'Empty';
    if (!recording) return length ? 'Record a loop' : 'Record the first loop';
    return recording.stage === 'recording' ? 'Recording' : 'Getting ready';
  }

  function pressEmpty(i: number) {
    if (i !== next) return;
    if (!recording) onrecord();
    else if (recording.stage === 'recording' || recording.stage === 'counting') {
      // Only the first loop is stopped by hand; later ones stop after one cycle (a tap cancels nothing).
      if (!length || recording.stage === 'counting') onstop();
    }
  }
</script>

<div class="looper" role="dialog" aria-modal="true" aria-label="Looper">
  <header class="bar">
    <button class="pill-button" onclick={onclose} disabled={recording !== null}>Done</button>
    <h1 class="serif">Looper</h1>
    <span class="length tabular">{length ? `${length.toFixed(2)} s loop` : 'The first loop sets the length'}</span>
    <span class="spacer"></span>
    <MetronomeButton />
    <button class="icon-button" onclick={ontoggleplay} disabled={!length || recording !== null} aria-label={playing ? 'Pause' : 'Play'}>
      <Icon name={playing ? 'pause' : 'play'} size={22} />
    </button>
  </header>

  <main class="grid">
    {#each { length: count } as _, i (i)}
      {@const loop = loops[i]}
      {#if loop}
        <button class="circle filled" class:muted={loop.muted} onclick={() => onmute(loop.id)} aria-pressed={!loop.muted} aria-label="{loop.title}: {loop.muted ? 'muted, tap to unmute' : 'tap to mute'}">
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle class="track" cx="50" cy="50" r={R} />
            {#if playing && !loop.muted}
              <circle class="sweep" cx="50" cy="50" r={R} stroke-dasharray="{cycle * CIRCUMFERENCE} {CIRCUMFERENCE}" />
            {/if}
          </svg>
          <span class="number serif">{i + 1}</span>
          <span class="caption">{loop.muted ? 'Muted' : loop.title}</span>
        </button>
      {:else}
        {@const active = i === next && recording !== null}
        <button
          class="circle empty"
          class:next={i === next}
          class:active
          class:rec={active && recording?.stage === 'recording'}
          onclick={() => pressEmpty(i)}
          disabled={i !== next}
          aria-label={emptyLabel(i)}
        >
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle class="dash" cx="50" cy="50" r={R} />
            {#if active && recording?.stage === 'recording' && recordProgress !== null}
              <circle class="sweep rec" cx="50" cy="50" r={R} stroke-dasharray="{recordProgress * CIRCUMFERENCE} {CIRCUMFERENCE}" />
            {/if}
          </svg>
          {#if !active}
            <span class="plus"><Icon name="plus" size={34} /></span>
          {:else if recording?.stage === 'counting'}
            <span class="number serif">{recording.beats - recording.beat}</span>
            <span class="caption">Count-in</span>
          {:else if recording?.stage === 'recording'}
            <span class="dot" aria-hidden="true"></span>
            <span class="caption tabular">{length ? `${Math.max(0, length - elapsed).toFixed(1)} s left` : `${elapsed.toFixed(1)} s · tap to stop`}</span>
          {:else}
            <span class="caption">{recording?.stage === 'saving' ? 'Saving…' : 'Starting…'}</span>
          {/if}
        </button>
      {/if}
    {/each}
  </main>

  <p class="hint">
    {#if !length}
      Tap + and play. Tap again to stop: that sets the loop's length.
    {:else}
      Each new loop starts at the top and records one cycle while the others play. Tap a loop to mute it.
    {/if}
  </p>
</div>

<style>
  .looper {
    position: fixed;
    inset: 0;
    z-index: 30;
    display: flex;
    flex-direction: column;
    background: var(--paper);
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: calc(var(--safe-top) + 8px) calc(var(--safe-right) + 8px) 8px calc(var(--safe-left) + 8px);
    border-bottom: 1px solid var(--rule);
  }
  h1 {
    margin: 0;
    font-size: 1.35rem;
    font-weight: 700;
  }
  .length {
    font-size: 0.85rem;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .spacer {
    flex: 1;
  }
  .grid {
    flex: 1;
    overflow-y: auto;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-content: start;
    justify-items: center;
    gap: clamp(14px, 4vw, 32px);
    padding: clamp(16px, 5vw, 40px) calc(var(--safe-right) + 16px) 16px calc(var(--safe-left) + 16px);
    max-width: 560px;
    width: 100%;
    margin: 0 auto;
    box-sizing: border-box;
  }
  .circle {
    position: relative;
    width: min(100%, 200px, 30vh);
    aspect-ratio: 1;
    border-radius: 50%;
    display: grid;
    place-items: center;
    align-content: center;
    gap: 2px;
    color: var(--ink);
  }
  .circle svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    transform: rotate(-90deg);
  }
  .circle circle {
    fill: none;
    stroke-width: 3;
  }
  .track {
    stroke: var(--rule-strong);
  }
  .filled {
    background: var(--accent-soft);
  }
  .filled .track {
    stroke: var(--accent);
    opacity: 0.35;
  }
  .sweep {
    stroke: var(--accent);
    stroke-width: 4 !important;
    stroke-linecap: round;
  }
  .filled.muted {
    background: var(--paper-sunk);
    color: var(--ink-3);
  }
  .dash {
    stroke: var(--rule-strong);
    stroke-dasharray: 6 6;
  }
  .empty:disabled {
    opacity: 0.45;
  }
  .empty.next .dash {
    stroke: var(--ink-2);
  }
  .empty.rec {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  .plus {
    color: var(--ink-2);
  }
  .number {
    position: relative;
    font-size: 2.2rem;
    font-weight: 700;
    line-height: 1;
  }
  .caption {
    position: relative;
    max-width: 80%;
    font-size: 0.8rem;
    color: var(--ink-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dot {
    position: relative;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--accent);
    animation: pulse 1s infinite ease-in-out;
  }
  @keyframes pulse {
    50% {
      opacity: 0.4;
    }
  }
  .hint {
    margin: 0;
    padding: 10px 20px calc(var(--safe-bottom) + 14px);
    text-align: center;
    font-size: 0.88rem;
    color: var(--ink-3);
  }
</style>
