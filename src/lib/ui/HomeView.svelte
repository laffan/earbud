<script lang="ts">
  /**
   * The main screen: every notebook (tap to open its canvas; ⋯ to rename or delete), and the practice modes
   * along the bottom.
   */
  import { app } from '../state/app.svelte';
  import type { Notebook } from '../library/types';
  import Icon from './Icon.svelte';
  import SettingsSheet from './SettingsSheet.svelte';
  import Sheet from './Sheet.svelte';

  let showSettings = $state(false);
  let menuFor = $state<string | null>(null);
  let renaming = $state<{ id: string; value: string } | null>(null);
  let confirming = $state<string | null>(null);

  interface Card {
    notebook: Notebook;
    count: number;
    last: number;
    /** Sketches as boxes on a 0–1 strip: x, width, y, kind. */
    marks: { x: number; w: number; y: number; kind: string }[];
  }

  const cards = $derived.by((): Card[] => {
    return app.notebooks
      .map((notebook) => {
        const items = app.sketches.filter((s) => s.notebookId === notebook.id && s.parentId === null && s.status === 'saved');
        let end = 1;
        let bottom = 1;
        for (const s of items) {
          end = Math.max(end, s.canvasXMs + (s.durationMs ?? 4000));
          bottom = Math.max(bottom, s.canvasY + 80);
        }
        const marks = items.map((s) => ({
          x: s.canvasXMs / end,
          w: Math.max(0.015, (s.durationMs ?? 4000) / end),
          y: Math.min(0.85, s.canvasY / bottom),
          kind: s.kind,
        }));
        const last = items.reduce((m, s) => Math.max(m, s.updatedAt), notebook.updatedAt);
        return { notebook, count: items.filter((s) => s.kind !== 'text').length, last, marks };
      })
      .sort((a, b) => b.last - a.last);
  });

  function relative(ms: number): string {
    const days = Math.floor((Date.now() - ms) / 86_400_000);
    if (days <= 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 7) return `${days} days ago`;
    return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: days > 300 ? 'numeric' : undefined });
  }

  async function newNotebook() {
    const notebook = await app.createNotebook();
    if (notebook) app.openNotebook(notebook.id);
  }

  async function commitRename() {
    const r = renaming;
    renaming = null;
    if (r && r.value.trim()) await app.renameNotebook(r.id, r.value.trim());
  }

  async function confirmDelete() {
    const id = confirming;
    confirming = null;
    if (id) await app.deleteNotebook(id);
  }

  function onWindowDown(e: PointerEvent) {
    if (menuFor && !(e.target as Element).closest?.('.card-menu, .more')) menuFor = null;
  }
</script>

<svelte:window onpointerdowncapture={onWindowDown} />

<div class="home">
  <header class="bar">
    <h1 class="serif">Earbud</h1>
    <span class="spacer"></span>
    <button class="icon-button" onclick={() => app.openReference()} aria-label="Reference: chords and the circle of fifths" title="Reference">
      <Icon name="book" />
    </button>
    <button class="icon-button" onclick={() => app.openSamples()} aria-label="Sample library" title="Samples">
      <Icon name="samples" />
    </button>
    <button class="icon-button" onclick={() => (showSettings = true)} aria-label="Settings">
      <Icon name="settings" />
    </button>
  </header>

  <main class="list">
    <div class="section-head">
      <h2>Notebooks</h2>
      <button class="pill-button" onclick={newNotebook}><Icon name="plus" size={18} /> New notebook</button>
    </div>
    <ul class="cards">
      {#each cards as card (card.notebook.id)}
        {@const n = card.notebook}
        <li class="card">
          <button class="open" data-notebook={n.id} onclick={() => app.openNotebook(n.id)} aria-label="Open {n.title || 'Untitled notebook'}">
            <svg class="strip" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
              {#each card.marks as m}
                <rect x={m.x * 100} y={2 + m.y * 18} width={m.w * 100} height="4" rx="1" class="mark {m.kind}" />
              {/each}
            </svg>
            <span class="title serif">{n.title || 'Untitled notebook'}</span>
            <span class="meta">
              {card.count === 0 ? 'Empty' : card.count === 1 ? '1 sketch' : `${card.count} sketches`} · {relative(card.last)}
            </span>
          </button>
          <button
            class="icon-button more"
            aria-label="More for {n.title || 'Untitled notebook'}"
            aria-haspopup="menu"
            aria-expanded={menuFor === n.id}
            onclick={() => (menuFor = menuFor === n.id ? null : n.id)}
          >
            <Icon name="more" />
          </button>
          {#if menuFor === n.id}
            <div class="card-menu" role="menu">
              <button
                role="menuitem"
                onclick={() => {
                  menuFor = null;
                  renaming = { id: n.id, value: n.title };
                }}><Icon name="edit" size={18} /> Rename</button
              >
              <button
                role="menuitem"
                class="danger"
                onclick={() => {
                  menuFor = null;
                  confirming = n.id;
                }}><Icon name="trash" size={18} /> Delete</button
              >
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </main>

  <nav class="modes" aria-label="Practice modes">
    <div class="modes-label">Practice</div>
    <div class="mode-row">
      <button class="mode" onclick={() => app.openMode('accompaniment')} title="Record a melody; get its chords and an accompaniment to play">
        <span class="mode-icon"><Icon name="score" size={26} /></span>
        <span class="mode-text">
          <span class="mode-name">Accompaniment</span>
          <span class="mode-desc">Record a melody; get its chords and an accompaniment to play</span>
        </span>
      </button>
      <button class="mode" onclick={() => app.openMode('lefthand')} title="Play a melody; see the left-hand chord to play under it, live">
        <span class="mode-icon"><Icon name="keys" size={26} /></span>
        <span class="mode-text">
          <span class="mode-name">Left hand</span>
          <span class="mode-desc">Play a melody; see the left-hand chord to play under it, live</span>
        </span>
      </button>
      <button class="mode" onclick={() => app.openMode('chords')} title="Play a chord; see its name, and what it could become">
        <span class="mode-icon"><Icon name="chord" size={26} /></span>
        <span class="mode-text">
          <span class="mode-name">Chords</span>
          <span class="mode-desc">Play a chord; see its name, and what it could become</span>
        </span>
      </button>
    </div>
  </nav>
</div>

{#if renaming}
  <Sheet title="Rename notebook" onclose={() => (renaming = null)}>
    <form
      class="rename"
      onsubmit={(e) => {
        e.preventDefault();
        void commitRename();
      }}
    >
      <!-- svelte-ignore a11y_autofocus -->
      <input bind:value={renaming.value} maxlength="120" autofocus aria-label="Name" />
      <div class="confirm-actions">
        <button class="pill-button primary" type="submit">Save</button>
        <button class="pill-button" type="button" onclick={() => (renaming = null)}>Cancel</button>
      </div>
    </form>
  </Sheet>
{/if}

{#if confirming}
  {@const id = confirming}
  {@const count = app.sketches.filter((s) => s.notebookId === id && s.parentId === null).length}
  <Sheet title="Delete this notebook?" onclose={() => (confirming = null)}>
    <p class="confirm-text">
      {count === 0 ? 'It is empty.' : `Its ${count === 1 ? 'sketch' : `${count} sketches`}, with recordings, transcriptions and notes, will be permanently removed from this device.`}
    </p>
    <div class="confirm-actions">
      <button class="pill-button danger" onclick={confirmDelete}>Delete</button>
      <button class="pill-button" onclick={() => (confirming = null)}>Cancel</button>
    </div>
  </Sheet>
{/if}

{#if showSettings}
  <SettingsSheet onclose={() => (showSettings = false)} />
{/if}

<style>
  .home {
    position: fixed;
    inset: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: calc(var(--safe-top) + 10px) calc(var(--safe-right) + 8px) 8px calc(var(--safe-left) + 20px);
    border-bottom: 1px solid var(--rule);
  }
  h1 {
    margin: 0;
    font-size: 1.6rem;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .spacer {
    flex: 1;
  }
  .list {
    flex: 1;
    overflow-y: auto;
    padding: 18px calc(var(--safe-right) + 16px) 24px calc(var(--safe-left) + 16px);
  }
  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    max-width: 880px;
    margin: 0 auto 12px;
  }
  h2 {
    margin: 0;
    font-size: 0.8rem;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .cards {
    list-style: none;
    margin: 0 auto;
    padding: 0;
    max-width: 880px;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
    gap: 12px;
  }
  .card {
    position: relative;
    border: 1px solid var(--rule);
    border-radius: var(--radius);
    background: var(--paper-raised);
    box-shadow: var(--shadow);
  }
  .open {
    display: grid;
    gap: 4px;
    width: 100%;
    padding: 14px 48px 14px 16px;
    text-align: left;
    border-radius: var(--radius);
  }
  .open:hover {
    background: var(--paper-sunk);
  }
  .strip {
    width: 100%;
    height: 34px;
    margin-bottom: 6px;
    border-radius: 6px;
    background: var(--paper-sunk);
  }
  .mark {
    fill: var(--note);
    opacity: 0.75;
  }
  .mark.rhythm {
    fill: var(--chord);
  }
  .mark.text {
    fill: var(--ink-3);
    opacity: 0.5;
  }
  .title {
    font-size: 1.15rem;
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    color: var(--ink-3);
    font-size: 0.85rem;
  }
  .more {
    position: absolute;
    right: 6px;
    bottom: 10px;
  }
  .card-menu {
    position: absolute;
    right: 8px;
    bottom: 54px;
    z-index: 10;
    display: grid;
    min-width: 170px;
    padding: 6px;
    border-radius: var(--radius);
    background: var(--paper-raised);
    border: 1px solid var(--rule);
    box-shadow: var(--shadow);
  }
  .card-menu button {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px;
    border-radius: var(--radius-sm);
    text-align: left;
  }
  .card-menu button:hover {
    background: var(--paper-sunk);
  }
  .danger {
    color: var(--accent);
  }
  .modes {
    border-top: 1px solid var(--rule);
    background: var(--paper-raised);
    padding: 10px calc(var(--safe-right) + 12px) calc(var(--safe-bottom) + 12px) calc(var(--safe-left) + 12px);
  }
  .modes-label {
    max-width: 880px;
    margin: 0 auto 8px;
    padding: 0 4px;
    font-size: 0.8rem;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .mode-row {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    gap: 10px;
    max-width: 880px;
    margin: 0 auto;
  }
  .mode {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    padding: 12px 14px;
    border-radius: var(--radius);
    border: 1px solid var(--rule-strong);
    background: var(--paper);
    text-align: left;
  }
  .mode:hover {
    background: var(--paper-sunk);
  }
  .mode-icon {
    display: grid;
    place-items: center;
    flex: none;
    width: 44px;
    height: 44px;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .mode-text {
    display: grid;
    gap: 2px;
    min-width: 0;
  }
  .mode-name {
    font-weight: 650;
  }
  .mode-desc {
    font-size: 0.82rem;
    color: var(--ink-3);
    line-height: 1.3;
  }
  /* On a phone the modes sit side by side as icon and name; their descriptions are titles. */
  @media (max-width: 560px) {
    .mode-row {
      gap: 8px;
    }
    .mode {
      flex-direction: column;
      align-items: center;
      gap: 8px;
      padding: 12px 2px;
      text-align: center;
    }
    .mode-text {
      justify-items: center;
      width: 100%;
    }
    .mode-name {
      font-size: clamp(0.7rem, 3.05vw, 0.85rem);
      letter-spacing: -0.01em;
      overflow-wrap: anywhere;
    }
    .mode-desc {
      display: none;
    }
  }
  .rename {
    display: grid;
    gap: 14px;
  }
  .rename input {
    padding: 12px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--rule-strong);
    background: var(--paper);
    font-size: 1rem;
  }
  .confirm-text {
    color: var(--ink-2);
  }
  .confirm-actions {
    display: flex;
    gap: 10px;
  }
</style>
