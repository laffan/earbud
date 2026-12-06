<script lang="ts">
  /** Settings for Ask mode: which provider, its API key (checked before it is saved) and the model to use. */
  import { PROVIDERS } from '../ai/providers';
  import { askState } from '../state/ask.svelte';

  let draft = $state('');
  const provider = $derived(askState.settings.provider);
  const info = $derived(PROVIDERS.find((p) => p.value === provider)!);
  const savedKey = $derived(askState.settings.keys[provider] ?? null);
  const models = $derived(askState.models[provider] ?? []);
  const model = $derived(askState.settings.models[provider] ?? '');

  $effect(() => {
    void askState.refreshModels(provider);
  });

  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (await askState.setKey(provider, draft)) draft = '';
  }

  /** The end of the key, so it can be told apart without showing it. */
  const masked = $derived(savedKey ? `•••• ${savedKey.slice(-4)}` : '');
</script>

<section>
  <h3>Ask</h3>
  <p class="help">Ask mode sends your questions, and the notes you play for it, to the AI provider below using your own API key.</p>
  <div class="segmented" role="group" aria-label="AI provider">
    {#each PROVIDERS as p (p.value)}
      <button aria-pressed={provider === p.value} onclick={() => askState.setProvider(p.value)}>
        {p.label}{askState.settings.keys[p.value] ? ' ✓' : ''}
      </button>
    {/each}
  </div>

  {#if savedKey}
    <div class="row">
      <span class="key tabular">{info.label} key {masked}</span>
      <button class="pill-button" onclick={() => askState.removeKey(provider)}>Remove</button>
    </div>
    <label class="field">
      <span>Model</span>
      {#if models.length}
        <select value={model} onchange={(e) => askState.setModel(provider, e.currentTarget.value)} aria-label="Model">
          {#each models as m (m.id)}
            <option value={m.id}>{m.label}</option>
          {/each}
        </select>
      {:else}
        <span class="help">{model || 'Loading models…'}</span>
      {/if}
    </label>
  {:else}
    <form class="row" onsubmit={save}>
      <input
        type="password"
        bind:value={draft}
        placeholder="{info.label} API key ({info.keyHint})"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        aria-label="{info.label} API key"
      />
      <button class="pill-button primary" type="submit" disabled={!draft.trim() || askState.checking !== null}>
        {askState.checking === provider ? 'Checking…' : 'Save'}
      </button>
    </form>
    <p class="help">
      Get a key from <a href={info.keysUrl} target="_blank" rel="noopener noreferrer">your {info.label} account</a>. Use of the API
      is billed by {info.label}. The key is kept only on this device and sent only to {info.label}.
    </p>
  {/if}
  {#if askState.keyProblem}
    <p class="problem" role="alert">{askState.keyProblem}</p>
  {/if}
</section>

<style>
  section {
    display: grid;
    gap: 10px;
    padding: 12px 0;
    border-top: 1px solid var(--rule);
    justify-items: start;
  }
  h3 {
    margin: 0;
    font-size: 0.8rem;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .help {
    margin: 0;
    font-size: 0.85rem;
    color: var(--ink-3);
  }
  .help a {
    color: var(--accent);
  }
  .row {
    display: flex;
    gap: 8px;
    align-items: center;
    width: 100%;
  }
  .row input {
    flex: 1;
    min-width: 0;
    padding: 8px 10px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-sm);
    background: var(--paper);
    color: var(--ink);
    font: inherit;
  }
  .key {
    flex: 1;
    font-size: 0.9rem;
    color: var(--ink-2);
  }
  .field {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    font-size: 0.9rem;
  }
  select {
    flex: 1;
    min-width: 0;
    padding: 6px 8px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-sm);
    background: var(--paper);
    color: var(--ink);
    font: inherit;
  }
  .problem {
    margin: 0;
    font-size: 0.85rem;
    color: var(--accent);
  }
</style>
