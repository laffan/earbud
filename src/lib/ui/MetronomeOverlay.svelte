<script lang="ts">
  /**
   * The metronome overlay: a panel over whatever screen is open (the button beside Settings opens and closes it).
   * A clockwork-style wand swings to the end of a swing on every beat, its weight lower the faster the tempo; the
   * dial sets the tempo (drag round it, or the arrow keys when it has focus); the tap pad sets it from taps; the
   * beats in a bar (the first accented) and *Silent* (the wand keeps time without a click). Closing the panel does
   * not stop it: the button shows a pulsing dot while it runs.
   */
  import { onDestroy } from 'svelte';
  import { metronome } from '../state/metronome.svelte';
  import { MAX_BPM, MIN_BPM, TapTempo, bpmAtDialAngle, dialAngle, wandAngle } from '../practice/metronome';
  import Icon from './Icon.svelte';

  let angle = $state(0);
  let beatInBar = $state(-1);
  let raf = 0;

  function frame() {
    const beats = metronome.beats();
    angle = wandAngle(beats);
    beatInBar = beats === null || beats < 0 ? -1 : Math.floor(beats + 0.08) % metronome.settings.beats;
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);
  onDestroy(() => cancelAnimationFrame(raf));

  // ------------------------------------------------------------ dial

  const R = 62;
  const C = 80;
  let dial = $state<SVGSVGElement | null>(null);
  let dragging = false;

  function polar(deg: number, r = R): [number, number] {
    const rad = (deg * Math.PI) / 180;
    return [C + r * Math.sin(rad), C - r * Math.cos(rad)];
  }
  function arc(from: number, to: number, r = R): string {
    const [x0, y0] = polar(from, r);
    const [x1, y1] = polar(to, r);
    return `M ${x0} ${y0} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1} ${y1}`;
  }
  const knob = $derived(dialAngle(metronome.settings.bpm));

  function angleAt(e: PointerEvent): number | null {
    const box = dial?.getBoundingClientRect();
    if (!box) return null;
    const dx = e.clientX - (box.left + box.width / 2);
    const dy = e.clientY - (box.top + box.height / 2);
    if (Math.hypot(dx, dy) < 6) return null;
    return (Math.atan2(dx, -dy) * 180) / Math.PI;
  }
  function onDialDown(e: PointerEvent) {
    dragging = true;
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    onDialMove(e);
  }
  function onDialMove(e: PointerEvent) {
    if (!dragging) return;
    const a = angleAt(e);
    if (a !== null) metronome.setBpm(bpmAtDialAngle(a));
  }
  function onDialUp() {
    dragging = false;
  }
  function onDialKey(e: KeyboardEvent) {
    const step = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') metronome.setBpm(metronome.settings.bpm + step);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') metronome.setBpm(metronome.settings.bpm - step);
    else if (e.key === 'PageUp') metronome.setBpm(metronome.settings.bpm + 10);
    else if (e.key === 'PageDown') metronome.setBpm(metronome.settings.bpm - 10);
    else return;
    e.preventDefault();
  }

  // ------------------------------------------------------------ tap pad

  const taps = new TapTempo();
  let tapped = $state(0);
  function onTap(e: PointerEvent) {
    e.preventDefault();
    const bpm = taps.tap(performance.now() / 1000);
    tapped = taps.count;
    if (bpm !== null) metronome.setBpm(bpm);
  }

  /** The wand's weight slides down the rod as the tempo rises (as on a clockwork metronome). */
  const weightY = $derived(40 + ((MAX_BPM - metronome.settings.bpm) / (MAX_BPM - MIN_BPM)) * 70);

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') metronome.close();
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="metronome" role="dialog" aria-label="Metronome">
  <header>
    <h2 class="serif">Metronome</h2>
    <button class="icon-button" onclick={() => metronome.close()} aria-label="Close the metronome (it keeps running)" title="Close">
      <Icon name="close" />
    </button>
  </header>

  <div class="top">
    <svg class="wand" viewBox="0 0 120 150" aria-hidden="true">
      <path class="body" d="M38 146 L50 18 Q60 10 70 18 L82 146 Z" />
      <g transform="rotate({angle} 60 128)">
        <line class="rod" x1="60" y1="128" x2="60" y2="14" />
        <rect class="weight" x="51" y={weightY} width="18" height="12" rx="2.5" />
      </g>
      <circle class="pivot" cx="60" cy="128" r="3.5" />
    </svg>

    <div class="dial-box">
      <svg
        bind:this={dial}
        class="dial"
        viewBox="0 0 160 160"
        role="slider"
        tabindex="0"
        aria-label="Tempo"
        aria-valuemin={MIN_BPM}
        aria-valuemax={MAX_BPM}
        aria-valuenow={metronome.settings.bpm}
        aria-valuetext="{metronome.settings.bpm} beats per minute"
        onpointerdown={onDialDown}
        onpointermove={onDialMove}
        onpointerup={onDialUp}
        onpointercancel={onDialUp}
        onkeydown={onDialKey}
      >
        <path class="track" d={arc(-150, 150)} />
        <path class="fill" d={arc(-150, Math.max(-149.9, knob))} />
        {#each [40, 60, 80, 100, 120, 140, 160, 180, 200, 220, 240] as mark (mark)}
          {@const [x0, y0] = polar(dialAngle(mark), R + 7)}
          {@const [x1, y1] = polar(dialAngle(mark), R + 12)}
          <line class="mark" x1={x0} y1={y0} x2={x1} y2={y1} />
        {/each}
        <circle class="knob" cx={polar(knob)[0]} cy={polar(knob)[1]} r="9" />
        <text class="bpm" x={C} y={C + 4} text-anchor="middle">{metronome.settings.bpm}</text>
        <text class="unit" x={C} y={C + 22} text-anchor="middle">BPM</text>
      </svg>
      <div class="nudge">
        <button class="icon-button" onclick={() => metronome.setBpm(metronome.settings.bpm - 1)} aria-label="Slower"><Icon name="minus" size={18} /></button>
        <button class="icon-button" onclick={() => metronome.setBpm(metronome.settings.bpm + 1)} aria-label="Faster"><Icon name="plus" size={18} /></button>
      </div>
    </div>
  </div>

  <div class="beats" aria-hidden="true">
    {#each Array.from({ length: metronome.settings.beats }) as _, i (i)}
      <span class="dot" class:on={beatInBar === i} class:down={i === 0 && metronome.settings.beats > 1}></span>
    {/each}
  </div>

  <button class="tap" onpointerdown={onTap} aria-label="Tap the tempo">
    Tap
    <span class="tap-hint">{tapped >= 2 ? `${metronome.settings.bpm} BPM from your taps` : 'Tap the beat a few times'}</span>
  </button>

  <div class="row">
    <div class="stepper" role="group" aria-label="Beats in a bar">
      <button class="icon-button" onclick={() => metronome.setBeats(metronome.settings.beats - 1)} aria-label="Fewer beats" disabled={metronome.settings.beats <= 1}><Icon name="minus" size={16} /></button>
      <span class="tabular">{metronome.settings.beats === 1 ? '1 beat' : `${metronome.settings.beats} beats`}</span>
      <button class="icon-button" onclick={() => metronome.setBeats(metronome.settings.beats + 1)} aria-label="More beats" disabled={metronome.settings.beats >= 12}><Icon name="plus" size={16} /></button>
    </div>
    <div class="segmented" role="group" aria-label="Sound">
      <button aria-pressed={metronome.settings.sound} onclick={() => metronome.setSound(true)}>Click</button>
      <button aria-pressed={!metronome.settings.sound} onclick={() => metronome.setSound(false)}>Silent</button>
    </div>
  </div>

  <button class="pill-button primary go" onclick={() => metronome.toggle()}>
    <Icon name={metronome.running ? 'stop' : 'play'} size={18} />
    {metronome.running ? 'Stop' : 'Start'}
  </button>
</div>

<style>
  .metronome {
    position: fixed;
    z-index: 35;
    top: calc(var(--safe-top) + 58px);
    right: calc(var(--safe-right) + 10px);
    width: min(340px, calc(100vw - 20px - var(--safe-left) - var(--safe-right)));
    max-height: calc(100vh - var(--safe-top) - var(--safe-bottom) - 70px);
    overflow-y: auto;
    display: grid;
    gap: 12px;
    padding: 12px 14px 14px;
    border-radius: var(--radius);
    background: var(--paper-raised);
    border: 1px solid var(--rule);
    box-shadow: 0 10px 32px rgb(40 30 10 / 18%);
    animation: drop 160ms ease;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  h2 {
    margin: 0;
    font-size: 1.15rem;
  }
  .top {
    display: grid;
    grid-template-columns: 96px 1fr;
    gap: 10px;
    align-items: center;
  }
  .wand {
    width: 96px;
    height: 120px;
  }
  .body {
    fill: var(--paper-sunk);
    stroke: var(--rule-strong);
    stroke-width: 1.5;
  }
  .rod {
    stroke: var(--ink-2);
    stroke-width: 2.5;
    stroke-linecap: round;
  }
  .weight {
    fill: var(--chord);
  }
  .pivot {
    fill: var(--ink-2);
  }
  .dial-box {
    display: grid;
    justify-items: center;
    gap: 2px;
  }
  .dial {
    width: 150px;
    height: 150px;
    touch-action: none;
    cursor: grab;
    border-radius: 50%;
  }
  .dial:focus-visible {
    outline: 2px solid var(--accent);
  }
  .track {
    fill: none;
    stroke: var(--paper-sunk);
    stroke-width: 10;
    stroke-linecap: round;
  }
  .fill {
    fill: none;
    stroke: var(--accent);
    stroke-width: 10;
    stroke-linecap: round;
    opacity: 0.55;
  }
  .mark {
    stroke: var(--rule-strong);
    stroke-width: 1.5;
  }
  .knob {
    fill: var(--paper-raised);
    stroke: var(--accent);
    stroke-width: 3;
  }
  .bpm {
    font-size: 30px;
    font-weight: 700;
    fill: var(--ink);
    font-variant-numeric: tabular-nums;
  }
  .unit {
    font-size: 11px;
    letter-spacing: 0.08em;
    fill: var(--ink-3);
  }
  .nudge {
    display: flex;
    gap: 24px;
    margin-top: -8px;
  }
  .beats {
    display: flex;
    justify-content: center;
    gap: 10px;
    min-height: 14px;
  }
  .dot {
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: var(--paper-sunk);
    border: 1px solid var(--rule-strong);
  }
  .dot.down {
    border-color: var(--accent);
  }
  .dot.on {
    background: var(--ink-2);
  }
  .dot.down.on {
    background: var(--accent);
  }
  .tap {
    display: grid;
    gap: 2px;
    justify-items: center;
    padding: 18px 10px;
    border-radius: var(--radius);
    border: 1px dashed var(--rule-strong);
    background: var(--paper);
    font-size: 1.2rem;
    font-weight: 650;
    touch-action: manipulation;
    user-select: none;
  }
  .tap:active {
    background: var(--accent-soft);
  }
  .tap-hint {
    font-size: 0.8rem;
    font-weight: 400;
    color: var(--ink-3);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }
  .stepper {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .go {
    justify-content: center;
  }
  @keyframes drop {
    from {
      opacity: 0;
      transform: translateY(-8px);
    }
  }
</style>
