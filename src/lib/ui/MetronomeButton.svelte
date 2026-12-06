<script lang="ts">
  /** The header button that opens and closes the metronome overlay; a dot pulses on it while the metronome runs. */
  import { metronome } from '../state/metronome.svelte';
  import Icon from './Icon.svelte';
</script>

<button
  class="icon-button metronome-button"
  class:running={metronome.running}
  onclick={() => metronome.toggleOpen()}
  aria-label={metronome.running ? `Metronome (running at ${metronome.settings.bpm} BPM)` : 'Metronome'}
  aria-expanded={metronome.open}
  title="Metronome"
>
  <Icon name="metronome" />
  {#if metronome.running}<span class="pulse" style:animation-duration="{60 / metronome.settings.bpm}s" aria-hidden="true"></span>{/if}
</button>

<style>
  .metronome-button {
    position: relative;
  }
  .running {
    color: var(--accent);
  }
  .pulse {
    position: absolute;
    top: 7px;
    right: 7px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent);
    animation: pulse 1s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.3;
    }
  }
</style>
