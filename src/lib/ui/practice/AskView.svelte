<script lang="ts">
  /**
   * Ask mode: a chat with a language model about music, using the user's own OpenAI or Anthropic key (set in
   * Settings). The record button listens through JIT-MPE, as Chord mode does, and attaches what was played (the
   * chords named and the notes struck) to the next question. Answers can draw keyboards, guitar boxes and
   * notation; tapping a keyboard or guitar box plays it.
   */
  import { onDestroy, tick } from 'svelte';
  import { app } from '../../state/app.svelte';
  import { askState } from '../../state/ask.svelte';
  import { PROVIDERS } from '../../ai/providers';
  import { takeSummary, type Take } from '../../ai/played';
  import { LiveMpe, trackerFrame, type LiveFrame } from '../../mpe/live';
  import { NoteTracker } from '../../mpe/tracker';
  import { ChordFollower, type ChordModeState } from '../../practice/chordMode';
  import { chordLabel } from '../../music/chordId';
  import { LiveContext } from '../../audio/liveContext';
  import { NoteSynth } from '../../music/synth';
  import { errorMessage } from '../../platform/tauri';
  import Icon from '../Icon.svelte';
  import MetronomeButton from '../MetronomeButton.svelte';
  import SettingsSheet from '../SettingsSheet.svelte';
  import AskAnswer from './AskAnswer.svelte';

  let showSettings = $state(false);
  let draft = $state('');
  let take = $state<Take | null>(null);
  let list = $state<HTMLDivElement | null>(null);

  // Playing the pictures in answers.
  const out = new LiveContext({
    latencyHint: 'interactive',
    onRenew: () => synth.rebind(),
    onHidden: () => synth.stop(),
    log: (message) => app.logCapture(`[ask] ${message}`),
  });
  const synth = new NoteSynth({ context: () => out.context });
  synth.preloadPiano();
  synth.preloadGuitar();

  function play(pitches: number[], instrument: 'piano' | 'guitar') {
    out.wake();
    synth.unlock();
    synth.playChord(pitches, 80, 1.6, instrument === 'guitar' ? 0.03 : 0.012, instrument);
  }

  // Listening.
  const follower = new ChordFollower();
  let tracker = new NoteTracker();
  let live: LiveMpe | null = null;
  let raf = 0;
  let modelReady = false;
  let heard: { pitch: number; time: number }[] = [];
  let status = $state<'idle' | 'starting' | 'loading' | 'listening'>('idle');
  let problem = $state<string | null>(null);
  let chordState = $state<ChordModeState | null>(null);
  let noteCount = $state(0);
  let level = $state(-120);

  follower.setOptions({ possible: false, key: null, split: 60, historyShown: 8 });

  function onFrames(frames: LiveFrame[]) {
    if (!live) return;
    for (const f of frames) {
      for (const e of tracker.push(trackerFrame(f))) {
        const at = live.clockTime(e.type === 'on' ? e.note.start : (e.note.end ?? f.time));
        if (at === null) continue;
        if (e.type === 'on') {
          follower.noteOn(e.note.pitch, at);
          heard.push({ pitch: e.note.pitch, time: at });
          noteCount = heard.length;
        } else {
          follower.noteOff(e.note.pitch, at);
        }
      }
    }
  }

  async function startListening() {
    problem = null;
    status = 'starting';
    modelReady = false;
    tracker = new NoteTracker();
    follower.reset();
    heard = [];
    noteCount = 0;
    chordState = null;
    const mpe = new LiveMpe({
      deviceId: app.settings.audioInput,
      onFrames,
      onReady: (ms) => {
        app.logCapture(`[ask] pitch model ready (${ms.toFixed(1)} ms per 20 ms frame)`);
        modelReady = true;
        if (status === 'loading') begin();
      },
      onError: (message) => {
        problem = `The pitch model stopped: ${message}`;
        stopListening();
      },
      log: (m) => app.logCapture(`[ask] ${m}`),
    });
    live = mpe;
    try {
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
    const step = () => {
      if (!live || !live.context) return;
      level = live.levelDb;
      chordState = follower.update(live.context.currentTime);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }

  /** Stops listening; what was heard becomes the take attached to the next question. */
  function stopListening() {
    cancelAnimationFrame(raf);
    const ctx = live?.context;
    const final = ctx ? follower.update(ctx.currentTime) : chordState;
    live?.stop();
    live = null;
    const wasListening = status === 'listening';
    status = 'idle';
    if (!wasListening) return;
    if (heard.length === 0) {
      app.toast('Nothing was heard. Play a little louder or closer to the microphone.', 'info');
      return;
    }
    take = { notes: [...heard], chords: [...(final?.history ?? [])], key: final?.key ?? null, keyFound: final?.keyFound ?? false };
  }

  function toggleListening() {
    if (status === 'idle') void startListening();
    else stopListening();
  }

  async function send() {
    if (status !== 'idle') stopListening();
    const text = draft;
    const attached = take;
    if (!text.trim() && !attached) return;
    draft = '';
    take = null;
    const sending = askState.send(text, attached);
    await scrollDown();
    await sending;
    await scrollDown();
  }

  async function scrollDown() {
    await tick();
    list?.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  onDestroy(() => {
    cancelAnimationFrame(raf);
    live?.stop();
    live = null;
    synth.dispose();
    out.dispose();
  });

  const active = $derived(askState.active);
  const providerLabel = $derived(PROVIDERS.find((p) => p.value === askState.settings.provider)?.label ?? '');
  const liveChord = $derived(chordState?.shown?.reading.chord ? chordLabel(chordState.shown.reading.chord, chordState.key) : null);
  const levelWidth = $derived(Math.max(0, Math.min(100, ((level + 60) / 60) * 100)));
  const canSend = $derived(!!active && !askState.waiting && (draft.trim().length > 0 || take !== null || status === 'listening'));

  const SUGGESTIONS = [
    'Show me three voicings of Cmaj7 on piano.',
    'How do I play a Dm7 on guitar?',
    'What scale fits a ii–V–I in B♭?',
  ];
</script>

<div class="mode-view">
  <header class="bar">
    <button class="icon-button" onclick={() => app.back()} aria-label="Back"><Icon name="back" /></button>
    <h1 class="serif">Ask</h1>
    {#if active}
      <span class="model" title="{providerLabel}: {active.model}">{active.model}</span>
    {/if}
    <span class="spacer"></span>
    {#if askState.messages.length}
      <button class="icon-button" onclick={() => askState.clear()} aria-label="New conversation" title="New conversation"><Icon name="edit" /></button>
    {/if}
    <MetronomeButton />
    <button class="icon-button" onclick={() => (showSettings = true)} aria-label="Settings"><Icon name="settings" /></button>
  </header>

  <div class="messages" bind:this={list} aria-live="polite">
    {#if !active}
      <div class="empty">
        <p>Ask questions about chords, scales and what you're playing.</p>
        <p class="hint">Add an Anthropic or OpenAI API key in Settings and pick a model to start.</p>
        <button class="pill-button primary" onclick={() => (showSettings = true)}>Open settings</button>
      </div>
    {:else if askState.messages.length === 0}
      <div class="empty">
        <p>Ask about chords, scales, voicings, or press the microphone and play something to ask about it.</p>
        <div class="suggestions">
          {#each SUGGESTIONS as s (s)}
            <button class="suggestion" onclick={() => (draft = s)}>{s}</button>
          {/each}
        </div>
      </div>
    {/if}
    {#each askState.messages as m (m.id)}
      {#if m.role === 'user'}
        <div class="message user">
          {#if m.played}
            <div class="played"><Icon name="mic" size={14} /> {m.played.summary}</div>
          {/if}
          {#if m.text}<div class="text">{m.text}</div>{/if}
        </div>
      {:else}
        <div class="message assistant" class:error={m.error}>
          {#if m.error}
            <p class="text">{m.text}</p>
          {:else}
            <AskAnswer text={m.text} onplay={play} />
          {/if}
        </div>
      {/if}
    {/each}
    {#if askState.waiting}
      <div class="message assistant thinking">
        <span class="dots" aria-label="Thinking"><span></span><span></span><span></span></span>
        <button class="link" onclick={() => askState.cancel()}>Stop</button>
      </div>
    {/if}
  </div>

  <footer class="bottom">
    {#if problem}
      <p class="problem" role="alert">{problem}</p>
    {/if}
    {#if status !== 'idle'}
      <div class="listening">
        <span class="status">
          {status === 'starting' ? 'Starting…' : status === 'loading' ? 'Loading the pitch model…' : 'Listening'}
        </span>
        {#if status === 'listening'}
          <span class="chord serif">{liveChord ?? '—'}</span>
          <span class="count tabular">{noteCount} note{noteCount === 1 ? '' : 's'}</span>
          <div class="meter" aria-hidden="true"><div class="meter-fill" style:width="{levelWidth}%"></div></div>
        {/if}
      </div>
    {:else if take}
      <div class="take">
        <Icon name="mic" size={14} />
        <span>{takeSummary(take)}</span>
        <button class="icon-button small" onclick={() => (take = null)} aria-label="Remove what was played"><Icon name="close" size={16} /></button>
      </div>
    {/if}
    <div class="composer">
      <button
        class="record"
        class:on={status !== 'idle'}
        onclick={toggleListening}
        disabled={!active}
        aria-label={status === 'idle' ? 'Listen to what I play' : 'Stop listening'}
        title={status === 'idle' ? 'Listen to what you play, and send it with your question' : 'Stop listening'}
      >
        <Icon name={status === 'idle' ? 'mic' : 'stop'} size={20} />
      </button>
      <textarea
        bind:value={draft}
        {onkeydown}
        rows="1"
        placeholder={take || status !== 'idle' ? 'Ask about what you played…' : 'Ask a question…'}
        aria-label="Question"
        disabled={!active}
      ></textarea>
      <button class="send" onclick={send} disabled={!canSend} aria-label="Send"><Icon name="up" size={20} /></button>
    </div>
  </footer>
</div>

{#if showSettings}
  <SettingsSheet onclose={() => (showSettings = false)} />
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
  .model {
    margin-left: 6px;
    font-size: 0.78rem;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .spacer {
    flex: 1;
  }
  .messages {
    flex: 1;
    overflow-y: auto;
    padding: 14px calc(var(--safe-right) + 14px) 14px calc(var(--safe-left) + 14px);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .empty {
    margin: auto;
    max-width: 30rem;
    display: grid;
    gap: 10px;
    justify-items: center;
    text-align: center;
    color: var(--ink-2);
  }
  .empty p {
    margin: 0;
  }
  .hint {
    color: var(--ink-3);
    font-size: 0.88rem;
  }
  .suggestions {
    display: grid;
    gap: 6px;
    justify-items: center;
  }
  .suggestion {
    padding: 7px 12px;
    border: 1px solid var(--rule);
    border-radius: 999px;
    color: var(--ink-2);
    font-size: 0.88rem;
  }
  .message {
    max-width: min(46rem, 100%);
    min-width: 0;
  }
  .message.user {
    align-self: flex-end;
    max-width: min(32rem, 85%);
    padding: 8px 12px;
    border-radius: var(--radius) var(--radius) 4px var(--radius);
    background: var(--accent-soft);
    display: grid;
    gap: 6px;
  }
  .message.user .text {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .played {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 0.82rem;
    color: var(--ink-2);
  }
  .message.assistant {
    align-self: flex-start;
  }
  .message.error .text {
    margin: 0;
    color: var(--accent);
  }
  .thinking {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .dots {
    display: inline-flex;
    gap: 4px;
  }
  .dots span {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ink-3);
    animation: blink 1.2s infinite ease-in-out;
  }
  .dots span:nth-child(2) {
    animation-delay: 0.2s;
  }
  .dots span:nth-child(3) {
    animation-delay: 0.4s;
  }
  @keyframes blink {
    0%,
    80%,
    100% {
      opacity: 0.25;
    }
    40% {
      opacity: 1;
    }
  }
  .link {
    font-size: 0.85rem;
    color: var(--ink-3);
    text-decoration: underline;
  }
  .bottom {
    border-top: 1px solid var(--rule);
    background: var(--paper-raised);
    padding: 8px calc(var(--safe-right) + 8px) calc(var(--safe-bottom) + 8px) calc(var(--safe-left) + 8px);
    display: grid;
    gap: 8px;
  }
  .problem {
    margin: 0;
    font-size: 0.85rem;
    color: var(--accent);
  }
  .listening,
  .take {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 0.88rem;
    color: var(--ink-2);
  }
  .take {
    justify-self: start;
    padding: 2px 4px 2px 10px;
    border: 1px solid var(--rule);
    border-radius: 999px;
    gap: 6px;
  }
  .chord {
    font-size: 1.2rem;
    font-weight: 700;
    color: var(--ink);
  }
  .meter {
    width: 70px;
    height: 6px;
    border-radius: 3px;
    background: var(--paper-sunk);
    overflow: hidden;
  }
  .meter-fill {
    height: 100%;
    background: var(--ok);
  }
  .icon-button.small {
    width: 28px;
    height: 28px;
  }
  .composer {
    display: flex;
    align-items: flex-end;
    gap: 8px;
  }
  textarea {
    flex: 1;
    min-width: 0;
    min-height: 42px;
    max-height: 30vh;
    padding: 10px 12px;
    border: 1px solid var(--rule-strong);
    border-radius: 21px;
    background: var(--paper);
    color: var(--ink);
    font: inherit;
    resize: none;
    field-sizing: content;
  }
  .record,
  .send {
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    border-radius: 50%;
    flex: none;
  }
  .record {
    border: 1px solid var(--rule-strong);
    color: var(--ink);
  }
  .record.on {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-ink);
  }
  .send {
    background: var(--accent);
    color: var(--accent-ink);
  }
  button:disabled {
    opacity: 0.4;
  }
</style>
