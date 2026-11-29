<script lang="ts">
  /**
   * A keyboard across the bottom of the screen: the keys to play marked with their finger numbers, the keys heard
   * marked as dots (filled where they match a key to play), and the melody's keys tinted. The C keys are named.
   */
  import { isBlackKey } from '../../music/notes';

  interface Props {
    /** Lowest and highest key shown. */
    low: number;
    high: number;
    /** Keys to play, with the finger for each (0 = no number). */
    play: { pitch: number; finger: number }[];
    /** Keys heard now. */
    heard?: number[];
    /** Melody keys (the other hand). */
    melody?: number[];
    label?: string;
  }

  let { low, high, play, heard = [], melody = [], label = 'Keyboard' }: Props = $props();

  const WHITE_W = 24;
  const WHITE_H = 110;
  const BLACK_W = 14;
  const BLACK_H = 68;

  const keys = $derived.by(() => {
    const whites: { pitch: number; x: number }[] = [];
    const blacks: { pitch: number; x: number }[] = [];
    let x = 0;
    let lo = low;
    while (isBlackKey(lo)) lo--;
    let hi = high;
    while (isBlackKey(hi)) hi++;
    for (let p = lo; p <= hi; p++) {
      if (isBlackKey(p)) blacks.push({ pitch: p, x: x - BLACK_W / 2 });
      else {
        whites.push({ pitch: p, x });
        x += WHITE_W;
      }
    }
    return { whites, blacks, width: x };
  });

  const playing = $derived(new Map(play.map((k) => [k.pitch, k.finger])));
  const heardSet = $derived(new Set(heard));
  const melodySet = $derived(new Set(melody));
  const octave = (p: number) => Math.floor(p / 12) - 1;
</script>

<svg class="keyboard" viewBox="0 0 {keys.width} {WHITE_H + 2}" preserveAspectRatio="xMidYMax meet" role="img" aria-label={label}>
  {#each keys.whites as k (k.pitch)}
    {@const finger = playing.get(k.pitch)}
    <rect
      x={k.x + 0.5}
      y="0.5"
      width={WHITE_W - 1}
      height={WHITE_H}
      rx="3"
      class="white"
      class:play={finger !== undefined}
      class:melody={melodySet.has(k.pitch)}
    />
    {#if k.pitch % 12 === 0}
      <text x={k.x + WHITE_W / 2} y={WHITE_H - 8} class="name">C{octave(k.pitch)}</text>
    {/if}
  {/each}
  {#each keys.blacks as k (k.pitch)}
    <rect
      x={k.x}
      y="0.5"
      width={BLACK_W}
      height={BLACK_H}
      rx="2"
      class="black"
      class:play={playing.has(k.pitch)}
      class:melody={melodySet.has(k.pitch)}
    />
  {/each}
  <!-- Marks on top of every key. -->
  {#each [...keys.whites, ...keys.blacks] as k (k.pitch)}
    {@const black = isBlackKey(k.pitch)}
    {@const cx = k.x + (black ? BLACK_W : WHITE_W) / 2}
    {@const cy = black ? BLACK_H - 16 : WHITE_H - 34}
    {@const finger = playing.get(k.pitch)}
    {#if finger !== undefined}
      <circle {cx} {cy} r="10" class="finger" class:hit={heardSet.has(k.pitch)} />
      {#if finger > 0}<text x={cx} y={cy + 4.5} class="finger-number">{finger}</text>{/if}
    {:else if heardSet.has(k.pitch)}
      <circle {cx} cy={cy + (black ? 0 : 6)} r="5" class="heard" class:on-melody={melodySet.has(k.pitch)} />
    {/if}
  {/each}
</svg>

<style>
  .keyboard {
    display: block;
    width: 100%;
    height: auto;
    max-height: 150px;
  }
  .white {
    fill: var(--paper-raised);
    stroke: var(--rule-strong);
    stroke-width: 1;
  }
  .white.melody {
    fill: var(--note-soft);
  }
  .white.play {
    fill: var(--accent-soft);
  }
  .black {
    fill: var(--ink);
  }
  .black.melody {
    fill: var(--note);
  }
  .black.play {
    fill: var(--accent);
  }
  .name {
    font-size: 9px;
    fill: var(--ink-3);
    text-anchor: middle;
  }
  .finger {
    fill: var(--accent);
    stroke: var(--paper-raised);
    stroke-width: 1.5;
  }
  .finger.hit {
    fill: var(--ok);
  }
  .finger-number {
    font-size: 13px;
    font-weight: 700;
    fill: var(--accent-ink);
    text-anchor: middle;
  }
  .heard {
    fill: var(--ink-3);
  }
  .heard.on-melody {
    fill: var(--note);
  }
</style>
