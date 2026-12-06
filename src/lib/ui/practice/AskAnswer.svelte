<script lang="ts">
  /**
   * One answer in Ask mode: Markdown text, with the model's keyboard, fretboard and notation blocks drawn as
   * pictures. Tapping a keyboard or a guitar box plays it.
   */
  import { parseAnswer, fretPitches } from '../../ai/answer';
  import { renderMarkdown } from '../markdown';
  import PianoDiagram from '../PianoDiagram.svelte';
  import GuitarDiagram from '../GuitarDiagram.svelte';
  import ScoreView from './ScoreView.svelte';

  let { text, onplay }: { text: string; onplay: (pitches: number[], instrument: 'piano' | 'guitar') => void } = $props();

  const segments = $derived(parseAnswer(text));
</script>

<div class="answer">
  {#each segments as s, i (i)}
    {#if s.type === 'text'}
      <div class="md">{@html renderMarkdown(s.text)}</div>
    {:else if s.type === 'keyboard'}
      <button class="figure" onclick={() => onplay([...s.left, ...s.right], 'piano')} aria-label="Play {s.caption || 'these keys'}">
        <PianoDiagram left={s.left} right={s.right} names={s.names} />
        {#if s.caption}<span class="caption">{s.caption}</span>{/if}
      </button>
    {:else if s.type === 'fretboard'}
      <button class="figure guitar" onclick={() => onplay(fretPitches(s.voicing), 'guitar')} aria-label="Play {s.caption || 'this shape'}">
        <GuitarDiagram voicing={s.voicing} names={s.names} />
        {#if s.caption}<span class="caption">{s.caption}</span>{/if}
      </button>
    {:else}
      <figure class="score">
        <ScoreView abc={s.abc} label={s.caption || 'Notation'} placeholder="Loading notation…" />
        {#if s.caption}<figcaption class="caption">{s.caption}</figcaption>{/if}
      </figure>
    {/if}
  {/each}
</div>

<style>
  .answer {
    display: grid;
    gap: 10px;
    min-width: 0;
  }
  .md {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .md :global(p),
  .md :global(ul),
  .md :global(ol),
  .md :global(blockquote),
  .md :global(pre) {
    margin: 0 0 0.6em;
  }
  .md :global(:last-child) {
    margin-bottom: 0;
  }
  .md :global(h1),
  .md :global(h2),
  .md :global(h3) {
    margin: 0.4em 0 0.3em;
    font-size: 1rem;
  }
  .md :global(ul),
  .md :global(ol) {
    padding-left: 1.3em;
  }
  .md :global(code) {
    font-family: var(--font-mono);
    font-size: 0.85em;
  }
  .md :global(pre) {
    padding: 8px;
    border-radius: var(--radius-sm);
    background: var(--paper-sunk);
    overflow-x: auto;
  }
  .md :global(a) {
    color: var(--accent);
  }
  .figure {
    display: grid;
    justify-items: center;
    gap: 4px;
    padding: 8px 10px;
    border: 1px solid var(--rule);
    border-radius: var(--radius);
    background: var(--paper-raised);
    width: min(100%, 340px);
    justify-self: start;
  }
  .figure.guitar {
    width: min(100%, 160px);
  }
  .figure :global(svg) {
    width: 100%;
    height: auto;
  }
  .figure:active {
    border-color: var(--accent);
  }
  .score {
    margin: 0;
    padding: 6px 4px;
    border: 1px solid var(--rule);
    border-radius: var(--radius);
    background: var(--paper-raised);
    min-width: 0;
  }
  .caption {
    display: block;
    font-size: 0.82rem;
    color: var(--ink-2);
    text-align: center;
  }
</style>
