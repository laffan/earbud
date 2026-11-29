<script lang="ts">
  /**
   * Sheet music from ABC text, drawn by abcjs (loaded on first use) at the width of the view, in the ink colour
   * of the theme. `highlightBar` marks a bar (counted from the start of the tune) while it plays.
   */
  import { onMount } from 'svelte';

  interface Props {
    abc: string;
    /** Bar to mark (0-based), or null. */
    highlightBar?: number | null;
    /** Shown while abcjs loads or when there is nothing to draw. */
    placeholder?: string;
    label?: string;
  }

  let { abc, highlightBar = null, placeholder = '', label = 'Sheet music' }: Props = $props();

  type Abcjs = { renderAbc: (el: HTMLElement, abc: string, params?: Record<string, unknown>) => unknown };
  let abcjs = $state<Abcjs | null>(null);
  let el = $state<HTMLDivElement | null>(null);
  let width = $state(0);
  let theme = $state(0);
  let failed = $state<string | null>(null);

  onMount(() => {
    void import('abcjs')
      .then((mod) => {
        const m = mod as unknown as Partial<Abcjs> & { default?: Abcjs };
        abcjs = typeof m.renderAbc === 'function' ? (m as Abcjs) : (m.default ?? null);
      })
      .catch((error) => (failed = error instanceof Error ? error.message : String(error)));
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const bump = () => theme++;
    media?.addEventListener?.('change', bump);
    return () => media?.removeEventListener?.('change', bump);
  });

  $effect(() => {
    const lib = abcjs;
    const target = el;
    const text = abc;
    const w = width;
    void theme;
    if (!lib || !target || !w || !text) return;
    const ink = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim() || '#1f1d1a';
    try {
      lib.renderAbc(target, text, {
        add_classes: true,
        staffwidth: Math.max(200, w - 24),
        paddingleft: 4,
        paddingright: 4,
        paddingtop: 6,
        paddingbottom: 6,
        jazzchords: true,
        foregroundColor: ink,
        selectionColor: ink,
        ariaLabel: label,
        format: { gchordfont: 'Helvetica 14 bold', annotationfont: 'Helvetica 12' },
      });
      failed = null;
    } catch (error) {
      failed = error instanceof Error ? error.message : String(error);
    }
  });

  // Mark the bar playing now.
  $effect(() => {
    const target = el;
    const bar = highlightBar;
    void abc;
    void width;
    if (!target) return;
    for (const node of target.querySelectorAll('.playing')) node.classList.remove('playing');
    if (bar === null || bar < 0) return;
    for (const node of target.querySelectorAll(`.abcjs-mm${bar}`)) node.classList.add('playing');
  });
</script>

<div class="score" bind:clientWidth={width} data-abc={abc}>
  {#if failed}
    <p class="note">The sheet music could not be drawn: {failed}</p>
  {:else if !abc}
    <p class="note">{placeholder}</p>
  {/if}
  <div class="paper" bind:this={el}></div>
</div>

<style>
  .score {
    position: relative;
    width: 100%;
    min-height: 60px;
  }
  .paper {
    width: 100%;
  }
  .paper :global(svg) {
    display: block;
    overflow: visible;
  }
  .paper :global(.playing) {
    fill: var(--accent);
    stroke: var(--accent);
  }
  .paper :global(.abcjs-chord) {
    fill: var(--chord);
  }
  .note {
    margin: 0;
    padding: 18px 8px;
    color: var(--ink-3);
    text-align: center;
  }
</style>
